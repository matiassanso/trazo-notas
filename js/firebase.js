import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  collection,
  doc,
  getDocs,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

import { CHUNK_SIZE, FIREBASE_CONFIG, INLINE_MAX } from './config.js';
import { setBusy, toast } from './dom.js';
import { renameNoteHistory } from './history.js';
import { getNoteById, sortFolders, sortNotes, state } from './state.js';
import {
  clearAllTimers,
  clearNoteTimers,
  deleteFolderFromDb,
  deleteNoteFromDb,
  flushSaves,
  folderTombstones,
  noteTombstones,
  saveFolderToDb,
  saveNoteToDb,
  scheduleSave,
} from './storage.js';
import { blankPage, compactPages, normFolder, normTitle } from './utils.js';

const fbApp = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(fbApp);
const fsDb = getFirestore(fbApp);
const provider = new GoogleAuthProvider();

let unsubscribeCloud = null;
let unsubscribeFolders = null;

const syncingNotes = new Set();
const syncingFolders = new Set();

let syncHooks = {
  onAuthChanged: () => {},
  onFoldersChanged: () => {},
  onNotesChanged: () => {},
  onNoteSyncStateChanged: () => {},
  onMarkDirty: () => {},
  onRemoteNoteUpdatedInEditor: () => {},
  onRemoteNoteDeletedInEditor: async () => {},
};

const chunkCollection = (uid, noteId, sub) =>
  collection(fsDb, 'users', uid, 'notes', noteId, sub);

/* ===== Auth ===== */

export async function waitAuthReady() {
  if (!state.currentUser && auth.authStateReady) {
    await auth.authStateReady();
  }
}

export async function loginWithGoogle() {
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    const redirectCodes = [
      'auth/popup-blocked',
      'auth/cancelled-popup-request',
      'auth/operation-not-supported-in-this-environment',
    ];
    if (err && redirectCodes.includes(err.code)) {
      await signInWithRedirect(auth, provider);
    } else if (err && err.code !== 'auth/popup-closed-by-user') {
      console.error(err);
      toast(`No se pudo iniciar sesión (${err?.code || 'error'}).`, 5500);
    }
  }
}

export async function logoutUser() {
  flushSaves();
  await signOut(auth);
  toast('Sesión cerrada');
}

/* ===== Chunks en Firestore ===== */

async function uploadChunks(uid, noteId, sub, data, perBatch, onProgress) {
  const total = Math.ceil(data.length / CHUNK_SIZE);
  for (let i = 0; i < total; i += perBatch) {
    const batch = writeBatch(fsDb);
    const end = Math.min(i + perBatch, total);
    for (let j = i; j < end; j++) {
      batch.set(doc(fsDb, 'users', uid, 'notes', noteId, sub, String(j)), {
        index: j,
        data: data.slice(j * CHUNK_SIZE, (j + 1) * CHUNK_SIZE),
      });
    }
    await batch.commit();
    if (onProgress) onProgress(end, total);
  }
  return total;
}

async function downloadChunks(uid, noteId, sub, expected) {
  const snap = await getDocs(chunkCollection(uid, noteId, sub));
  const parts = [];
  snap.forEach((docSnap) => {
    const value = docSnap.data();
    if (!expected || value.index < expected) {
      parts[value.index] = value.data;
    }
  });
  return parts.filter((part) => typeof part === 'string').join('');
}

async function pruneChunks(uid, noteId, sub, keepCount) {
  const snap = await getDocs(chunkCollection(uid, noteId, sub));
  const refs = snap.docs
    .filter((docSnap) => Number(docSnap.id) >= keepCount)
    .map((docSnap) => docSnap.ref);

  for (let i = 0; i < refs.length; i += 200) {
    const batch = writeBatch(fsDb);
    refs.slice(i, i + 200).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

export async function downloadPdfChunks(uid, note) {
  const joined = await downloadChunks(uid, note.id, 'pdfChunks', note.pdfChunkCount);
  if (joined && joined.startsWith('data:')) {
    note.pdfDataUrl = joined;
    note.pdfSynced = true;
    await saveNoteToDb(note);
    return joined;
  }
  return null;
}

/* ===== Sincronización de carpetas ===== */

async function adoptExistingCloudFolder(localFolder, cloudMatch) {
  const oldId = localFolder.id;
  localFolder.id = cloudMatch.id;
  localFolder.cloudSynced = true;
  state.folders = state.folders.filter((f) => f.id !== cloudMatch.id || f === localFolder);
  if (state.activeFolder === oldId) state.activeFolder = cloudMatch.id;

  for (const note of state.notes) {
    if (note.folderId === oldId) {
      note.folderId = cloudMatch.id;
      await saveNoteToDb(note);
      if (note.cloudSynced) syncHooks.onMarkDirty(note);
    }
  }

  await deleteFolderFromDb(oldId);
  await saveFolderToDb(localFolder);
}

export async function syncFolderToCloud(folder) {
  if (!state.currentUser || !folder || folderTombstones.getDeleted().has(folder.id)) return;
  if (syncingFolders.has(folder.id)) return;

  let trackedId = folder.id;
  syncingFolders.add(trackedId);

  try {
    const uid = state.currentUser.uid;
    if (!folder.cloudSynced) {
      const dup = state.folders.find(
        (other) => other !== folder && other.cloudSynced && normFolder(other.name) === normFolder(folder.name),
      );
      if (dup) {
        await adoptExistingCloudFolder(folder, dup);
        syncingFolders.delete(trackedId);
        trackedId = folder.id;
        syncingFolders.add(trackedId);
      }
    }

    await setDoc(
      doc(fsDb, 'users', uid, 'folders', folder.id),
      {
        id: folder.id,
        name: folder.name,
        updatedAt: folder.updatedAt || new Date().toISOString(),
        serverUpdated: serverTimestamp(),
        deleted: false,
      },
      { merge: true },
    );

    folder.dirty = false;
    folder.cloudSynced = true;
    await saveFolderToDb(folder);
    syncHooks.onFoldersChanged();
  } catch (err) {
    console.warn('Error sincronizando carpeta:', err);
  } finally {
    syncingFolders.delete(trackedId);
  }
}

export async function deleteFolderFromCloud(folderId) {
  const uid = state.currentUser.uid;
  await setDoc(doc(fsDb, 'users', uid, 'folders', folderId), {
    id: folderId,
    deleted: true,
    name: '',
    updatedAt: new Date().toISOString(),
    serverUpdated: serverTimestamp(),
  });
}

async function processPendingFolderDeletes() {
  if (!state.currentUser) return;
  const remaining = [];
  for (const id of folderTombstones.getPending()) {
    try {
      await deleteFolderFromCloud(id);
    } catch {
      remaining.push(id);
    }
  }
  folderTombstones.setPending(remaining);
}

async function applyRemoteFolders(docs) {
  let changed = false;
  const deletedIds = folderTombstones.getDeleted();

  for (const docSnap of docs) {
    try {
      if (docSnap.metadata?.hasPendingWrites) continue;
      const remote = docSnap.data();
      const stamp = remote.serverUpdated?.toMillis?.() || Date.parse(remote.updatedAt || 0) || 0;

      if (remote.deleted || deletedIds.has(remote.id)) {
        folderTombstones.rememberDeleted(remote.id);
        if (state.folders.some((f) => f.id === remote.id)) {
          state.folders = state.folders.filter((f) => f.id !== remote.id);
          await deleteFolderFromDb(remote.id);
          if (state.activeFolder === remote.id) state.activeFolder = 'all';
          for (const note of state.notes) {
            if (note.folderId === remote.id) {
              note.folderId = null;
              await saveNoteToDb(note);
            }
          }
          changed = true;
        }
        continue;
      }

      let local = state.folders.find((f) => f.id === remote.id);
      if (local && (local.dirty || stamp <= (local.remoteStamp || 0))) continue;

      if (!local) {
        local = {
          id: remote.id,
          name: remote.name || 'Carpeta',
          updatedAt: remote.updatedAt,
          dirty: false,
          cloudSynced: true,
          remoteStamp: stamp,
        };
        state.folders.push(local);
      } else {
        Object.assign(local, {
          name: remote.name || local.name,
          updatedAt: remote.updatedAt,
          dirty: false,
          cloudSynced: true,
          remoteStamp: stamp,
        });
      }

      await saveFolderToDb(local);
      changed = true;
    } catch (err) {
      console.warn('Error aplicando carpeta remota:', err);
    }
  }

  if (changed) {
    sortFolders();
    syncHooks.onFoldersChanged();
    syncHooks.onNotesChanged();
  }
}

function startFoldersListener(uid) {
  if (unsubscribeFolders) unsubscribeFolders();
  unsubscribeFolders = onSnapshot(
    collection(fsDb, 'users', uid, 'folders'),
    (snap) => applyRemoteFolders(snap.docs),
    (err) => console.error('Error escuchando carpetas:', err),
  );
}

/* ===== Sincronización de notas ===== */

async function adoptExistingCloudNote(localNote, cloudMatch) {
  const oldId = localNote.id;
  clearNoteTimers(oldId);
  renameNoteHistory(oldId, cloudMatch.id);
  state.selectedIds.delete(oldId);

  localNote.id = cloudMatch.id;
  localNote.cloudSynced = true;
  if (!localNote.folderId && cloudMatch.folderId) {
    localNote.folderId = cloudMatch.folderId;
  }
  if (cloudMatch.hasPdf && !localNote.pdfDataUrl) {
    localNote.hasPdf = true;
    localNote.pdfChunkCount = cloudMatch.pdfChunkCount || 0;
    localNote.pdfSynced = true;
  }

  state.notes = state.notes.filter((n) => n.id !== cloudMatch.id || n === localNote);
  if (state.currentNoteId === oldId) state.currentNoteId = cloudMatch.id;

  await deleteNoteFromDb(oldId);
  await saveNoteToDb(localNote);
}

export async function syncNoteToCloud(note, silent = false) {
  if (!state.currentUser || !note || noteTombstones.getDeleted().has(note.id)) return;
  if (syncingNotes.has(note.id)) {
    note._resync = true;
    return;
  }

  let trackedId = note.id;
  syncingNotes.add(trackedId);
  if (!silent) setBusy('btn-sync-now', true);

  try {
    const uid = state.currentUser.uid;
    if (!note.cloudSynced) {
      const normalizedTitle = normTitle(note.title);
      const dup = state.notes.find(
        (other) =>
          other !== note &&
          other.cloudSynced &&
          normTitle(other.title) === normalizedTitle &&
          Boolean(other.pdfDataUrl || other.hasPdf) === Boolean(note.pdfDataUrl || note.hasPdf) &&
          (other.pages?.length || 0) === (note.pages?.length || 0),
      );
      if (dup) {
        await adoptExistingCloudNote(note, dup);
        syncingNotes.delete(trackedId);
        trackedId = note.id;
        syncingNotes.add(trackedId);
      }
    }

    const revAtStart = note.rev || 0;

    if (note.pdfDataUrl && !note.pdfSynced) {
      if (!silent) toast('Subiendo PDF a la nube...', 12000);
      note.pdfChunkCount = await uploadChunks(uid, note.id, 'pdfChunks', note.pdfDataUrl, 2, (done, total) => {
        if (!silent && total > 2) toast(`Subiendo PDF (${done}/${total})...`, 12000);
      });
      await pruneChunks(uid, note.id, 'pdfChunks', note.pdfChunkCount);
      note.pdfSynced = true;
    }

    const pagesJson = JSON.stringify(compactPages(note.pages));
    let inlinePages = pagesJson;
    let pageChunkCount = 0;

    if (pagesJson.length > INLINE_MAX) {
      pageChunkCount = await uploadChunks(uid, note.id, 'pageChunks', pagesJson, 3);
      inlinePages = '';
    }
    if (pageChunkCount || note.hadPageChunks) {
      await pruneChunks(uid, note.id, 'pageChunks', pageChunkCount);
    }
    note.hadPageChunks = Boolean(pageChunkCount);

    await setDoc(
      doc(fsDb, 'users', uid, 'notes', note.id),
      {
        id: note.id,
        title: note.title || 'Nota A4',
        updatedAt: note.updatedAt || new Date().toISOString(),
        serverUpdated: serverTimestamp(),
        paperTemplate: note.paperTemplate || 'plain',
        folderId: note.folderId || null,
        pinned: Boolean(note.pinned),
        hasPdf: Boolean(note.pdfDataUrl || note.hasPdf),
        pdfChunkCount: note.pdfChunkCount || 0,
        pageChunkCount,
        pagesJson: inlinePages,
        deleted: false,
      },
      { merge: true },
    );

    if ((note.rev || 0) === revAtStart) note.dirty = false;
    else scheduleSave(note);

    note.cloudSynced = true;
    await saveNoteToDb(note);

    if (state.currentNoteId === note.id) {
      syncHooks.onNoteSyncStateChanged(note);
    }
    syncHooks.onFoldersChanged();
    syncHooks.onNotesChanged();
    if (!silent) toast('Guardado en la nube');
  } catch (err) {
    console.error('Error sincronizando con Firebase:', err);
    if (!silent) toast(`No se pudo guardar en la nube (${err?.code || 'red'}). Seguís local.`, 5500);
  } finally {
    syncingNotes.delete(trackedId);
    if (!silent) setBusy('btn-sync-now', false);
    if (note._resync) {
      note._resync = false;
      scheduleSave(note);
    }
  }
}

export async function deleteNoteFromCloud(noteId) {
  const uid = state.currentUser.uid;
  await pruneChunks(uid, noteId, 'pdfChunks', 0);
  await pruneChunks(uid, noteId, 'pageChunks', 0);
  await setDoc(doc(fsDb, 'users', uid, 'notes', noteId), {
    id: noteId,
    deleted: true,
    title: '',
    folderId: null,
    pagesJson: '',
    pageChunkCount: 0,
    pdfChunkCount: 0,
    hasPdf: false,
    updatedAt: new Date().toISOString(),
    serverUpdated: serverTimestamp(),
  });
}

async function processPendingDeletes() {
  if (!state.currentUser) return;
  const remaining = [];
  for (const id of noteTombstones.getPending()) {
    try {
      await deleteNoteFromCloud(id);
    } catch (err) {
      console.warn('Borrado pendiente falló:', err);
      remaining.push(id);
    }
  }
  noteTombstones.setPending(remaining);
}

async function applyRemoteDocs(uid, docs) {
  let changed = false;
  const deletedIds = noteTombstones.getDeleted();

  for (const docSnap of docs) {
    try {
      if (docSnap.metadata?.hasPendingWrites) continue;
      const remote = docSnap.data();
      const stamp = remote.serverUpdated?.toMillis?.() || Date.parse(remote.updatedAt || 0) || 0;

      if (remote.deleted || deletedIds.has(remote.id)) {
        noteTombstones.rememberDeleted(remote.id);
        state.selectedIds.delete(remote.id);
        clearNoteTimers(remote.id);

        if (state.notes.some((n) => n.id === remote.id)) {
          state.notes = state.notes.filter((n) => n.id !== remote.id);
          await deleteNoteFromDb(remote.id);
          changed = true;
          if (state.currentNoteId === remote.id) {
            await syncHooks.onRemoteNoteDeletedInEditor();
            toast('Esta nota fue borrada desde otro dispositivo');
          }
        }
        continue;
      }

      let local = getNoteById(remote.id);
      if (local && (local.dirty || stamp <= (local.remoteStamp || 0))) continue;

      let rawPages = remote.pagesJson || '';
      if (!rawPages && remote.pageChunkCount > 0) {
        try {
          rawPages = await downloadChunks(uid, remote.id, 'pageChunks', remote.pageChunkCount);
        } catch (err) {
          console.warn('Error bajando pageChunks:', err);
          continue;
        }
      }

      let pages = [blankPage()];
      try {
        if (rawPages) {
          const parsed = JSON.parse(rawPages);
          if (Array.isArray(parsed) && parsed.length) pages = parsed;
        }
      } catch {
        // Mantener página vacía por defecto si el JSON remoto está dañado
      }

      local = getNoteById(remote.id);
      if (local && local.dirty) continue;

      const remoteFolderId = remote.folderId || null;
      if (!local) {
        local = {
          id: remote.id,
          title: remote.title || 'Nota A4',
          updatedAt: remote.updatedAt,
          pdfDataUrl: null,
          hasPdf: Boolean(remote.hasPdf),
          pdfChunkCount: remote.pdfChunkCount || 0,
          pdfSynced: Boolean(remote.hasPdf),
          cloudSynced: true,
          paperTemplate: remote.paperTemplate || 'plain',
          folderId: remoteFolderId,
          pinned: Boolean(remote.pinned),
          dirty: false,
          rev: 0,
          remoteStamp: stamp,
          hadPageChunks: remote.pageChunkCount > 0,
          pages,
        };
        state.notes.push(local);
      } else {
        Object.assign(local, {
          title: remote.title || local.title,
          updatedAt: remote.updatedAt,
          paperTemplate: remote.paperTemplate || 'plain',
          folderId: remoteFolderId,
          pinned: Boolean(remote.pinned),
          pages,
          hasPdf: Boolean(remote.hasPdf),
          pdfChunkCount: remote.pdfChunkCount || local.pdfChunkCount || 0,
          cloudSynced: true,
          remoteStamp: stamp,
          hadPageChunks: remote.pageChunkCount > 0,
        });
        if (state.currentNoteId === local.id) {
          syncHooks.onRemoteNoteUpdatedInEditor(local);
        }
      }

      await saveNoteToDb(local);
      changed = true;
    } catch (err) {
      console.warn('Error aplicando nota remota:', err);
    }
  }

  if (changed) {
    sortNotes();
    syncHooks.onFoldersChanged();
    syncHooks.onNotesChanged();
  }
}

function startCloudListener(uid) {
  if (unsubscribeCloud) unsubscribeCloud();
  unsubscribeCloud = onSnapshot(
    collection(fsDb, 'users', uid, 'notes'),
    (snap) => applyRemoteDocs(uid, snap.docs),
    (err) => console.error('Error escuchando Firestore:', err),
  );
}

async function fetchInitialCloudData(uid, errorPrefix) {
  await processPendingFolderDeletes().catch(() => {});
  await processPendingDeletes().catch(() => {});

  try {
    const foldersSnap = await getDocs(collection(fsDb, 'users', uid, 'folders'));
    await applyRemoteFolders(foldersSnap.docs);
  } catch (err) {
    console.warn('Error leyendo carpetas:', err);
  }

  try {
    const notesSnap = await getDocs(collection(fsDb, 'users', uid, 'notes'));
    await applyRemoteDocs(uid, notesSnap.docs);
  } catch (err) {
    console.error('Error leyendo notas:', err);
    toast(`${errorPrefix} (${err?.code || 'error'})`, 5500);
  }
}

export async function syncAllPending() {
  if (!state.currentUser) return;

  setBusy('btn-sync-all', true);
  try {
    await fetchInitialCloudData(state.currentUser.uid, 'No se pudieron leer las notas');

    let syncedFolders = 0;
    let syncedNotes = 0;

    for (const folder of [...state.folders]) {
      if (folder.dirty || !folder.cloudSynced) {
        await syncFolderToCloud(folder);
        syncedFolders++;
      }
    }

    for (const note of [...state.notes]) {
      if (note.dirty || !note.cloudSynced) {
        await syncNoteToCloud(note, true);
        syncedNotes++;
      }
    }

    toast(
      syncedFolders + syncedNotes
        ? `Sincronizado (${syncedNotes} nota(s), ${syncedFolders} carpeta(s))`
        : 'Todo está al día',
    );
  } finally {
    setBusy('btn-sync-all', false);
  }
}

export function initFirebaseSync(hooks) {
  syncHooks = { ...syncHooks, ...hooks };
  getRedirectResult(auth).catch((err) => console.warn(err));

  onAuthStateChanged(auth, async (user) => {
    state.currentUser = user;
    state.cloudReady = false;
    syncHooks.onAuthChanged(user);

    if (user) {
      await fetchInitialCloudData(user.uid, 'Error leyendo notas de la nube');
      state.cloudReady = true;
      startFoldersListener(user.uid);
      startCloudListener(user.uid);

      for (const folder of [...state.folders]) {
        if (folder.dirty || !folder.cloudSynced) syncFolderToCloud(folder);
      }
      for (const note of [...state.notes]) {
        if (note.dirty || !note.cloudSynced) syncNoteToCloud(note, true);
      }
    } else {
      clearAllTimers();
      syncingNotes.clear();
      syncingFolders.clear();
      if (unsubscribeCloud) {
        unsubscribeCloud();
        unsubscribeCloud = null;
      }
      if (unsubscribeFolders) {
        unsubscribeFolders();
        unsubscribeFolders = null;
      }
    }
  });
}
