// The data grid: a virtualized spreadsheet view (TanStack Virtual renders only the rows and
// columns in view). It is presentational: values and styles come in through props, and edits,
// resizes and the selection go out through callbacks; the caller turns them into operations. It
// knows nothing about the workbook or the engine.
import {
  maxColumnWidth,
  maxRowHeight,
  minColumnWidth,
  minRowHeight,
  type CellValue,
} from '@livetables/contracts';
import { defaultRangeExtractor, useVirtualizer, type Range as Span } from '@tanstack/react-virtual';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Translate } from '../i18n/translate.js';
import { sameValue } from './cell-text.js';
import { cellCssOf } from './cell-style.js';
import { copyRange, pasteEdits } from './copy-paste.js';
import { editCommandOf, gridCommandOf } from './keys.js';
import { LinkConfirmDialog } from './LinkConfirmDialog.js';
import { firstLink, linkify } from './links.js';
import { cellFormatFor, type Hint } from './locale-format.js';
import { coverMerges, isCovered, mergeAt, snapToAnchor, stepFrom } from './merges.js';
import {
  clampSelection,
  inRange,
  isEmpty,
  isSingleCell,
  rangeOf,
  selectCell,
  tabTarget,
  type Bounds,
  type Position,
  type Range,
  type Selection,
} from './selection.js';
import { CELL_STATE_LABELS } from '../evaluation/cell-state.js';
import { clockTimeOf } from '../evaluation/view.js';
import { StateIcon } from './StateIcon.js';
import type {
  CellEdit,
  CellMark,
  GridColumn,
  GridRow,
  GridSelection,
  MarkAt,
  StyleAt,
  ValueAt,
} from './types.js';
import { BOOLEAN_WORDS, cellWordsOf } from './words.js';

/** Row height when the caller gives none: the comfortable density. */
export const DEFAULT_ROW_HEIGHT = 28;
/** Width of the row number column, in px. */
export const ROW_HEADER_WIDTH = 56;
/** Width of the row header column when some rows have names. */
export const NAMED_ROW_HEADER_WIDTH = 120;
/** Size assumed before the grid is measured (and on the server): what the first render shows. */
export const DEFAULT_VIEWPORT = { width: 960, height: 400 } as const;
/** Rows and columns rendered beyond the visible ones, so fast scrolling shows no gaps. */
const ROW_OVERSCAN = 5;
const COLUMN_OVERSCAN = 2;

export interface GridProps {
  /** The grid's accessible name (translated by the caller). */
  readonly label: string;
  readonly columns: readonly GridColumn[];
  readonly rows: readonly GridRow[];
  readonly valueAt: ValueAt;
  /**
   * Receives changed cells (typed in or pasted); cells whose value stays the same are left out.
   * Absent: the grid is read only (no editor, no paste; selecting and copying still work).
   */
  readonly onEdit?: (edits: readonly CellEdit[]) => void;
  /** Shows web addresses in cells as plain text, never as links (public view pages, P40). */
  readonly plainLinks?: boolean;
  /** Row height in px (see ROW_HEIGHT_PX for the densities). The header row has the same. */
  readonly rowHeight?: number;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly styleAt?: StyleAt;
  /** Merged cells, by position. They must not overlap. */
  readonly merges?: readonly Range[];
  /** Rows and columns that stay in view when scrolling (from the top and from the left). */
  readonly frozenRows?: number;
  readonly frozenColumns?: number;
  /** A column was resized by dragging its header's edge (width in px, within the limits). */
  readonly onResizeColumn?: (columnId: string, width: number) => void;
  /** A row was resized by dragging its header's edge (height in px, within the limits). */
  readonly onResizeRow?: (rowId: string, height: number) => void;
  readonly onSelectionChange?: (selection: GridSelection) => void;
  /** The zoom the grid is drawn at (on the canvas); dragging divides pointer movement by it. */
  readonly scale?: number;
  /** Selects this cell, scrolls to it and focuses the grid; each new `key` does it once. */
  readonly selectRequest?: SelectRequest | undefined;
  /** Cell states, the local and server marks, and the recompute flash (docs/cell-states.md). */
  readonly markAt?: MarkAt;
}

/** A request to select a cell from outside the grid (such as a link in another panel). */
export interface SelectRequest {
  readonly row: number;
  readonly col: number;
  /** Tells requests apart: the same cell can be asked for twice. */
  readonly key: number;
  /** False: select the cell without moving focus to the grid (focus moves by default). */
  readonly focus?: boolean;
}

interface Editing {
  readonly row: number;
  readonly col: number;
  readonly text: string;
  /** Why the text is not a value of the column's type, after a try to save it. */
  readonly error?: Hint;
  /** How ambiguous text will be read; shown before saving, saved on the next try. */
  readonly hint?: Hint;
}

/** A resize being dragged: what, from where, and the size now. */
interface Resize {
  readonly kind: 'column' | 'row';
  readonly index: number;
  readonly origin: number;
  readonly start: number;
  readonly size: number;
}

const START: Selection = selectCell({ row: 0, col: 0 });
const EMPTY_VALUE: CellValue = { type: 'empty' };
const NO_MERGES: readonly Range[] = [];

/** The cell a pointer event happened in, from its gridcell's data attributes. */
const positionOf = (target: EventTarget | null): Position | undefined => {
  if (!(target instanceof Element)) return undefined;
  const cell = target.closest('[data-row]');
  if (!(cell instanceof HTMLElement)) return undefined;
  const row = Number(cell.dataset['row']);
  const col = Number(cell.dataset['col']);
  return Number.isInteger(row) && Number.isInteger(col) ? { row, col } : undefined;
};

const isNumeric = (value: CellValue): boolean =>
  value.type === 'number' || value.type === 'currency';

const clampSize = (size: number, min: number, max: number): number =>
  Math.round(Math.min(Math.max(size, min), max));

/** Sums of sizes before each index: offsets[i] is where item i starts. */
const offsetsOf = (count: number, sizeOf: (index: number) => number): number[] => {
  const offsets = [0];
  for (let index = 0; index < count; index += 1) {
    offsets.push((offsets[index] ?? 0) + sizeOf(index));
  }
  return offsets;
};

/**
 * The virtualizer's range extractor: the rendered span, plus the anchor of every merge that
 * reaches into it (a merged cell is drawn by its anchor, even when the anchor is scrolled away).
 * Indexes count the scrolling part only, after `frozen` rows or columns.
 */
export const withAnchors =
  (merges: readonly Range[], frozen: number, axis: 'rows' | 'cols') =>
  (span: Span): number[] => {
    const indexes = new Set(defaultRangeExtractor(span));
    for (const merge of merges) {
      const [first, last] = axis === 'rows' ? [merge.top, merge.bottom] : [merge.left, merge.right];
      if (first < frozen) continue;
      const start = first - frozen;
      if (last - frozen >= span.startIndex && start <= span.endIndex) indexes.add(start);
    }
    return [...indexes].sort((a, b) => a - b);
  };

/** The classes of a cell's mark: its state, and the local, server and marked layout. */
export const markClassesOf = (mark: CellMark | undefined): string[] =>
  mark === undefined
    ? []
    : [
        mark.state === undefined ? '' : `grid__cell--state-${mark.state}`,
        mark.state === undefined && !mark.server ? '' : 'grid__cell--marked',
        mark.server ? 'grid__cell--server' : '',
        mark.local ? 'grid__cell--local' : '',
      ].filter((name) => name !== '');

/** What a cell's mark says in words (its tooltip and screen reader text); empty: nothing. */
/** "Source unavailable since HH:MM", for a cell whose source keeps failing; else empty. */
export const unavailableTextOf = (mark: CellMark, t: Translate, timeZone?: string): string =>
  mark.unavailableSince === undefined
    ? ''
    : t('cellState.unavailableSince', { time: clockTimeOf(mark.unavailableSince, timeZone) });

export const markTextOf = (mark: CellMark, t: Translate, timeZone?: string): string =>
  [
    mark.state === undefined ? '' : t(CELL_STATE_LABELS[mark.state]),
    unavailableTextOf(mark, t, timeZone),
    mark.local ? t('cellState.local') : '',
    mark.server ? t('cellState.serverNote') : '',
  ]
    .filter((part) => part !== '')
    .join('. ');

/** The state icon and the server badge (decorative: the cell says them in words). */
function CellMarks({ mark, t }: { readonly mark: CellMark; readonly t: Translate }) {
  if (mark.state === undefined && !mark.server && mark.unavailableSince === undefined) return null;
  return (
    <span className="grid__marks" aria-hidden="true">
      {mark.unavailableSince === undefined ? null : (
        <span className="grid__note">{unavailableTextOf(mark, t)}</span>
      )}
      {mark.state === undefined ? null : <StateIcon state={mark.state} />}
      {mark.server ? <span className="grid__badge">{t('cellState.server')}</span> : null}
    </span>
  );
}

/**
 * Cell text as plain text; http(s) addresses become buttons that ask before opening, unless
 * there is no `onOpenLink` (then they stay plain text).
 */
function CellText({
  text,
  onOpenLink,
}: {
  readonly text: string;
  readonly onOpenLink: ((href: string) => void) | undefined;
}) {
  if (onOpenLink === undefined) return <span className="grid__text">{text}</span>;
  return (
    <span className="grid__text">
      {linkify(text).map((segment, index) =>
        segment.kind === 'text' ? (
          segment.text
        ) : (
          <button
            key={index}
            type="button"
            tabIndex={-1}
            className="grid__link"
            onClick={() => {
              onOpenLink(segment.href);
            }}
          >
            {segment.text}
          </button>
        ),
      )}
    </span>
  );
}

function CellEditor({
  editing,
  label,
  noteId,
  t,
  onChange,
  onKeyDown,
  onBlur,
}: {
  readonly editing: Editing;
  readonly label: string;
  readonly noteId: string;
  readonly t: Translate;
  readonly onChange: (text: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onBlur: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current;
    if (input === null) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, []);
  const { error, hint } = editing;
  const note = error ?? hint;
  return (
    <>
      <input
        ref={ref}
        className="grid__editor"
        value={editing.text}
        aria-label={label}
        aria-invalid={error !== undefined}
        aria-describedby={note === undefined ? undefined : noteId}
        spellCheck={false}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
      {error !== undefined ? (
        <span id={noteId} className="grid__note grid__note--error" role="alert">
          {t(error.key, error.params)}
        </span>
      ) : hint !== undefined ? (
        <span id={noteId} className="grid__note grid__note--hint" role="status">
          {t(hint.key, hint.params)}
        </span>
      ) : null}
    </>
  );
}

/** The edge of a header that resizes its column or row when dragged. */
function ResizeHandle({
  kind,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  readonly kind: 'column' | 'row';
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: () => void;
}) {
  // Pointer only: the size dialog is the keyboard way to resize, so the handle stays out of the
  // accessibility tree and the tab order.
  return (
    <div
      aria-hidden="true"
      className={`grid__resize grid__resize--${kind}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      // Capture also ends without a pointerup (another window takes the pointer): stop resizing.
      onLostPointerCapture={onPointerCancel}
    />
  );
}

export function Grid({
  label,
  columns,
  rows,
  valueAt,
  onEdit,
  plainLinks = false,
  rowHeight = DEFAULT_ROW_HEIGHT,
  viewport = DEFAULT_VIEWPORT,
  styleAt,
  merges = NO_MERGES,
  frozenRows = 0,
  frozenColumns = 0,
  onResizeColumn,
  onResizeRow,
  onSelectionChange,
  scale = 1,
  selectRequest,
  markAt,
}: GridProps) {
  const { t, locale } = useI18n();
  const format = useMemo(() => cellFormatFor(locale, cellWordsOf(t), BOOLEAN_WORDS), [locale, t]);
  const gridId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const bounds: Bounds = { rows: rows.length, cols: columns.length };
  const empty = isEmpty(bounds);
  const fr = Math.min(Math.max(frozenRows, 0), rows.length);
  const fc = Math.min(Math.max(frozenColumns, 0), columns.length);
  const named = useMemo(() => rows.some((row) => row.name !== undefined), [rows]);
  const headerWidth = named ? NAMED_ROW_HEADER_WIDTH : ROW_HEADER_WIDTH;

  const [storedSelection, setStoredSelection] = useState(START);
  const clamped = empty ? START : clampSelection(storedSelection, bounds);
  const selection: Selection = {
    anchor: snapToAnchor(merges, clamped.anchor),
    active: snapToAnchor(merges, clamped.active),
  };
  const range = coverMerges(rangeOf(selection), merges);
  const [editing, setEditingState] = useState<Editing | undefined>(undefined);
  // The editing state as of now (event handlers that run before a re-render read this).
  const editingRef = useRef<Editing | undefined>(undefined);
  const [linkHref, setLinkHref] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState('');
  const dragging = useRef(false);
  const [resize, setResize] = useState<Resize | undefined>(undefined);

  const columnWidth = (index: number): number =>
    resize?.kind === 'column' && resize.index === index
      ? resize.size
      : (columns[index]?.width ?? 0);
  const rowSize = (index: number): number =>
    resize?.kind === 'row' && resize.index === index
      ? resize.size
      : (rows[index]?.height ?? rowHeight);
  const columnOffsets = offsetsOf(fc, columnWidth);
  const rowOffsets = offsetsOf(fr, rowSize);
  const frozenWidth = columnOffsets[fc] ?? 0;
  const frozenHeight = rowOffsets[fr] ?? 0;
  const headHeight = rowHeight + frozenHeight;

  const rowVirtualizer = useVirtualizer({
    count: rows.length - fr,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rowSize(index + fr),
    overscan: ROW_OVERSCAN,
    rangeExtractor: withAnchors(merges, fr, 'rows'),
    // The sticky header row and the frozen rows sit above the scrolling rows.
    scrollMargin: headHeight,
    scrollPaddingStart: headHeight,
    initialRect: viewport,
    useFlushSync: false,
  });
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length - fc,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => columnWidth(index + fc),
    overscan: COLUMN_OVERSCAN,
    rangeExtractor: withAnchors(merges, fc, 'cols'),
    // The sticky row headers and the frozen columns sit left of the scrolling columns.
    scrollMargin: headerWidth + frozenWidth,
    scrollPaddingStart: headerWidth + frozenWidth,
    initialRect: viewport,
    useFlushSync: false,
  });

  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowVirtualizer, rows, rowHeight, fr, resize]);
  useEffect(() => {
    columnVirtualizer.measure();
  }, [columnVirtualizer, columns, fc, resize]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('pointerup', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
    };
  }, []);

  // Tell the caller what is selected, when it changes.
  const selectionKey = `${String(range.top)},${String(range.left)},${String(range.bottom)},${String(range.right)}:${String(selection.active.row)},${String(selection.active.col)}`;
  // Range and active are new objects on every render, so the key (their numbers) decides when to
  // call; the ref holds the newest values and callback.
  const latestSelection = useRef({ range, active: selection.active, onSelectionChange });
  latestSelection.current = { range, active: selection.active, onSelectionChange };
  useEffect(() => {
    if (empty) return;
    const latest = latestSelection.current;
    latest.onSelectionChange?.({ range: latest.range, active: latest.active });
  }, [selectionKey, empty]);

  const setEditing = (next: Editing | undefined) => {
    editingRef.current = next;
    setEditingState(next);
  };
  const focusGrid = () => {
    scrollRef.current?.focus({ preventScroll: true });
  };
  /** Selects and scrolls the active cell into view (frozen rows and columns always are). */
  const show = (next: Selection) => {
    setStoredSelection(next);
    if (next.active.row >= fr) rowVirtualizer.scrollToIndex(next.active.row - fr);
    if (next.active.col >= fc) columnVirtualizer.scrollToIndex(next.active.col - fc);
  };
  // A cell asked for from outside: select it and focus the grid, once per request.
  const requestKey = selectRequest?.key;
  // Only a new request selects; the ref holds the newest values to do it with.
  const latestRequest = useRef({ selectRequest, show, empty, bounds });
  latestRequest.current = { selectRequest, show, empty, bounds };
  useEffect(() => {
    const latest = latestRequest.current;
    if (latest.selectRequest === undefined || latest.empty) return;
    const target = { row: latest.selectRequest.row, col: latest.selectRequest.col };
    latest.show(selectCell(clampSelection(selectCell(target), latest.bounds).active));
    if (latest.selectRequest.focus !== false) scrollRef.current?.focus({ preventScroll: true });
  }, [requestKey]);

  const valueOf = ({ row, col }: Position): CellValue => {
    const rowId = rows[row]?.id;
    const columnId = columns[col]?.id;
    return rowId === undefined || columnId === undefined ? EMPTY_VALUE : valueAt(rowId, columnId);
  };

  const readOnly = onEdit === undefined;

  const startEditing = (position: Position, text?: string) => {
    if (readOnly) return;
    show(selectCell(position));
    setEditing({ ...position, text: text ?? format.edit(valueOf(position)) });
  };

  /**
   * Saves the edit when its text is a valid value; otherwise shows why. Text that could be read
   * another way first shows how it will be read, unless `confirm` (a second Enter, or leaving the
   * cell). Returns whether the edit is closed.
   */
  const commitEditing = (confirm: boolean): boolean => {
    const current = editingRef.current;
    if (current === undefined) return true;
    const rowId = rows[current.row]?.id;
    const column = columns[current.col];
    if (rowId === undefined || column === undefined) {
      setEditing(undefined);
      return true;
    }
    const previous = valueAt(rowId, column.id);
    const parsed = format.parse(current.text, column.type, previous);
    if (!parsed.ok) {
      setEditing({ row: current.row, col: current.col, text: current.text, error: parsed.error });
      return false;
    }
    if (parsed.hint !== undefined && !confirm && current.hint === undefined) {
      setEditing({ row: current.row, col: current.col, text: current.text, hint: parsed.hint });
      return false;
    }
    setEditing(undefined);
    if (!sameValue(parsed.value, previous)) {
      onEdit?.([{ rowId, columnId: column.id, value: parsed.value }]);
    }
    return true;
  };

  /** Where Tab goes from a position: past the merge it is in, or out of the grid at the edge. */
  const tabFrom = (position: Position, back: boolean): Position | undefined => {
    const merge = mergeAt(merges, position.row, position.col);
    const edge =
      merge === undefined ? position : { row: position.row, col: back ? merge.left : merge.right };
    const next = tabTarget(edge, back, bounds);
    return next === undefined ? undefined : snapToAnchor(merges, next);
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || empty) return;
    const command = gridCommandOf(event);
    if (command === undefined) return;
    const { active } = selection;
    switch (command.kind) {
      case 'move': {
        const next = stepFrom(merges, active, command, bounds);
        show(command.extend ? { anchor: selection.anchor, active: next } : selectCell(next));
        break;
      }
      case 'tab': {
        const next = tabFrom(active, command.back);
        // At the end of the row Tab leaves the grid, as it does everywhere else.
        if (next === undefined) return;
        show(selectCell(next));
        break;
      }
      case 'enter':
        show(selectCell(stepFrom(merges, active, { row: command.back ? -1 : 1, col: 0 }, bounds)));
        break;
      case 'edit':
        if (readOnly) return;
        startEditing(active, command.text);
        break;
      case 'collapse':
        if (isSingleCell(selection)) return;
        show(selectCell(active));
        break;
      case 'openLink': {
        if (plainLinks) return;
        const column = columns[active.col];
        if (column === undefined) return;
        const href = firstLink(format.display(valueOf(active), column));
        if (href === undefined) return;
        setLinkHref(href);
        break;
      }
    }
    event.preventDefault();
  };

  const onEditorKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const command = editCommandOf(event);
    const current = editingRef.current;
    if (command === undefined || current === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (command.kind === 'cancel') {
      setEditing(undefined);
      focusGrid();
      return;
    }
    if (!commitEditing(false)) return;
    const position = { row: current.row, col: current.col };
    const next =
      command.then === 'enter'
        ? stepFrom(merges, position, { row: command.back ? -1 : 1, col: 0 }, bounds)
        : (tabFrom(position, command.back) ?? position);
    show(selectCell(next));
    focusGrid();
  };

  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    // Keep focus on the grid (not on a link button) and stop text selection while dragging.
    if (event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    focusGrid();
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || empty) return;
    const position = positionOf(event.target);
    if (position === undefined) return;
    const current = editingRef.current;
    if (current !== undefined) {
      if (current.row === position.row && current.col === position.col) return;
      // An edit that is not valid stays open, with its error, until fixed or cancelled.
      if (!commitEditing(true)) return;
    }
    show(event.shiftKey ? { anchor: selection.anchor, active: position } : selectCell(position));
    dragging.current = true;
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const position = positionOf(event.target);
    if (position === undefined) return;
    if (position.row === selection.active.row && position.col === selection.active.col) return;
    setStoredSelection({ anchor: selection.anchor, active: position });
  };

  const onDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    const position = positionOf(event.target);
    if (position !== undefined && editingRef.current === undefined) startEditing(position);
  };

  // ---- resizing by dragging a header's edge ---------------------------------------------------

  const resizeRef = useRef<Resize | undefined>(undefined);
  const setResizing = (next: Resize | undefined) => {
    resizeRef.current = next;
    setResize(next);
  };
  const resizeHandlers = (kind: 'column' | 'row', index: number) => {
    const [min, max] =
      kind === 'column' ? [minColumnWidth, maxColumnWidth] : [minRowHeight, maxRowHeight];
    // In grid px: on a zoomed canvas, the pointer moves `scale` screen px per grid px.
    const along = (event: PointerEvent) =>
      (kind === 'column' ? event.clientX : event.clientY) / scale;
    return {
      kind,
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = kind === 'column' ? columnWidth(index) : rowSize(index);
        setResizing({ kind, index, origin: along(event), start, size: start });
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const current = resizeRef.current;
        if (current === undefined) return;
        const size = clampSize(current.start + along(event) - current.origin, min, max);
        if (size !== current.size) setResizing({ ...current, size });
      },
      onPointerUp: () => {
        const current = resizeRef.current;
        setResizing(undefined);
        if (current === undefined || current.size === current.start) return;
        if (kind === 'column') {
          const column = columns[index];
          if (column !== undefined) onResizeColumn?.(column.id, current.size);
        } else {
          const row = rows[index];
          if (row !== undefined) onResizeRow?.(row.id, current.size);
        }
      },
      onPointerCancel: () => {
        setResizing(undefined);
      },
    };
  };

  // Copy and paste come as document events: with nothing selected on the page, browsers send
  // them to the document rather than to the focused grid. They apply while the grid has focus
  // (not while a cell's editor does, which keeps the browser's own copy and paste).
  const clipboard = useRef<Record<'copy' | 'paste', (data: DataTransfer) => boolean>>({
    copy: () => false,
    paste: () => false,
  });
  useEffect(() => {
    clipboard.current = {
      copy: (data) => {
        if (empty) return false;
        data.setData('text/plain', copyRange(range, columns, rows, valueAt, format));
        return true;
      },
      paste: (data) => {
        if (empty || onEdit === undefined) return false;
        const result = pasteEdits(
          data.getData('text/plain'),
          range,
          columns,
          rows,
          valueAt,
          format,
          (row, col) => isCovered(merges, row, col),
        );
        if (result.edits.length > 0) onEdit(result.edits);
        if (result.area !== undefined) {
          // The pasted cells stay selected, with the top-left one active.
          const { top, left, bottom, right } = result.area;
          setStoredSelection({
            anchor: { row: bottom, col: right },
            active: { row: top, col: left },
          });
        }
        const notes = [
          result.skipped > 0 ? t('grid.paste.skipped', { count: result.skipped }) : '',
          result.ambiguous > 0 ? t('grid.paste.ambiguous', { count: result.ambiguous }) : '',
        ];
        setStatus(notes.filter((note) => note !== '').join(' '));
        return true;
      },
    };
  });
  useEffect(() => {
    const handle = (kind: 'copy' | 'paste') => (event: ClipboardEvent) => {
      if (document.activeElement !== scrollRef.current || event.clipboardData === null) return;
      if (clipboard.current[kind](event.clipboardData)) event.preventDefault();
    };
    const onCopy = handle('copy');
    const onPaste = handle('paste');
    document.addEventListener('copy', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, []);

  // ---- rendering --------------------------------------------------------------------------------

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualColumns = columnVirtualizer.getVirtualItems();
  const totalWidth = headerWidth + frozenWidth + columnVirtualizer.getTotalSize();
  const cellId = (row: number, col: number) => `${gridId}-cell-${String(row)}-${String(col)}`;
  const rowShown = (row: number) => row < fr || virtualRows.some((item) => item.index === row - fr);
  const columnShown = (col: number) =>
    col < fc || virtualColumns.some((item) => item.index === col - fc);
  const activeRendered =
    !empty &&
    editing === undefined &&
    rowShown(selection.active.row) &&
    columnShown(selection.active.col);

  /** The span in px of a merged cell along one axis, from its first to its last index. */
  const spanOf = (first: number, last: number, sizeOf: (index: number) => number): number => {
    let total = 0;
    for (let index = first; index <= last; index += 1) total += sizeOf(index);
    return total;
  };

  /** One gridcell, at `left` px in its row (or its container, for frozen columns). */
  const renderCell = (rowIndex: number, row: GridRow, col: number, left: number): ReactNode => {
    const column = columns[col];
    if (column === undefined || isCovered(merges, rowIndex, col)) return null;
    const merge = mergeAt(merges, rowIndex, col);
    const value = valueAt(row.id, column.id);
    const css = cellCssOf(styleAt?.(row.id, column.id));
    const mark = markAt?.(row.id, column.id);
    const markText = mark === undefined ? '' : markTextOf(mark, t);
    const active = !empty && selection.active.row === rowIndex && selection.active.col === col;
    const cellEditing = editing?.row === rowIndex && editing.col === col ? editing : undefined;
    const classes = [
      'grid__cell',
      isNumeric(value) ? 'grid__cell--number' : '',
      merge === undefined ? '' : 'grid__cell--merged',
      active ? 'grid__cell--active' : '',
      cellEditing === undefined ? '' : 'grid__cell--editing',
      ...css.classNames,
      ...markClassesOf(mark),
    ].filter((name) => name !== '');
    const style: CSSProperties = {
      ...css.style,
      left,
      width: merge === undefined ? columnWidth(col) : spanOf(merge.left, merge.right, columnWidth),
      ...(merge === undefined ? {} : { height: spanOf(merge.top, merge.bottom, rowSize) }),
    };
    return (
      <div
        key={column.id}
        id={cellId(rowIndex, col)}
        role="gridcell"
        aria-colindex={col + 2}
        aria-rowspan={merge === undefined ? undefined : merge.bottom - merge.top + 1}
        aria-colspan={merge === undefined ? undefined : merge.right - merge.left + 1}
        aria-selected={!empty && inRange(range, rowIndex, col)}
        data-row={rowIndex}
        data-col={col}
        className={classes.join(' ')}
        style={style}
        title={markText === '' ? undefined : markText}
      >
        {mark?.flash === undefined ? null : (
          <span key={`flash-${String(mark.flash)}`} className="grid__flash" aria-hidden="true" />
        )}
        {mark === undefined ? null : <CellMarks mark={mark} t={t} />}
        {cellEditing === undefined ? (
          <>
            <CellText
              text={format.display(value, column)}
              onOpenLink={plainLinks ? undefined : setLinkHref}
            />
            {markText === '' ? null : <span className="visually-hidden">{markText}</span>}
          </>
        ) : (
          <CellEditor
            editing={cellEditing}
            label={t('grid.edit.label', {
              column: column.name,
              row: row.name ?? rowIndex + 1,
            })}
            noteId={`${cellId(rowIndex, col)}-note`}
            t={t}
            onChange={(text) => {
              setEditing({ row: rowIndex, col, text });
            }}
            onKeyDown={onEditorKeyDown}
            onBlur={() => {
              // Leaving the cell saves a valid edit; one that is not valid stays.
              commitEditing(true);
            }}
          />
        )}
      </div>
    );
  };

  /** The frozen columns of a row: a sticky strip that stays at the left when scrolling. */
  const frozenStrip = (children: ReactNode): ReactNode =>
    fc === 0 ? null : (
      <div
        role="presentation"
        className="grid__frozen"
        style={{ left: headerWidth, width: frozenWidth }}
      >
        {children}
      </div>
    );

  const renderRowContent = (rowIndex: number, row: GridRow): ReactNode => (
    <>
      <div
        role="rowheader"
        aria-colindex={1}
        className="grid__row-header"
        style={{ width: headerWidth }}
      >
        <span className="grid__text">{row.name ?? rowIndex + 1}</span>
        {onResizeRow === undefined ? null : <ResizeHandle {...resizeHandlers('row', rowIndex)} />}
      </div>
      {frozenStrip(
        Array.from({ length: fc }, (_, col) =>
          renderCell(rowIndex, row, col, columnOffsets[col] ?? 0),
        ),
      )}
      {virtualColumns.map((item) => renderCell(rowIndex, row, item.index + fc, item.start))}
    </>
  );

  const columnHeader = (col: number, left: number): ReactNode => {
    const column = columns[col];
    if (column === undefined) return null;
    return (
      <div
        key={column.id}
        role="columnheader"
        aria-colindex={col + 2}
        className="grid__column-header"
        style={{ left, width: columnWidth(col) }}
      >
        <span className="grid__text">{column.name}</span>
        {onResizeColumn === undefined ? null : <ResizeHandle {...resizeHandlers('column', col)} />}
      </div>
    );
  };

  const rowClass = (rowIndex: number, extra: string): string =>
    ['grid__row', extra, editing?.row === rowIndex ? 'grid__row--editing' : '']
      .filter((name) => name !== '')
      .join(' ');

  return (
    <div className="grid-view">
      <div
        ref={scrollRef}
        className={resize === undefined ? 'grid' : `grid grid--resizing-${resize.kind}`}
        role="grid"
        aria-label={label}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length + 1}
        aria-multiselectable="true"
        aria-readonly={readOnly ? 'true' : undefined}
        aria-activedescendant={
          activeRendered ? cellId(selection.active.row, selection.active.col) : undefined
        }
        tabIndex={0}
        onKeyDown={onGridKeyDown}
        onMouseDown={onMouseDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onDoubleClick={onDoubleClick}
      >
        <div
          role="rowgroup"
          className="grid__head"
          style={{ width: totalWidth, height: headHeight }}
        >
          <div
            role="row"
            aria-rowindex={1}
            className="grid__row grid__row--head"
            style={{ width: totalWidth, height: rowHeight }}
          >
            <div
              role="columnheader"
              aria-colindex={1}
              className="grid__corner"
              style={{ width: headerWidth }}
            >
              <span className="visually-hidden">{t('grid.rowNumber')}</span>
            </div>
            {frozenStrip(
              Array.from({ length: fc }, (_, col) => columnHeader(col, columnOffsets[col] ?? 0)),
            )}
            {virtualColumns.map((item) => columnHeader(item.index + fc, item.start))}
          </div>
          {rows.slice(0, fr).map((row, rowIndex) => (
            <div
              key={row.id}
              role="row"
              aria-rowindex={rowIndex + 2}
              className={rowClass(rowIndex, 'grid__row--frozen')}
              style={{ width: totalWidth, height: rowSize(rowIndex) }}
            >
              {renderRowContent(rowIndex, row)}
            </div>
          ))}
        </div>
        <div
          role="rowgroup"
          className="grid__body"
          style={{ width: totalWidth, height: rowVirtualizer.getTotalSize() }}
        >
          {virtualRows.map((item) => {
            const rowIndex = item.index + fr;
            const row = rows[rowIndex];
            if (row === undefined) return null;
            return (
              <div
                key={row.id}
                role="row"
                aria-rowindex={rowIndex + 2}
                className={rowClass(rowIndex, '')}
                style={{
                  transform: `translateY(${String(item.start - headHeight)}px)`,
                  width: totalWidth,
                  height: item.size,
                }}
              >
                {renderRowContent(rowIndex, row)}
              </div>
            );
          })}
        </div>
      </div>
      <p className="grid-view__status" role="status">
        {status}
      </p>
      <LinkConfirmDialog
        href={linkHref}
        onClose={() => {
          setLinkHref(undefined);
          focusGrid();
        }}
      />
    </div>
  );
}
