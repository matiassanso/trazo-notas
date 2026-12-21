import { el } from './dom.js';
import { getNoteById, state } from './state.js';

const TABS_STORAGE_KEY = 'trazo_open_tabs_v1';
const MAX_TABS = 6;

let tabHooks = {
  onSelectTab: async () => {},
  onCloseAllTabs: async () => {},
  onTitleChange: () => {},
};

export function configureTabs(hooks) {
  tabHooks = { ...tabHooks, ...hooks };
}

function persistTabs() {
  try {
    const ids = state.openTabs.map((t) => t.noteId);
    localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignorar errores de almacenamiento
  }
}

export function restoreSavedTabs() {
  try {
    const raw = localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return;
    const ids = JSON.parse(raw);
    if (!Array.isArray(ids)) return;
    const valid = ids
      .filter((id) => typeof id === 'string' && getNoteById(id))
      .slice(0, MAX_TABS);
    state.openTabs = valid.map((noteId) => ({
      noteId,
      page: 0,
      zoom: 1,
      scrollTop: 0,
    }));
  } catch {
    state.openTabs = [];
  }
}

export function getTab(noteId) {
  return state.openTabs.find((t) => t.noteId === noteId) || null;
}

export function saveActiveTabViewport() {
  if (!state.currentNoteId) return;
  const tab = getTab(state.currentNoteId);
  if (!tab) return;
  tab.page = state.page;
  tab.zoom = state.zoom;
  tab.scrollTop = el.scroll ? el.scroll.scrollTop : 0;
}

export function ensureTabForNote(noteId) {
  let tab = getTab(noteId);
  if (!tab) {
    if (state.openTabs.length >= MAX_TABS) {
      // Reemplazar la pestaña más antigua que no sea la activa
      const dropIndex = state.openTabs.findIndex((t) => t.noteId !== state.currentNoteId);
      if (dropIndex >= 0) state.openTabs.splice(dropIndex, 1);
    }
    tab = { noteId, page: 0, zoom: 1, scrollTop: 0 };
    state.openTabs.push(tab);
    persistTabs();
  }
  return tab;
}

export async function closeTab(noteId) {
  const index = state.openTabs.findIndex((t) => t.noteId === noteId);
  if (index < 0) return;

  const wasActive = state.currentNoteId === noteId;
  state.openTabs.splice(index, 1);
  persistTabs();

  if (!wasActive) {
    renderTabs();
    return;
  }

  if (state.openTabs.length > 0) {
    const nextTab = state.openTabs[Math.min(index, state.openTabs.length - 1)];
    await tabHooks.onSelectTab(nextTab.noteId);
  } else {
    await tabHooks.onCloseAllTabs();
  }
}

export async function removeTabsForDeletedNotes(noteIds) {
  const deleted = new Set(noteIds);
  const activeDeleted = state.currentNoteId && deleted.has(state.currentNoteId);
  const before = state.openTabs.length;
  state.openTabs = state.openTabs.filter((t) => !deleted.has(t.noteId));
  if (state.openTabs.length !== before) persistTabs();

  if (activeDeleted) {
    if (state.openTabs.length > 0) {
      await tabHooks.onSelectTab(state.openTabs[0].noteId);
    } else {
      await tabHooks.onCloseAllTabs();
    }
  } else {
    renderTabs();
  }
}

export function pruneMissingTabs() {
  const before = state.openTabs.length;
  state.openTabs = state.openTabs.filter((t) => Boolean(getNoteById(t.noteId)));
  if (state.openTabs.length !== before) persistTabs();
}

export function renderTabs() {
  if (!el.tabsList) return;
  pruneMissingTabs();

  const nodes = state.openTabs.map((tab) => {
    const note = getNoteById(tab.noteId);
    if (!note) return null;

    const isActive = tab.noteId === state.currentNoteId;
    const item = document.createElement('div');
    item.className = `doc-tab${isActive ? ' active' : ''}`;
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(isActive));
    item.dataset.tabId = tab.noteId;

    // Indicador sutil de estado de sincronización
    const dot = document.createElement('span');
    dot.className = `tab-dot${note.dirty ? ' dirty' : note.cloudSynced ? ' synced' : ''}`;
    dot.title = !state.currentUser
      ? 'Solo local'
      : note.dirty
        ? 'Sin sincronizar'
        : note.cloudSynced
          ? 'Sincronizado'
          : 'Pendiente';

    if (isActive) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tab-title-input';
      input.value = note.title || '';
      input.placeholder = 'Nota sin título';
      input.setAttribute('aria-label', 'Título de la nota activa');
      input.addEventListener('click', (event) => event.stopPropagation());
      input.addEventListener('input', () => {
        tabHooks.onTitleChange(note, input.value);
      });
      item.append(dot, input);
    } else {
      const label = document.createElement('span');
      label.className = 'tab-title-text';
      label.textContent = note.title || 'Nota sin título';
      item.append(dot, label);
      item.addEventListener('click', () => {
        tabHooks.onSelectTab(tab.noteId);
      });
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close';
    closeBtn.setAttribute('aria-label', `Cerrar pestaña ${note.title || 'nota'}`);
    closeBtn.title = 'Cerrar pestaña';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      closeTab(tab.noteId);
    });

    item.appendChild(closeBtn);
    return item;
  }).filter(Boolean);

  el.tabsList.replaceChildren(...nodes);
  updateHomeTabsButton();
}

export function updateHomeTabsButton() {
  if (!el.resumeTabsBtn) return;
  pruneMissingTabs();
  const count = state.openTabs.length;
  el.resumeTabsBtn.classList.toggle('hidden', count === 0);
  if (count > 0) {
    el.resumeTabsBtn.textContent = count === 1 ? '↩ 1 abierta' : `↩ ${count} pestañas`;
  }
}
