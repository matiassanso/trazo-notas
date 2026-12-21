export const $ = (id) => document.getElementById(id);

export const el = {
  home: $('home-view'),
  editor: $('editor-view'),
  dropOverlay: $('drop-overlay'),
  resumeTabsBtn: $('btn-resume-tabs'),
  cardMenu: $('card-menu'),
  tabsList: $('tabs-list'),
  newTabBtn: $('btn-new-tab'),
  newTabMenu: $('new-tab-menu'),
  editorMoreBtn: $('btn-editor-more'),
  editorMoreMenu: $('editor-more-menu'),
  foldersBar: $('folders-bar'),
  folderCtx: $('folder-context'),
  folderCtxName: $('folder-ctx-name'),
  sortNotes: $('sort-notes'),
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
  pill: $('sync-pill'),
  pageInput: $('page-input'),
  pageTotal: $('page-total'),
  scroll: $('scroll'),
  pages: $('pages'),
  loading: $('editor-loading'),
  width: $('select-width'),
  paper: $('select-paper'),
  editorFolder: $('editor-folder'),
  customColor: $('custom-color'),
  undoBtn: $('btn-undo'),
  redoBtn: $('btn-redo'),
  stickyBtn: $('btn-sticky'),
  stickersBtn: $('btn-stickers'),
  stickerMenu: $('sticker-menu'),
  imageBtn: $('btn-image'),
  imageInput: $('image-input'),
  rulerBtn: $('btn-ruler'),
  stabBtn: $('btn-stab'),
  shapeBtn: $('btn-shape'),
  scribbleBtn: $('btn-scribble'),
  scribblePill: $('scribble-pill'),
  scribblePillText: $('scribble-pill-text'),
  scribbleNowBtn: $('btn-scribble-now'),
  scribbleOffBtn: $('btn-scribble-off'),
  palmBtn: $('btn-palm'),
  focusBtn: $('btn-focus'),
  focusExitBtn: $('btn-focus-exit'),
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
  pagesDrawer: $('pages-drawer'),
  pagesDrawerList: $('pages-drawer-list'),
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
