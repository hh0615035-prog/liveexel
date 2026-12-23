// Messages between the page and the engine's Web Worker. Both sides are this app, so the shapes
// are typed rather than parsed; each side still ignores a message that does not fit.
import type { CellId, CellStyle, CellValue, Workbook } from '@livetables/contracts';
import type { WorkbookGraphError } from '@livetables/engine';

/** What the page shows about one evaluated cell. */
export interface CellRuntime {
  /** The value to show: computed in the browser, or the stored one. */
  readonly value: CellValue;
  /** The cell has a schema. */
  readonly live: boolean;
  /** Computed in this browser and not confirmed by a server (it differs from the stored value). */
  readonly local: boolean;
  /** Its schema has an httpGet block, which only the server performs. */
  readonly server: boolean;
  /** httpGet results are missing (no recorded sample): it keeps its last known value. */
  readonly pending: boolean;
  /** Computed from the last good value of a failed or stale cell. */
  readonly stale: boolean;
  /** The distinct error codes of its last run, sorted (empty: it did not fail). */
  readonly errorCodes: readonly string[];
  /** The style layer its setStyle effects set. Absent: none. */
  readonly style?: CellStyle;
}

/** An error a cell got in a recompute (one per distinct code). */
export interface RaisedError {
  readonly cellId: CellId;
  readonly code: string;
}

/** The evaluation after one recompute. */
export interface EvaluationSnapshot {
  /** Counts the snapshots of one worker: 1, 2, … */
  readonly generation: number;
  /** Every cell with something to show, by cell ID. Other cells show their stored value. */
  readonly cells: Readonly<Record<string, CellRuntime>>;
  /** Cells whose value or effect style this recompute changed, sorted. */
  readonly changed: readonly CellId[];
  /** Errors that appeared or changed in this recompute. */
  readonly raised: readonly RaisedError[];
}

/** From the page: the workbook after a change. */
export interface WorkbookMessage {
  readonly type: 'workbook';
  readonly workbook: Workbook;
}

/** From the worker: the new evaluation, or why the workbook cannot be evaluated (a cycle). */
export type WorkerReply =
  | { readonly type: 'snapshot'; readonly snapshot: EvaluationSnapshot }
  | { readonly type: 'rejected'; readonly error: WorkbookGraphError };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const isWorkbookMessage = (data: unknown): data is WorkbookMessage =>
  isRecord(data) &&
  data['type'] === 'workbook' &&
  isRecord(data['workbook']) &&
  Array.isArray(data['workbook']['tables']);

export const isWorkerReply = (data: unknown): data is WorkerReply =>
  isRecord(data) &&
  ((data['type'] === 'snapshot' && isRecord(data['snapshot'])) ||
    (data['type'] === 'rejected' && isRecord(data['error'])));
