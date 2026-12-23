// The data grid: a virtualized spreadsheet view (TanStack Virtual renders only the rows and
// columns in view). It is presentational: values come in through `valueAt`, and edits go out
// through `onEdit`, already checked against the contracts value types; the caller turns them into
// operations. It knows nothing about the workbook or the engine.
import type { CellValue } from '@livetables/contracts';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { displayText, editText, parseCellInput, sameValue, type CellWords } from './cell-text.js';
import { copyRange, pasteEdits } from './copy-paste.js';
import { editCommandOf, gridCommandOf } from './keys.js';
import { LinkConfirmDialog } from './LinkConfirmDialog.js';
import { firstLink, linkify } from './links.js';
import {
  clampSelection,
  enterTarget,
  inRange,
  isEmpty,
  isSingleCell,
  moveSelection,
  rangeOf,
  selectCell,
  tabTarget,
  type Bounds,
  type Position,
  type Selection,
} from './selection.js';
import type { CellEdit, GridColumn, GridRow, ValueAt } from './types.js';
import { BOOLEAN_WORDS, cellWordsOf } from './words.js';

/** Row height when the caller gives none: the comfortable density. */
export const DEFAULT_ROW_HEIGHT = 28;
/** Width of the row number column, in px. */
export const ROW_HEADER_WIDTH = 56;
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
  /** Receives changed cells (typed in or pasted); cells whose value stays the same are left out. */
  readonly onEdit: (edits: readonly CellEdit[]) => void;
  /** Row height in px (see ROW_HEIGHT_PX for the densities). The header row has the same. */
  readonly rowHeight?: number;
  readonly viewport?: { readonly width: number; readonly height: number };
}

interface Editing {
  readonly row: number;
  readonly col: number;
  readonly text: string;
  /** Why the text is not a value of the column's type, after a try to save it. */
  readonly error?: MessageKey;
}

const START: Selection = selectCell({ row: 0, col: 0 });
const EMPTY_VALUE: CellValue = { type: 'empty' };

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

/** Cell text as plain text; http(s) addresses become buttons that ask before opening. */
function CellText({
  text,
  onOpenLink,
}: {
  readonly text: string;
  readonly onOpenLink: (href: string) => void;
}) {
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
  errorId,
  words,
  t,
  onChange,
  onKeyDown,
  onBlur,
}: {
  readonly editing: Editing;
  readonly label: string;
  readonly errorId: string;
  readonly words: CellWords;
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
  const { error } = editing;
  return (
    <>
      <input
        ref={ref}
        className="grid__editor"
        value={editing.text}
        aria-label={label}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
        spellCheck={false}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
      {error === undefined ? null : (
        <span id={errorId} className="grid__error" role="alert">
          {t(error, { true: words.true, false: words.false })}
        </span>
      )}
    </>
  );
}

export function Grid({
  label,
  columns,
  rows,
  valueAt,
  onEdit,
  rowHeight = DEFAULT_ROW_HEIGHT,
  viewport = DEFAULT_VIEWPORT,
}: GridProps) {
  const { t } = useI18n();
  const words = useMemo(() => cellWordsOf(t), [t]);
  const gridId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const bounds: Bounds = { rows: rows.length, cols: columns.length };
  const empty = isEmpty(bounds);

  const [storedSelection, setStoredSelection] = useState(START);
  const selection = empty ? START : clampSelection(storedSelection, bounds);
  const range = rangeOf(selection);
  const [editing, setEditingState] = useState<Editing | undefined>(undefined);
  // The editing state as of now (event handlers that run before a re-render read this).
  const editingRef = useRef<Editing | undefined>(undefined);
  const [linkHref, setLinkHref] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState('');
  const dragging = useRef(false);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rows[index]?.height ?? rowHeight,
    overscan: ROW_OVERSCAN,
    // The sticky header row sits above the first row.
    scrollMargin: rowHeight,
    scrollPaddingStart: rowHeight,
    initialRect: viewport,
    useFlushSync: false,
  });
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => columns[index]?.width ?? 0,
    overscan: COLUMN_OVERSCAN,
    // The sticky row number column sits left of the first column.
    scrollMargin: ROW_HEADER_WIDTH,
    scrollPaddingStart: ROW_HEADER_WIDTH,
    initialRect: viewport,
    useFlushSync: false,
  });

  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowVirtualizer, rows, rowHeight]);
  useEffect(() => {
    columnVirtualizer.measure();
  }, [columnVirtualizer, columns]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('pointerup', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
    };
  }, []);

  const setEditing = (next: Editing | undefined) => {
    editingRef.current = next;
    setEditingState(next);
  };
  const focusGrid = () => {
    scrollRef.current?.focus({ preventScroll: true });
  };
  /** Selects and scrolls the active cell into view. */
  const show = (next: Selection) => {
    setStoredSelection(next);
    rowVirtualizer.scrollToIndex(next.active.row);
    columnVirtualizer.scrollToIndex(next.active.col);
  };
  const valueOf = ({ row, col }: Position): CellValue => {
    const rowId = rows[row]?.id;
    const columnId = columns[col]?.id;
    return rowId === undefined || columnId === undefined ? EMPTY_VALUE : valueAt(rowId, columnId);
  };

  const startEditing = (position: Position, text?: string) => {
    show(selectCell(position));
    setEditing({ ...position, text: text ?? editText(valueOf(position), words) });
  };

  /** Saves the edit when its text is a valid value; otherwise shows why. Returns whether saved. */
  const commitEditing = (): boolean => {
    const current = editingRef.current;
    if (current === undefined) return true;
    const rowId = rows[current.row]?.id;
    const column = columns[current.col];
    if (rowId === undefined || column === undefined) {
      setEditing(undefined);
      return true;
    }
    const parsed = parseCellInput(current.text, column.type, BOOLEAN_WORDS);
    if (!parsed.ok) {
      setEditing({ ...current, error: parsed.error });
      return false;
    }
    setEditing(undefined);
    if (!sameValue(parsed.value, valueAt(rowId, column.id))) {
      onEdit([{ rowId, columnId: column.id, value: parsed.value }]);
    }
    return true;
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || empty) return;
    const command = gridCommandOf(event);
    if (command === undefined) return;
    const { active } = selection;
    switch (command.kind) {
      case 'move':
        show(moveSelection(selection, command, command.extend, bounds));
        break;
      case 'tab': {
        const next = tabTarget(active, command.back, bounds);
        // At the end of the row Tab leaves the grid, as it does everywhere else.
        if (next === undefined) return;
        show(selectCell(next));
        break;
      }
      case 'enter':
        show(selectCell(enterTarget(active, command.back, bounds)));
        break;
      case 'edit':
        startEditing(active, command.text);
        break;
      case 'collapse':
        if (isSingleCell(selection)) return;
        show(selectCell(active));
        break;
      case 'openLink': {
        const href = firstLink(displayText(valueOf(active), words));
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
    if (!commitEditing()) return;
    const position = { row: current.row, col: current.col };
    const next =
      command.then === 'enter'
        ? enterTarget(position, command.back, bounds)
        : (tabTarget(position, command.back, bounds) ?? position);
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
      if (!commitEditing()) return;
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
        data.setData('text/plain', copyRange(range, columns, rows, valueAt, words));
        return true;
      },
      paste: (data) => {
        if (empty) return false;
        const result = pasteEdits(
          data.getData('text/plain'),
          range,
          columns,
          rows,
          valueAt,
          BOOLEAN_WORDS,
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
        setStatus(result.skipped > 0 ? t('grid.paste.skipped', { count: result.skipped }) : '');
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

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualColumns = columnVirtualizer.getVirtualItems();
  const totalWidth = ROW_HEADER_WIDTH + columnVirtualizer.getTotalSize();
  const cellId = (row: number, col: number) => `${gridId}-cell-${String(row)}-${String(col)}`;
  const activeRendered =
    !empty &&
    editing === undefined &&
    virtualRows.some((item) => item.index === selection.active.row) &&
    virtualColumns.some((item) => item.index === selection.active.col);

  return (
    <div className="grid-view">
      <div
        ref={scrollRef}
        className="grid"
        role="grid"
        aria-label={label}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length + 1}
        aria-multiselectable="true"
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
          style={{ width: totalWidth, height: rowHeight }}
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
              style={{ width: ROW_HEADER_WIDTH }}
            >
              <span className="visually-hidden">{t('grid.rowNumber')}</span>
            </div>
            {virtualColumns.map((item) => (
              <div
                key={columns[item.index]?.id ?? item.index}
                role="columnheader"
                aria-colindex={item.index + 2}
                className="grid__column-header"
                style={{ left: item.start, width: item.size }}
              >
                {columns[item.index]?.name}
              </div>
            ))}
          </div>
        </div>
        <div
          role="rowgroup"
          className="grid__body"
          style={{ width: totalWidth, height: rowVirtualizer.getTotalSize() }}
        >
          {virtualRows.map((rowItem) => {
            const row = rows[rowItem.index];
            if (row === undefined) return null;
            const rowEditing = editing?.row === rowItem.index;
            return (
              <div
                key={row.id}
                role="row"
                aria-rowindex={rowItem.index + 2}
                className={rowEditing ? 'grid__row grid__row--editing' : 'grid__row'}
                style={{
                  transform: `translateY(${String(rowItem.start - rowHeight)}px)`,
                  width: totalWidth,
                  height: rowItem.size,
                }}
              >
                <div
                  role="rowheader"
                  aria-colindex={1}
                  className="grid__row-header"
                  style={{ width: ROW_HEADER_WIDTH }}
                >
                  {rowItem.index + 1}
                </div>
                {virtualColumns.map((columnItem) => {
                  const column = columns[columnItem.index];
                  if (column === undefined) return null;
                  const { index: col } = columnItem;
                  const value = valueAt(row.id, column.id);
                  const active =
                    !empty &&
                    selection.active.row === rowItem.index &&
                    selection.active.col === col;
                  const cellEditing = rowEditing && editing.col === col ? editing : undefined;
                  const classes = [
                    'grid__cell',
                    isNumeric(value) ? 'grid__cell--number' : '',
                    active ? 'grid__cell--active' : '',
                    cellEditing === undefined ? '' : 'grid__cell--editing',
                  ].filter((name) => name !== '');
                  return (
                    <div
                      key={column.id}
                      id={cellId(rowItem.index, col)}
                      role="gridcell"
                      aria-colindex={col + 2}
                      aria-selected={!empty && inRange(range, rowItem.index, col)}
                      data-row={rowItem.index}
                      data-col={col}
                      className={classes.join(' ')}
                      style={{ left: columnItem.start, width: columnItem.size }}
                    >
                      {cellEditing === undefined ? (
                        <CellText text={displayText(value, words)} onOpenLink={setLinkHref} />
                      ) : (
                        <CellEditor
                          editing={cellEditing}
                          label={t('grid.edit.label', {
                            column: column.name,
                            row: rowItem.index + 1,
                          })}
                          errorId={`${cellId(rowItem.index, col)}-error`}
                          words={words}
                          t={t}
                          onChange={(text) => {
                            setEditing({ row: rowItem.index, col, text });
                          }}
                          onKeyDown={onEditorKeyDown}
                          onBlur={() => {
                            // Leaving the grid saves a valid edit; one that is not valid stays.
                            commitEditing();
                          }}
                        />
                      )}
                    </div>
                  );
                })}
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
