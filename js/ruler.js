import { el } from './dom.js';

const RULER_THICKNESS = 52;
const SNAP_DISTANCE_PX = 28;
const SNAP_ANGLES = [0, 15, 30, 45, 60, 90, 120, 135, 150, 180, -15, -30, -45, -60, -90, -120, -135, -150, -180];
const ANGLE_SNAP_TOLERANCE = 2.6;

const rulerState = {
  visible: false,
  cx: 0,
  cy: 0,
  angleDeg: 0,
  length: 420,
};

let overlayEl = null;
let bodyEl = null;
let ticksCanvas = null;
let angleLabelEl = null;
let onToggleCallback = null;

function normalizeAngle(deg) {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  for (const snap of SNAP_ANGLES) {
    if (Math.abs(a - snap) <= ANGLE_SNAP_TOLERANCE) {
      a = snap;
      break;
    }
  }
  return Math.round(a * 10) / 10;
}

function getViewportRect() {
  return el.scroll.getBoundingClientRect();
}

function clampCenter() {
  const rect = getViewportRect();
  const padX = Math.min(rulerState.length * 0.35, rect.width * 0.45);
  const padY = 32;
  rulerState.cx = Math.min(rect.right - padX, Math.max(rect.left + padX, rulerState.cx));
  rulerState.cy = Math.min(rect.bottom - padY, Math.max(rect.top + padY, rulerState.cy));
}

function drawTicks() {
  if (!ticksCanvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = rulerState.length;
  const h = RULER_THICKNESS;
  ticksCanvas.width = Math.round(w * dpr);
  ticksCanvas.height = Math.round(h * dpr);
  ticksCanvas.style.width = `${w}px`;
  ticksCanvas.style.height = `${h}px`;

  const ctx = ticksCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pxPerMm = 3.78;
  const totalMm = Math.floor((w - 28) / pxPerMm);
  const startX = (w - totalMm * pxPerMm) * 0.5;

  ctx.strokeStyle = 'rgba(212, 190, 148, 0.58)';
  ctx.fillStyle = 'rgba(252, 251, 248, 0.55)';
  ctx.font = '600 9px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';

  for (let mm = 0; mm <= totalMm; mm++) {
    const x = Math.round(startX + mm * pxPerMm) + 0.5;
    const isCm = mm % 10 === 0;
    const isHalf = mm % 5 === 0;
    const len = isCm ? 11 : isHalf ? 7 : 4;

    ctx.lineWidth = isCm ? 1.2 : 0.8;
    // Borde superior
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, len);
    ctx.stroke();

    // Borde inferior
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x, h - len);
    ctx.stroke();

    if (isCm && mm > 0 && mm < totalMm) {
      const cm = mm / 10;
      if (Math.abs(x - w * 0.5) > 58) {
        ctx.fillText(String(cm), x, 20);
      }
    }
  }
}

function syncRulerTransform() {
  if (!bodyEl) return;
  bodyEl.style.width = `${rulerState.length}px`;
  bodyEl.style.height = `${RULER_THICKNESS}px`;
  bodyEl.style.transform = `translate3d(${Math.round(rulerState.cx - rulerState.length / 2)}px, ${Math.round(rulerState.cy - RULER_THICKNESS / 2)}px, 0) rotate(${rulerState.angleDeg}deg)`;
  if (angleLabelEl) {
    const shown = Math.abs(rulerState.angleDeg) < 0.05 ? 0 : rulerState.angleDeg;
    angleLabelEl.textContent = `${shown}°`;
  }
}

function buildRulerDom() {
  if (overlayEl) return;

  overlayEl = document.createElement('div');
  overlayEl.id = 'ruler-overlay';
  overlayEl.className = 'ruler-overlay hidden';

  bodyEl = document.createElement('div');
  bodyEl.className = 'ruler-body';
  bodyEl.setAttribute('role', 'region');
  bodyEl.setAttribute('aria-label', 'Regla interactiva');

  ticksCanvas = document.createElement('canvas');
  ticksCanvas.className = 'ruler-ticks';

  const leftHandle = document.createElement('button');
  leftHandle.type = 'button';
  leftHandle.className = 'ruler-handle ruler-handle-left';
  leftHandle.title = 'Arrastrá para rotar';
  leftHandle.setAttribute('aria-label', 'Rotar regla desde extremo izquierdo');
  leftHandle.textContent = '⟳';

  const rightHandle = document.createElement('button');
  rightHandle.type = 'button';
  rightHandle.className = 'ruler-handle ruler-handle-right';
  rightHandle.title = 'Arrastrá para rotar';
  rightHandle.setAttribute('aria-label', 'Rotar regla desde extremo derecho');
  rightHandle.textContent = '⟳';

  const centerBar = document.createElement('div');
  centerBar.className = 'ruler-center';

  const rotLeftBtn = document.createElement('button');
  rotLeftBtn.type = 'button';
  rotLeftBtn.className = 'ruler-mini-btn';
  rotLeftBtn.title = 'Rotar -15°';
  rotLeftBtn.setAttribute('aria-label', 'Rotar regla menos 15 grados');
  rotLeftBtn.textContent = '−15°';
  rotLeftBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    rulerState.angleDeg = normalizeAngle(rulerState.angleDeg - 15);
    syncRulerTransform();
  });

  angleLabelEl = document.createElement('button');
  angleLabelEl.type = 'button';
  angleLabelEl.className = 'ruler-angle';
  angleLabelEl.title = 'Restablecer a 0°';
  angleLabelEl.textContent = '0°';
  angleLabelEl.addEventListener('click', (e) => {
    e.stopPropagation();
    rulerState.angleDeg = 0;
    syncRulerTransform();
  });

  const rotRightBtn = document.createElement('button');
  rotRightBtn.type = 'button';
  rotRightBtn.className = 'ruler-mini-btn';
  rotRightBtn.title = 'Rotar +15°';
  rotRightBtn.setAttribute('aria-label', 'Rotar regla más 15 grados');
  rotRightBtn.textContent = '+15°';
  rotRightBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    rulerState.angleDeg = normalizeAngle(rulerState.angleDeg + 15);
    syncRulerTransform();
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ruler-mini-btn ruler-close-btn';
  closeBtn.title = 'Ocultar regla';
  closeBtn.setAttribute('aria-label', 'Ocultar regla');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    hideRuler();
  });

  centerBar.append(rotLeftBtn, angleLabelEl, rotRightBtn, closeBtn);
  bodyEl.append(ticksCanvas, leftHandle, centerBar, rightHandle);
  overlayEl.appendChild(bodyEl);
  document.body.appendChild(overlayEl);

  /* Interacción: arrastrar cuerpo para mover o arrastrar extremos para rotar */
  let mode = null; // 'move' | 'rotate'
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let startPointerAngle = 0;
  let startRulerAngle = 0;
  let activePtr = null;

  const stopControlsProp = (btn) => {
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
  };
  [rotLeftBtn, angleLabelEl, rotRightBtn, closeBtn].forEach(stopControlsProp);

  const beginRotate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    mode = 'rotate';
    activePtr = event.pointerId;
    startPointerAngle = Math.atan2(event.clientY - rulerState.cy, event.clientX - rulerState.cx);
    startRulerAngle = rulerState.angleDeg;
    try {
      bodyEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignorar
    }
  };

  leftHandle.addEventListener('pointerdown', beginRotate);
  rightHandle.addEventListener('pointerdown', beginRotate);

  bodyEl.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    mode = 'move';
    activePtr = event.pointerId;
    dragOffsetX = event.clientX - rulerState.cx;
    dragOffsetY = event.clientY - rulerState.cy;
    try {
      bodyEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignorar
    }
  });

  bodyEl.addEventListener('pointermove', (event) => {
    if (!mode || event.pointerId !== activePtr) return;
    event.preventDefault();
    if (mode === 'move') {
      rulerState.cx = event.clientX - dragOffsetX;
      rulerState.cy = event.clientY - dragOffsetY;
      clampCenter();
      syncRulerTransform();
    } else if (mode === 'rotate') {
      const curAngle = Math.atan2(event.clientY - rulerState.cy, event.clientX - rulerState.cx);
      const deltaDeg = ((curAngle - startPointerAngle) * 180) / Math.PI;
      rulerState.angleDeg = normalizeAngle(startRulerAngle + deltaDeg);
      syncRulerTransform();
    }
  });

  const endDrag = (event) => {
    if (event.pointerId !== activePtr) return;
    mode = null;
    activePtr = null;
    if (bodyEl.hasPointerCapture(event.pointerId)) {
      try {
        bodyEl.releasePointerCapture(event.pointerId);
      } catch {
        // Ignorar
      }
    }
  };

  bodyEl.addEventListener('pointerup', endDrag);
  bodyEl.addEventListener('pointercancel', endDrag);

  /* Soporte de giro con 2 dedos directamente sobre la regla en pantallas táctiles */
  let touchStartAngle = 0;
  let touchBaseRulerAngle = 0;
  let touchLastMid = null;

  bodyEl.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length === 2) {
        event.stopPropagation();
        mode = null;
        const [t0, t1] = event.touches;
        touchStartAngle = Math.atan2(t1.clientY - t0.clientY, t1.clientX - t0.clientX);
        touchBaseRulerAngle = rulerState.angleDeg;
        touchLastMid = { x: (t0.clientX + t1.clientX) / 2, y: (t0.clientY + t1.clientY) / 2 };
      }
    },
    { passive: true },
  );

  bodyEl.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length === 2 && touchLastMid) {
        event.preventDefault();
        event.stopPropagation();
        const [t0, t1] = event.touches;
        const mid = { x: (t0.clientX + t1.clientX) / 2, y: (t0.clientY + t1.clientY) / 2 };
        const angle = Math.atan2(t1.clientY - t0.clientY, t1.clientX - t0.clientX);
        rulerState.cx += mid.x - touchLastMid.x;
        rulerState.cy += mid.y - touchLastMid.y;
        touchLastMid = mid;
        rulerState.angleDeg = normalizeAngle(
          touchBaseRulerAngle + ((angle - touchStartAngle) * 180) / Math.PI,
        );
        clampCenter();
        syncRulerTransform();
      }
    },
    { passive: false },
  );

  bodyEl.addEventListener('touchend', (event) => {
    if (event.touches.length < 2) touchLastMid = null;
  });

  window.addEventListener('resize', () => {
    if (!rulerState.visible) return;
    const rect = getViewportRect();
    rulerState.length = Math.round(Math.min(520, Math.max(250, rect.width * 0.72)));
    clampCenter();
    drawTicks();
    syncRulerTransform();
  });
}

export function onRulerToggle(fn) {
  onToggleCallback = fn;
}

export function isRulerVisible() {
  return rulerState.visible;
}

export function showRuler() {
  buildRulerDom();
  const rect = getViewportRect();
  rulerState.length = Math.round(Math.min(520, Math.max(250, rect.width * 0.72)));
  if (!rulerState.visible) {
    rulerState.cx = rect.left + rect.width * 0.5;
    rulerState.cy = rect.top + rect.height * 0.42;
  }
  rulerState.visible = true;
  clampCenter();
  drawTicks();
  syncRulerTransform();
  overlayEl.classList.remove('hidden');
  if (onToggleCallback) onToggleCallback(true);
}

export function hideRuler() {
  rulerState.visible = false;
  if (overlayEl) overlayEl.classList.add('hidden');
  if (onToggleCallback) onToggleCallback(false);
}

export function toggleRuler() {
  if (rulerState.visible) hideRuler();
  else showRuler();
}

/* ===== Ajuste magnético del trazo a los bordes de la regla ===== */

function toRulerLocal(clientX, clientY) {
  const rad = (-rulerState.angleDeg * Math.PI) / 180;
  const dx = clientX - rulerState.cx;
  const dy = clientY - rulerState.cy;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    u: dx * cos - dy * sin,
    v: dx * sin + dy * cos,
  };
}

function fromRulerLocal(u, v) {
  const rad = (rulerState.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    clientX: rulerState.cx + u * cos - v * sin,
    clientY: rulerState.cy + u * sin + v * cos,
  };
}

/**
 * Si el punto inicial está cerca del borde superior o inferior de la regla, devuelve 'top' o 'bottom'.
 */
export function detectRulerEdge(clientX, clientY) {
  if (!rulerState.visible) return null;
  const { u, v } = toRulerLocal(clientX, clientY);
  const halfLen = rulerState.length * 0.5;
  const halfThick = RULER_THICKNESS * 0.5;

  if (Math.abs(u) > halfLen + 26) return null;
  if (Math.abs(v + halfThick) <= SNAP_DISTANCE_PX) return 'top';
  if (Math.abs(v - halfThick) <= SNAP_DISTANCE_PX) return 'bottom';
  return null;
}

/**
 * Proyecta un punto de pantalla exactamente sobre el borde elegido de la regla.
 */
export function snapClientPointToRuler(clientX, clientY, edge) {
  if (!rulerState.visible || !edge) return { clientX, clientY };
  const { u } = toRulerLocal(clientX, clientY);
  const halfLen = rulerState.length * 0.5;
  const halfThick = RULER_THICKNESS * 0.5;
  const clampedU = Math.min(halfLen, Math.max(-halfLen, u));
  const edgeV = edge === 'top' ? -halfThick - 2 : halfThick + 2;
  return fromRulerLocal(clampedU, edgeV);
}
