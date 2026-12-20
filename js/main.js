import { $, el, toast } from './dom.js';
import { redrawStrokes } from './drawing.js';
import {
  addPage,
  applyRemoteNoteUpdateInEditor,
  closeEditor,
  configureEditor,
  deleteCurrentPage,
  goToPage,
  initEditorGestures,
  openNote,
  renderAllPages,
  setZoom,
  updatePageIndicator,
} from './editor.js';
import {
  downloadPdfChunks,
  initFirebaseSync,
  loginWithGoogle,
  logoutUser,
  syncAllPending,
  syncNoteToCloud,
  waitAuthReady,
} from './firebase.js';
import { redo, undo } from './history.js';
import {
  configureNotes,
  createNewNote,
  deleteFolder,
  deleteNotesBulk,
  handlePdfUpload,
  markDirty,
  updateSyncPill,
} from './notes.js';
import { downloadPdf } from './pdf.js';
import {
  getFilteredNotes,
  getFolder,
  getNote,
  isCustomFolderActive,
  state,
  targetFolderForNewNote,
} from './state.js';
import {
  initAutoFlush,
  loadAllFoldersFromDb,
  loadAllNotesFromDb,
  registerCloudSyncHandler,
  saveNoteToDb,
} from './storage.js';
import {
  configureUI,
  initModals,
  openFolderModal,
  openMoveModal,
  renderFolders,
  renderFolderSelects,
  renderGrid,
  toggleSelectMode,
  updateAuthUi,
} from './ui.js';
import { blankPage } from './utils.js';

/* ===== PWA / Almacenamiento persistente ===== */

if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js')
    .then((reg) => reg.update().catch(() => {}))
    .catch(() => {});
}
if (navigator.storage?.persist) {
  navigator.storage.persist().catch(() => {});
}

/* ===== Conexión entre módulos ===== */

registerCloudSyncHandler(syncNoteToCloud);

configureNotes({
  renderFolders,
  renderGrid,
  exitSelectMode: () => toggleSelectMode(false),
});

configureUI({ openNote });

configureEditor({
  waitAuthReady,
  downloadPdfChunks,
  markDirty,
  updateSyncPill,
  refreshFolderSelects: renderFolderSelects,
  onClosed: () => {
    renderFolders();
    renderGrid();
  },
});

const historyCallbacks = {
  onRedraw: redrawStrokes,
  onDirty: markDirty,
};

/* ===== Eventos de inicio y navegación ===== */

function bindHomeEvents() {
  $('btn-new').addEventListener('click', async () => {
    const note = await createNewNote('Nota A4', [blankPage()], null, 'plain', targetFolderForNewNote());
    await openNote(note.id);
  });

  $('btn-upload').addEventListener('click', () => {
    el.pdfInput.value = '';
    el.pdfInput.click();
  });

  el.pdfInput.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) handlePdfUpload(file, openNote);
  });

  el.login.addEventListener('click', loginWithGoogle);
  el.logout.addEventListener('click', logoutUser);
  el.syncAll.addEventListener('click', syncAllPending);

  $('search').addEventListener('input', (event) => {
    state.filter = event.target.value;
    renderGrid();
  });

  $('btn-rename-folder').addEventListener('click', () => {
    if (isCustomFolderActive()) openFolderModal('rename', state.activeFolder);
  });

  $('btn-del-folder').addEventListener('click', () => {
    if (isCustomFolderActive()) deleteFolder(state.activeFolder);
  });

  el.selectModeBtn.addEventListener('click', () => toggleSelectMode());
  $('btn-sel-cancel').addEventListener('click', () => toggleSelectMode(false));

  el.selAllBtn.addEventListener('click', () => {
    const visible = getFilteredNotes();
    const allSelected = visible.length > 0 && visible.every((n) => state.selectedIds.has(n.id));
    if (allSelected) visible.forEach((n) => state.selectedIds.delete(n.id));
    else visible.forEach((n) => state.selectedIds.add(n.id));
    renderGrid();
  });

  el.bulkMoveBtn.addEventListener('click', () => openMoveModal([...state.selectedIds]));
  el.bulkDelBtn.addEventListener('click', () => deleteNotesBulk([...state.selectedIds]));
}

/* ===== Eventos del editor ===== */

function bindEditorEvents() {
  $('btn-back').addEventListener('click', closeEditor);

  el.title.addEventListener('input', () => {
    const note = getNote();
    if (!note) return;
    note.title = el.title.value;
    markDirty(note);
  });

  el.width.addEventListener('change', () => {
    state.widthScale = parseFloat(el.width.value) || 0.55;
  });

  el.paper.addEventListener('change', async () => {
    const note = getNote();
    if (!note) return;
    note.paperTemplate = el.paper.value;
    markDirty(note);
    await renderAllPages();
  });

  el.editorFolder.addEventListener('change', async () => {
    const note = getNote();
    if (!note) return;
    note.folderId = el.editorFolder.value || null;
    markDirty(note);
    await saveNoteToDb(note);
    toast(note.folderId ? `Guardada en "${getFolder(note.folderId)?.name || 'carpeta'}"` : 'Movida a Sin carpeta');
  });

  $('btn-add-page').addEventListener('click', addPage);
  $('btn-del-page').addEventListener('click', deleteCurrentPage);
  $('btn-prev').addEventListener('click', () => {
    if (state.page > 0) goToPage(state.page - 1);
  });
  $('btn-next').addEventListener('click', () => {
    if (state.page < state.views.length - 1) goToPage(state.page + 1);
  });

  el.pageInput.addEventListener('change', () => {
    const note = getNote();
    const target = parseInt(el.pageInput.value, 10);
    if (note && target >= 1 && target <= note.pages.length) goToPage(target - 1);
    else updatePageIndicator();
  });

  $('btn-zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.2));
  $('btn-zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.2));
  el.zoomReset.addEventListener('click', () => setZoom(1));

  const toolButtons = document.querySelectorAll('.tool-btn[data-tool]');
  toolButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      toolButtons.forEach((other) => {
        other.classList.remove('active');
        other.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      state.tool = btn.dataset.tool;
      el.scroll.classList.toggle('pan-tool', state.tool === 'pan');
    });
  });

  const swatches = document.querySelectorAll('.swatch');
  swatches.forEach((swatch) => {
    swatch.addEventListener('click', () => {
      swatches.forEach((other) => other.classList.remove('active'));
      swatch.classList.add('active');
      state.color = swatch.dataset.color;
    });
  });

  $('btn-undo').addEventListener('click', () => undo(historyCallbacks));
  $('btn-redo').addEventListener('click', () => redo(historyCallbacks));

  $('btn-stab').addEventListener('click', (event) => {
    state.stabilizer = !state.stabilizer;
    event.currentTarget.textContent = state.stabilizer ? 'Letra fluida: ON' : 'Letra fluida: OFF';
    event.currentTarget.classList.toggle('active', state.stabilizer);
    toast(state.stabilizer ? 'Embellecedor de letra activado' : 'Trazo sin suavizado');
  });

  $('btn-palm').addEventListener('click', (event) => {
    state.palmOnly = !state.palmOnly;
    event.currentTarget.textContent = state.palmOnly ? 'Solo lápiz: ON' : 'Solo lápiz: OFF';
    event.currentTarget.classList.toggle('active', state.palmOnly);
    el.scroll.classList.toggle('palm-only', state.palmOnly);
    toast(state.palmOnly ? 'Solo lápiz: 2 dedos desplazan la hoja' : 'Dedo o lápiz escriben · 2 dedos desplazan');
  });

  $('btn-export').addEventListener('click', downloadPdf);
  $('btn-sync-now').addEventListener('click', async () => {
    if (!state.currentUser) {
      await loginWithGoogle();
      return;
    }
    const note = getNote();
    if (note) await syncNoteToCloud(note, false);
  });
}

/* ===== Atajos de teclado ===== */

function bindKeyboardShortcuts() {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!el.home.classList.contains('hidden') && state.selectMode) {
        toggleSelectMode(false);
        return;
      }
    }

    const activeTag = document.activeElement?.tagName || '';
    if (el.editor.classList.contains('hidden') || /INPUT|SELECT|TEXTAREA/.test(activeTag)) return;

    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(historyCallbacks);
      else undo(historyCallbacks);
    } else if (mod && key === 'y') {
      event.preventDefault();
      redo(historyCallbacks);
    } else if (mod && key === 's') {
      event.preventDefault();
      const note = getNote();
      if (note && state.currentUser) syncNoteToCloud(note, false);
    } else if (!mod && /^[1-5]$/.test(event.key)) {
      const btn = document.querySelectorAll('.tool-btn[data-tool]')[Number(event.key) - 1];
      if (btn) btn.click();
    }
  });
}

/* ===== Arranque de la aplicación ===== */

async function init() {
  initAutoFlush();
  initEditorGestures();
  initModals();
  bindHomeEvents();
  bindEditorEvents();
  bindKeyboardShortcuts();

  try {
    await loadAllFoldersFromDb();
  } catch (err) {
    console.warn('Carpetas locales no disponibles:', err);
  }

  try {
    await loadAllNotesFromDb();
  } catch (err) {
    console.error('Notas locales no disponibles:', err);
    toast('No se pudo abrir la base local; intentando nube…', 5000);
  }

  renderFolders();
  renderGrid();

  initFirebaseSync({
    onAuthChanged: updateAuthUi,
    onFoldersChanged: renderFolders,
    onNotesChanged: renderGrid,
    onNoteSyncStateChanged: updateSyncPill,
    onMarkDirty: markDirty,
    onRemoteNoteUpdatedInEditor: applyRemoteNoteUpdateInEditor,
    onRemoteNoteDeletedInEditor: closeEditor,
  });
}

init();
