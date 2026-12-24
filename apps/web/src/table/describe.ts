// Operation errors and change diagnostics in words, for the table view's messages and dialogs.
import type { CellId, CellValue, ValueKind, Workbook } from '@livetables/contracts';
import type { ChangeDiagnostic, CustomBlockProblem, OperationError } from '@livetables/engine';
import type { MessageKey, Translate } from '../i18n/translate.js';
import type { HistoryError } from '../workbook/history.js';

export const TYPE_LABELS: Readonly<Record<ValueKind, MessageKey>> = {
  empty: 'columnType.empty',
  text: 'columnType.text',
  number: 'columnType.number',
  boolean: 'columnType.boolean',
  datetime: 'columnType.datetime',
  currency: 'columnType.currency',
  json: 'columnType.json',
  array: 'columnType.array',
};

/** "Prices › Unit, row 2" (or the row's name), or the bare ID of a cell that is gone. */
export const cellLabelOf = (workbook: Workbook, cellId: CellId | string, t: Translate): string => {
  for (const table of workbook.tables) {
    const cell = table.cells.find((candidate) => candidate.id === cellId);
    if (cell === undefined) continue;
    const column = table.columns.find((candidate) => candidate.id === cell.columnId);
    const rowIndex = table.rows.findIndex((candidate) => candidate.id === cell.rowId);
    const row = table.rows[rowIndex];
    return t('describe.cell', {
      table: table.name,
      column: column?.name ?? cell.columnId,
      row: row?.name ?? rowIndex + 1,
    });
  }
  return String(cellId);
};

const typeList = (kinds: readonly ValueKind[], t: Translate): string =>
  kinds.map((kind) => t(TYPE_LABELS[kind])).join(', ');

const MERGE_BLOCKED: Readonly<
  Record<Extract<OperationError, { code: 'MergeBlocked' }>['reason'], MessageKey>
> = {
  schema: 'opError.mergeSchema',
  hiddenValue: 'opError.mergeHidden',
  overlap: 'opError.mergeOverlap',
  singleCell: 'opError.mergeSingle',
  invertedRange: 'opError.mergeSingle',
};

/** A custom block's name, or its bare ID when the workbook does not have it. */
export const blockName = (workbook: Workbook, blockId: string): string =>
  workbook.customBlocks?.find((block) => block.id === blockId)?.name ?? blockId;

/** Why a block cannot be saved, in words. */
export const describeBlockProblem = (
  problem: CustomBlockProblem,
  workbook: Workbook,
  t: Translate,
): string => {
  switch (problem.code) {
    case 'BlockCycle':
      return t('opError.blockCycle', {
        blocks: problem.cycle.map((id) => blockName(workbook, id)).join(' → '),
      });
    case 'VersionsChanged':
      return t('opError.blockVersionsChanged');
    case 'InvalidBody':
      return t('opError.blockBody', { version: problem.version });
    case 'InvalidPort':
      return t('opError.blockPort', { version: problem.version, port: problem.port });
  }
};

/** Why an operation was not applied, in words. */
export const describeOperationError = (
  error: OperationError,
  workbook: Workbook,
  t: Translate,
): string => {
  switch (error.code) {
    case 'MergeBlocked': {
      const cell = error.cellId === undefined ? '' : cellLabelOf(workbook, error.cellId, t);
      return t(MERGE_BLOCKED[error.reason], { cell });
    }
    case 'CellMerged':
      return t(error.reason === 'schema' ? 'opError.mergedSchema' : 'opError.mergedCovered');
    case 'MergeEdge':
      return t(error.entity === 'row' ? 'opError.mergeEdgeRow' : 'opError.mergeEdgeColumn');
    case 'LimitExceeded':
      return t(
        error.limit === 'maxCustomBlocksPerWorkbook' ? 'opError.blockLimit' : 'opError.limit',
        { max: error.max },
      );
    case 'Conflict':
      return t('opError.conflict');
    case 'NotFound':
      return t('opError.notFound');
    case 'UnknownBlock':
      return t('opError.unknownBlock', { block: blockName(workbook, error.blockId) });
    case 'BlockInUse':
      return t(
        error.usedBy.kind === 'cell' ? 'opError.blockInUseCell' : 'opError.blockInUseBlock',
        {
          block: blockName(workbook, error.blockId),
          user:
            error.usedBy.kind === 'cell'
              ? cellLabelOf(workbook, error.usedBy.cellId, t)
              : blockName(workbook, error.usedBy.blockId),
        },
      );
    case 'InvalidBlock':
      return describeBlockProblem(error.problem, workbook, t);
    case 'InvalidOperation':
    case 'AlreadyExists':
    case 'InvalidIndex':
    case 'PositionTaken':
    case 'InvalidCell':
    case 'CellNotBlank':
      return t('opError.generic');
  }
};

/** Why a store change did nothing, in words. */
export const describeHistoryError = (
  error: HistoryError,
  workbook: Workbook,
  t: Translate,
): string => {
  switch (error.code) {
    case 'NothingToUndo':
    case 'NothingToRedo':
    case 'NothingToApply':
      return t('opError.nothingToDo');
    default:
      return describeOperationError(error, workbook, t);
  }
};

/**
 * One diagnostic of analyzeChange in words. `workbook` is the workbook before the change (cells
 * a change deletes are still in it); `show` writes a value as the grid shows it.
 */
export const describeDiagnostic = (
  diagnostic: ChangeDiagnostic,
  workbook: Workbook,
  t: Translate,
  show: (value: CellValue) => string,
): string => {
  const cell = (id: CellId) => cellLabelOf(workbook, id, t);
  switch (diagnostic.code) {
    case 'OPERATION_REJECTED':
      return describeOperationError(diagnostic.error, workbook, t);
    case 'INVALID_WORKBOOK':
      return t('diagnostic.invalidWorkbook');
    case 'WORKBOOK_CYCLE':
      return t('diagnostic.cycle', {
        cells: diagnostic.cycle
          .map((label) =>
            t('describe.cell', {
              table: label.tableName,
              column: label.columnName,
              row: label.rowNumber,
            }),
          )
          .join(' → '),
      });
    case 'SCHEMA_CYCLE':
      return t('diagnostic.schemaCycle', { cell: cell(diagnostic.cellId) });
    case 'BROKEN_REFERENCE':
      return t(`diagnostic.brokenReference.${diagnostic.missing}`, {
        cell: cell(diagnostic.cellId),
      });
    case 'TYPE_MISMATCH': {
      const text = t('diagnostic.typeMismatch', {
        cell: cell(diagnostic.cellId),
        produced: typeList(diagnostic.produced, t),
        accepted: typeList(diagnostic.accepted, t),
      });
      const fix = diagnostic.suggestion;
      return fix === undefined
        ? text
        : `${text} ${t('diagnostic.typeMismatchFix', { type: t(TYPE_LABELS[fix.to]) })}`;
    }
    case 'LAST_GOOD_VALUE_LOST':
      return t(
        diagnostic.reason === 'deleted'
          ? 'diagnostic.lastGoodDeleted'
          : 'diagnostic.lastGoodOverwritten',
        { cell: cell(diagnostic.cellId), value: show(diagnostic.value) },
      );
    case 'AFFECTED_CELLS':
      return t('diagnostic.affected', { count: diagnostic.cells.length });
  }
};
