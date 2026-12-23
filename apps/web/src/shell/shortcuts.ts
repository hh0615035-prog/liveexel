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
