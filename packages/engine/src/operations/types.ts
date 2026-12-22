// Results and typed errors of applying and inverting workbook Operations.
import type {
  CellId,
  ColumnId,
  MergedRange,
  Operation,
  OperationId,
  RowId,
  UtcDateTime,
  Workbook,
} from '@livetables/contracts';

/** Things an operation names by ID. */
export type OperationEntity = 'table' | 'column' | 'row' | 'cell';

/** Why an operation was not applied. The workbook is then unchanged. */
export type OperationError =
  | {
      /** The operation does not match the Operation contract. */
      readonly code: 'InvalidOperation';
      readonly path: readonly (string | number)[];
    }
  | { readonly code: 'NotFound'; readonly entity: OperationEntity; readonly id: string }
  | { readonly code: 'NotFound'; readonly entity: 'merge'; readonly range: MergedRange }
  | { readonly code: 'AlreadyExists'; readonly entity: OperationEntity; readonly id: string }
  | {
      /**
       * The state the operation records (`from`, the removed table, column, row or cells, the
       * index) is not the workbook's: it was made for another version of the workbook.
       */
      readonly code: 'Conflict';
      readonly field: string;
    }
  | { readonly code: 'InvalidIndex'; readonly index: number; readonly max: number }
  | {
      readonly code: 'PositionTaken';
      readonly rowId: RowId;
      readonly columnId: ColumnId;
      /** The cell already at that position. */
      readonly cellId: CellId;
    }
  | {
      /** A cell placed in a row or column it does not belong to, or one the table lacks. */
      readonly code: 'InvalidCell';
      readonly cellId: CellId;
      readonly reason: 'wrongRow' | 'wrongColumn' | 'unknownRow' | 'unknownColumn';
    }
  | {
      /** presence `remove` on a cell that would still hold something. */
      readonly code: 'CellNotBlank';
      readonly cellId: CellId;
    }
  | {
      /** Merged cells hold no schema, and covered cells (all but the anchor) stay empty. */
      readonly code: 'CellMerged';
      readonly cellId: CellId;
      readonly reason: 'schema' | 'covered';
    }
  | {
      readonly code: 'MergeBlocked';
      readonly reason: 'schema' | 'hiddenValue' | 'overlap' | 'singleCell' | 'invertedRange';
      /** The cell with a schema, or the covered cell with a value. */
      readonly cellId?: CellId;
    }
  | {
      /** A row or column that is an edge of a merged range cannot be removed: unmerge first. */
      readonly code: 'MergeEdge';
      readonly entity: 'row' | 'column';
      readonly id: string;
    }
  | { readonly code: 'LimitExceeded'; readonly limit: 'maxRowsPerTable'; readonly max: number };

export type ApplyResult =
  | { readonly ok: true; readonly workbook: Workbook }
  | { readonly ok: false; readonly error: OperationError };

export type InvertResult =
  | { readonly ok: true; readonly operation: Operation }
  | { readonly ok: false; readonly error: OperationError };

/** The ID and timestamp of a new operation, supplied by the caller. */
export interface OperationIdentity {
  readonly id: OperationId;
  readonly at: UtcDateTime;
}
