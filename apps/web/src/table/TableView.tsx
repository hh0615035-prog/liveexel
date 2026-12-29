// One workbook table in the grid, wired to the workbook store: every change the grid, its menus
// and its dialogs make is an operation dispatched to the store (AGENTS.md invariant 16). Frozen
// rows and columns are a view setting of this session, not part of the workbook.
import type { CellValue, ColumnType, Operation, Table } from '@livetables/contracts';
import { analyzeChange } from '@livetables/engine';
import { useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { useInternalClipboard } from '../clipboard/internal-clipboard.js';
import { Grid, type SelectRequest } from '../grid/Grid.js';
import { cellFormatFor } from '../grid/locale-format.js';
import { crossesFreeze, mergeAt } from '../grid/merges.js';
import type { Range } from '../grid/selection.js';
import type { GridSelection } from '../grid/types.js';
import { BOOLEAN_WORDS, cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { DENSITIES, DENSITY_LABELS, ROW_HEIGHT_PX, type Density } from '../preferences.js';
import { useSchemaEditorOpener } from '../schema-editor/context.js';
import { Button } from '../ui/Button.js';
import { Menu, type MenuItem } from '../ui/Menu.js';
import { useWorkbook, useWorkbookStore } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';
import {
  changeColumnType,
  deleteColumn,
  deleteRow,
  editOperations,
  insertColumn,
  insertRow,
  mergeRange,
  mismatchedValues,
  renameColumn,
  renameRow,
  setCellSettings,
  setColumnFormat,
  setColumnWidth,
  setRowHeight,
  styleOperations,
  unmergeAt,
  type OperationMaker,
  type StyleChange,
} from './commands.js';
import { CellSettingsDialog } from './CellSettingsDialog.js';
import { copyWithSchema } from './copy-schema.js';
import { cellLabelOf, describeHistoryError } from './describe.js';
import {
  ChangeTypeDialog,
  DeleteDialog,
  FormatDialog,
  InsertColumnDialog,
  RenameDialog,
  SizeDialog,
  StyleDialog,
} from './TableDialogs.js';
import { evaluatedCells, tableModelOf } from './table-model.js';
import { useEvaluation } from '../evaluation/EvaluationProvider.js';
import { useWebhooksApi } from '../webhooks/WebhookSection.js';
import {
  CellHistoryDialog,
  recordsPastValues,
  useHistoryApi,
} from '../history/CellHistoryDialog.js';

interface Freeze {
  readonly rows: number;
  readonly columns: number;
}

type DialogState =
  | { readonly kind: 'renameRow' | 'rowHeight' | 'deleteRow'; readonly index: number }
  | {
      readonly kind: 'renameColumn' | 'columnWidth' | 'columnType' | 'format' | 'deleteColumn';
      readonly index: number;
    }
  | { readonly kind: 'insertColumn'; readonly index: number }
  | { readonly kind: 'style' }
  | { readonly kind: 'cellSettings'; readonly rowId: string; readonly columnId: string }
  /** The past values of a live cell with history on (P44, server workbooks). */
  | { readonly kind: 'cellHistory'; readonly rowId: string; readonly columnId: string };

const START: GridSelection = {
  range: { top: 0, left: 0, bottom: 0, right: 0 },
  active: { row: 0, col: 0 },
};
const NO_FREEZE: Freeze = { rows: 0, columns: 0 };

/** A value to preview a format with: the column's first value of its type, or an example. */
const sampleFor = (table: Table, index: number): CellValue => {
  const column = table.columns[index];
  const stored = table.cells.find(
    (cell) => cell.columnId === column?.id && cell.value.type === column.type,
  );
  if (stored !== undefined) return stored.value;
  switch (column?.type) {
    case 'currency':
      return { type: 'currency', amount: '1234.5', currency: 'USD' };
    case 'datetime':
      return { type: 'datetime', value: '2026-12-23T14:30:00Z' };
    default:
      return { type: 'number', value: '1234.5' };
  }
};

/** Whether a freeze line at `rows` / `columns` would cut through a merged cell. */
const freezeCutsMerge = (merges: readonly Range[], freeze: Freeze): boolean =>
  merges.some(
    (merge) =>
      (merge.top < freeze.rows && merge.bottom >= freeze.rows) ||
      (merge.left < freeze.columns && merge.right >= freeze.columns),
  );

/** Pointer handlers of the table's header (the canvas drags tables by it). */
export type HeaderHandlers = Pick<
  HTMLAttributes<HTMLDivElement>,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture'
>;

export interface TableViewProps {
  readonly table: Table;
  readonly density: Density;
  readonly onDensityChange: (density: Density) => void;
  readonly maker: OperationMaker;
  /** Shown before the title (the canvas's move handle). */
  readonly handle?: ReactNode;
  /** Shown before the table's own menus (the canvas's table menu). */
  readonly actions?: ReactNode;
  readonly headerHandlers?: HeaderHandlers;
  /** The zoom the table is drawn at (on the canvas). */
  readonly scale?: number;
  /** Selects a cell from outside (a link in the Dependencies panel) and focuses the grid. */
  readonly selectRequest?: SelectRequest | undefined;
  /** The cell the user is on: when the grid gets focus, and as the selection moves in it. */
  readonly onCellFocus?: (rowId: string, columnId: string) => void;
}

export function TableView({
  table,
  density,
  onDensityChange,
  maker,
  handle,
  actions,
  headerHandlers,
  scale = 1,
  selectRequest,
  onCellFocus,
}: TableViewProps) {
  const { t, locale } = useI18n();
  const store = useWorkbookStore();
  const workbook = useWorkbook(selectWorkbook);
  const schemaEditor = useSchemaEditorOpener();
  const webhooksApi = useWebhooksApi();
  const historyApi = useHistoryApi();
  const clipboard = useInternalClipboard();
  const model = tableModelOf(table);
  const evaluation = useEvaluation();
  const cells = useMemo(() => evaluatedCells(model, evaluation), [model, evaluation]);
  const format = useMemo(() => cellFormatFor(locale, cellWordsOf(t), BOOLEAN_WORDS), [locale, t]);
  const show = (value: CellValue) => format.display(value, { type: 'text' });
  const [selection, setSelection] = useState(START);
  const [freeze, setFreeze] = useState(NO_FREEZE);
  const [dialog, setDialog] = useState<DialogState | undefined>(undefined);
  const [message, setMessage] = useState('');

  const { range, active } = selection;
  const gridAreaRef = useRef<HTMLDivElement>(null);
  // The newest active cell: a click selects (and reports) before the grid takes focus, so the
  // focus handler must not read the state of the last render.
  const activeRef = useRef(active);
  /** Reports the active cell, only while the grid has focus (not for its first render). */
  const reportCell = (position: GridSelection['active']) => {
    const area = gridAreaRef.current;
    if (onCellFocus === undefined || area === null || !area.contains(document.activeElement)) {
      return;
    }
    const rowId = model.rows[position.row]?.id;
    const columnId = model.columns[position.col]?.id;
    if (rowId !== undefined && columnId !== undefined) onCellFocus(rowId, columnId);
  };
  const close = () => {
    setDialog(undefined);
  };

  /** Dispatches the operations of one action as one undoable change; says why if refused. */
  const run = (operations: readonly (Operation | undefined)[]): boolean => {
    const list = operations.filter((operation): operation is Operation => operation !== undefined);
    if (list.length === 0) return false;
    const result = store.dispatchAll(list);
    setMessage(result.ok ? '' : describeHistoryError(result.error, workbook, t));
    return result.ok;
  };
  const runAndClose = (operations: readonly (Operation | undefined)[]) => {
    run(operations);
    close();
  };

  const applyFreeze = (next: Freeze) => {
    if (freezeCutsMerge(model.merges, next)) {
      setMessage(t('table.freeze.cutsMerge'));
      return;
    }
    setMessage('');
    setFreeze(next);
  };

  const merge = () => {
    if (crossesFreeze(range, freeze.rows, freeze.columns)) {
      setMessage(t('table.merge.crossesFreeze'));
      return;
    }
    run([mergeRange(model, range, maker)]);
  };

  const unmerge = () => {
    const operation = unmergeAt(model, active.row, active.col, maker);
    if (operation === undefined) setMessage(t('table.unmerge.none'));
    else run([operation]);
  };

  const columnName = (index: number) => model.columns[index]?.name ?? '';
  const rowLabel = (index: number) => model.rows[index]?.name ?? String(index + 1);
  const empty = model.rows.length === 0 || model.columns.length === 0;

  const rowItems: MenuItem[] = [
    {
      id: 'insert-above',
      label: t('table.row.insertAbove'),
      onSelect: () => run([insertRow(model, empty ? 0 : range.top, maker)]),
    },
    {
      id: 'insert-below',
      label: t('table.row.insertBelow'),
      onSelect: () => run([insertRow(model, empty ? model.rows.length : range.bottom + 1, maker)]),
    },
    ...(model.rows.length === 0
      ? []
      : [
          {
            id: 'rename',
            label: t('table.row.rename'),
            onSelect: () => {
              setDialog({ kind: 'renameRow', index: active.row });
            },
          },
          {
            id: 'height',
            label: t('table.row.height'),
            onSelect: () => {
              setDialog({ kind: 'rowHeight', index: active.row });
            },
          },
          {
            id: 'delete',
            label: t('table.row.delete'),
            onSelect: () => {
              setDialog({ kind: 'deleteRow', index: active.row });
            },
          },
        ]),
  ];

  const columnItems: MenuItem[] = [
    {
      id: 'insert-left',
      label: t('table.column.insertLeft'),
      onSelect: () => {
        setDialog({ kind: 'insertColumn', index: empty ? 0 : range.left });
      },
    },
    {
      id: 'insert-right',
      label: t('table.column.insertRight'),
      onSelect: () => {
        setDialog({
          kind: 'insertColumn',
          index: empty ? model.columns.length : range.right + 1,
        });
      },
    },
    ...(model.columns.length === 0
      ? []
      : (
          [
            ['rename', 'renameColumn', 'table.column.rename'],
            ['width', 'columnWidth', 'table.column.width'],
            ['type', 'columnType', 'table.column.type'],
            ['format', 'format', 'table.column.format'],
            ['delete', 'deleteColumn', 'table.column.delete'],
          ] as const
        ).map(([id, kind, label]) => ({
          id,
          label: t(label),
          onSelect: () => {
            setDialog({ kind, index: active.col });
          },
        }))),
  ];

  const inMerge = mergeAt(model.merges, active.row, active.col) !== undefined;
  const activeRowId = model.rows[active.row]?.id;
  const activeColumnId = model.columns[active.col]?.id;
  // A merged cell cannot have a schema, so its schema editor is not offered.
  const schemaItems: MenuItem[] =
    schemaEditor === undefined ||
    inMerge ||
    activeRowId === undefined ||
    activeColumnId === undefined
      ? []
      : [
          {
            id: 'schema',
            label: t('table.cells.editSchema'),
            onSelect: () => {
              schemaEditor.open({
                tableId: table.id,
                rowId: activeRowId,
                columnId: activeColumnId,
              });
            },
          },
        ];
  // Schedule, pause, trigger and threshold only matter to a cell with a schema (a live cell).
  const activeCell =
    activeRowId === undefined || activeColumnId === undefined
      ? undefined
      : model.cellAt(activeRowId, activeColumnId);
  const settingsItems: MenuItem[] =
    inMerge || activeCell?.schema === undefined
      ? []
      : [
          {
            id: 'settings',
            label: t('table.cells.settings'),
            onSelect: () => {
              setDialog({
                kind: 'cellSettings',
                rowId: activeCell.rowId,
                columnId: activeCell.columnId,
              });
            },
          },
          // Past values are recorded on the server, only for cells with history on.
          ...(historyApi === undefined || !recordsPastValues(activeCell)
            ? []
            : [
                {
                  id: 'past-values',
                  label: t('cellHistory.open'),
                  onSelect: () => {
                    setDialog({
                      kind: 'cellHistory',
                      rowId: activeCell.rowId,
                      columnId: activeCell.columnId,
                    });
                  },
                },
              ]),
        ];

  /** Copies the selected cells with their schemas to the internal clipboard (never the system's). */
  const copySchema = () => {
    const copy = copyWithSchema(workbook, model, range);
    const count = copy.clip.cells.length;
    if (count === 0) {
      setMessage(t('table.copySchema.nothing'));
      return;
    }
    clipboard.write(copy.text);
    setMessage(
      copy.needsSecret === 0
        ? t('table.copySchema.done', { count })
        : t('table.copySchema.doneSecrets', { count, secrets: copy.needsSecret }),
    );
  };

  const cellItems: MenuItem[] = empty
    ? []
    : [
        { id: 'merge', label: t('table.cells.merge'), onSelect: merge },
        { id: 'unmerge', label: t('table.cells.unmerge'), onSelect: unmerge },
        {
          id: 'style',
          label: t('table.cells.style'),
          onSelect: () => {
            setDialog({ kind: 'style' });
          },
        },
        ...schemaItems,
        ...settingsItems,
        { id: 'copy-schema', label: t('table.cells.copySchema'), onSelect: copySchema },
      ];

  const viewItems: MenuItem[] = [
    {
      id: 'freeze',
      label: t('table.view.freezeAtSelection'),
      onSelect: () => {
        applyFreeze({ rows: active.row, columns: active.col });
      },
    },
    {
      id: 'freeze-row',
      label: t('table.view.freezeTopRow'),
      onSelect: () => {
        applyFreeze({ rows: 1, columns: freeze.columns });
      },
    },
    {
      id: 'freeze-column',
      label: t('table.view.freezeFirstColumn'),
      onSelect: () => {
        applyFreeze({ rows: freeze.rows, columns: 1 });
      },
    },
    {
      id: 'unfreeze',
      label: t('table.view.unfreeze'),
      onSelect: () => {
        applyFreeze(NO_FREEZE);
      },
    },
    ...DENSITIES.map((option) => ({
      id: `density-${option}`,
      label: t(option === density ? 'table.view.densityCurrent' : 'table.view.density', {
        density: t(DENSITY_LABELS[option]),
      }),
      onSelect: () => {
        onDensityChange(option);
      },
    })),
  ];

  const menu = (label: string, items: readonly MenuItem[]) =>
    items.length === 0 ? null : <Menu trigger={<Button>{label}</Button>} items={items} />;

  const frozenRows = Math.min(freeze.rows, model.rows.length);
  const frozenColumns = Math.min(freeze.columns, model.columns.length);

  const renderDialog = () => {
    if (dialog === undefined) return null;
    switch (dialog.kind) {
      case 'renameRow':
        return (
          <RenameDialog
            title={t('table.rename.rowTitle', { row: rowLabel(dialog.index) })}
            description={t('table.rename.rowDescription')}
            initial={model.rows[dialog.index]?.name ?? ''}
            allowEmpty
            onSubmit={(name) => {
              runAndClose([renameRow(model, dialog.index, name, maker)]);
            }}
            onClose={close}
          />
        );
      case 'renameColumn':
        return (
          <RenameDialog
            title={t('table.rename.columnTitle', { column: columnName(dialog.index) })}
            description={t('table.rename.columnDescription')}
            initial={columnName(dialog.index)}
            allowEmpty={false}
            onSubmit={(name) => {
              if (name !== null) runAndClose([renameColumn(model, dialog.index, name, maker)]);
            }}
            onClose={close}
          />
        );
      case 'insertColumn':
        return (
          <InsertColumnDialog
            defaultName={t('table.insertColumn.defaultName', {
              number: model.columns.length + 1,
            })}
            onSubmit={(name, type) => {
              runAndClose([insertColumn(model, dialog.index, name, type, maker)]);
            }}
            onClose={close}
          />
        );
      case 'rowHeight':
        return (
          <SizeDialog
            kind="row"
            name={rowLabel(dialog.index)}
            initial={model.rows[dialog.index]?.height ?? ROW_HEIGHT_PX[density]}
            isDefault={model.rows[dialog.index]?.height === undefined}
            onSubmit={(size) => {
              runAndClose([setRowHeight(model, dialog.index, size, maker)]);
            }}
            onClose={close}
          />
        );
      case 'columnWidth':
        return (
          <SizeDialog
            kind="column"
            name={columnName(dialog.index)}
            initial={model.columns[dialog.index]?.width ?? 0}
            isDefault={false}
            onSubmit={(size) => {
              if (size !== null) runAndClose([setColumnWidth(model, dialog.index, size, maker)]);
            }}
            onClose={close}
          />
        );
      case 'format': {
        const column = model.columns[dialog.index];
        if (column === undefined) return null;
        return (
          <FormatDialog
            column={column}
            sample={sampleFor(table, dialog.index)}
            format={format}
            onSubmit={(pattern) => {
              runAndClose([setColumnFormat(model, dialog.index, pattern, maker)]);
            }}
            onClose={close}
          />
        );
      }
      case 'columnType': {
        const column = model.columns[dialog.index];
        if (column === undefined) return null;
        const analyze = (type: ColumnType) => {
          const operation = changeColumnType(model, dialog.index, type, maker);
          return {
            analysis:
              operation === undefined
                ? { canApply: false, diagnostics: [] }
                : analyzeChange(workbook, operation),
            mismatched: mismatchedValues(model, dialog.index, type),
          };
        };
        return (
          <ChangeTypeDialog
            column={column}
            workbook={workbook}
            analyze={analyze}
            show={show}
            onSubmit={(type) => {
              runAndClose([changeColumnType(model, dialog.index, type, maker)]);
            }}
            onClose={close}
          />
        );
      }
      case 'deleteRow':
      case 'deleteColumn': {
        const isRow = dialog.kind === 'deleteRow';
        const build = () =>
          isRow ? deleteRow(model, dialog.index, maker) : deleteColumn(model, dialog.index, maker);
        const operation = build();
        if (operation === undefined) return null;
        return (
          <DeleteDialog
            title={
              isRow
                ? t('table.delete.rowTitle', { row: rowLabel(dialog.index) })
                : t('table.delete.columnTitle', { column: columnName(dialog.index) })
            }
            analysis={analyzeChange(workbook, operation)}
            workbook={workbook}
            show={show}
            onSubmit={() => {
              runAndClose([build()]);
            }}
            onClose={close}
          />
        );
      }
      case 'style': {
        const rowId = model.rows[active.row]?.id;
        const columnId = model.columns[active.col]?.id;
        const initial =
          rowId === undefined || columnId === undefined
            ? undefined
            : model.styleAt(rowId, columnId);
        const cells = (range.bottom - range.top + 1) * (range.right - range.left + 1);
        return (
          <StyleDialog
            count={cells}
            initial={initial}
            onSubmit={(change: StyleChange) => {
              runAndClose(styleOperations(model, range, change, maker));
            }}
            onClose={close}
          />
        );
      }
      case 'cellSettings': {
        const cell = model.cellAt(dialog.rowId, dialog.columnId);
        if (cell === undefined) return null;
        return (
          <CellSettingsDialog
            cellName={cellLabelOf(workbook, cell.id, t)}
            initial={cell.settings}
            timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
            webhooks={
              webhooksApi === undefined
                ? undefined
                : { api: webhooksApi, workbookId: workbook.id, cellId: cell.id }
            }
            onSubmit={(settings) => {
              runAndClose([setCellSettings(model, dialog.rowId, dialog.columnId, settings, maker)]);
            }}
            onClose={close}
          />
        );
      }
      case 'cellHistory': {
        const cell = model.cellAt(dialog.rowId, dialog.columnId);
        if (cell === undefined || historyApi === undefined) return null;
        const column = model.columns.find((candidate) => candidate.id === dialog.columnId);
        return (
          <CellHistoryDialog
            api={historyApi}
            workbookId={workbook.id}
            tableId={table.id}
            cellId={cell.id}
            cellName={cellLabelOf(workbook, cell.id, t)}
            show={(value) => format.display(value, column ?? { type: 'text' })}
            onClose={close}
          />
        );
      }
    }
  };

  return (
    <section className="table-view" aria-labelledby={`table-${table.id}-title`}>
      <div className="table-view__header" {...headerHandlers}>
        {handle}
        <h2 id={`table-${table.id}-title`} className="table-view__title">
          {table.name}
        </h2>
        <div className="table-view__toolbar" role="toolbar" aria-label={t('table.toolbar.label')}>
          {actions}
          {menu(t('table.menu.rows'), rowItems)}
          {menu(t('table.menu.columns'), columnItems)}
          {menu(t('table.menu.cells'), cellItems)}
          {menu(t('table.menu.view'), viewItems)}
        </div>
        <p className="table-view__state">
          {frozenRows > 0 || frozenColumns > 0 ? (
            <span>
              {t('table.view.frozenStatus', { rows: frozenRows, columns: frozenColumns })}
            </span>
          ) : null}
          {inMerge ? <span>{t('table.view.inMerge')}</span> : null}
        </p>
      </div>
      <p className="table-view__message" role="alert">
        {message}
      </p>
      <div
        ref={gridAreaRef}
        className="table-view__grid"
        onFocus={(event) => {
          if (event.target.getAttribute('role') === 'grid') reportCell(activeRef.current);
        }}
      >
        <Grid
          label={table.name}
          columns={model.columns}
          rows={model.rows}
          valueAt={cells.valueAt}
          styleAt={cells.styleAt}
          markAt={cells.markAt}
          merges={model.merges}
          frozenRows={frozenRows}
          frozenColumns={frozenColumns}
          rowHeight={ROW_HEIGHT_PX[density]}
          onEdit={(edits) => {
            run(editOperations(model, edits, maker));
          }}
          onResizeColumn={(columnId, width) => {
            const index = model.columnIndex.get(columnId);
            if (index !== undefined) run([setColumnWidth(model, index, width, maker)]);
          }}
          onResizeRow={(rowId, height) => {
            const index = model.rowIndex.get(rowId);
            if (index !== undefined) run([setRowHeight(model, index, height, maker)]);
          }}
          onSelectionChange={(next) => {
            activeRef.current = next.active;
            setSelection(next);
            reportCell(next.active);
          }}
          scale={scale}
          selectRequest={selectRequest}
        />
      </div>
      {renderDialog()}
    </section>
  );
}
