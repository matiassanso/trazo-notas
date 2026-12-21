import { $, el } from './dom.js';
import { drawPaper, drawStroke } from './drawing.js';
import { drawElementsToCanvas } from './elements.js';
import { getNote, state } from './state.js';
import { pageSize } from './utils.js';

let drawerHooks = {
  goToPage: () => {},
  addPage: () => {},
  duplicatePage: () => {},
  rotatePage: () => {},
  clearPage: () => {},
  deletePage: () => {},
};

export function configurePagesDrawer(hooks) {
  drawerHooks = { ...drawerHooks, ...hooks };
}

async function renderMiniPreview(canvas, pageData, template, isPdfPage) {
  const size = pageSize(pageData);
  const w = 112;
  const h = Math.round((w * size.height) / size.width);
  canvas.width = w * 2;
  canvas.height = h * 2;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  if (isPdfPage) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(28, 27, 25, 0.14)';
    ctx.fillRect(10, 12, w - 20, 4);
    ctx.fillRect(10, 22, w - 32, 3);
    ctx.fillRect(10, 30, w - 24, 3);
  } else {
    drawPaper(ctx, w, h, template || 'plain');
  }

  if (pageData.elements?.length) {
    await drawElementsToCanvas(ctx, pageData.elements, w, h);
  }
  for (const stroke of pageData.strokes || []) {
    drawStroke(ctx, stroke, w, h);
  }
}

export function renderPagesDrawer() {
  const note = getNote();
  if (!note) return;

  const pdfPagesCount = state.pdfDoc ? state.pdfDoc.numPages : 0;
  const cards = note.pages.map((pageData, index) => {
    const isActive = index === state.page;
    const isPdfPage = index < pdfPagesCount;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `page-thumb${isActive ? ' active' : ''}`;
    btn.setAttribute('aria-current', isActive ? 'page' : 'false');

    const canvas = document.createElement('canvas');
    canvas.className = 'page-thumb-canvas';
    renderMiniPreview(canvas, pageData, note.paperTemplate, isPdfPage);

    const footer = document.createElement('div');
    footer.className = 'page-thumb-meta';

    const numSpan = document.createElement('span');
    numSpan.className = 'page-thumb-num';
    numSpan.textContent = `Pág. ${index + 1}`;

    const infoSpan = document.createElement('span');
    infoSpan.className = 'page-thumb-info';
    const strokesCount = (pageData.strokes || []).length;
    infoSpan.textContent = isPdfPage
      ? `PDF · ${strokesCount} tr.`
      : `${pageData.orientation === 'landscape' ? 'Horiz.' : 'Vert.'} · ${strokesCount} tr.`;

    footer.append(numSpan, infoSpan);
    btn.append(canvas, footer);

    btn.addEventListener('click', () => {
      closePagesDrawer();
      drawerHooks.goToPage(index);
    });

    return btn;
  });

  el.pagesDrawerList.replaceChildren(...cards);
}

export function openPagesDrawer() {
  if (!getNote()) return;
  renderPagesDrawer();
  if (!el.pagesDrawer.open) el.pagesDrawer.showModal();
}

export function closePagesDrawer() {
  if (el.pagesDrawer.open) el.pagesDrawer.close();
}

export function initPagesDrawer() {
  $('btn-pages-drawer').addEventListener('click', openPagesDrawer);
  $('pages-drawer-close').addEventListener('click', closePagesDrawer);

  $('drawer-add-page').addEventListener('click', async () => {
    await drawerHooks.addPage();
    renderPagesDrawer();
  });

  $('drawer-dup-page').addEventListener('click', async () => {
    await drawerHooks.duplicatePage();
    renderPagesDrawer();
  });

  $('drawer-rotate-page').addEventListener('click', async () => {
    await drawerHooks.rotatePage();
    renderPagesDrawer();
  });

  $('drawer-clear-page').addEventListener('click', () => {
    drawerHooks.clearPage();
    renderPagesDrawer();
  });

  $('drawer-del-page').addEventListener('click', async () => {
    await drawerHooks.deletePage();
    if (el.pagesDrawer.open) renderPagesDrawer();
  });
}
