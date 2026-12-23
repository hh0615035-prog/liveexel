// Keyboard shortcuts of the shell, as pure checks on a key event.

interface KeyPress {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** Ctrl+` (Cmd+` on macOS) shows or hides the terminal panel. */
export const isTerminalShortcut = (event: KeyPress): boolean =>
  event.key === '`' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;

/** A key press with the physical key, for layouts whose letters are not Latin. */
export interface KeyPressWithCode extends KeyPress {
  readonly code: string;
}

export type HistoryShortcut = 'undo' | 'redo';

/**
 * Ctrl+Z (Cmd+Z on macOS) undoes, Ctrl+Shift+Z redoes. The letter is read from the key, so
 * other Latin layouts (AZERTY, Dvorak) use their own Z key; when the key types a letter of
 * another alphabet (such as Russian), the physical Z key counts.
 */
export const historyShortcutOf = (event: KeyPressWithCode): HistoryShortcut | undefined => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return undefined;
  if (!isLetterKey(event, 'z')) return undefined;
  return event.shiftKey ? 'redo' : 'undo';
};

/**
 * Whether a key press is a Latin letter's key: read from the key on Latin layouts (AZERTY and
 * Dvorak use their own letter), and from the physical key when the key types a letter of another
 * alphabet (such as Russian).
 */
export const isLetterKey = (event: KeyPressWithCode, letter: string): boolean => {
  const latin = /^[a-z]$/i.test(event.key);
  if (latin) return event.key.toLowerCase() === letter;
  return /^\p{L}$/u.test(event.key) && event.code === `Key${letter.toUpperCase()}`;
};

/**
 * Whether a key press goes to a text field, which keeps its own undo: the workbook's undo
 * shortcuts leave those alone.
 */
export const isTextEntry = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== 'object') return false;
  if ('isContentEditable' in target && target.isContentEditable === true) return true;
  if (!('tagName' in target) || typeof target.tagName !== 'string') return false;
  const tag = target.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA';
};
