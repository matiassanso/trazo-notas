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
  addImageFromFile,
  addSticker,
  addStickyNote,
  clearElementSelection,
  configureElements,
  renderPageElements,
  STICKERS,
  STICKY_THEMES,
  syncElementsInteractivity,
} from './elements.js';
import {
  downloadPdfChunks,
  initFirebaseSync,
  loginWithGoogle,
  logoutUser,
  syncAllPending,
  syncNoteToCloud,
  waitAuthReady,
} from './firebase.js';
import {
  cancelScribbleQueue,
  configureHandwriting,
  flushScribbleQueue,
  isScribblePenTool,
} from './handwriting.js';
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
  configureTabs,
  getTab,
  removeTabsForDeletedNotes,
  renderTabs,
  restoreSavedTabs,
  updateHomeTabsButton,
} from './tabs.js';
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
  onNotesDeleted: (deletedIds) => removeTabsForDeletedNotes(deletedIds),
});

configureUI({ openNote });

configureTabs({
  onSelectTab: (noteId) => openNote(noteId),
  onCloseAllTabs: () => closeEditor(),
  onTitleChange: (note, value) => {
    note.title = value;
    markDirty(note);
  },
});

configureEditor({
  waitAuthReady,
  downloadPdfChunks,
  markDirty,
  updateSyncPill,
  refreshFolderSelects: renderFolderSelects,
  onClosed: () => {
    renderFolders();
    renderGrid();
    updateHomeTabsButton();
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

configureElements({
  onNoteDirty: markDirty,
});

function updateScribblePill({ active = state.scribbleToText, pending = 0, converting = false } = {}) {
  if (!el.scribblePill) return;
  el.scribblePill.classList.toggle('hidden', !active);
  if (!active) return;

  if (converting) {
    el.scribblePillText.textContent = '✎→T Convirtiendo a texto…';
    el.scribbleNowBtn.classList.add('hidden');
  } else if (pending > 0) {
    el.scribblePillText.textContent = '✎→T Escribiendo… se pasará a texto al pausar';
    el.scribbleNowBtn.classList.remove('hidden');
  } else {
    el.scribblePillText.textContent = '✎→T Lápiz a texto activo · escribí con el lápiz';
    el.scribbleNowBtn.classList.add('hidden');
  }
}

configureHandwriting({
  redrawStrokes,
  renderElements: renderPageElements,
  onNoteDirty: markDirty,
  onStatusChange: updateScribblePill,
});

const historyCallbacks = {
  onRedraw: redrawStrokes,
  onElementsChanged: renderPageElements,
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

/* ===== Menú de Stickers y Post-its ===== */

function closeStickerMenu() {
  const menu = el.stickerMenu;
  if (!menu) return;
  if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
    menu.hidePopover();
  }
  menu.classList.add('hidden');
  el.stickersBtn.setAttribute('aria-expanded', 'false');
}

function openStickerMenu() {
  const menu = el.stickerMenu;
  const trigger = el.stickersBtn;
  if (!menu || !trigger) return;

  const isOpen =
    (typeof menu.matches === 'function' && menu.matches(':popover-open')) ||
    !menu.classList.contains('hidden');
  if (isOpen) {
    closeStickerMenu();
    return;
  }

  const stickyLabel = document.createElement('span');
  stickyLabel.className = 'editor-menu-label';
  stickyLabel.textContent = 'Post-its rápidos';

  const stickyRow = document.createElement('div');
  stickyRow.className = 'sticky-palette';
  for (const theme of STICKY_THEMES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sticky-swatch';
    btn.style.background = theme.bg;
    btn.style.borderColor = theme.border;
    btn.title = `Post-it ${theme.name}`;
    btn.setAttribute('aria-label', `Agregar post-it ${theme.name}`);
    btn.addEventListener('click', () => {
      closeStickerMenu();
      selectTool('pan', { persist: false });
      addStickyNote(theme.id);
    });
    stickyRow.appendChild(btn);
  }

  const emojiLabel = document.createElement('span');
  emojiLabel.className = 'editor-menu-label';
  emojiLabel.textContent = 'Stickers';

  const emojiGrid = document.createElement('div');
  emojiGrid.className = 'sticker-grid';
  for (const st of STICKERS.filter((s) => s.kind === 'emoji')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sticker-pick';
    btn.textContent = st.value;
    btn.title = st.label;
    btn.setAttribute('aria-label', st.label);
    btn.addEventListener('click', () => {
      closeStickerMenu();
      selectTool('pan', { persist: false });
      addSticker(st.id);
    });
    emojiGrid.appendChild(btn);
  }

  const badgeLabel = document.createElement('span');
  badgeLabel.className = 'editor-menu-label';
  badgeLabel.textContent = 'Etiquetas de estudio';

  const badgeGrid = document.createElement('div');
  badgeGrid.className = 'badge-grid';
  for (const st of STICKERS.filter((s) => s.kind === 'badge')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'badge-pick';
    btn.textContent = st.value;
    btn.style.background = st.bg;
    btn.style.color = st.fg;
    btn.style.borderColor = st.border;
    btn.addEventListener('click', () => {
      closeStickerMenu();
      selectTool('pan', { persist: false });
      addSticker(st.id);
    });
    badgeGrid.appendChild(btn);
  }

  menu.replaceChildren(stickyLabel, stickyRow, emojiLabel, emojiGrid, badgeLabel, badgeGrid);
  menu.classList.remove('hidden');
  if (typeof menu.showPopover === 'function' && !menu.matches(':popover-open')) {
    menu.showPopover();
  }
  trigger.setAttribute('aria-expanded', 'true');

  const t = trigger.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(t.left + t.width / 2 - m.width / 2, window.innerWidth - m.width - 8));
  const top = Math.min(window.innerHeight - m.height - 8, t.bottom + 8);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.max(8, Math.round(top))}px`;
}

/* ===== Menú (+) para abrir notas en nueva pestaña ===== */

function closeNewTabMenu() {
  const menu = el.newTabMenu;
  if (!menu) return;
  if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
    menu.hidePopover();
  }
  menu.classList.add('hidden');
  el.newTabBtn.setAttribute('aria-expanded', 'false');
}

function openNewTabMenu() {
  const menu = el.newTabMenu;
  const trigger = el.newTabBtn;
  if (!menu || !trigger) return;

  const isOpen =
    (typeof menu.matches === 'function' && menu.matches(':popover-open')) ||
    !menu.classList.contains('hidden');
  if (isOpen) {
    closeNewTabMenu();
    return;
  }

  const items = [];
  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.className = 'menu-item menu-item-active';
  createBtn.setAttribute('role', 'menuitem');
  createBtn.textContent = '+ Nueva hoja A4';
  createBtn.addEventListener('click', async () => {
    closeNewTabMenu();
    const note = await createNewNote('Nota A4', [blankPage()], null, 'plain', targetFolderForNewNote());
    await openNote(note.id);
  });
  items.push(createBtn);

  if (state.notes.length > 0) {
    const sep = document.createElement('div');
    sep.className = 'menu-item-sep';
    items.push(sep);

    const ordered = [...state.notes].slice(0, 14);
    for (const note of ordered) {
      const alreadyOpen = Boolean(getTab(note.id));
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'menu-item';
      item.setAttribute('role', 'menuitem');
      item.textContent = note.title || 'Nota sin título';

      const sub = document.createElement('span');
      sub.className = 'menu-item-sub';
      sub.textContent = alreadyOpen
        ? 'Ya abierta en pestaña'
        : `${(note.pages || []).length} pág. · ${note.pdfDataUrl || note.hasPdf ? 'PDF' : 'Hoja A4'}`;
      item.appendChild(sub);

      item.addEventListener('click', async () => {
        closeNewTabMenu();
        await openNote(note.id);
      });
      items.push(item);
    }
  }

  menu.replaceChildren(...items);
  menu.classList.remove('hidden');
  if (typeof menu.showPopover === 'function' && !menu.matches(':popover-open')) {
    menu.showPopover();
  }
  trigger.setAttribute('aria-expanded', 'true');

  const t = trigger.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(t.right - m.width, window.innerWidth - m.width - 8));
  const top = Math.min(window.innerHeight - m.height - 8, t.bottom + 6);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.max(8, Math.round(top))}px`;
}

/* ===== Menú (•••) del editor con posicionamiento seguro ===== */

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
      if (isOpen) positionEditorMenu();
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

  if (el.newTabMenu) {
    if (typeof el.newTabMenu.showPopover === 'function') {
      el.newTabMenu.addEventListener('toggle', (event) => {
        const isOpen = event.newState === 'open';
        el.newTabBtn.setAttribute('aria-expanded', String(isOpen));
        if (!isOpen) el.newTabMenu.classList.add('hidden');
      });
    } else {
      document.addEventListener('click', (event) => {
        if (
          !el.newTabMenu.classList.contains('hidden') &&
          !el.newTabMenu.contains(event.target) &&
          event.target !== el.newTabBtn
        ) {
          closeNewTabMenu();
        }
      });
    }
  }

  if (el.stickerMenu) {
    if (typeof el.stickerMenu.showPopover === 'function') {
      el.stickerMenu.addEventListener('toggle', (event) => {
        const isOpen = event.newState === 'open';
        el.stickersBtn.setAttribute('aria-expanded', String(isOpen));
        if (!isOpen) el.stickerMenu.classList.add('hidden');
      });
    } else {
      document.addEventListener('click', (event) => {
        if (
          !el.stickerMenu.classList.contains('hidden') &&
          !el.stickerMenu.contains(event.target) &&
          event.target !== el.stickersBtn
        ) {
          closeStickerMenu();
        }
      });
    }
  }
}

/* ===== Sincronización visual de herramientas, grosores y colores ===== */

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

  // Sincronizar los 3 botones visuales de grosor en la cápsula flotante
  const dots = Array.from(document.querySelectorAll('.width-dot[data-width]'));
  let closest = null;
  let bestDiff = Infinity;
  for (const dot of dots) {
    const diff = Math.abs(parseFloat(dot.dataset.width) - widthScale);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = dot;
    }
  }
  dots.forEach((dot) => {
    const isActive = dot === closest;
    dot.classList.toggle('active', isActive);
    dot.setAttribute('aria-pressed', String(isActive));
  });
}

function syncPenColorDots() {
  document.querySelectorAll('.pen-color-dot[data-pen-dot]').forEach((dot) => {
    const preset = getPresetForTool(dot.dataset.penDot);
    dot.style.background = preset.color;
  });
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
  syncElementsInteractivity();

  if (
    toolName === 'pen-pressure' ||
    toolName === 'pen-uniform' ||
    toolName === 'pen-uniform-2' ||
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

function setScribbleToText(enabled, { notify = true } = {}) {
  state.scribbleToText = Boolean(enabled);
  el.scribbleBtn.textContent = state.scribbleToText ? 'Lápiz a texto: ON' : 'Lápiz a texto: OFF';
  el.scribbleBtn.classList.toggle('active', state.scribbleToText);
  el.scribbleBtn.setAttribute('aria-pressed', String(state.scribbleToText));
  savePrefs({ scribbleToText: state.scribbleToText });

  if (!state.scribbleToText) {
    cancelScribbleQueue();
  } else {
    updateScribblePill({ active: true, pending: 0, converting: false });
    if (!isScribblePenTool(state.tool)) {
      selectTool('pen-uniform', { persist: false });
    }
  }

  if (notify) {
    toast(
      state.scribbleToText
        ? 'Lápiz a texto activado: escribí con el lápiz y al pausar se convierte a texto'
        : 'Lápiz a texto desactivado',
      2800,
    );
  }
}

function applyInitialPreferences() {
  const prefs = loadPrefs();
  state.stabilizer = prefs.stabilizer;
  state.palmOnly = prefs.palmOnly;
  state.autoShape = prefs.autoShape;
  state.scribbleToText = Boolean(prefs.scribbleToText);
  state.sortBy = prefs.sortBy || 'recent';

  el.sortNotes.value = state.sortBy;

  el.stabBtn.textContent = state.stabilizer ? 'Letra fluida: ON' : 'Letra fluida: OFF';
  el.stabBtn.classList.toggle('active', state.stabilizer);
  el.stabBtn.setAttribute('aria-pressed', String(state.stabilizer));

  el.shapeBtn.textContent = state.autoShape ? 'Formas: ON' : 'Formas: OFF';
  el.shapeBtn.classList.toggle('active', state.autoShape);
  el.shapeBtn.setAttribute('aria-pressed', String(state.autoShape));

  el.scribbleBtn.textContent = state.scribbleToText ? 'Lápiz a texto: ON' : 'Lápiz a texto: OFF';
  el.scribbleBtn.classList.toggle('active', state.scribbleToText);
  el.scribbleBtn.setAttribute('aria-pressed', String(state.scribbleToText));
  updateScribblePill({ active: state.scribbleToText, pending: 0, converting: false });

  el.palmBtn.textContent = state.palmOnly ? 'Solo lápiz: ON' : 'Solo lápiz: OFF';
  el.palmBtn.classList.toggle('active', state.palmOnly);
  el.palmBtn.setAttribute('aria-pressed', String(state.palmOnly));
  el.scroll.classList.toggle('palm-only', state.palmOnly);

  syncColorUi(prefs.penColor);
  syncWidthUi(prefs.penWidth);
  syncPenColorDots();
  selectTool('pan', { persist: false });
}

/* ===== Eventos de inicio y navegación ===== */

function bindHomeEvents() {
  el.resumeTabsBtn.addEventListener('click', () => {
    const target = state.openTabs[state.openTabs.length - 1];
    if (target) openNote(target.noteId);
  });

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
    closeNewTabMenu();
    closeEditor();
  });

  el.newTabBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    openNewTabMenu();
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

  el.width.addEventListener('change', () => {
    const nextWidth = parseFloat(el.width.value) || 0.55;
    syncWidthUi(nextWidth);
    updateToolPreset(state.tool, { widthScale: nextWidth });
  });

  document.querySelectorAll('.width-dot[data-width]').forEach((dot) => {
    dot.addEventListener('click', () => {
      const nextWidth = parseFloat(dot.dataset.width) || 0.55;
      syncWidthUi(nextWidth);
      updateToolPreset(state.tool, { widthScale: nextWidth });
    });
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

  $('btn-add-page-quick').addEventListener('click', addPage);
  $('btn-export-quick').addEventListener('click', downloadPdf);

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
        syncPenColorDots();
      }
    });
  });

  el.customColor.addEventListener('input', () => {
    const color = el.customColor.value;
    syncColorUi(color);
    if (!applyColorToActiveLasso(color)) {
      updateToolPreset(state.tool, { color });
      syncPenColorDots();
    }
  });

  el.undoBtn.addEventListener('click', () => {
    clearLassoSelection();
    cancelScribbleQueue();
    undo(historyCallbacks);
  });
  el.redoBtn.addEventListener('click', () => {
    clearLassoSelection();
    cancelScribbleQueue();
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

  el.scribbleBtn.addEventListener('click', () => {
    const next = !state.scribbleToText;
    setScribbleToText(next);
    if (next) closeEditorMenu();
  });

  el.scribbleNowBtn.addEventListener('click', () => {
    flushScribbleQueue();
  });

  el.scribbleOffBtn.addEventListener('click', () => {
    setScribbleToText(false);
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

  el.stickyBtn.addEventListener('click', () => {
    closeStickerMenu();
    selectTool('pan', { persist: false });
    addStickyNote('cream');
  });

  el.stickersBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    openStickerMenu();
  });

  el.imageBtn.addEventListener('click', () => {
    el.imageInput.value = '';
    el.imageInput.click();
  });

  el.imageInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    selectTool('pan', { persist: false });
    await addImageFromFile(file);
  });

  document.addEventListener('paste', async (event) => {
    if (el.editor.classList.contains('hidden')) return;
    const activeTag = document.activeElement?.tagName || '';
    if (/INPUT|TEXTAREA/.test(activeTag)) return;

    const items = Array.from(event.clipboardData?.items || []);
    const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
    if (!imgItem) return;

    const file = imgItem.getAsFile();
    if (!file) return;
    event.preventDefault();
    selectTool('pan', { persist: false });
    await addImageFromFile(file);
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

const TOOL_SHORTCUTS = {
  1: 'pen-pressure',
  2: 'pen-uniform',
  3: 'pen-straight',
  4: 'highlighter-free',
  5: 'highlighter-straight',
  6: 'eraser',
  7: 'lasso',
  8: 'pan',
  9: 'pen-uniform-2',
};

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
        clearElementSelection();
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
    } else if (!mod && key === 't') {
      event.preventDefault();
      selectTool('text');
    } else if (!mod && TOOL_SHORTCUTS[event.key]) {
      selectTool(TOOL_SHORTCUTS[event.key]);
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

  restoreSavedTabs();
  renderFolders();
  renderGrid();
  updateHomeTabsButton();

  initFirebaseSync({
    onAuthChanged: updateAuthUi,
    onFoldersChanged: renderFolders,
    onNotesChanged: () => {
      renderGrid();
      renderTabs();
    },
    onNoteSyncStateChanged: updateSyncPill,
    onMarkDirty: markDirty,
    onRemoteNoteUpdatedInEditor: applyRemoteNoteUpdateInEditor,
    onRemoteNoteDeletedInEditor: async () => {
      await removeTabsForDeletedNotes([state.currentNoteId]);
    },
  });
}

init();
