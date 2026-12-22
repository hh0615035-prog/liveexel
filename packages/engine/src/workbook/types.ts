// Public types of workbook evaluation: one dependency graph over the cells of all tables, and an
// incremental recompute that applies effects in a final deterministic phase.
import type {
  CellId,
  CellReference,
  CellStyle,
  CellValue,
  ColumnId,
  Effect,
  NodeId,
  RowId,
  TableId,
  UtcDateTime,
} from '@livetables/contracts';
import type {
  EvaluationError,
  EvaluationLimits,
  ExternalRequest,
  ExternalResults,
} from '../schema/types.js';

/**
 * A cell as people name it: its table's display name and the cell's display name, which is its
 * column's name and its 1-based row number. IDs come along for linking.
 */
export interface CellLabel {
  readonly cellId: CellId;
  readonly tableId: TableId;
  readonly tableName: string;
  readonly columnId: ColumnId;
  readonly columnName: string;
  readonly rowId: RowId;
  readonly rowNumber: number;
}

/** Why the workbook cannot be evaluated at all; the change that led to it must be rejected. */
export type WorkbookGraphError =
  | {
      readonly code: 'CycleDetected';
      /** The exact cycle, closed: `[a, b, a]` means b depends on a and a on b. */
      readonly cycle: readonly CellLabel[];
    }
  | { readonly code: 'InvalidWorkbook'; readonly reason: 'duplicateCell'; readonly cellId: CellId };

/** What a broken reference points at that no longer exists. */
export type MissingPart = 'cell' | 'row' | 'column';

/** An error of one cell. The cell keeps its last good value while it has errors. */
export type CellError =
  | EvaluationError
  | {
      /** A reference (cellRef, or an effect's target) to a deleted cell, row or column. */
      readonly code: 'BrokenReference';
      readonly nodeId: NodeId;
      readonly ref: CellReference;
      readonly missing: MissingPart;
    }
  | {
      /** sendToCell may only write to a cell without a schema: a cell has one source of value. */
      readonly code: 'InvalidEffectTarget';
      readonly nodeId: NodeId;
      readonly target: CellId;
      readonly reason: 'targetHasSchema';
    };

/** A property an effect writes: the cell's value, or one property of its style layer. */
export type EffectProperty = 'value' | keyof CellStyle;

/** Where an effect comes from. */
export interface EffectSource {
  readonly cellId: CellId;
  readonly nodeId: NodeId;
  readonly priority: number;
}

/** Several effects with the same priority wrote one property; the lowest node ID won. */
export interface EffectConflictWarning {
  readonly code: 'EffectConflict';
  readonly property: EffectProperty;
  readonly winner: EffectSource;
  /** The effects with the winner's priority that lost the tie. */
  readonly losers: readonly EffectSource[];
}

export type CellWarning =
  | {
      /**
       * The cell was computed from last good values: these cells it depends on directly
       * currently have errors, or are stale themselves.
       */
      readonly code: 'StaleInput';
      readonly sources: readonly CellId[];
    }
  | EffectConflictWarning;

/** The value layer of one recomputed cell. */
export interface CellOutcome {
  /** The cell's value: the new one, or its last good value when it has errors or is pending. */
  readonly value: CellValue;
  readonly errors: readonly CellError[];
  readonly warnings: readonly CellWarning[];
  /** httpGet results are still missing: the host performs the requests and recomputes. */
  readonly pending: boolean;
}

/** The style layer of one cell, as set by setStyle effects. Never touches the value. */
export interface StyleOutcome {
  /** The winning effect style per property; properties no effect sets are absent. */
  readonly style: CellStyle;
  readonly warnings: readonly EffectConflictWarning[];
}

/** Whether a cell's last run failed, or it was computed from a failed cell's last good value. */
export type CellProblem = 'errored' | 'stale';

/**
 * What a recompute needs from earlier recomputes, besides the cell values stored in the
 * workbook. Start from `initialEvaluationState`; keep the `state` of each result.
 */
export interface WorkbookEvaluationState {
  /** Effects of each schema cell's last good run, by source cell ID. */
  readonly effects: Readonly<Record<string, readonly Effect[]>>;
  /** Cells that currently have errors or are stale, by cell ID. */
  readonly problems: Readonly<Record<string, CellProblem>>;
}

/** What the host supplies about the world for one recompute. */
export interface RecomputeEnvironment {
  /** httpGet results from the host's previous round, by cell ID, then node ID. */
  readonly external: Readonly<Record<string, ExternalResults>>;
  /** The current time, for clock blocks. */
  readonly now: UtcDateTime;
  /** The budget of each cell's run. */
  readonly limits: EvaluationLimits;
}

/** A request for the host, with the cell whose schema made it. */
export type WorkbookExternalRequest = ExternalRequest & { readonly cellId: CellId };

export type RecomputeResult =
  | { readonly ok: false; readonly error: WorkbookGraphError }
  | {
      readonly ok: true;
      /** The cells recomputed, in topological order (ties broken by cell ID). */
      readonly order: readonly CellId[];
      /** The value layer of every recomputed cell, by cell ID. */
      readonly cells: Readonly<Record<string, CellOutcome>>;
      /** The style layer of every cell whose effect styles were re-resolved, by cell ID. */
      readonly styles: Readonly<Record<string, StyleOutcome>>;
      /** Cells whose value or effect style differs from before, sorted by ID. */
      readonly changedCells: readonly CellId[];
      readonly externalRequests: readonly WorkbookExternalRequest[];
      /** Pass to the next recompute. */
      readonly state: WorkbookEvaluationState;
    };
