/**
 * Reconocimiento liviano de formas geométricas (Hold-to-Shape estilo GoodNotes / Freenotes).
 * Opera en coordenadas normalizadas (0..1) y aspect ratio real de la página para evitar deformaciones.
 * Devuelve un nuevo array de puntos { x, y, pressure } compatible con el formato estándar de Trazo.
 */

function dist(a, b, aspect) {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

function pointToSegDist(p, a, b, aspect) {
  const ax = a.x * aspect;
  const ay = a.y;
  const bx = b.x * aspect;
  const by = b.y;
  const px = p.x * aspect;
  const py = p.y;
  const l2 = (bx - ax) ** 2 + (by - ay) ** 2;
  if (l2 < 1e-10) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2));
  return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
}

function averagePressure(pts) {
  let sum = 0;
  for (const p of pts) sum += p.pressure || 0.55;
  return Math.max(0.25, Math.min(0.85, sum / Math.max(1, pts.length)));
}

function sampleSegment(a, b, steps, pressure) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      pressure,
    });
  }
  return out;
}

function samplePolyline(vertices, pressure, stepsPerEdge = 10) {
  const out = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const seg = sampleSegment(vertices[i], vertices[i + 1], stepsPerEdge, pressure);
    if (i > 0) seg.shift();
    out.push(...seg);
  }
  return out;
}

function sampleEllipse(cx, cy, rx, ry, pressure, segments = 48) {
  const out = [];
  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    out.push({
      x: Math.min(1, Math.max(0, cx + Math.cos(angle) * rx)),
      y: Math.min(1, Math.max(0, cy + Math.sin(angle) * ry)),
      pressure,
    });
  }
  return out;
}

/**
 * Simplificación Ramer–Douglas–Peucker en coordenadas proporcionales.
 */
function rdp(pts, epsilon, aspect) {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let index = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];

  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegDist(pts[i], first, last, aspect);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }

  if (maxDist > epsilon) {
    const left = rdp(pts.slice(0, index + 1), epsilon, aspect);
    const right = rdp(pts.slice(index), epsilon, aspect);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/**
 * Detecta si los puntos forman una línea recta, círculo/elipse, triángulo o rectángulo.
 * @returns {{ type: string, label: string, points: Array<{x:number,y:number,pressure:number}> } | null}
 */
export function recognizeShape(pts, width, height) {
  if (!pts || pts.length < 6) return null;

  const aspect = width > 0 && height > 0 ? width / height : 1;
  const pressure = averagePressure(pts);

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let pathLen = 0;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += dist(pts[i - 1], p, aspect);
  }

  const diag = Math.hypot((maxX - minX) * aspect, maxY - minY);
  if (diag < 0.035 || pathLen < 0.04) return null;

  const start = pts[0];
  const end = pts[pts.length - 1];
  const endToEnd = dist(start, end, aspect);

  // 1. Línea recta (trazo abierto con baja desviación perpendicular)
  if (endToEnd > diag * 0.78 && pathLen / Math.max(endToEnd, 1e-6) < 1.2) {
    let maxDev = 0;
    for (const p of pts) {
      maxDev = Math.max(maxDev, pointToSegDist(p, start, end, aspect));
    }
    if (maxDev <= Math.max(0.015, endToEnd * 0.085)) {
      const dx = (end.x - start.x) * aspect;
      const dy = end.y - start.y;
      const angle = Math.abs(Math.atan2(dy, dx));
      const snapRad = (7 * Math.PI) / 180;

      let p1 = { x: end.x, y: end.y };
      if (angle < snapRad || Math.abs(angle - Math.PI) < snapRad) {
        p1 = { x: end.x, y: start.y };
      } else if (Math.abs(angle - Math.PI / 2) < snapRad) {
        p1 = { x: start.x, y: end.y };
      }

      return {
        type: 'line',
        label: 'Línea recta',
        points: sampleSegment(start, p1, 18, pressure),
      };
    }
  }

  // Solo formas cerradas a partir de acá
  const isClosed = endToEnd < Math.max(0.075, diag * 0.34);
  if (!isClosed) return null;

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const rx = (maxX - minX) * 0.5;
  const ry = (maxY - minY) * 0.5;
  if (rx < 0.012 || ry < 0.012) return null;

  // 2. Test de elipse / círculo: distancia normalizada al borde elíptico ≈ 1
  let ellipseErrSum = 0;
  for (const p of pts) {
    const nx = (p.x - cx) / rx;
    const ny = (p.y - cy) / ry;
    ellipseErrSum += Math.abs(Math.hypot(nx, ny) - 1);
  }
  const meanEllipseErr = ellipseErrSum / pts.length;

  // 3. Test de polígono mediante RDP
  const simplified = rdp(pts, diag * 0.07, aspect);
  // Quitar último vértice si coincide con el primero
  const vertices =
    simplified.length > 2 && dist(simplified[0], simplified[simplified.length - 1], aspect) < diag * 0.2
      ? simplified.slice(0, -1)
      : simplified;

  // Test de rectángulo alineado al eje (error respecto al bounding box)
  let rectErrSum = 0;
  for (const p of pts) {
    const dxMin = Math.abs(p.x - minX) * aspect;
    const dxMax = Math.abs(p.x - maxX) * aspect;
    const dyMin = Math.abs(p.y - minY);
    const dyMax = Math.abs(p.y - maxY);
    rectErrSum += Math.min(dxMin, dxMax, dyMin, dyMax);
  }
  const meanRectErr = rectErrSum / pts.length / diag;

  if (vertices.length === 3) {
    const closedTri = [vertices[0], vertices[1], vertices[2], vertices[0]];
    return {
      type: 'triangle',
      label: 'Triángulo',
      points: samplePolyline(closedTri, pressure, 12),
    };
  }

  if (meanRectErr < 0.055 && (vertices.length === 4 || vertices.length === 5) && meanRectErr < meanEllipseErr * 0.45) {
    const wPx = (maxX - minX) * aspect;
    const hPx = maxY - minY;
    let x0 = minX;
    let x1 = maxX;
    let y0 = minY;
    let y1 = maxY;

    // Snap a cuadrado si la proporción es muy cercana a 1:1
    if (Math.abs(wPx - hPx) / Math.max(wPx, hPx) < 0.14) {
      const side = (wPx + hPx) * 0.5;
      x0 = Math.max(0, cx - side / (2 * aspect));
      x1 = Math.min(1, cx + side / (2 * aspect));
      y0 = Math.max(0, cy - side / 2);
      y1 = Math.min(1, cy + side / 2);
    }

    const corners = [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ];
    return {
      type: 'rect',
      label: 'Rectángulo',
      points: samplePolyline(corners, pressure, 12),
    };
  }

  if (meanEllipseErr < 0.19) {
    const rxScaled = rx * aspect;
    const ryScaled = ry;
    const isCircle = Math.abs(rxScaled - ryScaled) / Math.max(rxScaled, ryScaled) < 0.16;
    const finalRx = isCircle ? ((rxScaled + ryScaled) * 0.5) / aspect : rx;
    const finalRy = isCircle ? (rxScaled + ryScaled) * 0.5 : ry;

    return {
      type: isCircle ? 'circle' : 'ellipse',
      label: isCircle ? 'Círculo' : 'Elipse',
      points: sampleEllipse(cx, cy, finalRx, finalRy, pressure),
    };
  }

  // Fallback a rectángulo si el trazo es claramente de 4 lados
  if (meanRectErr < 0.075) {
    const corners = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: minX, y: minY },
    ];
    return {
      type: 'rect',
      label: 'Rectángulo',
      points: samplePolyline(corners, pressure, 12),
    };
  }

  return null;
}
