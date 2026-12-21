import { toast } from './dom.js';
import { pushAction } from './history.js';
import { getNote, state } from './state.js';
import { createId, isHighlighterTool } from './utils.js';

const AUTO_CONVERT_DELAY_MS = 1150;
const APPEND_WINDOW_MS = 15000;
const GOOGLE_HWR_URL =
  'https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8';
const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js';

let hooks = {
  redrawStrokes: () => {},
  renderElements: () => {},
  onNoteDirty: () => {},
  onStatusChange: () => {},
};

let nativeRecognizerPromise = null;
let tesseractWorkerPromise = null;

// Estado de la cola en vivo ("Lápiz a texto")
let pendingView = null;
let pendingPageIdx = null;
let pendingStrokes = [];
let convertTimer = null;
let isConverting = false;

// Último cuadro de texto creado por auto-conversión (para unir palabras seguidas en la misma línea)
let lastAutoTarget = null; // { noteId, pageIdx, element, ts }

export function configureHandwriting(nextHooks) {
  hooks = { ...hooks, ...nextHooks };
}

export function isScribblePenTool(tool) {
  return tool === 'pen-pressure' || tool === 'pen-uniform' || tool === 'pen-uniform-2';
}

export function getPendingScribbleCount() {
  return pendingStrokes.length;
}

function notifyStatus(phase = 'idle') {
  hooks.onStatusChange({
    active: Boolean(state.scribbleToText),
    pending: pendingStrokes.length,
    converting: isConverting || phase === 'converting',
  });
}

/* ===== Utilidades geométricas de trazos ===== */

function strokeBounds(stroke) {
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const pt of stroke.points || []) {
    if (pt.x < x0) x0 = pt.x;
    if (pt.y < y0) y0 = pt.y;
    if (pt.x > x1) x1 = pt.x;
    if (pt.y > y1) y1 = pt.y;
  }
  return { x0, y0, x1, y1, cy: (y0 + y1) * 0.5, h: Math.max(0.008, y1 - y0) };
}

function combinedBounds(strokes) {
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const s of strokes) {
    for (const pt of s.points || []) {
      if (pt.x < x0) x0 = pt.x;
      if (pt.y < y0) y0 = pt.y;
      if (pt.x > x1) x1 = pt.x;
      if (pt.y > y1) y1 = pt.y;
    }
  }
  return {
    x0: Math.max(0, x0),
    y0: Math.max(0, y0),
    x1: Math.min(1, x1),
    y1: Math.min(1, y1),
  };
}

function groupStrokesIntoLines(strokes) {
  if (strokes.length <= 1) return [strokes];

  const items = strokes.map((s, idx) => ({ stroke: s, idx, b: strokeBounds(s) }));
  const sorted = items.toSorted((a, b) => a.b.cy - b.b.cy || a.b.x0 - b.b.x0);
  const lines = [];

  for (const item of sorted) {
    let targetLine = null;
    for (const line of lines) {
      const overlap = Math.min(line.y1, item.b.y1) - Math.max(line.y0, item.b.y0);
      const minH = Math.max(0.012, Math.min(line.y1 - line.y0, item.b.h));
      const verticalGap = Math.abs(item.b.cy - (line.y0 + line.y1) * 0.5);
      // Misma línea si solapa verticalmente o si está muy cerca (ej. punto de la "i" o tilde)
      if (overlap > -minH * 0.35 || verticalGap < Math.max(0.024, minH * 0.9)) {
        targetLine = line;
        break;
      }
    }
    if (!targetLine) {
      lines.push({
        items: [item],
        y0: item.b.y0,
        y1: item.b.y1,
      });
    } else {
      targetLine.items.push(item);
      targetLine.y0 = Math.min(targetLine.y0, item.b.y0);
      targetLine.y1 = Math.max(targetLine.y1, item.b.y1);
    }
  }

  lines.sort((a, b) => a.y0 - b.y0);
  // Dentro de cada línea, conservar el orden original de trazado para máxima precisión
  return lines.map((line) => line.items.sort((a, b) => a.idx - b.idx).map((it) => it.stroke));
}

function estimateFontSize(lines, pageAspect) {
  const heights = lines.map((line) => {
    const b = combinedBounds(line);
    return b.y1 - b.y0;
  });
  const avgLineNormH = heights.reduce((acc, v) => acc + v, 0) / Math.max(1, heights.length);
  // fontSize en elements.js es relativo a view.w; convertir altura relativa a view.h -> view.w
  const est = (avgLineNormH / Math.max(0.4, pageAspect)) * 0.72;
  return Math.min(0.046, Math.max(0.022, est));
}

function dominantStrokeColor(strokes) {
  const counts = new Map();
  for (const s of strokes) {
    if (!s.color || isHighlighterTool(s.tool)) continue;
    counts.set(s.color, (counts.get(s.color) || 0) + 1);
  }
  let best = state.color || '#1C1B19';
  let bestCount = 0;
  for (const [hex, count] of counts.entries()) {
    if (count > bestCount) {
      best = hex;
      bestCount = count;
    }
  }
  return best === '#facc15' ? '#1C1B19' : best;
}

/* ===== Nivel 1: Web Handwriting Recognition API nativa del navegador ===== */

async function getNativeRecognizer() {
  if (typeof navigator === 'undefined' || typeof navigator.createHandwritingRecognizer !== 'function') {
    return null;
  }
  if (!nativeRecognizerPromise) {
    nativeRecognizerPromise = (async () => {
      try {
        if (typeof navigator.queryHandwritingRecognizer === 'function') {
          const support = await navigator.queryHandwritingRecognizer({ languages: ['es'] });
          if (!support) return null;
        }
        return await navigator.createHandwritingRecognizer({ languages: ['es'] });
      } catch {
        return null;
      }
    })();
  }
  return nativeRecognizerPromise;
}

async function recognizeLineNative(strokes, width, height) {
  const recognizer = await getNativeRecognizer();
  if (!recognizer || typeof window.HandwritingStroke !== 'function') return null;

  try {
    const drawing = recognizer.startDrawing({
      recognitionType: 'text',
      inputType: 'pen',
      alternatives: 1,
    });
    let t = 0;
    for (const stroke of strokes) {
      const hwStroke = new window.HandwritingStroke();
      for (const pt of stroke.points || []) {
        hwStroke.addPoint({ x: pt.x * width, y: pt.y * height, t });
        t += 12;
      }
      drawing.addStroke(hwStroke);
      t += 60;
    }
    const predictions = await drawing.getPrediction();
    drawing.clear();
    const text = predictions?.[0]?.text?.trim() || '';
    return text || null;
  } catch {
    return null;
  }
}

/* ===== Nivel 2: Reconocimiento por trayectoria de trazos (Google Input Tools IME) ===== */

async function recognizeLineOnline(strokes, width, height) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  const b = combinedBounds(strokes);
  const bw = Math.max(120, Math.round((b.x1 - b.x0) * width * 1.25));
  const bh = Math.max(80, Math.round((b.y1 - b.y0) * height * 1.35));
  const originX = b.x0 * width;
  const originY = b.y0 * height;

  const ink = [];
  let t = 0;
  for (const stroke of strokes) {
    const pts = stroke.points || [];
    if (!pts.length) continue;
    const xs = [];
    const ys = [];
    const ts = [];
    // Submuestrear si el trazo tiene demasiados puntos para mantener el payload liviano
    const step = Math.max(1, Math.floor(pts.length / 80));
    for (let i = 0; i < pts.length; i += step) {
      xs.push(Math.round(pts[i].x * width - originX + 12));
      ys.push(Math.round(pts[i].y * height - originY + 12));
      ts.push(t);
      t += 15;
    }
    const last = pts[pts.length - 1];
    xs.push(Math.round(last.x * width - originX + 12));
    ys.push(Math.round(last.y * height - originY + 12));
    ts.push(t);
    t += 80;
    ink.push([xs, ys, ts]);
  }

  if (!ink.length) return null;

  try {
    const res = await fetch(GOOGLE_HWR_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(4500),
      body: JSON.stringify({
        options: 'enable_pre_space',
        requests: [
          {
            writing_guide: { writing_area_width: bw, writing_area_height: bh },
            ink,
            language: 'es',
          },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.[0] !== 'SUCCESS') return null;
    const candidate = data?.[1]?.[0]?.[1]?.[0];
    return typeof candidate === 'string' ? candidate.trim() : null;
  } catch {
    return null;
  }
}

/* ===== Nivel 3: Respaldo local en el navegador con Tesseract.js (WASM) ===== */

function renderStrokesToOcrCanvas(strokes, width, height) {
  const b = combinedBounds(strokes);
  const rawW = Math.max(40, (b.x1 - b.x0) * width);
  const rawH = Math.max(24, (b.y1 - b.y0) * height);
  const scale = Math.min(3, Math.max(1.5, 96 / rawH));
  const pad = 28;

  const canvas = document.createElement('canvas');
  canvas.width = Math.min(1800, Math.round(rawW * scale + pad * 2));
  canvas.height = Math.min(1200, Math.round(rawH * scale + pad * 2));
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#000000';
  ctx.fillStyle = '#000000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2.6, Math.min(5.5, 3.2 * (scale / 1.8)));

  const offsetX = b.x0 * width;
  const offsetY = b.y0 * height;

  for (const stroke of strokes) {
    const pts = stroke.points || [];
    if (!pts.length) continue;
    if (pts.length === 1) {
      const x = (pts[0].x * width - offsetX) * scale + pad;
      const y = (pts[0].y * height - offsetY) * scale + pad;
      ctx.beginPath();
      ctx.arc(x, y, ctx.lineWidth * 0.6, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo((pts[0].x * width - offsetX) * scale + pad, (pts[0].y * height - offsetY) * scale + pad);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo((pts[i].x * width - offsetX) * scale + pad, (pts[i].y * height - offsetY) * scale + pad);
    }
    ctx.stroke();
  }
  return canvas;
}

async function getTesseractWorker() {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = (async () => {
      toast('Cargando motor OCR local (solo la primera vez)…', 3500);
      const mod = await import(/* @vite-ignore */ TESSERACT_CDN);
      const createWorker = mod.createWorker || mod.default?.createWorker;
      if (typeof createWorker !== 'function') {
        throw new Error('No se encontró createWorker en Tesseract.js');
      }
      const worker = await createWorker('spa');
      return worker;
    })().catch((err) => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

async function recognizeWithTesseract(strokes, width, height) {
  try {
    const worker = await getTesseractWorker();
    const canvas = renderStrokesToOcrCanvas(strokes, width, height);
    const result = await worker.recognize(canvas);
    const cleaned = (result?.data?.text || '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return cleaned || null;
  } catch {
    return null;
  }
}

/* ===== Reconocimiento unificado ===== */

export async function recognizeHandwriting(strokes, width = 800, height = 1130) {
  const penStrokes = (strokes || []).filter((s) => s?.points?.length && !isHighlighterTool(s.tool));
  if (!penStrokes.length) return { text: '', engine: 'none' };

  // Permitir override limpio para pruebas automatizadas sin red externa
  if (typeof window !== 'undefined' && typeof window.__trazoMockRecognize === 'function') {
    const mocked = await window.__trazoMockRecognize(penStrokes, width, height);
    return { text: String(mocked || '').trim(), engine: 'mock' };
  }

  const lines = groupStrokesIntoLines(penStrokes);

  // 1) Web Handwriting Recognition API nativa
  const nativeLines = [];
  let nativeOk = true;
  for (const line of lines) {
    const txt = await recognizeLineNative(line, width, height);
    if (!txt) {
      nativeOk = false;
      break;
    }
    nativeLines.push(txt);
  }
  if (nativeOk && nativeLines.length) {
    return { text: nativeLines.join('\n'), engine: 'native' };
  }

  // 2) Reconocimiento por trayectoria de trazos online (Google Input Tools IME)
  const onlineLines = [];
  let onlineOk = true;
  for (const line of lines) {
    const txt = await recognizeLineOnline(line, width, height);
    if (!txt) {
      onlineOk = false;
      break;
    }
    onlineLines.push(txt);
  }
  if (onlineOk && onlineLines.length) {
    return { text: onlineLines.join('\n'), engine: 'online' };
  }

  // 3) Respaldo local OCR con Tesseract.js
  const localText = await recognizeWithTesseract(penStrokes, width, height);
  if (localText) {
    return { text: localText, engine: 'tesseract' };
  }

  return { text: '', engine: 'none' };
}

/* ===== Reemplazo atómico de trazos a cuadro de texto tipográfico ===== */

function canAppendToLastAutoBox(note, pageIdx, bounds) {
  if (!lastAutoTarget) return false;
  if (lastAutoTarget.noteId !== note.id || lastAutoTarget.pageIdx !== pageIdx) return false;
  if (Date.now() - lastAutoTarget.ts > APPEND_WINDOW_MS) return false;

  const page = note.pages[pageIdx];
  const el = lastAutoTarget.element;
  if (!page || !Array.isArray(page.elements) || !page.elements.includes(el)) return false;

  const sameLineRight =
    bounds.x0 >= el.x - 0.02 &&
    bounds.x0 <= el.x + el.w + 0.16 &&
    Math.abs(bounds.y0 - el.y) < Math.max(0.055, el.h * 0.85);

  const nextLineBelow =
    Math.abs(bounds.x0 - el.x) < 0.16 &&
    bounds.y0 >= el.y + el.h * 0.4 &&
    bounds.y0 <= el.y + el.h + 0.08;

  if (sameLineRight) return 'space';
  if (nextLineBelow) return 'newline';
  return false;
}

export async function convertStrokesToText(view, pageIdx, strokes, { allowAppend = false } = {}) {
  const note = getNote();
  if (!note || !view || !strokes?.length) return null;
  const page = note.pages[pageIdx];
  if (!page) return null;

  // Filtrar trazos que sigan existiendo en la página (por si el usuario borró o deshizo antes)
  const existingSet = new Set(page.strokes || []);
  const validStrokes = strokes.filter((s) => existingSet.has(s) && !isHighlighterTool(s.tool));
  if (!validStrokes.length) return null;

  const { text } = await recognizeHandwriting(validStrokes, view.w, view.h);
  if (!text) {
    return { converted: false, text: '' };
  }

  // Volver a verificar que los trazos siguen en la página tras el await
  const strokeSet = new Set(validStrokes);
  const ops = [];
  for (let i = page.strokes.length - 1; i >= 0; i--) {
    if (strokeSet.has(page.strokes[i])) {
      ops.push({ t: 'd', i, s: page.strokes[i] });
      page.strokes.splice(i, 1);
    }
  }
  if (!ops.length) return null;

  const bounds = combinedBounds(validStrokes);
  const lines = groupStrokesIntoLines(validStrokes);
  const pageAspect = view.w / Math.max(1, view.h);
  const fontSize = estimateFontSize(lines, pageAspect);
  const color = dominantStrokeColor(validStrokes);

  if (!Array.isArray(page.elements)) page.elements = [];

  const appendMode = allowAppend ? canAppendToLastAutoBox(note, pageIdx, bounds) : false;
  let resultElement = null;

  if (appendMode) {
    const targetEl = lastAutoTarget.element;
    const sep = appendMode === 'newline' ? '\n' : ' ';
    const before = {
      text: targetEl.text,
      w: targetEl.w,
      h: targetEl.h,
    };
    targetEl.text = `${targetEl.text}${sep}${text}`;
    targetEl.w = Math.min(1 - targetEl.x - 0.02, Math.max(targetEl.w, bounds.x1 - targetEl.x + 0.05));
    targetEl.h = Math.min(1 - targetEl.y - 0.02, Math.max(targetEl.h, bounds.y1 - targetEl.y + 0.03));
    const after = {
      text: targetEl.text,
      w: targetEl.w,
      h: targetEl.h,
    };
    ops.push({ t: 'em', el: targetEl, before, after });
    resultElement = targetEl;
    lastAutoTarget.ts = Date.now();
  } else {
    const lineCount = text.split('\n').length;
    const minW = Math.min(0.86, Math.max(0.2, bounds.x1 - bounds.x0 + 0.06, text.length * fontSize * 0.56));
    const minH = Math.min(0.6, Math.max(0.06, bounds.y1 - bounds.y0 + 0.025, lineCount * fontSize * pageAspect * 1.7));
    const x = Math.min(1 - minW - 0.02, Math.max(0.02, bounds.x0));
    const y = Math.min(1 - minH - 0.02, Math.max(0.02, bounds.y0 - 0.008));

    resultElement = {
      id: createId('el'),
      type: 'text',
      x,
      y,
      w: Math.min(1 - x - 0.02, minW),
      h: Math.min(1 - y - 0.02, minH),
      text,
      color,
      fontSize,
    };
    page.elements.push(resultElement);
    ops.push({ t: 'ea', el: resultElement });

    if (allowAppend) {
      lastAutoTarget = { noteId: note.id, pageIdx, element: resultElement, ts: Date.now() };
    }
  }

  pushAction(note, { page: pageIdx, ops });
  hooks.redrawStrokes(view, page);
  hooks.renderElements(view, page);
  hooks.onNoteDirty(note);

  return { converted: true, text, element: resultElement };
}

/* ===== Cola en vivo para modo "Lápiz a texto" ===== */

export function pauseScribbleTimer() {
  if (convertTimer) {
    clearTimeout(convertTimer);
    convertTimer = null;
  }
}

export function cancelScribbleQueue() {
  pauseScribbleTimer();
  pendingView = null;
  pendingPageIdx = null;
  pendingStrokes = [];
  isConverting = false;
  lastAutoTarget = null;
  notifyStatus('idle');
}

export function queueScribbleStroke(view, stroke) {
  if (!state.scribbleToText || !view || !stroke || !isScribblePenTool(stroke.tool)) return;

  // Si el usuario cambió de página, convertir primero los trazos pendientes de la página anterior
  if (pendingView && pendingPageIdx !== null && pendingPageIdx !== view.index && pendingStrokes.length) {
    flushScribbleQueue();
  }

  pendingView = view;
  pendingPageIdx = view.index;
  pendingStrokes.push(stroke);
  notifyStatus('pending');

  pauseScribbleTimer();
  convertTimer = setTimeout(() => {
    convertTimer = null;
    flushScribbleQueue();
  }, AUTO_CONVERT_DELAY_MS);
}

export async function flushScribbleQueue() {
  pauseScribbleTimer();
  if (isConverting || !pendingStrokes.length || !pendingView || pendingPageIdx === null) return null;

  const view = pendingView;
  const pageIdx = pendingPageIdx;
  const batch = pendingStrokes.splice(0, pendingStrokes.length);
  isConverting = true;
  notifyStatus('converting');

  try {
    const res = await convertStrokesToText(view, pageIdx, batch, { allowAppend: true });
    if (res && res.converted) {
      toast(`Convertido a texto: "${res.text.slice(0, 34)}${res.text.length > 34 ? '…' : ''}"`, 2000);
    } else if (res && !res.converted) {
      toast('No se reconoció texto (tus trazos siguen intactos)', 2200);
    }
    return res;
  } finally {
    isConverting = false;
    notifyStatus(pendingStrokes.length ? 'pending' : 'idle');
    // Si entraron nuevos trazos mientras reconocíamos, programar el siguiente lote
    if (pendingStrokes.length && state.scribbleToText) {
      convertTimer = setTimeout(() => {
        convertTimer = null;
        flushScribbleQueue();
      }, AUTO_CONVERT_DELAY_MS);
    }
  }
}
