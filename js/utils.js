import { A4_H, A4_W } from './config.js';

export const normTitle = (title) =>
  (title || '').trim().toLowerCase().replace(/\.pdf$/i, '').replace(/\s+/g, ' ');

export const normFolder = (name) =>
  (name || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function formatDate(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const blankPage = (orientation = 'portrait') => ({ orientation, strokes: [] });

export function pageSize(page) {
  if (page && page.pdfWidth && page.pdfHeight) {
    return { width: page.pdfWidth, height: page.pdfHeight };
  }
  if (page && page.orientation === 'landscape') {
    return { width: A4_H, height: A4_W };
  }
  return { width: A4_W, height: A4_H };
}

export const isHighlighterTool = (tool) =>
  tool === 'highlighter-free' || tool === 'highlighter-straight';

export function compactPages(pages) {
  const round = (val, factor) => Math.round(val * factor) / factor;
  return (pages || []).map((page) => ({
    ...page,
    strokes: (page.strokes || []).map((stroke) => ({
      ...stroke,
      points: (stroke.points || []).map((pt) => ({
        x: round(pt.x, 1e4),
        y: round(pt.y, 1e4),
        pressure: round(pt.pressure || 0.5, 100),
      })),
    })),
  }));
}

export function createId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Almacena IDs borrados localmente (tombstones) y una cola de borrados pendientes en la nube.
 */
export function createTombstoneStore(deletedKey, pendingKey, maxRemembered = 500) {
  const getDeleted = () => {
    try {
      return new Set(JSON.parse(localStorage.getItem(deletedKey) || '[]'));
    } catch {
      return new Set();
    }
  };

  const rememberDeleted = (id) => {
    try {
      const ids = getDeleted();
      ids.add(id);
      localStorage.setItem(deletedKey, JSON.stringify([...ids].slice(-maxRemembered)));
    } catch {
      // Ignorar errores de cuota o privacidad en localStorage
    }
  };

  const getPending = () => {
    try {
      return JSON.parse(localStorage.getItem(pendingKey) || '[]');
    } catch {
      return [];
    }
  };

  const setPending = (arr) => {
    try {
      localStorage.setItem(pendingKey, JSON.stringify([...new Set(arr)]));
    } catch {
      // Ignorar errores de cuota o privacidad en localStorage
    }
  };

  const addPending = (id) => setPending([...getPending(), id]);

  return { getDeleted, rememberDeleted, getPending, setPending, addPending };
}

export const blobToDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

export function dataUrlToBytes(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.includes(',')) {
    throw new Error('DataURL inválido');
  }
  const binary = atob(dataUrl.split(',')[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const bytesToDataUrl = (bytes, mime = 'application/pdf') =>
  blobToDataUrl(new Blob([bytes], { type: mime }));
