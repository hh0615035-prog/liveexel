// What a key press means in the grid, as pure functions of the key event.

export interface GridKeyPress {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export type GridCommand =
  /** Arrow keys: move the active cell; with Shift, extend the range. */
  | { readonly kind: 'move'; readonly row: number; readonly col: number; readonly extend: boolean }
  /** Tab / Shift+Tab: the next or previous cell in the row. */
  | { readonly kind: 'tab'; readonly back: boolean }
  /** Enter / Shift+Enter: the cell below or above. */
  | { readonly kind: 'enter'; readonly back: boolean }
  /** F2 edits the cell's text; typing a character replaces it with that character. */
  | { readonly kind: 'edit'; readonly text?: string }
  /** Escape: back to the active cell alone. */
  | { readonly kind: 'collapse' }
  /** Ctrl+Enter (Cmd+Enter): open the first link in the active cell (after confirmation). */
  | { readonly kind: 'openLink' };

const ARROWS: Readonly<Record<string, { readonly row: number; readonly col: number }>> = {
  ArrowUp: { row: -1, col: 0 },
  ArrowDown: { row: 1, col: 0 },
  ArrowLeft: { row: 0, col: -1 },
  ArrowRight: { row: 0, col: 1 },
};

/**
 * A key that types a character: one character, without Ctrl or Cmd. AltGr (which browsers on
 * Windows report as Ctrl+Alt) types characters too, such as @ on German keyboards.
 */
const typesCharacter = (event: GridKeyPress): boolean => {
  if ([...event.key].length !== 1) return false;
  const altGr = event.ctrlKey && event.altKey && !event.metaKey;
  return altGr || (!event.ctrlKey && !event.metaKey);
};

/** The grid command for a key pressed while no cell is being edited, if any. */
export const gridCommandOf = (event: GridKeyPress): GridCommand | undefined => {
  const command = event.ctrlKey || event.metaKey;
  const arrow = Object.hasOwn(ARROWS, event.key) ? ARROWS[event.key] : undefined;
  if (arrow !== undefined) {
    return command || event.altKey ? undefined : { kind: 'move', ...arrow, extend: event.shiftKey };
  }
  switch (event.key) {
    case 'Tab':
      return command || event.altKey ? undefined : { kind: 'tab', back: event.shiftKey };
    case 'Enter':
      if (event.altKey) return undefined;
      return command ? { kind: 'openLink' } : { kind: 'enter', back: event.shiftKey };
    case 'F2':
      return { kind: 'edit' };
    case 'Escape':
      return { kind: 'collapse' };
  }
  return typesCharacter(event) ? { kind: 'edit', text: event.key } : undefined;
};

export type EditCommand =
  /** Enter / Shift+Enter: save, then the cell below or above. */
  | { readonly kind: 'commit'; readonly then: 'enter'; readonly back: boolean }
  /** Tab / Shift+Tab: save, then the next or previous cell in the row. */
  | { readonly kind: 'commit'; readonly then: 'tab'; readonly back: boolean }
  /** Escape: discard the edit. */
  | { readonly kind: 'cancel' };

/** The command for a key pressed in a cell's editor, if any (other keys edit the text). */
export const editCommandOf = (event: GridKeyPress): EditCommand | undefined => {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  switch (event.key) {
    case 'Enter':
      return { kind: 'commit', then: 'enter', back: event.shiftKey };
    case 'Tab':
      return { kind: 'commit', then: 'tab', back: event.shiftKey };
    case 'Escape':
      return { kind: 'cancel' };
  }
  return undefined;
};
