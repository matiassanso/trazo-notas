import {
  CLOUD_SAVE_DEBOUNCE_MS,
  DB_NAME,
  DB_STORE,
  DB_VER,
  DELETED_FOLDERS_KEY,
  DELETED_IDS_KEY,
  FOLDER_STORE,
  LEGACY_KEY,
  LOCAL_SAVE_DEBOUNCE_MS,
  PENDING_DEL_FOLDERS_KEY,
  PENDING_DEL_KEY,
} from './config.js';
import { toast } from './dom.js';
import { getNoteById, sortFolders, sortNotes, state } from './state.js';
import { blankPage, createTombstoneStore } from './utils.js';

export const noteTombstones = createTombstoneStore(DELETED_IDS_KEY, PENDING_DEL_KEY);
export const folderTombstones = createTombstoneStore(DELETED_FOLDERS_KEY, PENDING_DEL_FOLDERS_KEY);

let dbPromise = null;
let cloudSyncHandler = null;

const saveTimers = new Map();
const cloudTimers = new Map();

export function registerCloudSyncHandler(fn) {
  cloudSyncHandler = fn;
}

/* ===== IndexedDB v2 blindado (notas + carpetas) ===== */

function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (!settled) {
        settled = true;
        dbPromise = null;
        reject(err);
      }
    };

    const req = indexedDB.open(DB_NAME, DB_VER);
    const timer = setTimeout(() => fail(new Error('IndexedDB bloqueada por otra pestaña')), 4000);

    req.onblocked = () => {
      toast('Cerrá otras pestañas o instancias de Trazo y recargá', 6000);
    };

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(FOLDER_STORE)) {
        db.createObjectStore(FOLDER_STORE, { keyPath: 'id' });
      }
    };

    req.onsuccess = () => {
      clearTimeout(timer);
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      if (!settled) {
        settled = true;
        resolve(db);
      }
    };

    req.onerror = () => {
      clearTimeout(timer);
      fail(req.error);
    };
  });

  return dbPromise;
}

async function dbTx(storeName, mode, fn) {
  const db = await openDb();
  if (!db.objectStoreNames.contains(storeName)) {
    return mode === 'readonly' ? [] : undefined;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const out = fn(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(out && out.result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveNoteToDb(note) {
  if (!note || noteTombstones.getDeleted().has(note.id)) return;
  try {
    await dbTx(DB_STORE, 'readwrite', (store) => store.put(note));
  } catch (err) {
    console.error(err);
    const message = err?.name === 'QuotaExceededError'
      ? 'Almacenamiento lleno: borrá notas viejas'
      : 'No se pudo guardar localmente';
    toast(message, 5000);
  }
}

export const deleteNoteFromDb = (id) =>
  dbTx(DB_STORE, 'readwrite', (store) => store.delete(id)).catch(() => {});

export const deleteNotesFromDbBulk = (ids) =>
  dbTx(DB_STORE, 'readwrite', (store) => {
    for (const id of ids) store.delete(id);
  }).catch(() => {});

export async function saveFolderToDb(folder) {
  if (!folder || folderTombstones.getDeleted().has(folder.id)) return;
  try {
    await dbTx(FOLDER_STORE, 'readwrite', (store) => store.put(folder));
  } catch (err) {
    console.error(err);
  }
}

export const deleteFolderFromDb = (id) =>
  dbTx(FOLDER_STORE, 'readwrite', (store) => store.delete(id)).catch(() => {});

/* ===== Temporizadores de autoguardado ===== */

export function clearNoteTimers(noteId) {
  if (saveTimers.has(noteId)) {
    clearTimeout(saveTimers.get(noteId));
    saveTimers.delete(noteId);
  }
  if (cloudTimers.has(noteId)) {
    clearTimeout(cloudTimers.get(noteId));
    cloudTimers.delete(noteId);
  }
}

export function clearAllTimers() {
  for (const timer of saveTimers.values()) clearTimeout(timer);
  saveTimers.clear();
  for (const timer of cloudTimers.values()) clearTimeout(timer);
  cloudTimers.clear();
}

export function scheduleSave(note) {
  if (!note || noteTombstones.getDeleted().has(note.id)) return;

  if (saveTimers.has(note.id)) clearTimeout(saveTimers.get(note.id));
  saveTimers.set(
    note.id,
    setTimeout(() => {
      saveTimers.delete(note.id);
      saveNoteToDb(note);
    }, LOCAL_SAVE_DEBOUNCE_MS),
  );

  if (state.currentUser && state.cloudReady && cloudSyncHandler) {
    if (cloudTimers.has(note.id)) clearTimeout(cloudTimers.get(note.id));
    cloudTimers.set(
      note.id,
      setTimeout(() => {
        cloudTimers.delete(note.id);
        cloudSyncHandler(note, true);
      }, CLOUD_SAVE_DEBOUNCE_MS),
    );
  }
}

export function flushSaves() {
  for (const [id, timer] of saveTimers.entries()) {
    clearTimeout(timer);
    saveTimers.delete(id);
    const note = getNoteById(id);
    if (note) saveNoteToDb(note);
  }

  if (state.currentUser && state.cloudReady && cloudSyncHandler) {
    for (const [id, timer] of cloudTimers.entries()) {
      clearTimeout(timer);
      cloudTimers.delete(id);
      const note = getNoteById(id);
      if (note && note.dirty) cloudSyncHandler(note, true);
    }
  }
}

export function initAutoFlush() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushSaves();
  });
  window.addEventListener('pagehide', flushSaves);
}

/* ===== Carga inicial y migración desde localStorage ===== */

export async function loadAllFoldersFromDb() {
  const deletedIds = folderTombstones.getDeleted();
  const rawFolders = (await dbTx(FOLDER_STORE, 'readonly', (store) => store.getAll())) || [];
  const folders = [];

  for (const folder of rawFolders) {
    if (deletedIds.has(folder.id)) {
      await deleteFolderFromDb(folder.id);
      continue;
    }
    folders.push(folder);
  }

  state.folders = folders;
  sortFolders();
}

export async function loadAllNotesFromDb() {
  const deletedIds = noteTombstones.getDeleted();
  const rawNotes = (await dbTx(DB_STORE, 'readonly', (store) => store.getAll())) || [];
  const notes = [];

  for (const note of rawNotes) {
    if (deletedIds.has(note.id)) {
      await deleteNoteFromDb(note.id);
      continue;
    }
    if (!Array.isArray(note.pages) || !note.pages.length) {
      note.pages = [blankPage()];
    }
    if (typeof note.folderId === 'undefined') {
      note.folderId = null;
    }
    notes.push(note);
  }

  try {
    const legacyRaw = localStorage.getItem(LEGACY_KEY);
    if (legacyRaw) {
      const legacyNotes = JSON.parse(legacyRaw);
      if (Array.isArray(legacyNotes)) {
        for (const legacyNote of legacyNotes) {
          if (!deletedIds.has(legacyNote.id) && !notes.some((n) => n.id === legacyNote.id)) {
            legacyNote.folderId = legacyNote.folderId || null;
            notes.push(legacyNote);
            await saveNoteToDb(legacyNote);
          }
        }
      }
      localStorage.removeItem(LEGACY_KEY);
    }
  } catch (err) {
    console.warn('Error migrando localStorage:', err);
  }

  state.notes = notes;
  sortNotes();
}
