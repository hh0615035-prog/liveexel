// The canvas: every table of the workbook at its position, in a view that pans and zooms. Drag
// the background (or use the arrow keys) to pan; the wheel, a trackpad pinch or a two-finger
// pinch zooms. Only the tables the view shows are rendered. Adding, renaming, moving and
// deleting tables are operations dispatched to the workbook store (AGENTS.md invariant 16), and
// so is importing a file as a new table; export writes the values cells show to a file.
// Flow arrows from the engine's dependency graph are drawn over the tables, and the
// Dependencies panel lists the selected cell's links.
import {
  maxOpenFlowArrows,
  type CellId,
  type CellValue,
  type Operation,
  type Table,
} from '@livetables/contracts';
import { analyzeChange } from '@livetables/engine';
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react';
import { useEvaluation } from '../evaluation/EvaluationProvider.js';
import { cellFormatFor, localeRulesOf } from '../grid/locale-format.js';
import { BOOLEAN_WORDS, cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Density } from '../preferences.js';
import type { OperationMaker } from '../table/commands.js';
import { describeHistoryError } from '../table/describe.js';
import { DeleteDialog, RenameDialog } from '../table/TableDialogs.js';
import { evaluatedCells, tableModelOf } from '../table/table-model.js';
import { sheetOf } from '../transfer/export-values.js';
import { importedTable } from '../transfer/import-plan.js';
import { ExportDialog, ImportDialog } from '../transfer/TransferDialogs.js';
import { Button } from '../ui/Button.js';
import { IconButton } from '../ui/IconButton.js';
import { FitIcon, MinusIcon, PlusIcon } from '../ui/icons.js';
import { EmptyState } from '../ui/states.js';
import { useWorkbook, useWorkbookStore } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';
import {
  NEW_TABLE_SIZE,
  addTable,
  moveTable,
  newTable,
  nextTableName,
  removeTable,
  renameTable,
} from './commands.js';
import { useMeasuredCells } from './anchors.js';
import { DependenciesPanel } from './DependenciesPanel.js';
import { FlowArrows, drawFlow, linkEnds } from './FlowArrows.js';
import {
  arrowInView,
  cellIdAt,
  cellPlaces,
  flowGraphOf,
  flowLinks,
  linkedPlaces,
  planFlow,
  tableMode,
  toggleAllModes,
  toggleTableMode,
  type CellPlace,
  type CellPosition,
  type FlowModes,
} from './flow.js';
import { TableFrame } from './TableFrame.js';
import {
  HOME,
  ZOOM_STEP,
  ensureVisible,
  fitRect,
  fitTables,
  panBy,
  pinchOf,
  pinchStep,
  placeTable,
  revealBox,
  tableRect,
  visibleRect,
  visibleTables,
  wheelFactor,
  zoomAt,
  type Point,
  type Rect,
  type Size,
  type Viewport,
} from './viewport.js';

/** How far one arrow key press pans the view, in screen px. */
export const PAN_STEP = 50;

const NO_SIZE: Size = { width: 0, height: 0 };
/** Every table shows its arrows one by one until a toggle bundles them. */
const ALL_OPEN: FlowModes = { global: 'open', tables: new Map() };

/** A cell to select in a table, from a link in the Dependencies panel. */
interface Jump {
  readonly tableId: string;
  readonly row: number;
  readonly col: number;
  readonly key: number;
}

const samePosition = (a: CellPosition | undefined, b: CellPosition): boolean =>
  a !== undefined && a.tableId === b.tableId && a.rowId === b.rowId && a.columnId === b.columnId;

export type ViewKeyAction =
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'reset' };

/**
 * Where a control inside the canvas is, when the keyboard focus moved to it: the view then pans
 * to show it (see `revealBox`). The canvas clips its content, so the browser cannot scroll it
 * there. Undefined for the canvas itself, a click, and a dialog or menu shown over the canvas.
 */
export const focusedBox = ({
  currentTarget: canvas,
  target,
}: FocusEvent<HTMLElement>): { readonly box: Rect; readonly size: Size } | undefined => {
  if (target === canvas || !canvas.contains(target) || !target.matches(':focus-visible')) {
    return undefined;
  }
  const outer = canvas.getBoundingClientRect();
  const { left, top, width, height } = target.getBoundingClientRect();
  return {
    box: { x: left - outer.left, y: top - outer.top, width, height },
    size: { width: outer.width, height: outer.height },
  };
};

/** What a key pressed on the focused canvas does to the view; undefined for other keys. */
export const viewKeyAction = (key: string): ViewKeyAction | undefined => {
  switch (key) {
    case 'ArrowLeft':
      return { kind: 'pan', dx: PAN_STEP, dy: 0 };
    case 'ArrowRight':
      return { kind: 'pan', dx: -PAN_STEP, dy: 0 };
    case 'ArrowUp':
      return { kind: 'pan', dx: 0, dy: PAN_STEP };
    case 'ArrowDown':
      return { kind: 'pan', dx: 0, dy: -PAN_STEP };
    case '+':
    case '=':
      return { kind: 'zoom', factor: ZOOM_STEP };
    case '-':
    case '_':
      return { kind: 'zoom', factor: 1 / ZOOM_STEP };
    case '0':
      return { kind: 'reset' };
    default:
      return undefined;
  }
};

/** The view after a key action; zooming keeps the centre of the viewport in place. */
export const applyViewKey = (view: Viewport, action: ViewKeyAction, size: Size): Viewport => {
  const center = { x: size.width / 2, y: size.height / 2 };
  switch (action.kind) {
    case 'pan':
      return panBy(view, action.dx, action.dy);
    case 'zoom':
      return zoomAt(view, center, action.factor);
    case 'reset':
      return zoomAt(view, center, 1 / view.zoom);
  }
};

/**
 * Whether a wheel event zooms the canvas. Over a table's grid the wheel scrolls the grid,
 * unless Ctrl is held (which is also how browsers report a trackpad pinch).
 */
export const wheelZooms = (overGrid: boolean, ctrlKey: boolean): boolean => ctrlKey || !overGrid;

const isOverGrid = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[role="grid"]') !== null;

export interface CanvasHandle {
  /** Shows the whole table, as large as fits (up to 100%). */
  readonly zoomToTable: (tableId: string) => void;
  /**
   * Selects a cell and focuses it, panning its table into view (an entry in the terminal panel).
   * A cell that no longer exists selects nothing.
   */
  readonly selectCell: (cellId: CellId) => void;
  /**
   * Selects a grid position and focuses it (a change in the review panel). No row: the first
   * row; no column: the first column. A table without that row or column is shown whole.
   */
  readonly selectPosition: (
    tableId: string,
    rowId: string | undefined,
    columnId: string | undefined,
  ) => void;
}

type DialogState =
  | { readonly kind: 'add' }
  | { readonly kind: 'import' }
  | { readonly kind: 'export' }
  | { readonly kind: 'rename' | 'delete'; readonly tableId: string };

export interface CanvasProps {
  readonly density: Density;
  readonly onDensityChange: (density: Density) => void;
  readonly maker: OperationMaker;
  readonly ref?: Ref<CanvasHandle>;
  /** The view to start with; absent: fit all tables once the canvas has a size. */
  readonly initialView?: Viewport;
  /** The viewport's size before it is measured (server rendering and tests). */
  readonly initialSize?: Size;
  /** The arrow modes to start with (tests); all open when absent. */
  readonly initialFlowModes?: FlowModes;
  /** The cell selected at first (tests); none when absent. */
  readonly initialSelected?: CellPosition;
}

export function Canvas({
  density,
  onDensityChange,
  maker,
  ref,
  initialView,
  initialSize,
  initialFlowModes = ALL_OPEN,
  initialSelected,
}: CanvasProps) {
  const { t, locale } = useI18n();
  const store = useWorkbookStore();
  const workbook = useWorkbook(selectWorkbook);
  const tables = workbook.tables;
  const [view, setView] = useState<Viewport>(initialView ?? HOME);
  const [size, setSize] = useState<Size | undefined>(initialSize);
  const [dialog, setDialog] = useState<DialogState | undefined>(undefined);
  const [message, setMessage] = useState('');
  const viewportRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<Size>(initialSize ?? NO_SIZE);
  // The store the view was last fitted for: a new workbook (a new store) is fitted again.
  const fittedFor = useRef(initialView === undefined ? undefined : store);
  // Pointers down on the background: one pans, two pinch.
  const pointers = useRef(new Map<number, Point>());
  const layerRef = useRef<HTMLDivElement>(null);
  // Flow arrows: open or bundled (a view setting of this session), the selected cell, and the
  // cell the Dependencies panel last jumped to.
  const [modes, setModes] = useState<FlowModes>(initialFlowModes);
  const [selected, setSelected] = useState<CellPosition | undefined>(initialSelected);
  const [jump, setJump] = useState<Jump | undefined>(undefined);
  const jumps = useRef(0);
  // The table the user works in (it, or a dialog of it, had the focus last).
  const [activeTable, setActiveTable] = useState<string | undefined>(undefined);

  const evaluation = useEvaluation();
  const format = useMemo(() => cellFormatFor(locale, cellWordsOf(t), BOOLEAN_WORDS), [locale, t]);
  const show = (value: CellValue) => format.display(value, { type: 'text' });

  // The viewport's size, kept up to date.
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      sizeRef.current = next;
      setSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Fit all tables when the canvas first has a size, and again for a new workbook.
  useEffect(() => {
    if (size === undefined || fittedFor.current === store) return;
    fittedFor.current = store;
    setView(fitTables(store.getState().workbook.tables, size));
  }, [size, store]);

  // Wheel zoom. A native listener, because React's wheel listener cannot prevent scrolling.
  useEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!wheelZooms(isOverGrid(event.target), event.ctrlKey)) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const at = { x: event.clientX - box.left, y: event.clientY - box.top };
      const factor = wheelFactor(event.deltaY, event.deltaMode);
      setView((current) => zoomAt(current, at, factor));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
    };
  }, []);

  const zoomToTable = (tableId: string) => {
    const table = store.getState().workbook.tables.find((candidate) => candidate.id === tableId);
    if (table !== undefined) setView(fitRect(tableRect(table), sizeRef.current));
  };

  const run = (operation: Operation | undefined) => {
    if (operation === undefined) return;
    const result = store.dispatch(operation);
    setMessage(result.ok ? '' : describeHistoryError(result.error, workbook, t));
  };
  const close = () => {
    setDialog(undefined);
  };

  const zoomBy = (factor: number) => {
    setView((current) => applyViewKey(current, { kind: 'zoom', factor }, sizeRef.current));
  };

  // ---- panning and pinching on the background ----

  const localPoint = (event: ReactPointerEvent): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const isBackground = (event: ReactPointerEvent) =>
    event.target === event.currentTarget ||
    (event.target instanceof Element && event.target.classList.contains('canvas__layer'));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isBackground(event) || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, localPoint(event));
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(event.pointerId);
    if (before === undefined) return;
    const after = localPoint(event);
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId);
    pointers.current.set(event.pointerId, after);
    const other = others[0]?.[1];
    if (other === undefined) {
      setView((current) => panBy(current, after.x - before.x, after.y - before.y));
    } else {
      setView((current) => pinchStep(current, pinchOf(before, other), pinchOf(after, other)));
    }
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const action = viewKeyAction(event.key);
    if (action === undefined) return;
    event.preventDefault();
    setView((current) => applyViewKey(current, action, sizeRef.current));
  };

  // ---- dialogs ----

  const tableNamed = (tableId: string) => tables.find((table) => table.id === tableId);

  const renderDialog = () => {
    if (dialog === undefined) return null;
    if (dialog.kind === 'add') {
      return (
        <RenameDialog
          title={t('canvas.add.title')}
          description={t('canvas.add.description')}
          initial={nextTableName(workbook, (number) => t('canvas.table.defaultName', { number }))}
          allowEmpty={false}
          submitLabel={t('canvas.add.submit')}
          onSubmit={(name) => {
            if (name === null) return;
            const position = placeTable(tables, view, sizeRef.current, NEW_TABLE_SIZE);
            const table = newTable(name, position, maker, (number) =>
              t('table.insertColumn.defaultName', { number }),
            );
            run(addTable(workbook, table, maker));
            close();
          }}
          onClose={close}
        />
      );
    }
    if (dialog.kind === 'import') {
      return (
        <ImportDialog
          localeDecimal={localeRulesOf(locale).decimal}
          onImport={(plan, name) => {
            const position = placeTable(tables, view, sizeRef.current, NEW_TABLE_SIZE);
            run(addTable(workbook, importedTable(plan, name, position, maker), maker));
            close();
          }}
          onClose={close}
        />
      );
    }
    if (dialog.kind === 'export') {
      return (
        <ExportDialog
          tables={tables}
          workbookName={workbook.name}
          sheetFor={(table) =>
            sheetOf(table, evaluatedCells(tableModelOf(table), evaluation).valueAt)
          }
          localeDecimal={localeRulesOf(locale).decimal}
          onClose={close}
        />
      );
    }
    const table = tableNamed(dialog.tableId);
    if (table === undefined) return null;
    if (dialog.kind === 'rename') {
      return (
        <RenameDialog
          title={t('canvas.rename.title', { table: table.name })}
          description={t('canvas.rename.description')}
          initial={table.name}
          allowEmpty={false}
          onSubmit={(name) => {
            if (name !== null) run(renameTable(workbook, table.id, name, maker));
            close();
          }}
          onClose={close}
        />
      );
    }
    const operation = removeTable(workbook, table.id, maker);
    if (operation === undefined) return null;
    return (
      <DeleteDialog
        title={t('canvas.delete.title', { table: table.name })}
        analysis={analyzeChange(workbook, operation)}
        workbook={workbook}
        show={show}
        onSubmit={() => {
          run(removeTable(workbook, table.id, maker));
          close();
        }}
        onClose={close}
      />
    );
  };

  const visible = visibleTables(tables, view, size ?? NO_SIZE);
  const offscreen = size === undefined ? 0 : tables.length - visible.length;
  // The active table stays rendered when it leaves the view (a smaller window, browser zoom):
  // otherwise its open dialog would close, and what was typed there would be lost.
  const shown = tables.filter((table) => visible.includes(table) || table.id === activeTable);

  // ---- flow arrows and the Dependencies panel ----

  const graph = useMemo(() => flowGraphOf(workbook), [workbook]);
  const places = useMemo(() => cellPlaces(workbook), [workbook]);
  const links = useMemo(
    () => (graph === undefined ? [] : flowLinks(graph, places)),
    [graph, places],
  );
  const linked = useMemo(() => linkedPlaces(links, places), [links, places]);
  const tablesById = useMemo(
    () => new Map<string, Table>(tables.map((table) => [table.id, table])),
    [tables],
  );
  const measured = useMeasuredCells(
    layerRef,
    view.zoom,
    linked,
    `${shown.map((table) => table.id).join(' ')}|${density}`,
  );
  const inView = visibleRect(view, size ?? NO_SIZE);
  const plan = planFlow(links, modes, (link) => {
    const ends = linkEnds(link, measured, tablesById);
    return ends !== undefined && arrowInView(ends.start, ends.end, inView);
  });
  const drawing = drawFlow(
    plan,
    measured,
    tablesById,
    selected === undefined ? undefined : cellIdAt(workbook, selected),
  );

  const toggleAll = () => {
    setModes(toggleAllModes);
  };
  const toggleTable = (tableId: string) => {
    setModes((current) => toggleTableMode(current, tableId));
  };
  const jumpTo = (place: Omit<CellPlace, 'cellId'>) => {
    const table = tablesById.get(place.tableId);
    if (table === undefined) return;
    setView((current) => ensureVisible(current, tableRect(table), sizeRef.current));
    jumps.current += 1;
    setJump({ tableId: place.tableId, row: place.row, col: place.col, key: jumps.current });
    setSelected({ tableId: place.tableId, rowId: place.rowId, columnId: place.columnId });
  };
  useImperativeHandle(ref, () => ({
    zoomToTable,
    selectCell: (cellId) => {
      const place = places.get(cellId);
      if (place !== undefined) jumpTo(place);
    },
    selectPosition: (tableId, rowId, columnId) => {
      const table = tablesById.get(tableId);
      if (table === undefined) return;
      const row =
        rowId === undefined ? 0 : table.rows.findIndex((candidate) => candidate.id === rowId);
      const col =
        columnId === undefined
          ? 0
          : table.columns.findIndex((candidate) => candidate.id === columnId);
      const rowAt = table.rows[row];
      const columnAt = table.columns[col];
      if (rowAt === undefined || columnAt === undefined) {
        zoomToTable(tableId);
        return;
      }
      jumpTo({
        tableId,
        rowId: rowAt.id,
        columnId: columnAt.id,
        row,
        col,
      });
    },
  }));
  const onCellFocus = (tableId: string, rowId: string, columnId: string) => {
    const next = { tableId, rowId, columnId };
    setSelected((current) => (samePosition(current, next) ? current : next));
  };

  const status = [
    offscreen > 0 ? t('canvas.offscreen', { count: offscreen }) : '',
    plan.autoBundled ? t('flow.autoBundled', { max: maxOpenFlowArrows }) : '',
  ]
    .filter((part) => part !== '')
    .join(' ');

  return (
    <div className="canvas">
      <div className="canvas__toolbar" role="toolbar" aria-label={t('canvas.toolbar')}>
        <Button
          onClick={() => {
            setDialog({ kind: 'add' });
          }}
        >
          <PlusIcon />
          {t('canvas.addTable')}
        </Button>
        <Button
          onClick={() => {
            setDialog({ kind: 'import' });
          }}
        >
          {t('canvas.import')}
        </Button>
        <Button
          disabled={tables.length === 0}
          onClick={() => {
            setDialog({ kind: 'export' });
          }}
        >
          {t('canvas.export')}
        </Button>
        <IconButton
          label={t('canvas.zoomOut')}
          icon={<MinusIcon />}
          onClick={() => {
            zoomBy(1 / ZOOM_STEP);
          }}
        />
        <span className="canvas__zoom">
          {t('canvas.zoomLevel', { percent: Math.round(view.zoom * 100) })}
        </span>
        <IconButton
          label={t('canvas.zoomIn')}
          icon={<PlusIcon />}
          onClick={() => {
            zoomBy(ZOOM_STEP);
          }}
        />
        <Button
          onClick={() => {
            setView((current) => applyViewKey(current, { kind: 'reset' }, sizeRef.current));
          }}
        >
          {t('canvas.zoomReset')}
        </Button>
        <Button
          onClick={() => {
            setView(fitTables(tables, sizeRef.current));
          }}
        >
          <FitIcon />
          {t('canvas.fit')}
        </Button>
        <Button aria-pressed={modes.global === 'bundled'} onClick={toggleAll}>
          {t('flow.bundleAll')}
        </Button>
      </div>
      <p className="canvas__message" role="alert">
        {message}
      </p>
      <p className="canvas__status" role="status">
        {status}
      </p>
      <div className="canvas__body">
        <div
          ref={viewportRef}
          className="canvas__viewport"
          tabIndex={0}
          aria-label={t('canvas.viewport')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onLostPointerCapture={onPointerEnd}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            const focused = focusedBox(event);
            if (focused === undefined) return;
            setView((current) => revealBox(current, focused.box, focused.size));
          }}
        >
          {tables.length === 0 ? (
            <div className="canvas__empty">
              <EmptyState message="main.canvas.empty" />
            </div>
          ) : null}
          <div
            ref={layerRef}
            className="canvas__layer"
            style={{
              transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.zoom)})`,
            }}
          >
            {shown.map((table) => (
              <TableFrame
                key={table.id}
                table={table}
                zoom={view.zoom}
                density={density}
                onDensityChange={onDensityChange}
                maker={maker}
                onMove={(tableId, to) => {
                  run(moveTable(workbook, tableId, to, maker));
                }}
                onRename={(tableId) => {
                  setDialog({ kind: 'rename', tableId });
                }}
                onDelete={(tableId) => {
                  setDialog({ kind: 'delete', tableId });
                }}
                onZoomTo={zoomToTable}
                flowMode={tableMode(modes, table.id)}
                onToggleFlow={toggleTable}
                selectRequest={jump?.tableId === table.id ? jump : undefined}
                onCellFocus={onCellFocus}
                onActive={setActiveTable}
              />
            ))}
            <FlowArrows drawing={drawing} />
          </div>
        </div>
        <DependenciesPanel
          workbook={workbook}
          graph={graph}
          places={places}
          selected={selected}
          onJump={jumpTo}
        />
      </div>
      {renderDialog()}
    </div>
  );
}
