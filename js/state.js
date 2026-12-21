export const state = {
  notes: [],
  folders: [],
  openTabs: [],
  activeFolder: 'all',
  selectMode: false,
  selectedIds: new Set(),
  currentNoteId: null,
  page: 0,
  tool: 'pan',
  color: '#1C1B19',
  widthScale: 0.55,
  zoom: 1,
  palmOnly: false,
  stabilizer: true,
  autoShape: true,
  scribbleToText: false,
  focusMode: false,
  twoFingerActive: false,
  pdfDoc: null,
  views: [],
  filter: '',
  sortBy: 'recent',
  currentUser: null,
  cloudReady: false,
};

export const getNote = () =>
  state.notes.find((n) => n.id === state.currentNoteId) || null;

export const getNoteById = (id) =>
  state.notes.find((n) => n.id === id) || null;

export const getFolder = (id) =>
  state.folders.find((f) => f.id === id) || null;

export const getFolderMap = () =>
  new Map(state.folders.map((f) => [f.id, f]));

export const isCustomFolderActive = () =>
  state.activeFolder !== 'all' && state.activeFolder !== 'none';

export const targetFolderForNewNote = () =>
  isCustomFolderActive() && getFolder(state.activeFolder) ? state.activeFolder : null;

export function sortFolders() {
  state.folders.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es'));
}

function compareNotes(a, b) {
  const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
  if (pinDiff !== 0) return pinDiff;

  if (state.sortBy === 'title') {
    return (a.title || '').localeCompare(b.title || '', 'es', { sensitivity: 'base' });
  }
  if (state.sortBy === 'pages') {
    const pagesDiff = (b.pages?.length || 0) - (a.pages?.length || 0);
    if (pagesDiff !== 0) return pagesDiff;
  }
  return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
}

export function sortNotes() {
  state.notes.sort(compareNotes);
}

export function getFilteredNotes() {
  const folderMap = getFolderMap();
  const query = state.filter.trim().toLowerCase();

  return state.notes
    .filter((note) => {
      if (state.activeFolder === 'none') {
        if (note.folderId && folderMap.has(note.folderId)) return false;
      } else if (state.activeFolder !== 'all') {
        if (note.folderId !== state.activeFolder) return false;
      }
      return !query || (note.title || '').toLowerCase().includes(query);
    })
    .toSorted(compareNotes);
}
