import { toast } from './dom.js';
import { convertStrokesToText } from './handwriting.js';
import { pushAction } from './history.js';
import { getNote, state } from './state.js';

const LASSO_SWATCHES = ['#1C1B19', '#2563eb', '#dc2626', '#16a34a', '#7c3aed', '#facc15'];

let selection = null; // { view, pageIndex, strokes: [], bounds: { x0, y0, x1, y1 } }
let actionBar = null;
let lassoCallbacks = {
  redrawStrokes: () => {},
  clearActive: () => {},
  invalidateStrokeBounds: () => {},
  onNoteDirty: () => {},
};

export function configureLasso(callbacks) {
  lassoCallbacks = { ...lassoCallbacks, ...callbacks };
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function computeBounds(strokes) {
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const stroke of strokes) {
    for (const pt of stroke.points || []) {
      if (pt.x < x0) x0 = pt.x;
      if (pt.y < y0) y0 = pt.y;
      if (pt.x > x1) x1 = pt.x;
      if (pt.y > y1) y1 = pt.y;
    }
  }
  const pad = 0.012;
  return {
    x0: Math.max(0, x0 - pad),
    y0: Math.max(0, y0 - pad),
    x1: Math.min(1, x1 + pad),
    y1: Math.min(1, y1 + pad),
  };
}

function removeActionBar() {
  if (actionBar) {
    actionBar.remove();
    actionBar = null;
  }
}

export function clearLassoSelection() {
  removeActionBar();
  if (selection && selection.view && selection.view.rendered) {
    lassoCallbacks.clearActive(selection.view);
  }
  selection = null;
}

export function hasLassoSelectionOn(view) {
  return Boolean(selection && selection.view === view && selection.strokes.length > 0);
}

export function isPointInLassoBounds(view, pt) {
  if (!hasLassoSelectionOn(view)) return false;
  const { x0, y0, x1, y1 } = selection.bounds;
  return pt.x >= x0 && pt.x <= x1 && pt.y >= y0 && pt.y <= y1;
}

export function drawLassoPolygon(view, polygon) {
  if (!view.rendered || polygon.length < 2) return;
  const { activeCtx: ctx, w, h, dpr } = view;
  lassoCallbacks.clearActive(view);

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.beginPath();
  ctx.moveTo(polygon[0].x * w, polygon[0].y * h);
  for (let i = 1; i < polygon.length; i++) {
    ctx.lineTo(polygon[i].x * w, polygon[i].y * h);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(194, 168, 120, 0.14)';
  ctx.fill();
  ctx.strokeStyle = '#C2A878';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([6, 4]);
  ctx.stroke();
  ctx.restore();
}

function drawSelectionOverlay() {
  if (!selection || !selection.view.rendered) return;
  const { view, bounds } = selection;
  const { activeCtx: ctx, w, h, dpr } = view;

  lassoCallbacks.clearActive(view);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const rx = bounds.x0 * w;
  const ry = bounds.y0 * h;
  const rw = Math.max(16, (bounds.x1 - bounds.x0) * w);
  const rh = Math.max(16, (bounds.y1 - bounds.y0) * h);

  ctx.fillStyle = 'rgba(194, 168, 120, 0.08)';
  ctx.fillRect(rx, ry, rw, rh);
  ctx.strokeStyle = '#C2A878';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(rx, ry, rw, rh);

  // Esquinas de agarre visuales
  ctx.setLineDash([]);
  ctx.fillStyle = '#C2A878';
  const corners = [
    [rx, ry],
    [rx + rw, ry],
    [rx, ry + rh],
    [rx + rw, ry + rh],
  ];
  for (const [cx, cy] of corners) {
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  positionActionBar();
}

function recolorSelection(color) {
  if (!selection) return;
  const note = getNote();
  if (!note) return;

  const ops = [];
  for (const stroke of selection.strokes) {
    if (stroke.color !== color) {
      ops.push({ t: 'c', s: stroke, from: stroke.color, to: color });
      stroke.color = color;
    }
  }
  if (!ops.length) return;

  pushAction(note, { page: selection.pageIndex, ops });
  lassoCallbacks.redrawStrokes(selection.view, note.pages[selection.pageIndex]);
  lassoCallbacks.onNoteDirty(note);
  toast('Color aplicado a la selección');
}

function duplicateSelection() {
  if (!selection) return;
  const note = getNote();
  if (!note) return;

  const page = note.pages[selection.pageIndex];
  const offsetX = selection.bounds.x1 + 0.03 < 0.98 ? 0.025 : -0.025;
  const offsetY = selection.bounds.y1 + 0.03 < 0.98 ? 0.025 : -0.025;

  const clones = selection.strokes.map((stroke) => {
    const clone = structuredClone(stroke);
    for (const pt of clone.points || []) {
      pt.x = Math.min(1, Math.max(0, pt.x + offsetX));
      pt.y = Math.min(1, Math.max(0, pt.y + offsetY));
    }
    return clone;
  });

  const ops = clones.map((s) => {
    page.strokes.push(s);
    return { t: 'a', s };
  });

  pushAction(note, { page: selection.pageIndex, ops });
  selection.strokes = clones;
  selection.bounds = computeBounds(clones);

  lassoCallbacks.redrawStrokes(selection.view, page);
  lassoCallbacks.onNoteDirty(note);
  drawSelectionOverlay();
  toast(`${clones.length} trazo(s) duplicado(s)`);
}

function deleteSelection() {
  if (!selection) return;
  const note = getNote();
  if (!note) return;

  const page = note.pages[selection.pageIndex];
  const selectedSet = new Set(selection.strokes);
  const ops = [];

  for (let i = page.strokes.length - 1; i >= 0; i--) {
    if (selectedSet.has(page.strokes[i])) {
      ops.push({ t: 'd', i, s: page.strokes[i] });
      page.strokes.splice(i, 1);
    }
  }

  if (ops.length) {
    pushAction(note, { page: selection.pageIndex, ops });
    lassoCallbacks.redrawStrokes(selection.view, page);
    lassoCallbacks.onNoteDirty(note);
    toast(`${ops.length} trazo(s) borrado(s)`);
  }
  clearLassoSelection();
}

async function convertSelectionToText(triggerBtn) {
  if (!selection) return;
  const { view, pageIndex, strokes } = selection;
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Leyendo…';
  }
  try {
    const res = await convertStrokesToText(view, pageIndex, strokes, { allowAppend: false });
    if (res && res.converted) {
      clearLassoSelection();
      toast(`Convertido a texto: "${res.text.slice(0, 34)}${res.text.length > 34 ? '…' : ''}"`, 2200);
    } else {
      toast('No se reconoció texto en esa selección', 2400);
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = 'A texto';
      }
    }
  } catch (err) {
    console.error(err);
    toast('No se pudo convertir a texto');
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = 'A texto';
    }
  }
}

function createActionBar() {
  removeActionBar();
  if (!selection) return;

  const bar = document.createElement('div');
  bar.className = 'lasso-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Acciones de selección');

  // Evitar que los clics de la barra disparen pointerdown del canvas
  bar.addEventListener('pointerdown', (event) => event.stopPropagation());

  const swatchesWrap = document.createElement('div');
  swatchesWrap.className = 'lasso-swatches';
  for (const hex of LASSO_SWATCHES) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'lasso-swatch';
    sw.style.background = hex;
    sw.setAttribute('aria-label', `Cambiar color a ${hex}`);
    sw.addEventListener('click', () => recolorSelection(hex));
    swatchesWrap.appendChild(sw);
  }

  const toTextBtn = document.createElement('button');
  toTextBtn.type = 'button';
  toTextBtn.className = 'btn btn-sm btn-primary';
  toTextBtn.textContent = 'A texto';
  toTextBtn.title = 'Convertir escritura a texto a máquina';
  toTextBtn.addEventListener('click', () => convertSelectionToText(toTextBtn));

  const dupBtn = document.createElement('button');
  dupBtn.type = 'button';
  dupBtn.className = 'btn btn-sm';
  dupBtn.textContent = 'Duplicar';
  dupBtn.addEventListener('click', duplicateSelection);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-sm btn-bad';
  delBtn.textContent = 'Borrar';
  delBtn.addEventListener('click', deleteSelection);

  bar.append(swatchesWrap, toTextBtn, dupBtn, delBtn);
  selection.view.stage.appendChild(bar);
  actionBar = bar;
}

function positionActionBar() {
  if (!selection) return;
  if (!actionBar || actionBar.parentElement !== selection.view.stage) {
    createActionBar();
  }
  if (!actionBar) return;

  const { view, bounds } = selection;
  const centerX = ((bounds.x0 + bounds.x1) * 0.5) * view.w;
  const topY = bounds.y0 * view.h;
  const bottomY = bounds.y1 * view.h;

  const barHeight = 40;
  const top = topY > barHeight + 12 ? topY - barHeight - 8 : Math.min(view.h - barHeight - 8, bottomY + 8);
  const clampedLeft = Math.min(view.w - 140, Math.max(140, centerX));

  actionBar.style.left = `${Math.round(clampedLeft)}px`;
  actionBar.style.top = `${Math.max(8, Math.round(top))}px`;
}

export function selectStrokesInPolygon(view, polygon) {
  clearLassoSelection();
  if (!polygon || polygon.length < 3) return false;

  const note = getNote();
  if (!note) return false;
  const page = note.pages[view.index];
  if (!page || !page.strokes.length) return false;

  const picked = [];
  for (const stroke of page.strokes) {
    const pts = stroke.points || [];
    if (!pts.length) continue;
    let insideCount = 0;
    const step = Math.max(1, Math.floor(pts.length / 20));
    let sampled = 0;
    for (let i = 0; i < pts.length; i += step) {
      sampled++;
      if (pointInPolygon(pts[i].x, pts[i].y, polygon)) insideCount++;
    }
    if (insideCount > 0 && insideCount >= sampled * 0.45) {
      picked.push(stroke);
    }
  }

  if (!picked.length) {
    lassoCallbacks.clearActive(view);
    return false;
  }

  selection = {
    view,
    pageIndex: view.index,
    strokes: picked,
    bounds: computeBounds(picked),
  };

  drawSelectionOverlay();
  return true;
}

export function translateActiveSelection(dx, dy) {
  if (!selection) return { dx: 0, dy: 0 };
  const note = getNote();
  if (!note) return { dx: 0, dy: 0 };

  // Clamping para no sacar los trazos fuera de la página
  const actualDx = Math.max(-selection.bounds.x0, Math.min(1 - selection.bounds.x1, dx));
  const actualDy = Math.max(-selection.bounds.y0, Math.min(1 - selection.bounds.y1, dy));

  for (const stroke of selection.strokes) {
    for (const pt of stroke.points || []) {
      pt.x = Math.min(1, Math.max(0, pt.x + actualDx));
      pt.y = Math.min(1, Math.max(0, pt.y + actualDy));
    }
    lassoCallbacks.invalidateStrokeBounds(stroke);
  }

  selection.bounds = computeBounds(selection.strokes);
  lassoCallbacks.redrawStrokes(selection.view, note.pages[selection.pageIndex]);
  drawSelectionOverlay();
  return { dx: actualDx, dy: actualDy };
}

export function commitSelectionMove(totalDx, totalDy) {
  if (!selection) return;
  if (Math.hypot(totalDx, totalDy) < 1e-4) return;
  const note = getNote();
  if (!note) return;

  const ops = selection.strokes.map((s) => ({ t: 'm', s, dx: totalDx, dy: totalDy }));
  pushAction(note, { page: selection.pageIndex, ops });
  lassoCallbacks.onNoteDirty(note);
}

export function applyColorToActiveLasso(color) {
  if (state.tool === 'lasso' && selection) {
    recolorSelection(color);
    return true;
  }
  return false;
}
