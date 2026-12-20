import { HISTORY_LIMIT } from './config.js';
import { getNote, state } from './state.js';

const historyByNote = new Map();

function getStack(noteId) {
  let stack = historyByNote.get(noteId);
  if (!stack) {
    stack = { undo: [], redo: [] };
    historyByNote.set(noteId, stack);
  }
  return stack;
}

export function clearNoteHistory(noteId) {
  historyByNote.delete(noteId);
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
}

function removeStroke(strokes, target) {
  const index = strokes.indexOf(target);
  if (index >= 0) strokes.splice(index, 1);
}

function applyAction(note, action, isUndo, { onRedraw, onDirty }) {
  const page = note.pages[action.page];
  const strokes = page && page.strokes;
  if (!strokes) return;

  if (isUndo) {
    for (let i = action.ops.length - 1; i >= 0; i--) {
      const op = action.ops[i];
      if (op.t === 'a') removeStroke(strokes, op.s);
      else strokes.splice(op.i, 0, op.s);
    }
  } else {
    for (const op of action.ops) {
      if (op.t === 'a') strokes.push(op.s);
      else removeStroke(strokes, op.s);
    }
  }

  const view = state.views[action.page];
  if (view && onRedraw) onRedraw(view, page);
  if (onDirty) onDirty(note);
}

export function undo(callbacks) {
  const note = getNote();
  if (!note) return;
  const stack = getStack(note.id);
  const action = stack.undo.pop();
  if (!action) return;
  applyAction(note, action, true, callbacks);
  stack.redo.push(action);
}

export function redo(callbacks) {
  const note = getNote();
  if (!note) return;
  const stack = getStack(note.id);
  const action = stack.redo.pop();
  if (!action) return;
  applyAction(note, action, false, callbacks);
  stack.undo.push(action);
}
