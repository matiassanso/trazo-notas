import { el, toast } from './dom.js';
import { attachDrawing, clearActive, drawPaper, redrawStrokes } from './drawing.js';
import { clearNoteHistory } from './history.js';
import { loadPdfDoc } from './pdf.js';
import { getNote, getNoteById, state } from './state.js';
import { flushSaves } from './storage.js';
import { blankPage, dataUrlToBytes, pageSize } from './utils.js';

let renderId = 0;
let observer = null;
let editorHooks = {
  waitAuthReady: async () => {},
  downloadPdfChunks: async () => null,
  markDirty: () => {},
  updateSyncPill: () => {},
  refreshFolderSelects: () => {},
  onClosed: () => {},
};

export function configureEditor(hooks) {
  editorHooks = { ...editorHooks, ...hooks };
}

export function layout() {
  const availableWidth = (el.scroll.clientWidth || window.innerWidth) - 24;
  return {
    w: Math.round(Math.min(Math.max(260, availableWidth), 860) * state.zoom),
    dpr: Math.min(window.devicePixelRatio || 1, 2),
  };
}

export function updatePageIndicator() {
  const note = getNote();
  if (!note) return;
  el.pageInput.value = state.page + 1;
  el.pageInput.max = note.pages.length;
  el.pageTotal.textContent = `/ ${note.pages.length}`;
}

export function freePage(view) {
  if (view.renderTask) {
    try {
      view.renderTask.cancel();
    } catch {
      // Ignorar cancelación ya resuelta
    }
    view.renderTask = null;
  }
  view.rendered = false;
  for (const canvas of [view.pdfC, view.strokesC, view.activeC]) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function renderPage(view, myId) {
  const note = getNote();
  if (!note || !view || view.rendered) return;

  view.rendered = true;
  const { dpr, w, h } = view;
  for (const canvas of [view.pdfC, view.strokesC, view.activeC]) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  const ctx = view.pdfC.getContext('2d');
  const isPdfPage = Boolean(state.pdfDoc && view.index < state.pdfDoc.numPages);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = isPdfPage ? '#fff' : '#FCFBF8';
  ctx.fillRect(0, 0, view.pdfC.width, view.pdfC.height);

  try {
    if (isPdfPage) {
      const pdfPage = await state.pdfDoc.getPage(view.index + 1);
      if (myId !== renderId || !view.rendered) return;
      const baseViewport = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({ scale: view.pdfC.width / baseViewport.width });
      view.renderTask = pdfPage.render({ canvasContext: ctx, viewport });
      await view.renderTask.promise;
      view.renderTask = null;
    } else {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPaper(ctx, w, h, note.paperTemplate || 'plain');
    }
  } catch (err) {
    view.renderTask = null;
    if (err && err.name !== 'RenderingCancelledException') {
      console.warn('Render página:', err);
    }
  }

  if (myId !== renderId || !view.rendered) return;
  clearActive(view);
  redrawStrokes(view, note.pages[view.index]);
}

export function createPageView(pageData, index, w, dpr) {
  const size = pageSize(pageData);
  const h = Math.round(w * (size.height / size.width));

  const stage = document.createElement('div');
  stage.className = 'stage';
  stage.style.width = `${w}px`;
  stage.style.height = `${h}px`;

  const makeLayer = (className) => {
    const canvas = document.createElement('canvas');
    canvas.className = className;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    canvas.width = 0;
    canvas.height = 0;
    stage.appendChild(canvas);
    return canvas;
  };

  const pdfC = makeLayer('pdf-c');
  const strokesC = makeLayer('strokes-c');
  const activeC = makeLayer('active-c');
  el.pages.appendChild(stage);

  const view = {
    index,
    stage,
    pdfC,
    strokesC,
    activeC,
    activeCtx: activeC.getContext('2d'),
    w,
    h,
    dpr,
    rendered: false,
    renderTask: null,
  };

  stage._view = view;
  state.views.push(view);
  attachDrawing(view, {
    onPageSelect: (pageIndex) => {
      state.page = pageIndex;
      updatePageIndicator();
    },
    onNoteDirty: (note) => editorHooks.markDirty(note),
  });

  return view;
}

export async function renderAllPages() {
  const note = getNote();
  if (!note) return;

  if (!Array.isArray(note.pages) || !note.pages.length) {
    note.pages = [blankPage()];
  }

  const myId = ++renderId;
  const scrollRatio = el.scroll.scrollHeight > 0 ? el.scroll.scrollTop / el.scroll.scrollHeight : 0;

  if (observer) observer.disconnect();
  state.views.forEach(freePage);
  el.pages.replaceChildren();
  state.views = [];

  const { w, dpr } = layout();
  note.pages.forEach((pageData, index) => createPageView(pageData, index, w, dpr));
  el.scroll.scrollTop = scrollRatio * el.scroll.scrollHeight;

  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const view = entry.target._view;
        if (entry.isIntersecting) renderPage(view, myId);
        else if (view.rendered) freePage(view);
      }
    },
    { root: el.scroll, rootMargin: '40% 0px' },
  );

  state.views.forEach((view) => observer.observe(view.stage));

  const firstVisible = state.views[state.page] || state.views[0];
  if (firstVisible) await renderPage(firstVisible, myId);
  updatePageIndicator();
}

export async function openNote(noteId) {
  const note = getNoteById(noteId);
  if (!note) return;

  if (!Array.isArray(note.pages) || !note.pages.length) {
    note.pages = [blankPage()];
  }

  if (state.pdfDoc) {
    try {
      await state.pdfDoc.destroy();
    } catch {
      // Ignorar
    }
    state.pdfDoc = null;
  }

  Object.assign(state, { currentNoteId: note.id, page: 0, zoom: 1 });
  el.zoomReset.textContent = '100%';
  el.title.value = note.title || '';
  el.paper.value = note.paperTemplate || 'plain';
  editorHooks.refreshFolderSelects();

  el.pages.replaceChildren();
  state.views = [];
  editorHooks.updateSyncPill(note);
  el.home.classList.add('hidden');
  el.editor.classList.remove('hidden');
  el.loading.textContent = 'Cargando documento…';
  el.loading.classList.remove('hidden');

  try {
    await editorHooks.waitAuthReady();
    if (state.currentNoteId !== note.id) return;

    if (!note.pdfDataUrl && note.hasPdf && state.currentUser) {
      el.loading.textContent = 'Descargando PDF desde la nube…';
      try {
        await editorHooks.downloadPdfChunks(state.currentUser.uid, note);
      } catch (err) {
        console.error(err);
        toast('No se pudo descargar el PDF de fondo');
      }
    }
    if (state.currentNoteId !== note.id) return;

    if (note.pdfDataUrl) {
      try {
        const loadedPdf = await loadPdfDoc(dataUrlToBytes(note.pdfDataUrl));
        if (state.currentNoteId !== note.id) {
          loadedPdf.destroy().catch(() => {});
          return;
        }
        state.pdfDoc = loadedPdf;
      } catch (err) {
        console.error(err);
        toast('No se pudo renderizar el fondo PDF');
      }
    }

    if (state.currentNoteId === note.id) {
      await renderAllPages();
    }
  } finally {
    el.loading.classList.add('hidden');
  }
}

export async function closeEditor() {
  flushSaves();
  ++renderId;
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  state.views.forEach(freePage);
  if (state.pdfDoc) {
    try {
      await state.pdfDoc.destroy();
    } catch {
      // Ignorar
    }
    state.pdfDoc = null;
  }

  state.currentNoteId = null;
  state.views = [];
  el.pages.replaceChildren();
  el.pages.style.transform = '';
  el.loading.classList.add('hidden');
  el.editor.classList.add('hidden');
  el.home.classList.remove('hidden');
  editorHooks.onClosed();
}

export function applyRemoteNoteUpdateInEditor(note) {
  el.title.value = note.title;
  el.paper.value = note.paperTemplate;
  el.editorFolder.value = note.folderId || '';

  if (state.views.length !== note.pages.length) {
    renderAllPages();
  } else {
    state.views.forEach((view) => {
      if (view.rendered) redrawStrokes(view, note.pages[view.index]);
    });
  }
}

export async function setZoom(zoomLevel) {
  state.zoom = Math.min(2.2, Math.max(0.6, +zoomLevel.toFixed(2)));
  el.zoomReset.textContent = `${Math.round(state.zoom * 100)}%`;
  el.pages.style.transform = '';
  await renderAllPages();
}

export function goToPage(index) {
  state.page = index;
  if (state.views[index]) {
    state.views[index].stage.scrollIntoView({ behavior: 'smooth' });
  }
  updatePageIndicator();
}

export async function addPage() {
  const note = getNote();
  if (!note) return;

  const newPage = blankPage();
  const index = note.pages.length;
  note.pages.push(newPage);
  editorHooks.markDirty(note);

  const { w, dpr } = layout();
  const view = createPageView(newPage, index, w, dpr);
  if (observer) observer.observe(view.stage);

  await renderPage(view, renderId);
  state.page = index;
  updatePageIndicator();
  view.stage.scrollIntoView({ behavior: 'smooth' });
}

export async function deleteCurrentPage() {
  const note = getNote();
  if (!note) return;

  if (note.pages.length < 2) {
    toast('La nota necesita al menos una página');
    return;
  }

  const index = state.page;
  if (state.pdfDoc && index < state.pdfDoc.numPages) {
    toast('No se pueden borrar páginas originales de un PDF');
    return;
  }

  if (!confirm(`¿Borrar la página ${index + 1}? Esta acción no se puede deshacer.`)) return;

  note.pages.splice(index, 1);
  state.page = Math.max(0, index - 1);
  clearNoteHistory(note.id);
  editorHooks.markDirty(note);
  await renderAllPages();
}

export function initEditorGestures() {
  el.scroll.addEventListener(
    'scroll',
    () => {
      if (!state.views.length) return;
      const mid = el.scroll.scrollTop + el.scroll.clientHeight * 0.35;
      for (const view of state.views) {
        if (view.stage.offsetTop <= mid && view.stage.offsetTop + view.stage.offsetHeight >= mid) {
          if (state.page !== view.index) {
            state.page = view.index;
            updatePageIndicator();
          }
          break;
        }
      }
    },
    { passive: true },
  );

  /* Zoom por botones (+/-) y desplazamiento con 2 dedos */
  let midPoint = null;

  el.scroll.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length >= 2) {
        state.twoFingerActive = true;
        const [t0, t1] = event.touches;
        midPoint = { x: (t0.clientX + t1.clientX) / 2, y: (t0.clientY + t1.clientY) / 2 };
      }
    },
    { passive: true },
  );

  el.scroll.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length >= 2 && midPoint) {
        event.preventDefault();
        const [t0, t1] = event.touches;
        const x = (t0.clientX + t1.clientX) / 2;
        const y = (t0.clientY + t1.clientY) / 2;
        el.scroll.scrollLeft -= x - midPoint.x;
        el.scroll.scrollTop -= y - midPoint.y;
        midPoint = { x, y };
      }
    },
    { passive: false },
  );

  el.scroll.addEventListener('touchend', (event) => {
    if (event.touches.length < 2) {
      midPoint = null;
      if (event.touches.length === 0) state.twoFingerActive = false;
    }
  });

  el.scroll.addEventListener('touchcancel', () => {
    midPoint = null;
    state.twoFingerActive = false;
  });

  el.scroll.addEventListener('gesturestart', (event) => event.preventDefault());
  el.scroll.addEventListener('gesturechange', (event) => event.preventDefault());
  el.scroll.addEventListener('gestureend', (event) => event.preventDefault());
}
