// Handles one batch of run-cell jobs. The batch shares one request pool, so identical requests of
// different cells are made once. Jobs of the same workbook run one after another (each writes
// the workbook), different workbooks in parallel.
import type { Logger } from '@livetables/logger';
import { handleRunCellJob, RunCellJob, type RunCellJobDeps } from './jobs.js';
import type { HandledJob } from './queue.js';
import type { RequestPool } from './request-pool.js';

export interface BatchDeps extends Omit<RunCellJobDeps, 'pool'> {
  /** A new pool for each batch. */
  readonly createPool: () => RequestPool;
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}

/** The jobs of a batch as pg-boss hands them over: an id and untrusted data. */
export interface QueuedJob {
  readonly id: string;
  readonly data: unknown;
}

export const handleRunCellBatch = async (
  jobs: readonly QueuedJob[],
  deps: BatchDeps,
): Promise<HandledJob[]> => {
  const pool = deps.createPool();
  const handled: HandledJob[] = [];
  const byWorkbook = new Map<string, { id: string; job: RunCellJob }[]>();
  for (const queued of jobs) {
    const parsed = RunCellJob.safeParse(queued.data);
    if (!parsed.success) {
      // Not a job this worker queued: retrying cannot help.
      deps.logger.warn({ jobId: queued.id }, 'invalid run-cell job dropped');
      handled.push({ id: queued.id, failed: false });
      continue;
    }
    const list = byWorkbook.get(parsed.data.workbookId) ?? [];
    list.push({ id: queued.id, job: parsed.data });
    byWorkbook.set(parsed.data.workbookId, list);
  }

  await Promise.all(
    [...byWorkbook.values()].map(async (list) => {
      for (const { id, job } of list) {
        try {
          const outcome = await handleRunCellJob(job, { ...deps, pool });
          const failed = outcome.status === 'busy';
          deps.logger.info(
            {
              jobId: id,
              workbookId: job.workbookId,
              cellId: job.cellId,
              outcome: outcome.status,
              ...(outcome.status === 'saved' ? { errors: outcome.errors } : {}),
            },
            'cell run',
          );
          handled.push({ id, failed });
        } catch (error: unknown) {
          deps.logger.error(
            { err: error, jobId: id, workbookId: job.workbookId, cellId: job.cellId },
            'cell run failed',
          );
          handled.push({ id, failed: true });
        }
      }
    }),
  );
  return handled;
};
