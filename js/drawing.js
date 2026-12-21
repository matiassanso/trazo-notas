import { toast } from './dom.js';
import { pauseScribbleTimer, queueScribbleStroke } from './handwriting.js';
import { pushAction } from './history.js';
import {
  clearLassoSelection,
  commitSelectionMove,
  configureLasso,
  drawLassoPolygon,
  isPointInLassoBounds,
  selectStrokesInPolygon,
  translateActiveSelection,
} from './lasso.js';
import { detectRulerEdge, snapClientPointToRuler } from './ruler.js';
import { recognizeShape } from './shapes.js';
import { getNote, state } from './state.js';
import { isHighlighterTool } from './utils.js';

const ERASER_HIT_THRESHOLD = 0.022;
const HOLD_SHAPE_DELAY_MS = 450;
const HOLD_SHAPE_MAX_DRIFT = 0.014;
const bbCache = new WeakMap();

function isStraightPen(tool) {
  return tool === 'pen-straight';
}

function snapStraightEndpoints(p0, p1, width, height) {
  const x0 = p0.x * width;
  const y0 = p0.y * height;
  const x1 = p1.x * width;
  const y1 = p1.y * height;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);

  if (dy < Math.max(10, height * 0.012) && dx > 14) {
    return { x0, y0, x1, y1: y0 };
  }
  if (dx < Math.max(10, width * 0.012) && dy > 14) {
    return { x0, y0, x1: x0, y1 };
  }
  return { x0, y0, x1, y1 };
}

export function invalidateStrokeBounds(stroke) {
  bbCache.delete(stroke);
}

/* ===== Papel de fondo ===== */

export function drawPaper(ctx, width, height, template) {
  ctx.fillStyle = '#FCFBF8';
  ctx.fillRect(0, 0, width, height);
  if (!template || template === 'plain') return;

  const step = Math.max(18, width * 0.038);
  ctx.save();
  ctx.strokeStyle = 'rgba(28,27,25,.11)';
  ctx.fillStyle = 'rgba(28,27,25,.22)';
  ctx.lineWidth = 1;

  const drawLine = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  if (template === 'lined') {
    for (let y = step * 1.5; y < height - step * 0.5; y += step) {
      drawLine(0, y, width, y);
    }
  } else if (template === 'grid') {
    for (let y = step; y < height; y += step) drawLine(0, y, width, y);
    for (let x = step; x < width; x += step) drawLine(x, 0, x, height);
  } else if (template === 'dots') {
    for (let y = step; y < height; y += step) {
      for (let x = step; x < width; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

/* ===== Motor de tinta (polígono suave y estabilizador) ===== */

function softPressure(pressure) {
  if (!pressure || pressure <= 0) return 0.55;
  return Math.pow(Math.min(1, Math.max(0.05, pressure)), 0.45);
}

function isUniformPen(tool) {
  return tool === 'pen-uniform' || tool === 'pen-uniform-2';
}

function penWidth(tool, width, pressure, scale = 1) {
  const effectiveScale = scale || 1;
  const p = Math.min(1, Math.max(0.08, pressure || 0.55));
  if (isUniformPen(tool)) {
    return Math.max(1, width * 0.0028 * effectiveScale * (0.76 + p * 0.3));
  }
  return Math.max(0.85, width * 0.0045 * effectiveScale * (0.34 + p * 0.98));
}

function smoothPath(ctx, points, width, height) {
  ctx.moveTo(points[0].x * width, points[0].y * height);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) * 0.5 * width;
    const midY = (points[i].y + points[i + 1].y) * 0.5 * height;
    ctx.quadraticCurveTo(points[i].x * width, points[i].y * height, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x * width, last.y * height);
}

function beautifyStroke(stroke) {
  const pts = stroke.points;
  if (!pts || pts.length < 3 || isHighlighterTool(stroke.tool)) return;

  let cur = pts.map((p) => ({ x: p.x, y: p.y, pressure: p.pressure || 0.55 }));

  for (let pass = 0; pass < 2; pass++) {
    const next = [cur[0]];
    for (let i = 1; i < cur.length - 1; i++) {
      const a = cur[i - 1];
      const p = cur[i];
      const b = cur[i + 1];
      const v1x = p.x - a.x;
      const v1y = p.y - a.y;
      const v2x = b.x - p.x;
      const v2y = b.y - p.y;
      const d1 = Math.hypot(v1x, v1y);
      const d2 = Math.hypot(v2x, v2y);

      let weight = 0.5;
      if (d1 > 1e-6 && d2 > 1e-6) {
        const cos = (v1x * v2x + v1y * v2y) / (d1 * d2);
        if (cos < 0.25) weight = 0.12;
        else if (cos < 0.65) weight = 0.3;
      }

      next.push({
        x: p.x * (1 - weight) + (a.x + b.x) * 0.5 * weight,
        y: p.y * (1 - weight) + (a.y + b.y) * 0.5 * weight,
        pressure: p.pressure * 0.6 + (a.pressure + b.pressure) * 0.5 * 0.4,
      });
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }

  const n = cur.length;
  if (n >= 4) {
    cur[0].pressure = Math.max(0.18, cur[0].pressure * 0.58);
    cur[1].pressure = Math.max(0.26, cur[1].pressure * 0.82);
    cur[n - 2].pressure = Math.max(0.24, cur[n - 2].pressure * 0.78);
    cur[n - 1].pressure = Math.max(0.14, cur[n - 1].pressure * 0.45);
  }

  stroke.points = cur;
}

function drawInkPolygon(ctx, points, width, height, tool, widthScale) {
  const n = points.length;
  const left = new Array(n);
  const right = new Array(n);
  let lastNx = 0;
  let lastNy = 1;

  for (let i = 0; i < n; i++) {
    const p = points[i];
    const px = p.x * width;
    const py = p.y * height;
    const prev = points[i > 0 ? i - 1 : 0];
    const next = points[i < n - 1 ? i + 1 : n - 1];
    const tx = (next.x - prev.x) * width;
    const ty = (next.y - prev.y) * height;
    const len = Math.hypot(tx, ty);

    if (len > 1e-4) {
      lastNx = -ty / len;
      lastNy = tx / len;
    }

    const radius = penWidth(tool, width, p.pressure, widthScale) * 0.5;
    left[i] = [px + lastNx * radius, py + lastNy * radius];
    right[i] = [px - lastNx * radius, py - lastNy * radius];
  }

  ctx.fillStyle = ctx.strokeStyle;
  ctx.beginPath();
  ctx.moveTo(left[0][0], left[0][1]);
  for (let i = 1; i < n - 1; i++) {
    ctx.quadraticCurveTo(
      left[i][0],
      left[i][1],
      (left[i][0] + left[i + 1][0]) * 0.5,
      (left[i][1] + left[i + 1][1]) * 0.5,
    );
  }
  ctx.lineTo(left[n - 1][0], left[n - 1][1]);
  ctx.lineTo(right[n - 1][0], right[n - 1][1]);
  for (let i = n - 2; i > 0; i--) {
    ctx.quadraticCurveTo(
      right[i][0],
      right[i][1],
      (right[i][0] + right[i - 1][0]) * 0.5,
      (right[i][1] + right[i - 1][1]) * 0.5,
    );
  }
  ctx.lineTo(right[0][0], right[0][1]);
  ctx.closePath();
  ctx.fill();

  const r0 = penWidth(tool, width, points[0].pressure, widthScale) * 0.5;
  const r1 = penWidth(tool, width, points[n - 1].pressure, widthScale) * 0.5;
  ctx.beginPath();
  ctx.arc(points[0].x * width, points[0].y * height, r0, 0, Math.PI * 2);
  ctx.arc(points[n - 1].x * width, points[n - 1].y * height, r1, 0, Math.PI * 2);
  ctx.fill();
}

export function drawStroke(ctx, stroke, width, height) {
  const pts = stroke.points || [];
  if (!pts.length) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const widthScale = stroke.widthScale || 1;

  if (isHighlighterTool(stroke.tool)) {
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.36;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(12, width * 0.024 * Math.max(0.65, widthScale));
    ctx.beginPath();

    if (stroke.tool === 'highlighter-straight' && pts.length >= 2) {
      const p0 = pts[0];
      const p1 = pts[pts.length - 1];
      const y0 = p0.y * height;
      const y1 = p1.y * height;
      const snappedY =
        Math.abs(y1 - y0) < Math.max(12, height * 0.015) &&
        Math.abs(p1.x * width - p0.x * width) > 15
          ? y0
          : y1;
      ctx.moveTo(p0.x * width, y0);
      ctx.lineTo(p1.x * width, snappedY);
    } else if (pts.length === 1) {
      ctx.moveTo(pts[0].x * width, pts[0].y * height);
      ctx.lineTo(pts[0].x * width + 0.1, pts[0].y * height + 0.1);
    } else {
      smoothPath(ctx, pts, width, height);
    }

    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  if (pts.length === 1) {
    const radius = penWidth(stroke.tool, width, pts[0].pressure, widthScale) * 0.5;
    ctx.beginPath();
    ctx.arc(pts[0].x * width, pts[0].y * height, radius, 0, Math.PI * 2);
    ctx.fill();
  } else if (isStraightPen(stroke.tool)) {
    const { x0, y0, x1, y1 } = snapStraightEndpoints(pts[0], pts[pts.length - 1], width, height);
    ctx.lineWidth = penWidth('pen-uniform', width, 0.55, widthScale);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  } else if (isUniformPen(stroke.tool) && !state.stabilizer) {
    ctx.lineWidth = penWidth('pen-uniform', width, 0.55, widthScale);
    ctx.beginPath();
    smoothPath(ctx, pts, width, height);
    ctx.stroke();
  } else {
    drawInkPolygon(ctx, pts, width, height, stroke.tool, widthScale);
  }

  ctx.restore();
}

function drawIncremental(view, stroke) {
  const pts = stroke.points;
  const len = pts.length;
  if (len < 2) return;

  const { activeCtx: ctx, w, h, dpr } = view;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.strokeStyle = stroke.color;

  const cur = pts[len - 1];
  const prev = pts[len - 2];
  ctx.lineWidth = penWidth(stroke.tool, w, (cur.pressure + prev.pressure) * 0.5, stroke.widthScale);
  ctx.beginPath();

  if (len === 2) {
    ctx.moveTo(prev.x * w, prev.y * h);
    ctx.lineTo(cur.x * w, cur.y * h);
  } else {
    const older = pts[len - 3];
    ctx.moveTo((older.x + prev.x) * 0.5 * w, (older.y + prev.y) * 0.5 * h);
    ctx.quadraticCurveTo(prev.x * w, prev.y * h, (prev.x + cur.x) * 0.5 * w, (prev.y + cur.y) * 0.5 * h);
  }

  ctx.stroke();
  ctx.restore();
}

/**
 * Commit O(1): dibuja únicamente el nuevo trazo sobre la capa persistente de trazos
 * sin limpiar ni redibujar el resto de la página.
 */
export function appendStrokeToView(view, stroke) {
  if (!view.rendered || !stroke) return;
  const ctx = view.strokesCtx || view.strokesC.getContext('2d');
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  drawStroke(ctx, stroke, view.w, view.h);
}

export function redrawStrokes(view, pageData) {
  if (!view.rendered || !pageData) return;
  const ctx = view.strokesCtx || view.strokesC.getContext('2d');
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  ctx.clearRect(0, 0, view.w, view.h);
  for (const stroke of pageData.strokes || []) {
    drawStroke(ctx, stroke, view.w, view.h);
  }
}

export function clearActive(view) {
  view.activeCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  view.activeCtx.clearRect(0, 0, view.w, view.h);
}

/* ===== Detección de colisiones y borrador ===== */

function distToSegment(px, py, x1, y1, x2, y2) {
  const lenSq = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / lenSq));
  return Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
}

function strokeHit(stroke, point, threshold) {
  const pts = stroke.points || [];
  if (!pts.length) return true;

  let bb = bbCache.get(stroke);
  if (!bb || bb.n !== pts.length) {
    bb = { n: pts.length, x0: 1, y0: 1, x1: 0, y1: 0 };
    for (const p of pts) {
      bb.x0 = Math.min(bb.x0, p.x);
      bb.y0 = Math.min(bb.y0, p.y);
      bb.x1 = Math.max(bb.x1, p.x);
      bb.y1 = Math.max(bb.y1, p.y);
    }
    bbCache.set(stroke, bb);
  }

  if (
    point.x < bb.x0 - threshold ||
    point.x > bb.x1 + threshold ||
    point.y < bb.y0 - threshold ||
    point.y > bb.y1 + threshold
  ) {
    return false;
  }

  if (pts.length === 1) {
    return Math.hypot(pts[0].x - point.x, pts[0].y - point.y) < threshold;
  }

  if (stroke.tool === 'highlighter-straight' || isStraightPen(stroke.tool)) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    return distToSegment(point.x, point.y, a.x, a.y, b.x, b.y) < threshold;
  }

  for (let i = 1; i < pts.length; i++) {
    if (distToSegment(point.x, point.y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) < threshold) {
      return true;
    }
  }
  return false;
}

function eraseAtPoint(view, point, action, onNoteDirty) {
  const note = getNote();
  if (!note) return;

  const strokes = note.pages[view.index].strokes;
  let removed = false;
  for (let i = strokes.length - 1; i >= 0; i--) {
    if (strokeHit(strokes[i], point, ERASER_HIT_THRESHOLD)) {
      action.ops.push({ t: 'd', i, s: strokes[i] });
      strokes.splice(i, 1);
      removed = true;
    }
  }

  if (removed) {
    redrawStrokes(view, note.pages[view.index]);
    if (onNoteDirty) onNoteDirty(note);
  }
}

/* ===== Eventos de puntero sobre la hoja activa ===== */

export function attachDrawing(view, { onPageSelect, onNoteDirty }) {
  configureLasso({
    redrawStrokes,
    clearActive,
    invalidateStrokeBounds,
    onNoteDirty,
  });

  let drawing = false;
  let curStroke = null;
  let rect = null;
  let lastTime = 0;
  let smoothP = 0.55;
  let eraseAction = null;
  let activePtrId = null;

  // Hold-to-Shape state
  let holdTimer = null;
  let holdAnchor = null;
  let snappedShape = false;

  // Ruler magnetic edge lock
  let lockedRulerEdge = null;

  // rAF preview throttling
  let previewRaf = null;

  // Lasso state
  let lassoMode = null; // 'select' | 'drag' | null
  let lassoPolygon = [];
  let dragLastPt = null;
  let dragTotalDx = 0;
  let dragTotalDy = 0;

  const activeTouches = new Set();
  const canvas = view.activeC;

  const normalizeClient = (clientX, clientY, pointerType, pressure, bounds) => ({
    x: Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (clientY - bounds.top) / bounds.height)),
    pressure: pointerType === 'pen' ? (pressure > 0 ? pressure : 0.5) : 0.5,
  });

  const normalizeEvent = (event, bounds, edge = null) => {
    const pos = edge
      ? snapClientPointToRuler(event.clientX, event.clientY, edge)
      : { clientX: event.clientX, clientY: event.clientY };
    return normalizeClient(pos.clientX, pos.clientY, event.pointerType, event.pressure, bounds);
  };

  function clearHoldTimer() {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function scheduleHoldShapeCheck(pt) {
    clearHoldTimer();
    if (
      !state.autoShape ||
      state.scribbleToText ||
      !curStroke ||
      isHighlighterTool(curStroke.tool) ||
      isStraightPen(curStroke.tool) ||
      lockedRulerEdge ||
      snappedShape
    ) {
      return;
    }
    holdAnchor = { x: pt.x, y: pt.y };
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (!drawing || !curStroke || snappedShape) return;
      const shape = recognizeShape(curStroke.points, view.w, view.h);
      if (!shape) return;
      curStroke.points = shape.points;
      snappedShape = true;
      clearActive(view);
      view.activeCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      drawStroke(view.activeCtx, curStroke, view.w, view.h);
      toast(`Forma: ${shape.label}`, 1600);
    }, HOLD_SHAPE_DELAY_MS);
  }

  function schedulePreview(drawFn) {
    if (previewRaf !== null) return;
    previewRaf = requestAnimationFrame(() => {
      previewRaf = null;
      drawFn();
    });
  }

  function cancelPreview() {
    if (previewRaf !== null) {
      cancelAnimationFrame(previewRaf);
      previewRaf = null;
    }
  }

  function abortCurrent() {
    clearHoldTimer();
    cancelPreview();
    drawing = false;
    curStroke = null;
    snappedShape = false;
    holdAnchor = null;
    lockedRulerEdge = null;
    rect = null;
    eraseAction = null;
    lassoMode = null;
    lassoPolygon = [];
    dragLastPt = null;
    if (activePtrId !== null && canvas.hasPointerCapture(activePtrId)) {
      try {
        canvas.releasePointerCapture(activePtrId);
      } catch {
        // Ignorar
      }
    }
    activePtrId = null;
    clearActive(view);
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') {
      activeTouches.add(event.pointerId);
      if (state.palmOnly || state.tool === 'pan' || activeTouches.size >= 2 || state.twoFingerActive) {
        if (drawing) abortCurrent();
        return;
      }
    }

    if (!view.rendered || state.tool === 'pan' || state.tool === 'text') return;

    event.preventDefault();
    if (onPageSelect) onPageSelect(view.index);

    try {
      canvas.setPointerCapture(event.pointerId);
      activePtrId = event.pointerId;
    } catch {
      // Algunos navegadores móviles rechazan pointer capture en ciertos eventos
    }

    rect = canvas.getBoundingClientRect();
    drawing = true;

    if (state.tool === 'lasso') {
      const pt = normalizeEvent(event, rect);
      if (isPointInLassoBounds(view, pt)) {
        lassoMode = 'drag';
        dragLastPt = pt;
        dragTotalDx = 0;
        dragTotalDy = 0;
      } else {
        clearLassoSelection();
        lassoMode = 'select';
        lassoPolygon = [pt];
      }
      return;
    }

    clearLassoSelection();
    pauseScribbleTimer();
    lastTime = event.timeStamp || performance.now();

    if (state.tool === 'eraser') {
      const pt = normalizeEvent(event, rect);
      eraseAction = { page: view.index, ops: [] };
      eraseAtPoint(view, pt, eraseAction, onNoteDirty);
      return;
    }

    lockedRulerEdge = detectRulerEdge(event.clientX, event.clientY);
    const pt = normalizeEvent(event, rect, lockedRulerEdge);
    smoothP = softPressure(pt.pressure);
    pt.pressure = smoothP;

    snappedShape = false;
    curStroke = {
      tool: state.tool,
      color: state.color,
      widthScale: state.widthScale,
      points: [pt],
    };
    clearActive(view);
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!drawing) return;
    if (event.pointerType === 'touch' && (state.palmOnly || activeTouches.size >= 2 || state.twoFingerActive)) {
      abortCurrent();
      return;
    }

    event.preventDefault();
    const bounds = rect || canvas.getBoundingClientRect();

    if (state.tool === 'lasso') {
      const pt = normalizeEvent(event, bounds);
      if (lassoMode === 'drag' && dragLastPt) {
        const dx = pt.x - dragLastPt.x;
        const dy = pt.y - dragLastPt.y;
        dragLastPt = pt;
        const moved = translateActiveSelection(dx, dy);
        dragTotalDx += moved.dx;
        dragTotalDy += moved.dy;
      } else if (lassoMode === 'select') {
        const last = lassoPolygon[lassoPolygon.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.005) {
          lassoPolygon.push(pt);
          schedulePreview(() => drawLassoPolygon(view, lassoPolygon));
        }
      }
      return;
    }

    if (state.tool === 'eraser') {
      if (eraseAction) eraseAtPoint(view, normalizeEvent(event, bounds), eraseAction, onNoteDirty);
      return;
    }

    if (!curStroke) return;

    // Si ya encajó en forma geométrica, mantenerla limpia mientras siga sosteniendo
    if (snappedShape) return;

    const straightPen = isStraightPen(state.tool);
    if (straightPen) {
      const endPt = normalizeEvent(event, bounds, lockedRulerEdge);
      endPt.pressure = 0.55;
      if (curStroke.points.length === 1) curStroke.points.push(endPt);
      else curStroke.points[1] = endPt;

      schedulePreview(() => {
        if (!curStroke) return;
        clearActive(view);
        view.activeCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
        drawStroke(view.activeCtx, curStroke, view.w, view.h);
      });
      return;
    }

    const events = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
    const highlighter = isHighlighterTool(state.tool);
    let added = false;

    for (const ev of events) {
      const raw = normalizeEvent(ev, bounds, lockedRulerEdge);
      const pts = curStroke.points;
      const last = pts[pts.length - 1];
      const dist = Math.hypot(raw.x - last.x, raw.y - last.y);
      if (dist < 0.0011) continue;

      const now = ev.timeStamp || performance.now();
      const dt = Math.max(4, now - lastTime);
      lastTime = now;

      const alpha = !highlighter && !lockedRulerEdge && state.stabilizer ? 0.62 : 1;
      const x = last.x + (raw.x - last.x) * alpha;
      const y = last.y + (raw.y - last.y) * alpha;
      const velFactor = 1 - Math.min(1, (dist / dt) * 280) * 0.42;

      smoothP = lockedRulerEdge
        ? 0.55
        : smoothP * 0.65 + softPressure(raw.pressure) * (state.stabilizer ? velFactor : 1) * 0.35;
      const nextPt = { x, y, pressure: smoothP };
      pts.push(nextPt);
      added = true;

      if (!highlighter) {
        drawIncremental(view, curStroke);
        if (!lockedRulerEdge && (!holdAnchor || Math.hypot(x - holdAnchor.x, y - holdAnchor.y) > HOLD_SHAPE_MAX_DRIFT)) {
          scheduleHoldShapeCheck(nextPt);
        }
      }
    }

    if (highlighter && added) {
      schedulePreview(() => {
        if (!curStroke) return;
        clearActive(view);
        view.activeCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
        drawStroke(view.activeCtx, curStroke, view.w, view.h);
      });
    }
  });

  function finish(event) {
    if (event.pointerType === 'touch') activeTouches.delete(event.pointerId);
    if (!drawing) return;

    clearHoldTimer();
    cancelPreview();
    drawing = false;
    rect = null;

    if (canvas.hasPointerCapture(event.pointerId)) {
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignorar
      }
    }
    activePtrId = null;

    if (state.tool === 'lasso') {
      if (lassoMode === 'drag') {
        commitSelectionMove(dragTotalDx, dragTotalDy);
      } else if (lassoMode === 'select') {
        selectStrokesInPolygon(view, lassoPolygon);
      }
      lassoMode = null;
      lassoPolygon = [];
      dragLastPt = null;
      return;
    }

    const note = getNote();
    if (state.tool === 'eraser') {
      if (note && eraseAction) pushAction(note, eraseAction);
      eraseAction = null;
    } else if (curStroke && curStroke.points.length > 0 && note) {
      if (isStraightPen(curStroke.tool) && curStroke.points.length >= 2) {
        const { x0, y0, x1, y1 } = snapStraightEndpoints(
          curStroke.points[0],
          curStroke.points[curStroke.points.length - 1],
          view.w,
          view.h,
        );
        curStroke.points = [
          { x: x0 / view.w, y: y0 / view.h, pressure: 0.55 },
          { x: x1 / view.w, y: y1 / view.h, pressure: 0.55 },
        ];
      } else if (state.stabilizer && !snappedShape && !lockedRulerEdge) {
        beautifyStroke(curStroke);
      }

      const pageData = note.pages[view.index];
      pageData.strokes.push(curStroke);
      pushAction(note, { page: view.index, ops: [{ t: 'a', s: curStroke }] });
      appendStrokeToView(view, curStroke);
      if (onNoteDirty) onNoteDirty(note);
      if (state.scribbleToText && !snappedShape && !lockedRulerEdge) {
        queueScribbleStroke(view, curStroke);
      }
    }

    curStroke = null;
    snappedShape = false;
    holdAnchor = null;
    lockedRulerEdge = null;
    clearActive(view);
  }

  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', (event) => {
    if (event.pointerType === 'touch') activeTouches.delete(event.pointerId);
    abortCurrent();
  });
}
