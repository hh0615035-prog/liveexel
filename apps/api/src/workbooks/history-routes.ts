// Snapshots, rollback and history (P44): named snapshots of main, an admin's rollback to a
// snapshot or to an earlier revision (a new revision made of the inverse operations: history is
// never rewritten), the change history of main, and the past values of a live cell with history
// on.
import {
  CellId,
  CreateSnapshotRequest,
  HistoryBeforeParam,
  OperationId,
  RollbackRequest,
  SnapshotId,
  TableId,
  Workbook,
  WorkbookId,
  maxCellHistoryEntriesListed,
  maxRollbackLogEntries,
  maxValueWriteAttempts,
  newId,
  type CellValueHistory,
  type ChangeHistory,
  type RollbackResult,
  type SnapshotList,
  type SnapshotSummary,
} from '@livetables/contracts';
import { compareIds, rollbackOperations } from '@livetables/engine';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  WRITER_ROLES,
  type LogRollback,
  type SaveWorkbookResult,
} from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { limitBody } from '../middleware/body-limit.js';
import { errorResponse, successResponse } from '../respond.js';
import { limitProblem, recomputeAndStore } from './compute.js';
import { failure, parseJsonBody, runIdempotent, success, type Outcome } from './idempotent.js';
import { problemOutcome, runUpdates, unknownSecretRefs, type WorkbookRouteDeps } from './routes.js';

/** Request bodies here are small: a name, or a revision and a target. */
const maxHistoryRequestBytes = 16 * 1024;

/**
 * Routes of snapshots, rollback and history (P44):
 * - GET /workbooks/:id/snapshots: the snapshots of the workbook, newest first (any role).
 * - POST /workbooks/:id/snapshots: takes a snapshot of main under a name unique in the workbook,
 *   case ignored (CONFLICT errors.snapshot.nameTaken); admins and members.
 * - POST /workbooks/:id/rollback: restores main as it was after a revision, or as a snapshot
 *   has it, by undoing every logged operation after it, newest first, as one new revision
 *   (admins only). Refused when some revision in between is not in the operations log
 *   (errors.rollback.historyIncomplete), past maxRollbackLogEntries (errors.rollback.tooFar),
 *   when nothing changes (errors.rollback.nothingToUndo) and when an inverse no longer applies
 *   (errors.rollback.notApplicable).
 * - GET /workbooks/:id/history?before=N: the change history of main, one summary per revision,
 *   newest first, a page of maxHistoryRevisionsListed (any role).
 * - GET /workbooks/:id/tables/:tableId/cells/:cellId/history: the past values of a live cell
 *   with history on, newest first, at most maxCellHistoryEntriesListed (any role).
 * Mutations need an Idempotency-Key header.
 */
export const registerHistoryRoutes = (app: Hono<AppEnv>, deps: WorkbookRouteDeps) => {
  const { store, guards } = deps;
  const sizeLimit = limitBody(maxHistoryRequestBytes, 'errors.validation');

  const workbookIdOf = (c: Context<AppEnv>): WorkbookId | null => {
    const parsed = WorkbookId.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : null;
  };

  app.get('/workbooks/:id/snapshots', guards.requireRole(ANY_ROLE), async (c) => {
    const id = workbookIdOf(c);
    if (id === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const list: SnapshotList = { snapshots: await store.listSnapshots(c.get('actor'), id) };
    return successResponse(c, list);
  });

  app.post('/workbooks/:id/snapshots', guards.requireRole(WRITER_ROLES), sizeLimit, (c) =>
    runIdempotent(c, store, async (raw) => {
      const id = workbookIdOf(c);
      const body = parseJsonBody(c, raw, CreateSnapshotRequest);
      if (id === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      const created = await store.createSnapshot(c.get('actor'), {
        id: newId(SnapshotId, deps.generateId),
        workbookId: id,
        name: body.name,
      });
      switch (created.status) {
        case 'created': {
          const data: SnapshotSummary = created.snapshot;
          return success(c, data);
        }
        case 'name_taken':
          return failure(c, 'CONFLICT', 'errors.snapshot.nameTaken');
        case 'too_many':
          return failure(c, 'VALIDATION', 'errors.workbook.limitExceeded', {
            limit: 'maxSnapshotsPerWorkbook',
            max: created.max,
          });
        case 'id_taken':
          // A random 128-bit ID collided: the client may simply try again.
          return failure(c, 'CONFLICT', 'errors.snapshot.nameTaken');
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      }
    }),
  );

  app.post('/workbooks/:id/rollback', guards.requireRole(ADMIN_ROLES), sizeLimit, (c) =>
    runIdempotent(c, store, async (raw): Promise<Outcome> => {
      const id = workbookIdOf(c);
      const body = parseJsonBody(c, raw, RollbackRequest);
      if (id === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      const actor = c.get('actor');

      // What to restore: a snapshot's revision, or a revision of the log.
      let restored: LogRollback;
      if (body.target.kind === 'snapshot') {
        const snapshot = await store.loadSnapshot(actor, id, body.target.snapshotId);
        if (snapshot === null) return failure(c, 'NOT_FOUND', 'errors.snapshot.notFound');
        restored = {
          revision: snapshot.revision,
          snapshotId: snapshot.id,
          snapshotName: snapshot.name,
        };
      } else {
        restored = { revision: body.target.revision, snapshotId: null, snapshotName: null };
      }

      // The worker may write values between the load and the save (keeping the revision): the
      // save is then refused with values_changed, and the rollback is worked out again on them.
      let saved: SaveWorkbookResult = { status: 'not_found' };
      let undone = 0;
      for (let attempt = 0; attempt < maxValueWriteAttempts; attempt += 1) {
        const state = await store.loadWorkbookState(actor, id);
        if (state === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
        const main = state.workbook;
        if (main.revision !== body.baseRevision) {
          return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
            revision: main.revision,
          });
        }
        if (restored.revision >= main.revision) {
          return failure(c, 'VALIDATION', 'errors.rollback.nothingToUndo');
        }
        const logged = await store.loadRollbackOperations(
          actor,
          id,
          restored.revision,
          main.revision,
        );
        if (logged.status === 'incomplete') {
          return failure(c, 'VALIDATION', 'errors.rollback.historyIncomplete');
        }
        if (logged.status === 'too_many') {
          return failure(c, 'VALIDATION', 'errors.rollback.tooFar', {
            max: maxRollbackLogEntries,
          });
        }
        const outcome = rollbackOperations({
          main,
          operations: logged.operations,
          nextIdentity: () => ({
            id: newId(OperationId, deps.generateId),
            at: new Date(deps.now()).toISOString(),
          }),
        });
        if (!outcome.ok) {
          return outcome.reason === 'nothingToUndo'
            ? failure(c, 'VALIDATION', 'errors.rollback.nothingToUndo')
            : failure(c, 'CONFLICT', 'errors.rollback.notApplicable', {
                operationId: outcome.operationId,
              });
        }
        const parsed = Workbook.safeParse(outcome.workbook);
        if (!parsed.success) return failure(c, 'VALIDATION', 'errors.workbook.invalid');
        const tooBig = limitProblem(parsed.data);
        if (tooBig !== null) return problemOutcome(c, tooBig);
        const computed = recomputeAndStore(
          parsed.data,
          [...outcome.changed].sort(compareIds),
          deps,
        );
        if (!computed.ok) return problemOutcome(c, computed.problem);
        const next: Workbook = { ...computed.workbook, revision: main.revision + 1 };
        const unknown = await unknownSecretRefs(deps.secrets, actor, main, next);
        if (unknown.length > 0) {
          return failure(c, 'VALIDATION', 'errors.workbook.unknownSecretRef', {
            secretRefs: unknown,
          });
        }
        undone = logged.operations.length;
        saved = await store.saveWorkbookParts(actor, main, next, {
          valuesVersion: state.valuesVersion,
          cells: runUpdates(computed.runs),
          operations: [...outcome.operations],
          rollback: restored,
        });
        if (saved.status !== 'values_changed') break;
      }
      switch (saved.status) {
        case 'saved': {
          const data: RollbackResult = {
            revision: saved.revision,
            restoredRevision: restored.revision,
            undone,
          };
          return success(c, data);
        }
        case 'conflict':
          return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
            revision: saved.revision,
          });
        case 'values_changed':
          // The worker kept writing values meanwhile: the client retries with the same key.
          return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
            revision: body.baseRevision,
          });
        case 'draft_changed':
          throw new Error('a rollback is not a merge');
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      }
    }),
  );

  app.get('/workbooks/:id/history', guards.requireRole(ANY_ROLE), async (c) => {
    const id = workbookIdOf(c);
    const rawBefore = c.req.query('before');
    const before = rawBefore === undefined ? null : HistoryBeforeParam.safeParse(rawBefore);
    if (id === null || (before !== null && !before.success)) {
      return errorResponse(c, 'VALIDATION', 'errors.validation');
    }
    const history: ChangeHistory = await store.listRevisionHistory(
      c.get('actor'),
      id,
      before === null ? null : before.data,
    );
    return successResponse(c, history);
  });

  app.get(
    '/workbooks/:id/tables/:tableId/cells/:cellId/history',
    guards.requireRole(ANY_ROLE),
    async (c) => {
      const id = workbookIdOf(c);
      const tableId = TableId.safeParse(c.req.param('tableId'));
      const cellId = CellId.safeParse(c.req.param('cellId'));
      if (id === null || !tableId.success || !cellId.success) {
        return errorResponse(c, 'VALIDATION', 'errors.validation');
      }
      const entries = await store.listCellHistory(
        c.get('actor'),
        { workbookId: id, tableId: tableId.data, cellId: cellId.data },
        maxCellHistoryEntriesListed,
      );
      const history: CellValueHistory = {
        tableId: tableId.data,
        cellId: cellId.data,
        entries: entries.map((entry) => ({
          value: entry.value,
          recordedAt: entry.recordedAt.toISOString(),
        })),
      };
      return successResponse(c, history);
    },
  );
};
