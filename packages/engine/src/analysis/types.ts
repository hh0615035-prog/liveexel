// Public types of change analysis: what a dry run returns, and the diagnostics analyzeChange
// gives about an operation before it is applied.
import type {
  CellId,
  CellReference,
  CellValue,
  NodeId,
  PortRef,
  ValueKind,
  Workbook,
} from '@livetables/contracts';
import type { OperationError } from '../operations/types.js';
import type {
  CellLabel,
  MissingPart,
  RecomputeEnvironment,
  RecomputeResult,
  WorkbookEvaluationState,
  WorkbookGraphError,
} from '../workbook/types.js';

/** What a dry run needs besides the workbook: what a real recompute would get. */
export interface DryRunContext {
  /** The `state` of the last recompute (`initialEvaluationState` at first). */
  readonly state: WorkbookEvaluationState;
  readonly environment: RecomputeEnvironment;
}

export type DryRunResult =
  | {
      readonly ok: true;
      /** The workbook after the operation; its stored values are still the previous ones. */
      readonly workbook: Workbook;
      /** The cells the operation changed (or deleted), as passed to the recompute. */
      readonly changed: readonly CellId[];
      /** The recompute of the changed cells and their dependents. */
      readonly recompute: Extract<RecomputeResult, { ok: true }>;
    }
  | { readonly ok: false; readonly error: OperationError | WorkbookGraphError };

/**
 * How bad a diagnostic is:
 * - `error`: the change cannot be applied, or the workbook could not be evaluated after it;
 * - `warning`: the change applies, but a cell will fail or something is lost;
 * - `info`: what the change touches.
 */
export type DiagnosticSeverity = 'error' | 'warning' | 'info';

/** Every diagnostic code. Codes are stable: they never change meaning and are never reused. */
export const DIAGNOSTIC_CODES = [
  'OPERATION_REJECTED',
  'INVALID_WORKBOOK',
  'WORKBOOK_CYCLE',
  'SCHEMA_CYCLE',
  'BROKEN_REFERENCE',
  'TYPE_MISMATCH',
  'LAST_GOOD_VALUE_LOST',
  'AFFECTED_CELLS',
] as const;
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

/** Insert a convert block between the two ports, converting to `to`. */
export interface ConvertSuggestion {
  readonly insert: 'convert';
  readonly to: Exclude<ValueKind, 'empty' | 'array'>;
  /** Set for a currency target: the convert block also needs a currency code. */
  readonly needsCurrency?: true;
}

/** Repeat and map nodes from the cell's schema down to the body a node is in; empty at top. */
export type BodyPath = readonly NodeId[];

export type ChangeDiagnostic =
  | {
      /** applyOperation would reject the operation. No other diagnostic follows. */
      readonly severity: 'error';
      readonly code: 'OPERATION_REJECTED';
      readonly error: OperationError;
    }
  | {
      /** The workbook after the change lists a cell ID twice. */
      readonly severity: 'error';
      readonly code: 'INVALID_WORKBOOK';
      readonly error: Extract<WorkbookGraphError, { code: 'InvalidWorkbook' }>;
    }
  | {
      /** The workbook's dependency graph would have a cycle: the recompute rejects the change. */
      readonly severity: 'error';
      readonly code: 'WORKBOOK_CYCLE';
      /** The exact cycle, closed, by table and cell display names. */
      readonly cycle: readonly CellLabel[];
      /** False when the workbook already had exactly this cycle before the change. */
      readonly introduced: boolean;
    }
  | {
      /** A cell's own node graph (or one of its bodies) would have a cycle: the cell fails. */
      readonly severity: 'warning';
      readonly code: 'SCHEMA_CYCLE';
      readonly cellId: CellId;
      readonly path: BodyPath;
      readonly cycle: readonly NodeId[];
    }
  | {
      /** A reference that would no longer resolve: the cell fails until it is fixed. */
      readonly severity: 'warning';
      readonly code: 'BROKEN_REFERENCE';
      readonly cellId: CellId;
      readonly nodeId: NodeId;
      readonly via: 'cellRef' | 'setStyle' | 'sendToCell';
      readonly ref: CellReference;
      readonly missing: MissingPart;
    }
  | {
      /**
       * An edge whose output can only produce types the input does not accept: the block fails
       * with a type mismatch whenever the value is not Empty.
       */
      readonly severity: 'warning';
      readonly code: 'TYPE_MISMATCH';
      readonly cellId: CellId;
      readonly path: BodyPath;
      readonly from: PortRef;
      readonly to: PortRef;
      readonly produced: readonly ValueKind[];
      readonly accepted: readonly ValueKind[];
      /** Absent when no conversion yields an accepted type from every produced type. */
      readonly suggestion?: ConvertSuggestion;
    }
  | {
      /**
       * A computed cell (one with a schema, or one that receives sendToCell values) whose last
       * good value would be gone: the cell is deleted, or its value is overwritten by hand.
       */
      readonly severity: 'warning';
      readonly code: 'LAST_GOOD_VALUE_LOST';
      readonly cellId: CellId;
      readonly reason: 'deleted' | 'overwritten';
      /** The value that would be lost. */
      readonly value: CellValue;
    }
  | {
      /** The cells that would recompute: changed cells and their dependents, in that order. */
      readonly severity: 'info';
      readonly code: 'AFFECTED_CELLS';
      readonly cells: readonly CellId[];
    };

export interface ChangeAnalysis {
  /** True when no diagnostic is an error. */
  readonly canApply: boolean;
  /** Errors first, then warnings, then info; the order is deterministic. */
  readonly diagnostics: readonly ChangeDiagnostic[];
}
