// One table on the canvas, at its position and size from the Table contract. Its header moves
// it: drag the header (or the move handle), or focus the handle and press the arrow keys. The
// move is one operation when the drag ends; the table follows the pointer until then.
import type { Table } from '@livetables/contracts';
import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Density } from '../preferences.js';
import type { OperationMaker } from '../table/commands.js';
import { TableView, type HeaderHandlers } from '../table/TableView.js';
import { Button } from '../ui/Button.js';
import { Menu } from '../ui/Menu.js';
import { MoveIcon } from '../ui/icons.js';
import type { SelectRequest } from '../grid/Grid.js';
import type { ArrowMode } from './flow.js';
import type { Point } from './viewport.js';

/** How far one arrow key press moves a table, in canvas units (with Shift: `MOVE_STEP_LARGE`). */
export const MOVE_STEP = 10;
export const MOVE_STEP_LARGE = 50;

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/** The position an arrow key moves a table to; undefined for other keys. */
export const arrowMove = (position: Point, key: string, shift: boolean): Point | undefined => {
  const direction = ARROWS[key];
  if (direction === undefined) return undefined;
  const step = shift ? MOVE_STEP_LARGE : MOVE_STEP;
  return { x: position.x + direction.x * step, y: position.y + direction.y * step };
};

/** Where a dragged table is: its start plus the pointer's movement, in whole canvas units. */
export const draggedTo = (start: Point, origin: Point, pointer: Point, zoom: number): Point => ({
  x: Math.round(start.x + (pointer.x - origin.x) / zoom),
  y: Math.round(start.y + (pointer.y - origin.y) / zoom),
});

/**
 * Whether a press on the header starts a drag: not on its buttons, except the move handle, and
 * not in its menus (React passes their events up through the header, though they are elsewhere
 * in the page).
 */
const startsDrag = (header: Element, target: EventTarget): boolean =>
  target instanceof Element &&
  header.contains(target) &&
  (target.closest('[data-move-handle]') !== null ||
    target.closest('button, a, input, select, textarea') === null);

interface Drag {
  readonly origin: Point;
  readonly start: Point;
  readonly at: Point;
}

export interface TableFrameProps {
  readonly table: Table;
  /** The canvas zoom (pointer movement is divided by it). */
  readonly zoom: number;
  readonly density: Density;
  readonly onDensityChange: (density: Density) => void;
  readonly maker: OperationMaker;
  readonly onMove: (tableId: string, to: Point) => void;
  readonly onRename: (tableId: string) => void;
  readonly onDelete: (tableId: string) => void;
  readonly onZoomTo: (tableId: string) => void;
  /** Whether this table's flow arrows are open or bundled (its own toggle, or the global one). */
  readonly flowMode?: ArrowMode;
  readonly onToggleFlow?: (tableId: string) => void;
  readonly selectRequest?: SelectRequest | undefined;
  readonly onCellFocus?: (tableId: string, rowId: string, columnId: string) => void;
  /** The focus moved into the table, or into a menu or dialog of it. */
  readonly onActive?: (tableId: string) => void;
}

export function TableFrame({
  table,
  zoom,
  density,
  onDensityChange,
  maker,
  onMove,
  onRename,
  onDelete,
  onZoomTo,
  flowMode = 'open',
  onToggleFlow,
  selectRequest,
  onCellFocus,
  onActive,
}: TableFrameProps) {
  const { t } = useI18n();
  const hintId = useId();
  const [drag, setDragState] = useState<Drag | undefined>(undefined);
  // The drag as of now: pointer events can come before a re-render.
  const dragRef = useRef<Drag | undefined>(undefined);
  const setDrag = (next: Drag | undefined) => {
    dragRef.current = next;
    setDragState(next);
  };

  const pointerOf = (event: ReactPointerEvent): Point => ({ x: event.clientX, y: event.clientY });

  const headerHandlers: HeaderHandlers = {
    onPointerDown: (event) => {
      if (event.button !== 0 || !startsDrag(event.currentTarget, event.target)) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const start = table.position;
      setDrag({ origin: pointerOf(event), start, at: start });
    },
    onPointerMove: (event) => {
      const current = dragRef.current;
      if (current === undefined) return;
      const at = draggedTo(current.start, current.origin, pointerOf(event), zoom);
      if (at.x !== current.at.x || at.y !== current.at.y) setDrag({ ...current, at });
    },
    onPointerUp: () => {
      const current = dragRef.current;
      setDrag(undefined);
      if (current !== undefined) onMove(table.id, current.at);
    },
    onPointerCancel: () => {
      setDrag(undefined);
    },
    onLostPointerCapture: () => {
      setDrag(undefined);
    },
  };

  const onHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const to = arrowMove(table.position, event.key, event.shiftKey);
    if (to === undefined) return;
    event.preventDefault();
    onMove(table.id, to);
  };

  const position = drag?.at ?? table.position;
  const handle = (
    <>
      <button
        type="button"
        className="table-frame__move"
        data-move-handle=""
        aria-label={t('canvas.table.move', { table: table.name })}
        aria-describedby={hintId}
        onKeyDown={onHandleKeyDown}
      >
        <MoveIcon />
      </button>
      <span id={hintId} className="visually-hidden">
        {t('canvas.table.moveHint')}
      </span>
    </>
  );
  const actions = (
    <Menu
      trigger={<Button>{t('canvas.table.menu')}</Button>}
      items={[
        {
          id: 'zoom',
          label: t('canvas.table.zoomTo'),
          onSelect: () => {
            onZoomTo(table.id);
          },
        },
        ...(onToggleFlow === undefined
          ? []
          : [
              {
                id: 'flow',
                label: t(flowMode === 'open' ? 'flow.table.bundle' : 'flow.table.unbundle'),
                onSelect: () => {
                  onToggleFlow(table.id);
                },
              },
            ]),
        {
          id: 'rename',
          label: t('canvas.table.rename'),
          onSelect: () => {
            onRename(table.id);
          },
        },
        {
          id: 'delete',
          label: t('canvas.table.delete'),
          onSelect: () => {
            onDelete(table.id);
          },
        },
      ]}
    />
  );

  return (
    <div
      className={drag === undefined ? 'table-frame' : 'table-frame table-frame--dragging'}
      data-table-id={table.id}
      style={{
        left: position.x,
        top: position.y,
        width: table.size.width,
        height: table.size.height,
      }}
      onFocus={() => {
        onActive?.(table.id);
      }}
    >
      <TableView
        table={table}
        density={density}
        onDensityChange={onDensityChange}
        maker={maker}
        handle={handle}
        actions={actions}
        headerHandlers={headerHandlers}
        scale={zoom}
        selectRequest={selectRequest}
        {...(onCellFocus === undefined
          ? {}
          : {
              onCellFocus: (rowId: string, columnId: string) => {
                onCellFocus(table.id, rowId, columnId);
              },
            })}
      />
    </div>
  );
}
