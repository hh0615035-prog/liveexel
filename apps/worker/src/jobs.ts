// The run-cell job: runs one live cell of one workbook revision and writes its values and errors
// back without changing the revision (it counts user and structural changes only). The job key
// is the cell plus the revision; when the revision changes during the run, the result is dropped
// and a job for the new revision is queued. Jobs are idempotent and safe to retry: a run reads
// the stored workbook and writes whole values, guarded by the revision and the values version.
// Once the values are saved, the notifications the run asked for are recorded (P38).
import {
  CellId,
  TableId,
  WorkbookId,
  WorkspaceId,
  maxValueWriteAttempts,
  type Workbook,
} from '@livetables/contracts';
import type {
  Actor,
  CellRunUpdate,
  SaveOptions,
  SaveWorkbookResult,
  WorkbookState,
} from '@livetables/server-core';
import { z } from 'zod';
import type { RunNotifications } from './notify.js';
import type { RequestPool } from './request-pool.js';
import { runCell, type RunCellDeps } from './run-cell.js';

export const RUN_CELL_QUEUE = 'run-cell';

/** What a run-cell job carries. */
export const RunCellJob = z
  .object({
    workspaceId: WorkspaceId,
    workbookId: WorkbookId,
    tableId: TableId,
    cellId: CellId,
    revision: z.int().min(0),
  })
  .strict();
export type RunCellJob = z.infer<typeof RunCellJob>;

/**
 * The job key: one queued or running job per cell and revision. The workbook is part of it
 * because imported copies of a workbook keep their cell IDs.
 */
export const runCellJobKey = (job: RunCellJob): string =>
  `${job.workbookId}/${job.cellId}@${String(job.revision)}`;

/** What the job needs from storage. */
export interface RunCellStore {
  actorForWorkspace(workspaceId: WorkspaceId): Promise<Actor | null>;
  loadWorkbookState(actor: Actor, id: WorkbookId): Promise<WorkbookState | null>;
  saveWorkbookParts(
    actor: Actor,
    previous: Workbook,
    next: Workbook,
    options?: SaveOptions,
  ): Promise<SaveWorkbookResult>;
}

export interface RunCellJobDeps {
  readonly store: RunCellStore;
  readonly pool: RequestPool;
  readonly now: RunCellDeps['now'];
  readonly generateId: RunCellDeps['generateId'];
  /** Queues a run-cell job (deduplicated by its key). */
  readonly enqueue: (job: RunCellJob) => Promise<void>;
  /** Records the notifications of a saved run (never throws). Without it, none are recorded. */
  readonly notify?: (run: RunNotifications) => Promise<void>;
}

export type RunCellJobOutcome =
  /** Values and errors were written. */
  | { readonly status: 'saved'; readonly valuesVersion: number; readonly errors: readonly string[] }
  /** The revision moved on: the result (if any) was dropped and a job for the new one queued. */
  | { readonly status: 'requeued'; readonly revision: number }
  /** The workbook or the cell (or its schema) is gone, the cell is paused, or the workspace has no admin. */
  | { readonly status: 'skipped'; readonly reason: 'workbook' | 'cell' | 'paused' | 'actor' }
  /** Values kept changing under the run maxValueWriteAttempts times: the job fails and retries. */
  | { readonly status: 'busy' };

export const handleRunCellJob = async (
  job: RunCellJob,
  deps: RunCellJobDeps,
): Promise<RunCellJobOutcome> => {
  const { store } = deps;
  const actor = await store.actorForWorkspace(job.workspaceId);
  if (actor === null) return { status: 'skipped', reason: 'actor' };
  const requeue = async (revision: number): Promise<RunCellJobOutcome> => {
    await deps.enqueue({ ...job, revision });
    return { status: 'requeued', revision };
  };

  for (let attempt = 0; attempt < maxValueWriteAttempts; attempt += 1) {
    const state = await store.loadWorkbookState(actor, job.workbookId);
    if (state === null) return { status: 'skipped', reason: 'workbook' };
    if (state.workbook.revision !== job.revision) return requeue(state.workbook.revision);

    const run = await runCell(state.workbook, job.cellId, {
      fetch: (request) => deps.pool.fetch(actor, request),
      now: deps.now,
      generateId: deps.generateId,
    });
    if (run.status === 'gone') return { status: 'skipped', reason: 'cell' };
    if (run.status === 'paused') return { status: 'skipped', reason: 'paused' };

    const cells: CellRunUpdate[] = [...run.updates];
    const saved = await store.saveWorkbookParts(actor, state.workbook, run.workbook, {
      valuesVersion: state.valuesVersion,
      cells,
    });
    switch (saved.status) {
      case 'saved':
        if (run.notifications.length > 0 && deps.notify !== undefined) {
          await deps.notify({
            workspaceId: job.workspaceId,
            workbookId: job.workbookId,
            at: new Date(deps.now()),
            requests: run.notifications,
          });
        }
        return { status: 'saved', valuesVersion: saved.valuesVersion, errors: run.errors };
      case 'conflict':
        // A user or structural change landed during the run: its result is dropped.
        return requeue(saved.revision);
      case 'values_changed':
        // Another run wrote values meanwhile (same revision): run again on them.
        continue;
      case 'not_found':
        return { status: 'skipped', reason: 'workbook' };
      case 'forbidden':
        return { status: 'skipped', reason: 'actor' };
      case 'draft_changed':
        // Only a draft merge (P43) is answered so; a worker run merges nothing.
        throw new Error('a worker save reported a draft change');
    }
  }
  return { status: 'busy' };
};
