import { $, el } from './dom.js';
import {
  createFolder,
  deleteNotesBulk,
  duplicateNote,
  moveNotesToFolder,
  renameFolder,
  togglePinNote,
  updateSyncPill,
} from './notes.js';
import {
  getFilteredNotes,
  getFolder,
  getFolderMap,
  getNote,
  getNoteById,
  isCustomFolderActive,
  state,
} from './state.js';
import { formatDate } from './utils.js';

let uiHooks = {
  openNote: () => {},
};

let folderModalCtx = { mode: 'create', id: null };
let moveModalIds = [];

export function configureUI(hooks) {
  uiHooks = { ...uiHooks, ...hooks };
}

export function updateAuthUi(user) {
  el.login.classList.toggle('hidden', Boolean(user));
  el.logout.classList.toggle('hidden', !user);
  el.syncAll.classList.toggle('hidden', !user);
  el.chip.classList.toggle('hidden', !user);

  if (user) {
    el.chip.textContent = user.displayName ? user.displayName.split(' ')[0] : user.email || 'Conectado';
  }
  updateSyncPill(getNote());
}

export function renderFolderSelects() {
  const select = el.editorFolder;
  const currentFolderId = getNote()?.folderId || '';

  const options = [];
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'Sin carpeta';
  options.push(noneOpt);

  for (const folder of state.folders) {
    const opt = document.createElement('option');
    opt.value = folder.id;
    opt.textContent = folder.name;
    options.push(opt);
  }

  select.replaceChildren(...options);
  select.value = currentFolderId && getFolder(currentFolderId) ? currentFolderId : '';
}

export function setActiveFolder(folderId) {
  state.activeFolder = folderId;
  state.selectedIds.clear();
  if (state.selectMode) toggleSelectMode(false);
  renderFolders();
  renderGrid();
}

export function renderFolders() {
  const folderMap = getFolderMap();
  if (isCustomFolderActive() && !folderMap.has(state.activeFolder)) {
    state.activeFolder = 'all';
  }

  const counts = new Map();
  let looseCount = 0;
  for (const note of state.notes) {
    if (note.folderId && folderMap.has(note.folderId)) {
      counts.set(note.folderId, (counts.get(note.folderId) || 0) + 1);
    } else {
      looseCount++;
    }
  }

  const chips = [];
  const makeChip = (label, count, active, onClick, isAdd = false) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `folder-chip${active ? ' active' : ''}${isAdd ? ' folder-chip-add' : ''}`;

    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);

    if (count !== null) {
      const countSpan = document.createElement('span');
      countSpan.className = 'folder-count';
      countSpan.textContent = String(count);
      btn.appendChild(countSpan);
    }

    btn.addEventListener('click', onClick);
    chips.push(btn);
  };

  makeChip('Todas', state.notes.length, state.activeFolder === 'all', () => setActiveFolder('all'));
  makeChip('Sin carpeta', looseCount, state.activeFolder === 'none', () => setActiveFolder('none'));
  for (const folder of state.folders) {
    makeChip(
      `📁 ${folder.name}`,
      counts.get(folder.id) || 0,
      state.activeFolder === folder.id,
      () => setActiveFolder(folder.id),
    );
  }
  makeChip('+ Carpeta', null, false, () => openFolderModal('create'), true);

  el.foldersBar.replaceChildren(...chips);

  const activeFolder = isCustomFolderActive() ? getFolder(state.activeFolder) : null;
  el.folderCtx.classList.toggle('hidden', !activeFolder);
  if (activeFolder) el.folderCtxName.textContent = activeFolder.name;
  renderFolderSelects();
}

export function toggleSelectMode(force) {
  state.selectMode = typeof force === 'boolean' ? force : !state.selectMode;
  if (!state.selectMode) state.selectedIds.clear();

  el.selectModeBtn.classList.toggle('active', state.selectMode);
  el.selectModeBtn.classList.toggle('btn-primary', state.selectMode);
  el.selectModeBtn.setAttribute('aria-pressed', String(state.selectMode));
  el.selectModeBtn.textContent = state.selectMode ? '✓ Seleccionando' : '☑ Seleccionar';
  el.bulkBar.classList.toggle('hidden', !state.selectMode);
  el.grid.classList.toggle('selecting', state.selectMode);
  updateBulkBar();
  renderGrid();
}

export function updateBulkBar() {
  for (const id of [...state.selectedIds]) {
    if (!state.notes.some((n) => n.id === id)) state.selectedIds.delete(id);
  }
  const count = state.selectedIds.size;
  el.selCount.textContent = String(count);
  el.bulkMoveBtn.disabled = count === 0;
  el.bulkDelBtn.disabled = count === 0;

  const visible = getFilteredNotes();
  const allVisSelected = visible.length > 0 && visible.every((n) => state.selectedIds.has(n.id));
  el.selAllBtn.textContent = allVisSelected ? 'Ninguna' : 'Sel. visibles';
  el.selAllBtn.disabled = visible.length === 0;
}

export function toggleNoteSelection(id) {
  if (!state.selectMode) toggleSelectMode(true);

  if (state.selectedIds.has(id)) state.selectedIds.delete(id);
  else state.selectedIds.add(id);

  updateBulkBar();

  const card = el.grid.querySelector(`[data-note-id="${id}"]`);
  if (card) {
    const isSelected = state.selectedIds.has(id);
    card.classList.toggle('selected', isSelected);
    const checkbox = card.querySelector('.card-check');
    if (checkbox) {
      checkbox.textContent = isSelected ? '✓' : '';
      checkbox.setAttribute('aria-checked', String(isSelected));
    }
  }
}

function renderEmptyState() {
  el.empty.classList.remove('hidden');

  if (state.filter.trim()) {
    el.emptyTitle.textContent = 'Sin resultados';
    el.emptyDesc.textContent = `No se encontraron notas con "${state.filter.trim()}".`;
  } else if (state.activeFolder === 'none' && state.notes.length) {
    el.emptyTitle.textContent = 'Sin notas sueltas';
    el.emptyDesc.textContent = 'Todas tus notas están organizadas en carpetas.';
  } else if (isCustomFolderActive()) {
    el.emptyTitle.textContent = 'Carpeta vacía';
    el.emptyDesc.textContent = 'Creá una hoja A4, arrastrá un PDF acá o mové notas con el botón Mover.';
  } else {
    el.emptyTitle.textContent = 'Todavía no tenés notas';
    const strong = document.createElement('strong');
    strong.textContent = 'Conectar Google';
    el.emptyDesc.replaceChildren(
      'Creá una hoja A4, arrastrá un PDF acá o tocá ',
      strong,
      ' para sincronizar tus notas entre dispositivos.',
    );
  }
}

function createNoteCard(note, folderMap) {
  const isSelected = state.selectedIds.has(note.id);
  const isPinned = Boolean(note.pinned);

  const card = document.createElement('article');
  card.className = `note-card${isSelected ? ' selected' : ''}${isPinned ? ' pinned' : ''}`;
  card.dataset.noteId = note.id;
  card.addEventListener('click', () => {
    if (state.selectMode) toggleNoteSelection(note.id);
    else uiHooks.openNote(note.id);
  });

  const top = document.createElement('div');
  const topRow = document.createElement('div');
  topRow.className = 'card-top-row';

  const badges = document.createElement('div');
  badges.className = 'badges';
  const addBadge = (text, extraClass = '') => {
    const span = document.createElement('span');
    span.className = extraClass ? `badge ${extraClass}` : 'badge';
    span.textContent = text;
    badges.appendChild(span);
  };

  addBadge(note.pdfDataUrl || note.hasPdf ? 'PDF' : 'Hoja A4');
  if (note.dirty) addBadge('Sin sincronizar', 'badge-dirty');
  else if (note.cloudSynced) addBadge('Nube', 'badge-cloud');
  if (state.activeFolder === 'all' && note.folderId && folderMap.has(note.folderId)) {
    addBadge(`📁 ${folderMap.get(note.folderId).name}`, 'badge-folder');
  }

  const topActions = document.createElement('div');
  topActions.className = 'card-top-actions';

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = `card-pin${isPinned ? ' active' : ''}`;
  pinBtn.setAttribute('aria-pressed', String(isPinned));
  pinBtn.setAttribute('aria-label', isPinned ? `Desfijar ${note.title || 'nota'}` : `Fijar ${note.title || 'nota'}`);
  pinBtn.title = isPinned ? 'Desfijar nota' : 'Fijar arriba';
  pinBtn.textContent = isPinned ? '★' : '☆';
  pinBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    togglePinNote(note.id);
  });

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'card-check';
  checkBtn.setAttribute('role', 'checkbox');
  checkBtn.setAttribute('aria-checked', String(isSelected));
  checkBtn.setAttribute('aria-label', `Seleccionar ${note.title || 'nota'}`);
  checkBtn.textContent = isSelected ? '✓' : '';
  checkBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleNoteSelection(note.id);
  });

  topActions.append(pinBtn, checkBtn);
  topRow.append(badges, topActions);

  const heading = document.createElement('h3');
  heading.className = 'note-title';
  heading.textContent = note.title || 'Nota sin título';

  const meta = document.createElement('p');
  meta.className = 'note-meta';
  const dateLabel = formatDate(note.updatedAt);
  meta.textContent = `${(note.pages || []).length} pág.${dateLabel ? ` · ${dateLabel}` : ''}`;

  top.append(topRow, heading, meta);

  const foot = document.createElement('div');
  foot.className = 'card-foot';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'btn btn-sm';
  openBtn.textContent = 'Abrir';
  openBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    uiHooks.openNote(note.id);
  });

  const rightActions = document.createElement('div');
  rightActions.className = 'card-foot-right';

  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'btn btn-sm card-more-btn';
  moreBtn.setAttribute('aria-label', `Más acciones para ${note.title || 'nota'}`);
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.title = 'Más acciones';
  moreBtn.textContent = '⋮';
  moreBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    openCardMenu(note, moreBtn);
  });

  rightActions.append(moreBtn);
  foot.append(openBtn, rightActions);
  card.append(top, foot);
  return card;
}

export function renderGrid() {
  const folderMap = getFolderMap();
  const list = getFilteredNotes();
  updateBulkBar();

  if (!list.length) {
    el.grid.replaceChildren();
    renderEmptyState();
    return;
  }

  el.empty.classList.add('hidden');
  el.grid.replaceChildren(...list.map((note) => createNoteCard(note, folderMap)));
}

/* ===== Drag & Drop de PDF en inicio ===== */

export function initHomeDropzone(onPdfDropped) {
  let dragDepth = 0;

  const hasFiles = (event) =>
    event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');

  el.home.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth++;
    el.dropOverlay.classList.remove('hidden');
  });

  el.home.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });

  el.home.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dropOverlay.classList.add('hidden');
  });

  el.home.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    el.dropOverlay.classList.add('hidden');
    const files = Array.from(event.dataTransfer?.files || []);
    const pdf = files.find(
      (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name),
    );
    if (pdf && onPdfDropped) onPdfDropped(pdf);
  });
}

/* ===== Modales nativos (<dialog>) ===== */

export function closeModals() {
  if (el.folderModal.open) el.folderModal.close();
  if (el.moveModal.open) el.moveModal.close();
}

export function openFolderModal(mode, folderId = null) {
  folderModalCtx = { mode, id: folderId };
  el.folderModalTitle.textContent = mode === 'rename' ? 'Renombrar carpeta' : 'Nueva carpeta';
  el.folderNameInput.value = mode === 'rename' ? getFolder(folderId)?.name || '' : '';
  if (!el.folderModal.open) el.folderModal.showModal();
  el.folderNameInput.focus();
  el.folderNameInput.select();
}

async function submitFolderModal() {
  const name = el.folderNameInput.value.trim();
  if (!name) {
    el.folderNameInput.focus();
    return;
  }
  closeModals();
  if (folderModalCtx.mode === 'rename' && folderModalCtx.id) {
    await renameFolder(folderModalCtx.id, name);
  } else {
    const created = await createFolder(name);
    if (created) setActiveFolder(created.id);
  }
}

export function openMoveModal(noteIds) {
  moveModalIds = [...new Set(noteIds)];
  if (!moveModalIds.length) return;

  const firstNote = getNoteById(moveModalIds[0]);
  el.moveModalTitle.textContent =
    moveModalIds.length === 1
      ? `Mover "${firstNote?.title || 'nota'}"`
      : `Mover ${moveModalIds.length} notas`;

  const currentFolders = new Set(moveModalIds.map((id) => getNoteById(id)?.folderId || ''));
  const singleCurrent = currentFolders.size === 1 ? [...currentFolders][0] : null;

  const options = [];
  const addOption = (label, fid) => {
    const isCurrent = singleCurrent === (fid || '');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `move-opt${isCurrent ? ' active' : ''}`;

    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);

    if (isCurrent) {
      const currentTag = document.createElement('span');
      currentTag.className = 'move-opt-tag';
      currentTag.textContent = 'Actual';
      btn.appendChild(currentTag);
    }

    btn.addEventListener('click', async () => {
      closeModals();
      await moveNotesToFolder(moveModalIds, fid);
    });
    options.push(btn);
  };

  addOption('Sin carpeta', null);
  for (const folder of state.folders) {
    addOption(`📁 ${folder.name}`, folder.id);
  }

  el.moveList.replaceChildren(...options);
  el.moveNewInput.value = '';
  if (!el.moveModal.open) el.moveModal.showModal();
}

function attachClosedByFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  const isOutside = (event, dialog) => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };

  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (event) => {
      pressedOutside = isOutside(event, dialog);
    });
    dialog.addEventListener('pointerup', (event) => {
      if (pressedOutside && isOutside(event, dialog)) dialog.close();
      pressedOutside = false;
    });
  }
}

/* ===== Menú contextual (⋮) de tarjeta de nota ===== */

let cardMenuNoteId = null;

export function closeCardMenu() {
  const menu = el.cardMenu;
  if (!menu) return;
  if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
    menu.hidePopover();
  } else {
    menu.classList.add('hidden');
  }
  cardMenuNoteId = null;
}

function openCardMenu(note, triggerBtn) {
  const menu = el.cardMenu;
  if (!menu) return;

  const isSame =
    cardMenuNoteId === note.id &&
    ((typeof menu.matches === 'function' && menu.matches(':popover-open')) || !menu.classList.contains('hidden'));
  if (isSame) {
    closeCardMenu();
    return;
  }

  cardMenuNoteId = note.id;

  const makeItem = (label, onClick, extraClass = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `menu-item${extraClass ? ` ${extraClass}` : ''}`;
    btn.setAttribute('role', 'menuitem');
    btn.textContent = label;
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      closeCardMenu();
      onClick();
    });
    return btn;
  };

  menu.replaceChildren(
    makeItem(note.pinned ? 'Desfijar nota' : 'Fijar arriba', () => togglePinNote(note.id)),
    makeItem('Duplicar', () => duplicateNote(note.id)),
    makeItem('Mover a carpeta', () => openMoveModal([note.id])),
    makeItem('Borrar', () => deleteNotesBulk([note.id]), 'menu-item-bad'),
  );

  if (typeof menu.showPopover === 'function') {
    menu.classList.remove('hidden');
    if (!menu.matches(':popover-open')) menu.showPopover();
  } else {
    menu.classList.remove('hidden');
  }

  const triggerRect = triggerBtn.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(triggerRect.right - menuRect.width, window.innerWidth - menuRect.width - 8));
  const fitsBelow = triggerRect.bottom + menuRect.height + 8 <= window.innerHeight;
  const top = fitsBelow
    ? triggerRect.bottom + 6
    : Math.max(8, triggerRect.top - menuRect.height - 6);

  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

export function initModals() {
  attachClosedByFallback();

  if (el.cardMenu && typeof el.cardMenu.showPopover !== 'function') {
    document.addEventListener('click', (event) => {
      if (!el.cardMenu.classList.contains('hidden') && !el.cardMenu.contains(event.target)) {
        closeCardMenu();
      }
    });
  }

  $('folder-modal-cancel').addEventListener('click', closeModals);
  el.folderModalForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    await submitFolderModal();
  });

  $('move-modal-cancel').addEventListener('click', closeModals);
  el.moveNewForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = el.moveNewInput.value.trim();
    if (!name) {
      el.moveNewInput.focus();
      return;
    }
    const created = await createFolder(name);
    if (created) {
      closeModals();
      await moveNotesToFolder(moveModalIds, created.id);
    }
  });
}
