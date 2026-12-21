import { HISTORY_LIMIT } from './config.js';
import { getNote, state } from './state.js';

const historyByNote = new Map();
let historyChangeListener = null;

export function onHistoryChange(fn) {
  historyChangeListener = fn;
}

function notifyChange() {
  if (historyChangeListener) historyChangeListener(getHistoryStatus());
}

function getStack(noteId) {
  let stack = historyByNote.get(noteId);
  if (!stack) {
    stack = { undo: [], redo: [] };
    historyByNote.set(noteId, stack);
  }
  return stack;
}

export function getHistoryStatus() {
  const note = getNote();
  if (!note) return { canUndo: false, canRedo: false };
  const stack = historyByNote.get(note.id);
  return {
    canUndo: Boolean(stack && stack.undo.length > 0),
    canRedo: Boolean(stack && stack.redo.length > 0),
  };
}

export function clearNoteHistory(noteId) {
  historyByNote.delete(noteId);
  notifyChange();
}

export function renameNoteHistory(oldId, newId) {
  if (oldId === newId || !historyByNote.has(oldId)) return;
  historyByNote.set(newId, historyByNote.get(oldId));
  historyByNote.delete(oldId);
}

export function pushAction(note, action) {
  if (!note || !action.ops.length) return;
  const stack = getStack(note.id);
  stack.undo.push(action);
  if (stack.undo.length > HISTORY_LIMIT) {
    stack.undo.shift();
  }
  stack.redo = [];
  notifyChange();
}

function removeItem(arr, target) {
  const index = arr.indexOf(target);
  if (index >= 0) arr.splice(index, 1);
}

function translateStroke(stroke, dx, dy) {
  for (const pt of stroke.points || []) {
    pt.x = Math.min(1, Math.max(0, pt.x + dx));
    pt.y = Math.min(1, Math.max(0, pt.y + dy));
  }
}

function applyOp(page, op, isUndo, onInvalidateStroke) {
  const strokes = page.strokes || (page.strokes = []);
  const elements = page.elements || (page.elements = []);

  if (op.t === 'a') {
    if (isUndo) removeItem(strokes, op.s);
    else strokes.push(op.s);
    return 'stroke';
  }
  if (op.t === 'd') {
    if (isUndo) strokes.splice(op.i, 0, op.s);
    else removeItem(strokes, op.s);
    return 'stroke';
  }
  if (op.t === 'm') {
    translateStroke(op.s, isUndo ? -op.dx : op.dx, isUndo ? -op.dy : op.dy);
    if (onInvalidateStroke) onInvalidateStroke(op.s);
    return 'stroke';
  }
  if (op.t === 'c') {
    op.s.color = isUndo ? op.from : op.to;
    return 'stroke';
  }
  if (op.t === 'ea') {
    if (isUndo) removeItem(elements, op.el);
    else elements.push(op.el);
    return 'element';
  }
  if (op.t === 'ed') {
    if (isUndo) elements.splice(op.i, 0, op.el);
    else removeItem(elements, op.el);
    return 'element';
  }
  if (op.t === 'em') {
    Object.assign(op.el, isUndo ? op.before : op.after);
    return 'element';
  }
  return null;
}

function applyAction(note, action, isUndo, { onRedraw, onElementsChanged, onDirty, onInvalidateStroke }) {
  const page = note.pages[action.page];
  if (!page) return;

  let touchedStrokes = false;
  let touchedElements = false;

  if (isUndo) {
    for (let i = action.ops.length - 1; i >= 0; i--) {
      const kind = applyOp(page, action.ops[i], true, onInvalidateStroke);
      if (kind === 'stroke') touchedStrokes = true;
      else if (kind === 'element') touchedElements = true;
    }
  } else {
    for (const op of action.ops) {
      const kind = applyOp(page, op, false, onInvalidateStroke);
      if (kind === 'stroke') touchedStrokes = true;
      else if (kind === 'element') touchedElements = true;
    }
  }

  const view = state.views[action.page];
  if (view && touchedStrokes && onRedraw) onRedraw(view, page);
  if (view && touchedElements && onElementsChanged) onElementsChanged(view, page);
  if (onDirty) onDirty(note);
}

export function undo(callbacks) {
  const note = getNote();
  if (!note) return false;
  const stack = getStack(note.id);
  const action = stack.undo.pop();
  if (!action) return false;
  applyAction(note, action, true, callbacks);
  stack.redo.push(action);
  notifyChange();
  return true;
}

export function redo(callbacks) {
  const note = getNote();
  if (!note) return false;
  const stack = getStack(note.id);
  const action = stack.redo.pop();
  if (!action) return false;
  applyAction(note, action, false, callbacks);
  stack.undo.push(action);
  notifyChange();
  return true;
}

export function refreshHistoryUi() {
  notifyChange();
}
