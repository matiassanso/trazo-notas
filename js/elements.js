import { toast } from './dom.js';
import { pushAction } from './history.js';
import { getNote, state } from './state.js';
import { createId } from './utils.js';

/* ===== Catálogos livianos de Post-its y Stickers ===== */

export const STICKY_THEMES = [
  { id: 'cream', name: 'Crema', bg: '#FEF3C7', border: '#E5C672', text: '#2B2518' },
  { id: 'mint', name: 'Menta', bg: '#DCFCE7', border: '#86D4A1', text: '#182C1F' },
  { id: 'rose', name: 'Rosa', bg: '#FCE7F3', border: '#E5A1C3', text: '#2E1A25' },
  { id: 'sky', name: 'Celeste', bg: '#DBEAFE', border: '#93BDF2', text: '#172536' },
  { id: 'lavender', name: 'Lavanda', bg: '#EDE9FE', border: '#B9A7EE', text: '#241B38' },
];

export const TEXT_COLORS = ['#1C1B19', '#dc2626', '#2563eb', '#16a34a', '#7c3aed', '#b45309'];
export const TEXT_SIZES = [
  { label: 'S', value: 0.022 },
  { label: 'M', value: 0.03 },
  { label: 'L', value: 0.042 },
];

export const STICKERS = [
  { id: 'star', label: 'Estrella', kind: 'emoji', value: '⭐' },
  { id: 'spark', label: 'Destello', kind: 'emoji', value: '✨' },
  { id: 'pin', label: 'Chinche', kind: 'emoji', value: '📌' },
  { id: 'check', label: 'Hecho', kind: 'emoji', value: '✅' },
  { id: 'warn', label: 'Atención', kind: 'emoji', value: '⚠️' },
  { id: 'bulb', label: 'Idea', kind: 'emoji', value: '💡' },
  { id: 'fire', label: 'Clave', kind: 'emoji', value: '🔥' },
  { id: 'heart', label: 'Favorito', kind: 'emoji', value: '❤️' },
  { id: 'book', label: 'Lectura', kind: 'emoji', value: '📚' },
  { id: 'cal', label: 'Fecha', kind: 'emoji', value: '📅' },
  { id: 'clock', label: 'Tiempo', kind: 'emoji', value: '⏰' },
  { id: 'target', label: 'Objetivo', kind: 'emoji', value: '🎯' },
  { id: 'badge-imp', label: 'IMPORTANTE', kind: 'badge', value: 'IMPORTANTE', bg: '#FEE2E2', fg: '#991B1B', border: '#FCA5A5' },
  { id: 'badge-exam', label: 'EXAMEN', kind: 'badge', value: 'EXAMEN', bg: '#FEF3C7', fg: '#92400E', border: '#FCD34D' },
  { id: 'badge-ok', label: 'LISTO', kind: 'badge', value: 'LISTO', bg: '#DCFCE7', fg: '#166534', border: '#86EFAC' },
  { id: 'badge-tip', label: 'TIP', kind: 'badge', value: 'TIP', bg: '#DBEAFE', fg: '#1E40AF', border: '#93C5FD' },
  { id: 'badge-rev', label: 'REPASAR', kind: 'badge', value: 'REPASAR', bg: '#EDE9FE', fg: '#5B21B6', border: '#C4B5FD' },
  { id: 'badge-todo', label: 'PENDIENTE', kind: 'badge', value: 'PENDIENTE', bg: '#FFEDD5', fg: '#9A3412', border: '#FDBA74' },
];

const imageCache = new Map();

let selectedElId = null;
let selectedPageIdx = null;
let hooks = {
  onNoteDirty: () => {},
};

export function configureElements(nextHooks) {
  hooks = { ...hooks, ...nextHooks };
}

export function isElementInteractiveTool(tool) {
  return tool === 'pan' || tool === 'text';
}

export function syncElementsInteractivity() {
  const interactive = isElementInteractiveTool(state.tool);
  for (const view of state.views) {
    if (!view.elementsLayer) continue;
    view.stage?.classList.toggle('elements-interactive', interactive);
    view.elementsLayer.classList.toggle('interactive', interactive);
    view.elementsLayer.classList.toggle('text-mode', state.tool === 'text');
  }
  if (!interactive) clearElementSelection();
}

export function clearElementSelection() {
  if (!selectedElId) return;
  const prevPageIdx = selectedPageIdx;
  selectedElId = null;
  selectedPageIdx = null;
  const note = getNote();
  const view = prevPageIdx !== null ? state.views[prevPageIdx] : null;
  if (note && view && view.rendered) {
    renderPageElements(view, note.pages[prevPageIdx]);
  }
}

export function getSelectedElementId() {
  return selectedElId;
}

/* ===== Compresión de imagen para almacenamiento ágil ===== */

export function compressImageFile(file, maxDim = 1000, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Error leyendo imagen'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Imagen no válida'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        const isPng = file.type === 'image/png' || file.type === 'image/webp';
        let dataUrl = '';
        if (isPng) {
          dataUrl = canvas.toDataURL('image/webp', quality);
          if (!dataUrl.startsWith('data:image/webp')) {
            dataUrl = canvas.toDataURL('image/png');
          }
        } else {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }

        resolve({ dataUrl, aspect: w / h });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ===== Creación de elementos ===== */

function ensurePageElements(page) {
  if (!Array.isArray(page.elements)) page.elements = [];
  return page.elements;
}

function addElementToPage(pageIdx, element, { focus = false } = {}) {
  const note = getNote();
  if (!note || !note.pages[pageIdx]) return null;

  const page = note.pages[pageIdx];
  const list = ensurePageElements(page);
  list.push(element);
  pushAction(note, { page: pageIdx, ops: [{ t: 'ea', el: element }] });

  selectedElId = element.id;
  selectedPageIdx = pageIdx;

  const view = state.views[pageIdx];
  if (view && view.rendered) {
    renderPageElements(view, page);
    if (focus) {
      const editorField = view.elementsLayer?.querySelector(`[data-el-id="${element.id}"] .el-textarea`);
      if (editorField) {
        editorField.focus();
        editorField.setSelectionRange(editorField.value.length, editorField.value.length);
      }
    }
  }
  hooks.onNoteDirty(note);
  return element;
}

export function addTextBoxAt(pageIdx, normX, normY) {
  const w = 0.36;
  const h = 0.085;
  const x = Math.min(1 - w - 0.02, Math.max(0.02, normX - 0.02));
  const y = Math.min(1 - h - 0.02, Math.max(0.02, normY - 0.02));
  const color = state.color && state.color !== '#facc15' ? state.color : '#1C1B19';

  return addElementToPage(
    pageIdx,
    {
      id: createId('el'),
      type: 'text',
      x,
      y,
      w,
      h,
      text: '',
      color,
      fontSize: 0.03,
    },
    { focus: true },
  );
}

export function addStickyNote(themeId = 'cream') {
  const note = getNote();
  if (!note) return null;
  const pageIdx = state.page;
  const theme = STICKY_THEMES.find((t) => t.id === themeId) || STICKY_THEMES[0];
  const jitter = ((note.pages[pageIdx]?.elements?.length || 0) % 4) * 0.025;

  const elObj = addElementToPage(
    pageIdx,
    {
      id: createId('el'),
      type: 'sticky',
      x: 0.14 + jitter,
      y: 0.14 + jitter,
      w: 0.3,
      h: 0.21,
      text: '',
      bg: theme.bg,
      border: theme.border,
      color: theme.text,
      fontSize: 0.025,
    },
    { focus: true },
  );
  toast('Post-it agregado', 1600);
  return elObj;
}

export function addSticker(stickerId) {
  const note = getNote();
  if (!note) return null;
  const def = STICKERS.find((s) => s.id === stickerId);
  if (!def) return null;

  const pageIdx = state.page;
  const view = state.views[pageIdx];
  const pageAspect = view ? view.w / view.h : 0.707;
  const jitter = ((note.pages[pageIdx]?.elements?.length || 0) % 5) * 0.022;

  const isBadge = def.kind === 'badge';
  const w = isBadge ? 0.25 : 0.1;
  const h = isBadge ? 0.048 : w * pageAspect;

  const elObj = addElementToPage(pageIdx, {
    id: createId('el'),
    type: 'sticker',
    stickerKind: def.kind,
    value: def.value,
    bg: def.bg || null,
    fg: def.fg || null,
    border: def.border || null,
    x: 0.36 + jitter,
    y: 0.22 + jitter,
    w,
    h,
  });
  toast(`Sticker agregado`, 1400);
  return elObj;
}

export async function addImageFromFile(file) {
  const note = getNote();
  if (!note || !file) return null;
  const pageIdx = state.page;
  const view = state.views[pageIdx];
  const pageAspect = view ? view.w / view.h : 0.707;

  try {
    toast('Insertando imagen…', 3000);
    const { dataUrl, aspect } = await compressImageFile(file);
    const w = Math.min(0.62, Math.max(0.28, aspect >= 1 ? 0.54 : 0.38));
    const h = Math.min(0.62, (w * pageAspect) / Math.max(0.2, aspect));
    const finalW = Math.min(0.75, (h * aspect) / pageAspect);

    const elObj = addElementToPage(pageIdx, {
      id: createId('el'),
      type: 'image',
      src: dataUrl,
      aspect,
      x: Math.max(0.05, (1 - finalW) * 0.5),
      y: 0.16,
      w: finalW,
      h,
    });
    toast('Imagen agregada (arrastrá para mover o estirá la esquina)', 2400);
    return elObj;
  } catch (err) {
    console.error(err);
    toast('No se pudo cargar la imagen');
    return null;
  }
}

/* ===== Acciones sobre un elemento ===== */

function duplicateElement(view, pageData, item) {
  const note = getNote();
  if (!note) return;
  const clone = structuredClone(item);
  clone.id = createId('el');
  clone.x = Math.min(1 - clone.w, clone.x + 0.03);
  clone.y = Math.min(1 - clone.h, clone.y + 0.03);
  addElementToPage(view.index, clone);
}

function deleteElement(view, pageData, item) {
  const note = getNote();
  if (!note) return;
  const list = ensurePageElements(pageData);
  const idx = list.indexOf(item);
  if (idx < 0) return;

  list.splice(idx, 1);
  pushAction(note, { page: view.index, ops: [{ t: 'ed', i: idx, el: item }] });
  if (selectedElId === item.id) {
    selectedElId = null;
    selectedPageIdx = null;
  }
  renderPageElements(view, pageData);
  hooks.onNoteDirty(note);
}

function updateElementProps(view, pageData, item, patch) {
  const note = getNote();
  if (!note) return;
  const before = {};
  const after = {};
  for (const key of Object.keys(patch)) {
    before[key] = item[key];
    after[key] = patch[key];
    item[key] = patch[key];
  }
  pushAction(note, { page: view.index, ops: [{ t: 'em', el: item, before, after }] });
  renderPageElements(view, pageData);
  hooks.onNoteDirty(note);
}

/* ===== Barra flotante contextual sobre el elemento seleccionado ===== */

function createElementToolbar(view, pageData, item) {
  const bar = document.createElement('div');
  bar.className = 'el-toolbar';
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());

  if (item.type === 'sticky') {
    for (const theme of STICKY_THEMES) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = `el-dot${item.bg === theme.bg ? ' active' : ''}`;
      sw.style.background = theme.bg;
      sw.style.borderColor = theme.border;
      sw.title = theme.name;
      sw.setAttribute('aria-label', `Color ${theme.name}`);
      sw.addEventListener('click', () => {
        updateElementProps(view, pageData, item, {
          bg: theme.bg,
          border: theme.border,
          color: theme.text,
        });
      });
      bar.appendChild(sw);
    }
  } else if (item.type === 'text') {
    for (const hex of TEXT_COLORS) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = `el-dot${item.color === hex ? ' active' : ''}`;
      sw.style.background = hex;
      sw.setAttribute('aria-label', `Color ${hex}`);
      sw.addEventListener('click', () => updateElementProps(view, pageData, item, { color: hex }));
      bar.appendChild(sw);
    }
    for (const sz of TEXT_SIZES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `el-tb-btn${Math.abs((item.fontSize || 0.03) - sz.value) < 0.004 ? ' active' : ''}`;
      btn.textContent = sz.label;
      btn.title = `Tamaño ${sz.label}`;
      btn.addEventListener('click', () => updateElementProps(view, pageData, item, { fontSize: sz.value }));
      bar.appendChild(btn);
    }
  }

  const dupBtn = document.createElement('button');
  dupBtn.type = 'button';
  dupBtn.className = 'el-tb-btn';
  dupBtn.title = 'Duplicar';
  dupBtn.textContent = '⧉';
  dupBtn.addEventListener('click', () => duplicateElement(view, pageData, item));

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'el-tb-btn el-tb-bad';
  delBtn.title = 'Borrar';
  delBtn.textContent = '✕';
  delBtn.addEventListener('click', () => deleteElement(view, pageData, item));

  bar.append(dupBtn, delBtn);
  return bar;
}

/* ===== Render DOM interactivo de elementos en una página ===== */

export function attachElementsLayer(view) {
  const layer = document.createElement('div');
  layer.className = 'elements-layer';
  view.stage.appendChild(layer);
  view.elementsLayer = layer;

  view.stage.addEventListener('pointerdown', (event) => {
    if (event.target !== view.stage && event.target !== layer) return;
    if (state.tool === 'text') {
      event.preventDefault();
      event.stopPropagation();
      const rect = layer.getBoundingClientRect();
      const nx = (event.clientX - rect.left) / rect.width;
      const ny = (event.clientY - rect.top) / rect.height;
      addTextBoxAt(view.index, nx, ny);
    } else if (selectedElId && isElementInteractiveTool(state.tool)) {
      clearElementSelection();
    }
  });
}

export function renderPageElements(view, pageData) {
  if (!view || !view.elementsLayer) return;
  const layer = view.elementsLayer;
  const list = pageData?.elements || [];

  const interactive = isElementInteractiveTool(state.tool);
  view.stage?.classList.toggle('elements-interactive', interactive);
  layer.classList.toggle('interactive', interactive);
  layer.classList.toggle('text-mode', state.tool === 'text');

  const nodes = list.map((item) => {
    const isSelected = selectedElId === item.id && selectedPageIdx === view.index;
    const box = document.createElement('div');
    box.className = `page-el page-el-${item.type}${isSelected ? ' selected' : ''}`;
    box.dataset.elId = item.id;
    box.style.left = `${item.x * 100}%`;
    box.style.top = `${item.y * 100}%`;
    box.style.width = `${item.w * 100}%`;
    box.style.height = `${item.h * 100}%`;

    const selectThis = () => {
      if (selectedElId !== item.id || selectedPageIdx !== view.index) {
        const prevIdx = selectedPageIdx;
        selectedElId = item.id;
        selectedPageIdx = view.index;
        const note = getNote();
        if (note && prevIdx !== null && prevIdx !== view.index && state.views[prevIdx]) {
          renderPageElements(state.views[prevIdx], note.pages[prevIdx]);
        }
        renderPageElements(view, pageData);
      }
    };

    if (item.type === 'sticky') {
      box.style.background = item.bg || '#FEF3C7';
      box.style.borderColor = item.border || '#E5C672';
      box.style.color = item.color || '#2B2518';
    }

    // Contenido según tipo
    if (item.type === 'text' || item.type === 'sticky') {
      const textarea = document.createElement('textarea');
      textarea.className = 'el-textarea';
      textarea.value = item.text || '';
      textarea.placeholder = item.type === 'sticky' ? 'Escribí tu nota…' : 'Escribí acá…';
      textarea.style.color = item.color || '#1C1B19';
      textarea.style.fontSize = `${Math.max(11, Math.round((item.fontSize || 0.028) * view.w))}px`;
      textarea.setAttribute('aria-label', item.type === 'sticky' ? 'Texto del post-it' : 'Cuadro de texto');

      const syncTextBoxHeight = () => {
        if (item.type !== 'text' || !view.h) return;
        const neededPx = textarea.scrollHeight + 16;
        const currentPx = box.clientHeight || item.h * view.h;
        if (neededPx > currentPx + 2) {
          const nextH = Math.min(1 - item.y, neededPx / view.h);
          if (nextH > item.h) {
            item.h = nextH;
            box.style.height = `${item.h * 100}%`;
          }
        }
      };

      let textBeforeFocus = item.text || '';
      textarea.addEventListener('focus', () => {
        textBeforeFocus = item.text || '';
        if (selectedElId !== item.id) {
          selectedElId = item.id;
          selectedPageIdx = view.index;
          box.classList.add('selected');
        }
      });
      textarea.addEventListener('input', () => {
        item.text = textarea.value;
        syncTextBoxHeight();
        const note = getNote();
        if (note) hooks.onNoteDirty(note);
      });
      textarea.addEventListener('blur', () => {
        const note = getNote();
        if (note && item.text !== textBeforeFocus) {
          pushAction(note, {
            page: view.index,
            ops: [{ t: 'em', el: item, before: { text: textBeforeFocus }, after: { text: item.text } }],
          });
        }
      });
      textarea.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        if (selectedElId !== item.id) {
          selectedElId = item.id;
          selectedPageIdx = view.index;
          renderPageElements(view, pageData);
          const fresh = view.elementsLayer.querySelector(`[data-el-id="${item.id}"] .el-textarea`);
          if (fresh) fresh.focus();
        }
      });

      const dragHeader = document.createElement('div');
      dragHeader.className = 'el-drag-bar';
      dragHeader.title = 'Arrastrá para mover';
      box.append(dragHeader, textarea);
      if (item.type === 'text' && item.text) {
        requestAnimationFrame(syncTextBoxHeight);
      }
    } else if (item.type === 'image') {
      const img = document.createElement('img');
      img.className = 'el-img';
      img.src = item.src;
      img.alt = 'Imagen insertada';
      img.draggable = false;
      box.appendChild(img);
    } else if (item.type === 'sticker') {
      if (item.stickerKind === 'badge') {
        const badge = document.createElement('div');
        badge.className = 'el-sticker-badge';
        badge.textContent = item.value;
        badge.style.background = item.bg || '#FEF3C7';
        badge.style.color = item.fg || '#92400E';
        badge.style.borderColor = item.border || '#FCD34D';
        badge.style.fontSize = `${Math.max(10, Math.round(item.h * view.h * 0.36))}px`;
        box.appendChild(badge);
      } else {
        const emoji = document.createElement('div');
        emoji.className = 'el-sticker-emoji';
        emoji.textContent = item.value;
        emoji.style.fontSize = `${Math.max(18, Math.round(Math.min(item.w * view.w, item.h * view.h) * 0.82))}px`;
        box.appendChild(emoji);
      }
    }

    // Arrastrar para mover (toda la caja en imagen/sticker, o barra superior en texto/post-it)
    const dragTarget = item.type === 'text' || item.type === 'sticky' ? box.querySelector('.el-drag-bar') : box;
    if (dragTarget) {
      dragTarget.addEventListener('pointerdown', (event) => {
        if (event.target.classList.contains('el-resize')) return;
        event.preventDefault();
        event.stopPropagation();

        if (!isSelected) {
          selectThis();
        }

        const startX = event.clientX;
        const startY = event.clientY;
        const origX = item.x;
        const origY = item.y;
        const stageRect = view.stage.getBoundingClientRect();

        const onMove = (ev) => {
          const dx = (ev.clientX - startX) / stageRect.width;
          const dy = (ev.clientY - startY) / stageRect.height;
          item.x = Math.min(1 - item.w, Math.max(0, origX + dx));
          item.y = Math.min(1 - item.h, Math.max(0, origY + dy));
          const curBox = view.elementsLayer.querySelector(`[data-el-id="${item.id}"]`);
          if (curBox) {
            curBox.style.left = `${item.x * 100}%`;
            curBox.style.top = `${item.y * 100}%`;
          }
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (Math.hypot(item.x - origX, item.y - origY) > 0.002) {
            const note = getNote();
            if (note) {
              pushAction(note, {
                page: view.index,
                ops: [{ t: 'em', el: item, before: { x: origX, y: origY }, after: { x: item.x, y: item.y } }],
              });
              hooks.onNoteDirty(note);
            }
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    }

    if (isSelected) {
      // Manija de redimensionado en esquina inferior derecha
      const resizeHandle = document.createElement('button');
      resizeHandle.type = 'button';
      resizeHandle.className = 'el-resize';
      resizeHandle.title = 'Arrastrá para cambiar tamaño';
      resizeHandle.setAttribute('aria-label', 'Cambiar tamaño');
      resizeHandle.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();

        const startX = event.clientX;
        const startY = event.clientY;
        const origW = item.w;
        const origH = item.h;
        const stageRect = view.stage.getBoundingClientRect();
        const lockRatio = item.type === 'image' || (item.type === 'sticker' && item.stickerKind === 'emoji');

        const onMove = (ev) => {
          const dx = (ev.clientX - startX) / stageRect.width;
          const dy = (ev.clientY - startY) / stageRect.height;
          let nextW = Math.min(1 - item.x, Math.max(0.06, origW + dx));
          let nextH = lockRatio
            ? Math.min(1 - item.y, Math.max(0.05, origH * (nextW / Math.max(0.01, origW))))
            : Math.min(1 - item.y, Math.max(0.05, origH + dy));
          if (lockRatio && item.y + nextH > 1) {
            nextH = 1 - item.y;
            nextW = origW * (nextH / Math.max(0.01, origH));
          }
          item.w = nextW;
          item.h = nextH;
          box.style.width = `${item.w * 100}%`;
          box.style.height = `${item.h * 100}%`;
          if (item.type === 'sticker') {
            const inner = box.querySelector('.el-sticker-emoji, .el-sticker-badge');
            if (inner) {
              inner.style.fontSize =
                item.stickerKind === 'badge'
                  ? `${Math.max(10, Math.round(item.h * view.h * 0.36))}px`
                  : `${Math.max(18, Math.round(Math.min(item.w * view.w, item.h * view.h) * 0.82))}px`;
            }
          }
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (Math.abs(item.w - origW) > 0.002 || Math.abs(item.h - origH) > 0.002) {
            const note = getNote();
            if (note) {
              pushAction(note, {
                page: view.index,
                ops: [{ t: 'em', el: item, before: { w: origW, h: origH }, after: { w: item.w, h: item.h } }],
              });
              hooks.onNoteDirty(note);
            }
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      box.appendChild(resizeHandle);
      box.appendChild(createElementToolbar(view, pageData, item));
    }

    return box;
  });

  layer.replaceChildren(...nodes);
}

/* ===== Render de elementos a Canvas (para exportar PDF y miniaturas) ===== */

function loadCachedImage(src) {
  if (imageCache.has(src)) return Promise.resolve(imageCache.get(src));
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      imageCache.set(src, img);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawWrappedText(ctx, text, x, y, maxW, maxH, lineHeight) {
  const paragraphs = String(text || '').split('\n');
  let cursorY = y;

  for (const para of paragraphs) {
    if (!para) {
      cursorY += lineHeight;
      continue;
    }
    const words = para.split(' ');
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxW && line) {
        if (cursorY > y + maxH) return;
        ctx.fillText(line, x, cursorY);
        line = word;
        cursorY += lineHeight;
      } else {
        line = test;
      }
    }
    if (line && cursorY <= y + maxH) {
      ctx.fillText(line, x, cursorY);
      cursorY += lineHeight;
    }
  }
}

function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}

export async function drawElementsToCanvas(ctx, elements, width, height) {
  if (!Array.isArray(elements) || !elements.length) return;

  for (const item of elements) {
    const x = item.x * width;
    const y = item.y * height;
    const w = item.w * width;
    const h = item.h * height;

    ctx.save();
    if (item.type === 'image' && item.src) {
      const img = await loadCachedImage(item.src);
      if (img) ctx.drawImage(img, x, y, w, h);
    } else if (item.type === 'sticky') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.18)';
      ctx.shadowBlur = Math.max(6, width * 0.012);
      ctx.shadowOffsetY = Math.max(3, width * 0.005);
      ctx.fillStyle = item.bg || '#FEF3C7';
      drawRoundRect(ctx, x, y, w, h, Math.max(4, width * 0.008));
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = item.border || '#E5C672';
      ctx.lineWidth = Math.max(1, width * 0.002);
      ctx.stroke();

      const fontSize = Math.max(10, (item.fontSize || 0.025) * width);
      const pad = Math.max(8, width * 0.014);
      ctx.fillStyle = item.color || '#2B2518';
      ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.textBaseline = 'top';
      drawWrappedText(ctx, item.text, x + pad, y + pad, w - pad * 2, h - pad * 2, fontSize * 1.35);
    } else if (item.type === 'text') {
      const fontSize = Math.max(11, (item.fontSize || 0.03) * width);
      const pad = Math.max(4, width * 0.008);
      ctx.fillStyle = item.color || '#1C1B19';
      ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.textBaseline = 'top';
      drawWrappedText(ctx, item.text, x + pad, y + pad, w - pad * 2, h - pad * 2, fontSize * 1.32);
    } else if (item.type === 'sticker') {
      if (item.stickerKind === 'badge') {
        ctx.fillStyle = item.bg || '#FEF3C7';
        ctx.strokeStyle = item.border || '#FCD34D';
        ctx.lineWidth = Math.max(1.5, width * 0.0025);
        drawRoundRect(ctx, x, y, w, h, h * 0.45);
        ctx.fill();
        ctx.stroke();

        const fontSize = Math.max(9, h * 0.36);
        ctx.fillStyle = item.fg || '#92400E';
        ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.value, x + w * 0.5, y + h * 0.52);
      } else {
        const fontSize = Math.max(14, Math.min(w, h) * 0.82);
        ctx.font = `${fontSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.value, x + w * 0.5, y + h * 0.54);
      }
    }
    ctx.restore();
  }
}
