import { el, toast } from './dom.js';
import {
  deleteFolderFromCloud,
  deleteNoteFromCloud,
  syncFolderToCloud,
  syncNoteToCloud,
} from './firebase.js';
import { clearNoteHistory } from './history.js';
import { parsePdf } from './pdf.js';
import {
  getFolder,
  getNoteById,
  sortFolders,
  sortNotes,
  state,
  targetFolderForNewNote,
} from './state.js';
import {
  clearNoteTimers,
  deleteFolderFromDb,
  deleteNotesFromDbBulk,
  folderTombstones,
  noteTombstones,
  saveFolderToDb,
  saveNoteToDb,
  scheduleSave,
} from './storage.js';
import {
  blankPage,
  blobToDataUrl,
  createId,
  normFolder,
  normTitle,
} from './utils.js';

let notesHooks = {
  renderFolders: () => {},
  renderGrid: () => {},
  exitSelectMode: () => {},
  onNotesDeleted: async () => {},
};

export function configureNotes(hooks) {
  notesHooks = { ...notesHooks, ...hooks };
}

export function updateSyncPill(note) {
  if (!note) return;
  if (el.pill) {
    el.pill.classList.remove('synced', 'dirty');
    if (!state.currentUser) {
      el.pill.textContent = 'Solo local';
    } else if (note.dirty) {
      el.pill.textContent = 'Sin sincronizar';
      el.pill.classList.add('dirty');
    } else if (note.cloudSynced) {
      el.pill.textContent = 'Sincronizado';
      el.pill.classList.add('synced');
    } else {
      el.pill.textContent = 'Pendiente';
      el.pill.classList.add('dirty');
    }
  }

  const activeDot = el.tabsList?.querySelector(`.doc-tab[data-tab-id="${note.id}"] .tab-dot`);
  if (activeDot) {
    activeDot.classList.toggle('dirty', Boolean(note.dirty));
    activeDot.classList.toggle('synced', Boolean(!note.dirty && note.cloudSynced));
  }
}

export function markDirty(note) {
  if (!note) return;
  note.dirty = true;
  note.rev = (note.rev || 0) + 1;
  note.updatedAt = new Date().toISOString();
  if (state.currentNoteId === note.id) updateSyncPill(note);
  scheduleSave(note);
}

export async function createNewNote(
  title = 'Nota A4',
  pages = [blankPage()],
  pdfDataUrl = null,
  paperTemplate = 'plain',
  folderId = null,
) {
  const note = {
    id: createId('note'),
    title,
    updatedAt: new Date().toISOString(),
    pdfDataUrl,
    hasPdf: Boolean(pdfDataUrl),
    pdfChunkCount: 0,
    pdfSynced: false,
    cloudSynced: false,
    paperTemplate,
    folderId: folderId || null,
    pinned: false,
    dirty: true,
    rev: 1,
    remoteStamp: 0,
    pages,
  };

  state.notes.unshift(note);
  sortNotes();
  await saveNoteToDb(note);
  notesHooks.renderFolders();
  notesHooks.renderGrid();

  if (state.currentUser && state.cloudReady) {
    syncNoteToCloud(note, true);
  }
  return note;
}

export async function togglePinNote(noteId) {
  const note = getNoteById(noteId);
  if (!note) return;

  note.pinned = !note.pinned;
  markDirty(note);
  sortNotes();
  await saveNoteToDb(note);
  notesHooks.renderGrid();
  toast(note.pinned ? 'Nota fijada arriba' : 'Nota desfijada', 1800);
}

export async function duplicateNote(noteId) {
  const source = getNoteById(noteId);
  if (!source) return null;

  const baseTitle = (source.title || 'Nota A4').trim();
  const clonedPages = structuredClone(source.pages || [blankPage()]);
  const copy = await createNewNote(
    `${baseTitle} (copia)`,
    clonedPages,
    source.pdfDataUrl || null,
    source.paperTemplate || 'plain',
    source.folderId || null,
  );
  toast(`Duplicada: "${copy.title}"`, 2200);
  return copy;
}

export async function createFolder(rawName) {
  const name = (rawName || '').trim();
  if (!name) return null;

  const duplicate = state.folders.find((f) => normFolder(f.name) === normFolder(name));
  if (duplicate) {
    toast(`Ya existe la carpeta "${duplicate.name}"`);
    return duplicate;
  }

  const folder = {
    id: createId('fld'),
    name,
    updatedAt: new Date().toISOString(),
    dirty: true,
    cloudSynced: false,
    remoteStamp: 0,
  };

  state.folders.push(folder);
  sortFolders();
  await saveFolderToDb(folder);
  notesHooks.renderFolders();

  if (state.currentUser && state.cloudReady) {
    syncFolderToCloud(folder);
  }
  toast(`Carpeta "${name}" creada`);
  return folder;
}

export async function renameFolder(folderId, rawName) {
  const folder = getFolder(folderId);
  const name = (rawName || '').trim();
  if (!folder || !name) return;

  if (state.folders.some((other) => other.id !== folder.id && normFolder(other.name) === normFolder(name))) {
    toast(`Ya existe otra carpeta llamada "${name}"`);
    return;
  }

  folder.name = name;
  folder.updatedAt = new Date().toISOString();
  folder.dirty = true;
  sortFolders();
  await saveFolderToDb(folder);
  notesHooks.renderFolders();
  notesHooks.renderGrid();

  if (state.currentUser && state.cloudReady) {
    syncFolderToCloud(folder);
  }
  toast('Carpeta renombrada');
}

export async function deleteFolder(folderId) {
  const folder = getFolder(folderId);
  if (!folder) return;

  const inside = state.notes.filter((n) => n.folderId === folderId);
  const extra = inside.length
    ? `\n\nLas ${inside.length} nota(s) adentro NO se borran: vuelven a "Sin carpeta".`
    : '';
  if (!confirm(`¿Borrar la carpeta "${folder.name}"?${extra}`)) return;

  for (const note of inside) {
    note.folderId = null;
    markDirty(note);
    await saveNoteToDb(note);
  }

  folderTombstones.rememberDeleted(folderId);
  state.folders = state.folders.filter((f) => f.id !== folderId);
  await deleteFolderFromDb(folderId);

  if (state.activeFolder === folderId) {
    state.activeFolder = 'all';
    state.selectedIds.clear();
    state.selectMode = false;
  }

  notesHooks.renderFolders();
  notesHooks.renderGrid();

  if (state.currentUser) {
    try {
      await deleteFolderFromCloud(folderId);
    } catch (err) {
      console.warn(err);
      folderTombstones.addPending(folderId);
      toast('Carpeta borrada local; pendiente en nube', 4500);
    }
  }
  toast(`Carpeta "${folder.name}" borrada`);
}

export async function moveNotesToFolder(noteIds, folderId) {
  const targetId = folderId || null;
  let moved = 0;

  for (const id of new Set(noteIds)) {
    const note = getNoteById(id);
    if (!note || (note.folderId || null) === targetId) continue;
    note.folderId = targetId;
    markDirty(note);
    await saveNoteToDb(note);
    moved++;
  }

  if (state.selectMode) notesHooks.exitSelectMode();
  notesHooks.renderFolders();
  notesHooks.renderGrid();

  if (moved) {
    const dest = targetId ? getFolder(targetId)?.name || 'carpeta' : 'Sin carpeta';
    toast(`${moved} nota(s) movida(s) a "${dest}"`);
  }
}

export async function deleteNotesBulk(noteIds) {
  const uniqueIds = [...new Set(noteIds)].filter((id) => state.notes.some((n) => n.id === id));
  if (!uniqueIds.length) return;

  const targetNotes = uniqueIds.map((id) => getNoteById(id));
  const locationText = state.currentUser ? 'de este dispositivo y de la nube' : 'de este dispositivo';
  const promptMsg =
    uniqueIds.length === 1
      ? `¿Borrar "${targetNotes[0].title}" ${locationText}?`
      : `¿Borrar ${uniqueIds.length} notas seleccionadas ${locationText}?`;

  if (!confirm(promptMsg)) return;

  const idSet = new Set(uniqueIds);
  for (const id of uniqueIds) {
    noteTombstones.rememberDeleted(id);
    clearNoteTimers(id);
    clearNoteHistory(id);
    state.selectedIds.delete(id);
  }

  state.notes = state.notes.filter((n) => !idSet.has(n.id));
  if (state.selectMode && state.selectedIds.size === 0) {
    notesHooks.exitSelectMode();
  }

  await deleteNotesFromDbBulk(uniqueIds);
  await notesHooks.onNotesDeleted(uniqueIds);
  notesHooks.renderFolders();
  notesHooks.renderGrid();

  if (state.currentUser) {
    let failed = 0;
    if (uniqueIds.length > 2) {
      toast(`Borrando ${uniqueIds.length} notas en la nube…`, 8000);
    }
    for (const id of uniqueIds) {
      try {
        await deleteNoteFromCloud(id);
      } catch (err) {
        console.warn(err);
        noteTombstones.addPending(id);
        failed++;
      }
    }
    if (failed) {
      toast(`${uniqueIds.length - failed} borrada(s); ${failed} pendiente(s) de conexión.`, 5000);
      return;
    }
  }

  toast(uniqueIds.length === 1 ? 'Nota borrada' : `${uniqueIds.length} notas borradas`);
}

export async function handlePdfUpload(file, openNoteFn) {
  if (!file) return;
  try {
    const title = file.name.replace(/\.pdf$/i, '') || 'Documento PDF';
    const existing = state.notes.find(
      (n) => normTitle(n.title) === normTitle(title) && (n.pdfDataUrl || n.hasPdf),
    );
    if (existing && confirm(`Ya tenés una nota llamada "${existing.title}". ¿Querés abrirla en vez de crear un duplicado?`)) {
      await openNoteFn(existing.id);
      return;
    }

    toast('Cargando PDF...');
    const parsed = await parsePdf(await blobToDataUrl(file));
    const note = await createNewNote(
      title,
      parsed.pages,
      parsed.pdfDataUrl,
      parsed.paperTemplate,
      targetFolderForNewNote(),
    );
    await openNoteFn(note.id);
    toast(`PDF cargado (${parsed.pages.length} pág.)`);
  } catch (err) {
    console.error(err);
    toast('Error al leer el PDF. Verificá que no tenga contraseña.');
  }
}
