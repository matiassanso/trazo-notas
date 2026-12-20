import { $, el, toast } from './dom.js';
import { invalidateStrokeBounds, redrawStrokes } from './drawing.js';
import {
  addPage,
  applyRemoteNoteUpdateInEditor,
  clearCurrentPageStrokes,
  closeEditor,
  configureEditor,
  deleteCurrentPage,
  duplicateCurrentPage,
  goToPage,
  initEditorGestures,
  openNote,
  renderAllPages,
  rotateCurrentPage,
  setZoom,
  toggleFocusMode,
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
import { onHistoryChange, redo, undo } from './history.js';
import { applyColorToActiveLasso, clearLassoSelection } from './lasso.js';
import {
  configureNotes,
  createNewNote,
  deleteFolder,
  deleteNotesBulk,
  handlePdfUpload,
  markDirty,
  updateSyncPill,
} from './notes.js';
import { configurePagesDrawer, initPagesDrawer } from './pages-drawer.js';
import { downloadPdf } from './pdf.js';
import { getPresetForTool, loadPrefs, savePrefs, updateToolPreset } from './prefs.js';
import { hideRuler, isRulerVisible, onRulerToggle, toggleRuler } from './ruler.js';
import {
  getFilteredNotes,
  getFolder,
  getNote,
  isCustomFolderActive,
  sortNotes,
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
  initHomeDropzone,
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

configurePagesDrawer({
  goToPage,
  addPage,
  duplicatePage: duplicateCurrentPage,
  rotatePage: rotateCurrentPage,
  clearPage: clearCurrentPageStrokes,
  deletePage: deleteCurrentPage,
});

const historyCallbacks = {
  onRedraw: redrawStrokes,
  onDirty: markDirty,
  onInvalidateStroke: invalidateStrokeBounds,
};

onHistoryChange(({ canUndo, canRedo }) => {
  el.undoBtn.disabled = !canUndo;
  el.redoBtn.disabled = !canRedo;
});

onRulerToggle((visible) => {
  el.rulerBtn.classList.toggle('active', visible);
  el.rulerBtn.setAttribute('aria-pressed', String(visible));
});

/* ===== Menú (⋮) del editor con posicionamiento seguro ===== */

function closeEditorMenu() {
  const menu = el.editorMoreMenu;
  if (!menu) return;
  if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
    menu.hidePopover();
  } else {
    menu.classList.remove('open-fallback');
    el.editorMoreBtn.setAttribute('aria-expanded', 'false');
  }
}

function positionEditorMenu() {
  const menu = el.editorMoreMenu;
  const trigger = el.editorMoreBtn;
  if (!menu || !trigger) return;
  const t = trigger.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(t.right - m.width, window.innerWidth - m.width - 8));
  const below = t.bottom + m.height + 8 <= window.innerHeight;
  const top = below ? t.bottom + 6 : Math.max(8, t.top - m.height - 6);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function initEditorOverflowMenu() {
  const menu = el.editorMoreMenu;
  const trigger = el.editorMoreBtn;
  if (!menu || !trigger) return;

  if (typeof menu.showPopover === 'function') {
    menu.addEventListener('toggle', (event) => {
      const isOpen = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(isOpen));
      if (isOpen && !CSS.supports('position-area', 'block-end')) {
        positionEditorMenu();
      }
    });
  } else {
    trigger.removeAttribute('popovertarget');
    trigger.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = !menu.classList.contains('open-fallback');
      menu.classList.toggle('open-fallback', willOpen);
      trigger.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) positionEditorMenu();
    });
    document.addEventListener('click', (event) => {
      if (menu.classList.contains('open-fallback') && !menu.contains(event.target) && event.target !== trigger) {
        closeEditorMenu();
      }
    });
  }
}

/* ===== Sincronización visual de herramientas y presets ===== */

function syncColorUi(color) {
  state.color = color;
  const swatches = document.querySelectorAll('.swatch[data-color]');
  let matchedPreset = false;
  swatches.forEach((swatch) => {
    const isMatch = swatch.dataset.color.toLowerCase() === color.toLowerCase();
    swatch.classList.toggle('active', isMatch);
    if (isMatch) matchedPreset = true;
  });

  if (el.customColor) {
    el.customColor.value = color;
    el.customColor.parentElement.classList.toggle('active', !matchedPreset);
    el.customColor.parentElement.style.background = matchedPreset ? '' : color;
  }
}

function syncWidthUi(widthScale) {
  state.widthScale = widthScale;
  const match = Array.from(el.width.options).find((opt) => Math.abs(parseFloat(opt.value) - widthScale) < 0.01);
  if (match) el.width.value = match.value;
}

function selectTool(toolName, { persist = true } = {}) {
  clearLassoSelection();
  state.tool = toolName;

  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    const isActive = btn.dataset.tool === toolName;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  el.scroll.classList.toggle('pan-tool', toolName === 'pan');
  el.scroll.classList.toggle('lasso-tool', toolName === 'lasso');

  if (
    toolName === 'pen-pressure' ||
    toolName === 'pen-uniform' ||
    toolName === 'pen-straight' ||
    toolName === 'highlighter-free' ||
    toolName === 'highlighter-straight'
  ) {
    const preset = getPresetForTool(toolName);
    syncColorUi(preset.color);
    syncWidthUi(preset.widthScale);
  }

  if (persist) savePrefs({ tool: toolName });
}

function applyInitialPreferences() {
  const prefs = loadPrefs();
  state.stabilizer = prefs.stabilizer;
  state.palmOnly = prefs.palmOnly;
  state.autoShape = prefs.autoShape;
  state.sortBy = prefs.sortBy || 'recent';

  el.sortNotes.value = state.sortBy;

  el.stabBtn.textContent = state.stabilizer ? 'Letra fluida: ON' : 'Letra fluida: OFF';
  el.stabBtn.classList.toggle('active', state.stabilizer);
  el.stabBtn.setAttribute('aria-pressed', String(state.stabilizer));

  el.shapeBtn.textContent = state.autoShape ? 'Formas: ON' : 'Formas: OFF';
  el.shapeBtn.classList.toggle('active', state.autoShape);
  el.shapeBtn.setAttribute('aria-pressed', String(state.autoShape));

  el.palmBtn.textContent = state.palmOnly ? 'Solo lápiz: ON' : 'Solo lápiz: OFF';
  el.palmBtn.classList.toggle('active', state.palmOnly);
  el.palmBtn.setAttribute('aria-pressed', String(state.palmOnly));
  el.scroll.classList.toggle('palm-only', state.palmOnly);

  syncColorUi(prefs.penColor);
  syncWidthUi(prefs.penWidth);
  selectTool('pan', { persist: false });
}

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

  el.sortNotes.addEventListener('change', () => {
    state.sortBy = el.sortNotes.value || 'recent';
    savePrefs({ sortBy: state.sortBy });
    sortNotes();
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
  $('btn-back').addEventListener('click', () => {
    closeEditorMenu();
    closeEditor();
  });

  el.focusBtn.addEventListener('click', () => {
    closeEditorMenu();
    toggleFocusMode();
  });
  el.focusExitBtn.addEventListener('click', () => toggleFocusMode(false));

  el.rulerBtn.addEventListener('click', () => {
    toggleRuler();
    if (isRulerVisible()) {
      if (state.tool === 'pan') selectTool('pen-uniform', { persist: false });
      toast('Regla activa: trazá junto al borde o arrastrá los extremos para girar', 2600);
    }
  });

  el.title.addEventListener('input', () => {
    const note = getNote();
    if (!note) return;
    note.title = el.title.value;
    markDirty(note);
  });

  el.width.addEventListener('change', () => {
    const nextWidth = parseFloat(el.width.value) || 0.55;
    state.widthScale = nextWidth;
    updateToolPreset(state.tool, { widthScale: nextWidth });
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

  $('btn-add-page').addEventListener('click', async () => {
    closeEditorMenu();
    await addPage();
  });
  $('btn-del-page').addEventListener('click', async () => {
    closeEditorMenu();
    await deleteCurrentPage();
  });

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

  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  });

  document.querySelectorAll('.swatch[data-color]').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      const color = swatch.dataset.color;
      syncColorUi(color);
      if (!applyColorToActiveLasso(color)) {
        updateToolPreset(state.tool, { color });
      }
    });
  });

  el.customColor.addEventListener('input', () => {
    const color = el.customColor.value;
    syncColorUi(color);
    if (!applyColorToActiveLasso(color)) {
      updateToolPreset(state.tool, { color });
    }
  });

  el.undoBtn.addEventListener('click', () => {
    clearLassoSelection();
    undo(historyCallbacks);
  });
  el.redoBtn.addEventListener('click', () => {
    clearLassoSelection();
    redo(historyCallbacks);
  });

  el.stabBtn.addEventListener('click', () => {
    state.stabilizer = !state.stabilizer;
    el.stabBtn.textContent = state.stabilizer ? 'Letra fluida: ON' : 'Letra fluida: OFF';
    el.stabBtn.classList.toggle('active', state.stabilizer);
    el.stabBtn.setAttribute('aria-pressed', String(state.stabilizer));
    savePrefs({ stabilizer: state.stabilizer });
    toast(state.stabilizer ? 'Embellecedor de letra activado' : 'Trazo sin suavizado');
  });

  el.shapeBtn.addEventListener('click', () => {
    state.autoShape = !state.autoShape;
    el.shapeBtn.textContent = state.autoShape ? 'Formas: ON' : 'Formas: OFF';
    el.shapeBtn.classList.toggle('active', state.autoShape);
    el.shapeBtn.setAttribute('aria-pressed', String(state.autoShape));
    savePrefs({ autoShape: state.autoShape });
    toast(
      state.autoShape
        ? 'Auto-formas activadas: sostené el trazo al final para perfeccionarlo'
        : 'Auto-formas desactivadas',
    );
  });

  el.palmBtn.addEventListener('click', () => {
    state.palmOnly = !state.palmOnly;
    el.palmBtn.textContent = state.palmOnly ? 'Solo lápiz: ON' : 'Solo lápiz: OFF';
    el.palmBtn.classList.toggle('active', state.palmOnly);
    el.palmBtn.setAttribute('aria-pressed', String(state.palmOnly));
    el.scroll.classList.toggle('palm-only', state.palmOnly);
    savePrefs({ palmOnly: state.palmOnly });
    toast(state.palmOnly ? 'Solo lápiz: 2 dedos desplazan la hoja' : 'Dedo o lápiz escriben · 2 dedos desplazan');
  });

  $('btn-export').addEventListener('click', () => {
    closeEditorMenu();
    downloadPdf();
  });
  $('btn-sync-now').addEventListener('click', async () => {
    closeEditorMenu();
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
    const activeTag = document.activeElement?.tagName || '';
    const isTyping = /INPUT|SELECT|TEXTAREA/.test(activeTag);
    const anyDialogOpen = Boolean(document.querySelector('dialog[open]'));
    let anyPopoverOpen = false;
    try {
      anyPopoverOpen = Boolean(document.querySelector('[popover]:popover-open, .editor-menu.open-fallback'));
    } catch {
      anyPopoverOpen = Boolean(document.querySelector('.editor-menu.open-fallback'));
    }

    if (event.key === 'Escape' && !anyDialogOpen && !anyPopoverOpen) {
      if (!el.home.classList.contains('hidden') && state.selectMode) {
        toggleSelectMode(false);
        return;
      }
      if (!el.editor.classList.contains('hidden')) {
        clearLassoSelection();
        if (isRulerVisible()) hideRuler();
        if (state.focusMode) toggleFocusMode(false);
        return;
      }
    }

    if (isTyping || anyDialogOpen) return;

    // Atajos en inicio
    if (!el.home.classList.contains('hidden')) {
      if (event.key === '/') {
        event.preventDefault();
        $('search').focus();
      } else if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        $('btn-new').click();
      }
      return;
    }

    // Atajos en editor
    if (el.editor.classList.contains('hidden')) return;

    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && key === 'z') {
      event.preventDefault();
      clearLassoSelection();
      if (event.shiftKey) redo(historyCallbacks);
      else undo(historyCallbacks);
    } else if (mod && key === 'y') {
      event.preventDefault();
      clearLassoSelection();
      redo(historyCallbacks);
    } else if (mod && key === 's') {
      event.preventDefault();
      const note = getNote();
      if (note && state.currentUser) syncNoteToCloud(note, false);
    } else if (!mod && key === 'f') {
      event.preventDefault();
      toggleFocusMode();
    } else if (!mod && key === 'r') {
      event.preventDefault();
      el.rulerBtn.click();
    } else if (!mod && /^[1-8]$/.test(event.key)) {
      const btn = document.querySelectorAll('.tool-btn[data-tool]')[Number(event.key) - 1];
      if (btn) btn.click();
    }
  });
}

/* ===== Arranque de la aplicación ===== */

async function init() {
  applyInitialPreferences();
  initAutoFlush();
  initEditorGestures();
  initEditorOverflowMenu();
  initModals();
  initPagesDrawer();
  initHomeDropzone((pdfFile) => handlePdfUpload(pdfFile, openNote));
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
