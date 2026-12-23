import { historyShortcutOf, isTextEntry, type KeyPressWithCode } from '../shell/shortcuts.js';
import type { WorkbookStore } from './store.js';

/** The parts of a keydown event the undo and redo shortcuts use. */
export interface HistoryKeyEvent extends KeyPressWithCode {
  readonly target: EventTarget | null;
  readonly preventDefault: () => void;
}

/**
 * Runs undo or redo on the store for Ctrl+Z or Ctrl+Shift+Z, unless the key press goes to a text
 * field. Returns whether the event was handled (its default action is then prevented).
 */
export const handleHistoryKey = (
  event: HistoryKeyEvent,
  store: Pick<WorkbookStore, 'undo' | 'redo'>,
): boolean => {
  if (isTextEntry(event.target)) return false;
  const shortcut = historyShortcutOf(event);
  if (shortcut === undefined) return false;
  event.preventDefault();
  if (shortcut === 'undo') store.undo();
  else store.redo();
  return true;
};
