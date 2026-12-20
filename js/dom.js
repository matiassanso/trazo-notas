export const $ = (id) => document.getElementById(id);

export const el = {
  home: $('home-view'),
  editor: $('editor-view'),
  foldersBar: $('folders-bar'),
  folderCtx: $('folder-context'),
  folderCtxName: $('folder-ctx-name'),
  selectModeBtn: $('btn-select-mode'),
  bulkBar: $('bulk-bar'),
  selCount: $('sel-count'),
  selAllBtn: $('btn-sel-all'),
  bulkMoveBtn: $('btn-bulk-move'),
  bulkDelBtn: $('btn-bulk-del'),
  grid: $('grid'),
  empty: $('empty'),
  emptyTitle: $('empty-title'),
  emptyDesc: $('empty-desc'),
  pdfInput: $('pdf-input'),
  title: $('title-input'),
  pill: $('sync-pill'),
  pageInput: $('page-input'),
  pageTotal: $('page-total'),
  scroll: $('scroll'),
  pages: $('pages'),
  loading: $('editor-loading'),
  width: $('select-width'),
  paper: $('select-paper'),
  editorFolder: $('editor-folder'),
  zoomReset: $('btn-zoom-reset'),
  toast: $('toast'),
  login: $('btn-login'),
  logout: $('btn-logout'),
  syncAll: $('btn-sync-all'),
  chip: $('user-chip'),
  folderModal: $('folder-modal'),
  folderModalForm: $('folder-modal-form'),
  folderModalTitle: $('folder-modal-title'),
  folderNameInput: $('folder-name-input'),
  moveModal: $('move-modal'),
  moveModalTitle: $('move-modal-title'),
  moveList: $('move-list'),
  moveNewForm: $('move-new-form'),
  moveNewInput: $('move-new-input'),
};

let toastTimer = null;

export function toast(msg, ms = 3400) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.add('hidden');
  }, ms);
}

export function setBusy(id, isBusy) {
  const button = $(id);
  if (button) button.disabled = isBusy;
}
