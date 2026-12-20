import { isHighlighterTool } from './utils.js';

const PREFS_KEY = 'trazo_prefs_v1';

const DEFAULT_PREFS = {
  tool: 'pan',
  penColor: '#1C1B19',
  penWidth: 0.55,
  hlColor: '#facc15',
  hlWidth: 1,
  stabilizer: true,
  palmOnly: false,
  autoShape: true,
  sortBy: 'recent',
};

let prefs = { ...DEFAULT_PREFS };

export function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        prefs = { ...DEFAULT_PREFS, ...parsed };
      }
    }
  } catch {
    prefs = { ...DEFAULT_PREFS };
  }
  return prefs;
}

export function getPrefs() {
  return prefs;
}

export function savePrefs(patch = {}) {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignorar errores de almacenamiento privado
  }
  return prefs;
}

export function getPresetForTool(tool) {
  if (isHighlighterTool(tool)) {
    return { color: prefs.hlColor, widthScale: prefs.hlWidth };
  }
  return { color: prefs.penColor, widthScale: prefs.penWidth };
}

export function updateToolPreset(tool, patch) {
  if (isHighlighterTool(tool)) {
    savePrefs({
      ...(patch.color !== undefined ? { hlColor: patch.color } : {}),
      ...(patch.widthScale !== undefined ? { hlWidth: patch.widthScale } : {}),
    });
  } else if (tool === 'pen-pressure' || tool === 'pen-uniform' || tool === 'pen-straight') {
    savePrefs({
      ...(patch.color !== undefined ? { penColor: patch.color } : {}),
      ...(patch.widthScale !== undefined ? { penWidth: patch.widthScale } : {}),
    });
  }
}
