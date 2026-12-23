// The schema editor's keyboard shortcuts, as pure checks on a key event.
import { isLetterKey, type KeyPressWithCode } from '../shell/shortcuts.js';

export type EditorShortcut = 'search' | 'run' | 'help';

/**
 * Ctrl+K (Cmd+K on macOS) searches the blocks to add, Ctrl+Enter runs the schema, and "?" lists
 * the shortcuts. "?" types itself in a text field, so it only counts outside one.
 */
export const editorShortcutOf = (
  event: KeyPressWithCode,
  inTextEntry: boolean,
): EditorShortcut | undefined => {
  const command = event.ctrlKey || event.metaKey;
  if (command && !event.altKey && !event.shiftKey) {
    if (isLetterKey(event, 'k')) return 'search';
    if (event.key === 'Enter') return 'run';
    return undefined;
  }
  if (!command && !event.altKey && event.key === '?' && !inTextEntry) return 'help';
  return undefined;
};

/** The keys of each shortcut, as the list shows them (key names, not words to translate). */
export const SHORTCUT_KEYS = {
  search: ['Ctrl', 'K'],
  run: ['Ctrl', 'Enter'],
  help: ['?'],
  delete: ['Delete'],
  undo: ['Ctrl', 'Z'],
  redo: ['Ctrl', 'Shift', 'Z'],
} as const satisfies Readonly<Record<string, readonly string[]>>;
export type ShortcutName = keyof typeof SHORTCUT_KEYS;
