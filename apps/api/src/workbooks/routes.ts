import {
  BranchId,
  ErrorDetails,
  IncomingWorkbook,
  ValuesSinceParam,
  WorkbookId,
  WorkbookOperationsRequest,
  maxChangesPerDraft,
  maxValueWriteAttempts,
  maxWorkbookBytes,
  newId,
  secretRefsOfWorkbook,
  stripWorkbookSecretRefs,
  type Change,
  type CreatedWorkbook,
  type DraftOverlayInfo,
  type DeletedWorkbook,
  type IdGenerator,
  type Workbook,
  type WorkbookDetail,
  type WorkbookList,
  type WorkbookOperationsResult,
  type WorkbookValues,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  DRAFT_ROLES,
  WRITER_ROLES,
  hasRole,
  type Actor,
  type AppendDraftResult,
  type AuthorDrafts,
  type OpenDraft,
  type CellRunUpdate,
  type SaveWorkbookResult,
} from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import type { Guards } from '../auth/guards.js';
import { limitBody } from '../middleware/body-limit.js';
import { errorResponse, successResponse } from '../respond.js';
import {
  applyBatch,
  draftView,
  prepareNewWorkbook,
  type LiveCellRun,
  type WorkbookProblem,
} from './compute.js';
import { failure, parseJsonBody, runIdempotent, success, type Outcome } from './idempotent.js';
import {
  createdWorkbookEvents,
  savedBatchEvents,
  type ProductEvents,
} from '../observability/product-events.js';
import type { SecretStore } from '../secrets/store.js';
import type { WorkbookStore } from './store.js';

export interface WorkbookRouteDeps {
  readonly store: WorkbookStore;
  readonly guards: Guards;
  /** Clock, epoch milliseconds (clock blocks and the run time budget). */
  readonly now: () => number;
  /** New workbook IDs and the IDs of the operations that store computed values. */
  readonly generateId: IdGenerator;
  /** Which secretRefs are secrets of the workspace (checked on every save). */
  readonly secrets: Pick<SecretStore, 'missingSecretRefs'>;
  /** Product events: workbook created, the workspace's first schema and first live cell. */
  readonly events: ProductEvents;
}

/** Plain JSON copy of engine data (typed errors, cycle paths) for an error envelope's details. */
export const jsonDetails = (details: Readonly<Record<string, unknown>>): ErrorDetails => {
  const copy: unknown = JSON.parse(JSON.stringify(details));
  return ErrorDetails.parse(copy);
};

/** The run state a save records for the live cells the server recomputed. */
export const runUpdates = (runs: readonly LiveCellRun[]): CellRunUpdate[] =>
  runs.map((run) =>
    run.errors === undefined
      ? { tableId: run.tableId, cellId: run.cellId, requestRun: run.requestRun }
      : {
          tableId: run.tableId,
          cellId: run.cellId,
          errors: run.errors,
          requestRun: run.requestRun,
        },
  );

/** The error response for a refused change. */
export const problemOutcome = (c: Context<AppEnv>, problem: WorkbookProblem): Outcome => {
  switch (problem.kind) {
    case 'operation':
      return failure(
        c,
        'VALIDATION',
        'errors.workbook.operationRejected',
        jsonDetails({ index: problem.index, error: problem.error }),
      );
    case 'graph':
      return problem.error.code === 'CycleDetected'
        ? failure(
            c,
            'VALIDATION',
            'errors.workbook.cycle',
            jsonDetails({ cycle: problem.error.cycle }),
          )
        : failure(c, 'VALIDATION', 'errors.workbook.invalid', jsonDetails({ ...problem.error }));
    case 'schema':
      return failure(c, 'VALIDATION', 'errors.workbook.invalid');
    case 'limit':
      return failure(c, 'VALIDATION', 'errors.workbook.limitExceeded', {
        limit: problem.limit,
        max: problem.max,
      });
  }
};

/**
 * The secretRefs `next` adds to `loaded` that are not secrets of the actor's workspace. Refs
 * already stored were checked when they were added; one whose secret was deleted since does not
 * block other edits (the block reports it when it runs).
 */
export const unknownSecretRefs = async (
  secrets: WorkbookRouteDeps['secrets'],
  actor: Actor,
  loaded: Workbook,
  next: Workbook,
) => {
  const before = new Set(secretRefsOfWorkbook(loaded));
  const added = secretRefsOfWorkbook(next).filter((ref) => !before.has(ref));
  return added.length === 0 ? [] : secrets.missingSecretRefs(actor, added);
};

/** The Changes a draft author's view applies to main: their submitted draft, then their open one. */
const authorChanges = (drafts: AuthorDrafts): Change[] => [
  ...(drafts.submitted?.changes ?? []),
  ...(drafts.open?.changes ?? []),
];

/** What the view tells about one of the author's drafts. */
const overlayInfo = (draft: OpenDraft, skipped: ReadonlySet<string>): DraftOverlayInfo => ({
  branchId: draft.branch.id,
  baseRevision: draft.branch.baseRevision,
  changes: draft.changes.length,
  skipped: draft.changes.map((change) => change.operation.id).filter((id) => skipped.has(id)),
});

/**
 * Workbooks of the signed-in workspace:
 * - GET /workbooks: the list, by name (any role).
 * - POST /workbooks: stores a full workbook (also used by import) of any data format version up
 *   to the current one, at most maxWorkbookBytes. It gets a new ID, the signed-in workspace and
 *   revision 0, and every cell is computed by the server before it is stored (admins only).
 *   Its secretRefs are removed first (stripSecretRefs): a workbook from outside must never point
 *   at this workspace's secrets; an admin picks them again.
 * - GET /workbooks/:id: the workbook, upgraded to the current data format (any role). A member
 *   with drafts gets main with their submitted draft, then their open draft, applied (draftView;
 *   P43), with `submitted` and `draft` describing them; everyone else, and a member without a
 *   draft, gets main (P41).
 * - GET /workbooks/:id/values?since=N: the values and errors of the live cells that changed
 *   after values version N (worker runs and server recomputes), with the current values version
 *   to ask with next time (any role). No cells when nothing changed.
 * - DELETE /workbooks/:id: soft delete (admins only).
 * - POST /workbooks/:id/operations: applies a batch of Operations made on `baseRevision`, all or
 *   nothing; validates the result, recomputes the affected cells, stores the changed parts and
 *   increases the revision (the values version too, when a value changed). Answers with the new
 *   revision and the server's values and errors. Recomputed httpGet cells are left to the worker.
 *   Another stored revision is a CONFLICT with `{ revision }`. A secretRef the batch adds must
 *   be a secret of the workspace, else VALIDATION `{ secretRefs }`. Routing (P41, AGENTS.md
 *   invariant 20): an admin's batch applies to main and is appended to the operations log with
 *   the new revision and the admin as author; a member's batch is checked the same way on their
 *   view (main with their open draft) and stored as Changes on that draft, created with the
 *   first one; main, its revision and its values are not touched, and the answer has `draftId`
 *   and main's revision. At most maxChangesPerDraft Changes (VALIDATION, limit
 *   `maxChangesPerDraft`). Viewers cannot write (FORBIDDEN).
 * Mutations need an Idempotency-Key header; a retry with the same key gets the stored response.
 */
export const registerWorkbookRoutes = (app: Hono<AppEnv>, deps: WorkbookRouteDeps) => {
  const { store, guards } = deps;
  const sizeLimit = limitBody(maxWorkbookBytes, 'errors.workbook.tooLarge');

  /** The `:id` path parameter, when it is a valid ID. */
  const workbookIdOf = (c: Context<AppEnv>): WorkbookId | null => {
    const parsed = WorkbookId.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : null;
  };

  app.get('/workbooks', guards.requireRole(ANY_ROLE), async (c) => {
    const workbooks = await store.listWorkbooks(c.get('actor'));
    const list: WorkbookList = {
      workbooks: workbooks.map((w) => ({
        id: w.id,
        name: w.name,
        revision: w.revision,
        updatedAt: w.updatedAt.toISOString(),
      })),
    };
    return successResponse(c, list);
  });

  app.post('/workbooks', guards.requireRole(ADMIN_ROLES), sizeLimit, (c) =>
    runIdempotent(c, store, async (raw) => {
      const actor = c.get('actor');
      const incoming = parseJsonBody(c, raw, IncomingWorkbook);
      if (incoming === null) return failure(c, 'VALIDATION', 'errors.workbook.invalid');
      const workbook: Workbook = stripWorkbookSecretRefs({
        ...incoming,
        id: newId(WorkbookId, deps.generateId),
        workspaceId: actor.workspaceId,
        revision: 0,
      });
      const prepared = prepareNewWorkbook(workbook, deps);
      if (!prepared.ok) return problemOutcome(c, prepared.problem);
      const created = await store.createWorkbook(
        actor,
        prepared.workbook,
        runUpdates(prepared.runs),
      );
      switch (created.status) {
        case 'created': {
          await deps.events.record(c, actor, createdWorkbookEvents(prepared.workbook), workbook.id);
          const data: CreatedWorkbook = { id: workbook.id, name: workbook.name, revision: 0 };
          return success(c, data);
        }
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'id_taken':
          // IDs come from the ID generator (UUIDs): a clash is a server fault, not the client's.
          throw new Error('generated workbook ID is taken');
      }
    }),
  );

  app.get('/workbooks/:id', guards.requireRole(ANY_ROLE), async (c) => {
    const id = workbookIdOf(c);
    if (id === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const workbook = await store.loadWorkbook(actor, id);
    if (workbook === null) return errorResponse(c, 'NOT_FOUND', 'errors.workbook.notFound');
    const drafts = hasRole(actor, DRAFT_ROLES)
      ? await store.loadAuthorDrafts(actor, id)
      : { submitted: null, open: null };
    if (drafts.submitted === null && drafts.open === null) {
      const detail: WorkbookDetail = { workbook };
      return successResponse(c, detail);
    }
    const view = draftView(workbook, authorChanges(drafts), deps);
    const skipped = new Set<string>(view.skipped);
    const detail: WorkbookDetail = {
      workbook: view.workbook,
      ...(drafts.open === null ? {} : { draft: overlayInfo(drafts.open, skipped) }),
      ...(drafts.submitted === null ? {} : { submitted: overlayInfo(drafts.submitted, skipped) }),
    };
    return successResponse(c, detail);
  });

  app.get('/workbooks/:id/values', guards.requireRole(ANY_ROLE), async (c) => {
    const id = workbookIdOf(c);
    const since = ValuesSinceParam.safeParse(c.req.query('since') ?? '');
    if (id === null || !since.success) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const values: WorkbookValues | null = await store.loadWorkbookValues(
      c.get('actor'),
      id,
      since.data,
    );
    if (values === null) return errorResponse(c, 'NOT_FOUND', 'errors.workbook.notFound');
    return successResponse(c, values);
  });

  app.delete('/workbooks/:id', guards.requireRole(ADMIN_ROLES), (c) =>
    runIdempotent(c, store, async () => {
      const id = workbookIdOf(c);
      if (id === null) return failure(c, 'VALIDATION', 'errors.validation');
      const result = await store.deleteWorkbook(c.get('actor'), id);
      switch (result.status) {
        case 'deleted': {
          const data: DeletedWorkbook = { id, deleted: true };
          return success(c, data);
        }
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      }
    }),
  );

  /**
   * A member's batch: checked on their view (main with their submitted, then open draft) like an
   * admin's batch on main, then stored as Changes on the open draft. Another append of the same member meanwhile
   * (the draft changed) is answered by building the view again.
   */
  const saveToDraft = async (
    c: Context<AppEnv>,
    actor: Actor,
    id: WorkbookId,
    body: WorkbookOperationsRequest,
  ): Promise<Outcome> => {
    let appended: AppendDraftResult = { status: 'not_found' };
    let report: WorkbookOperationsResult | null = null;
    for (let attempt = 0; attempt < maxValueWriteAttempts; attempt += 1) {
      const state = await store.loadWorkbookState(actor, id);
      if (state === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      const main = state.workbook;
      if (main.revision !== body.baseRevision) {
        return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
          revision: main.revision,
        });
      }
      const drafts = await store.loadAuthorDrafts(actor, id);
      const changes = drafts.open?.changes ?? [];
      if (changes.length + body.operations.length > maxChangesPerDraft) {
        return failure(c, 'VALIDATION', 'errors.workbook.limitExceeded', {
          limit: 'maxChangesPerDraft',
          max: maxChangesPerDraft,
        });
      }
      const view = draftView(main, authorChanges(drafts), deps).workbook;
      const computed = applyBatch(view, body.operations, deps);
      if (!computed.ok) return problemOutcome(c, computed.problem);
      const unknown = await unknownSecretRefs(deps.secrets, actor, view, computed.workbook);
      if (unknown.length > 0) {
        return failure(c, 'VALIDATION', 'errors.workbook.unknownSecretRef', {
          secretRefs: unknown,
        });
      }
      appended = await store.appendDraftChanges(actor, id, {
        newBranchId: newId(BranchId, deps.generateId),
        baseRevision: main.revision,
        expectedChanges: changes.length,
        operations: body.operations,
      });
      report = { revision: main.revision, ...computed.report };
      if (appended.status !== 'draft_changed') break;
    }
    switch (appended.status) {
      case 'appended': {
        if (report === null) throw new Error('appended without a report');
        await deps.events.record(c, actor, savedBatchEvents(body.operations, null), id);
        const data: WorkbookOperationsResult = { ...report, draftId: appended.branch.id };
        return success(c, data);
      }
      case 'conflict':
        return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
          revision: appended.revision,
        });
      case 'draft_changed':
        // The member's other requests kept appending meanwhile: the client retries.
        return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
          revision: body.baseRevision,
        });
      case 'too_many':
        return failure(c, 'VALIDATION', 'errors.workbook.limitExceeded', {
          limit: 'maxChangesPerDraft',
          max: appended.max,
        });
      case 'forbidden':
        return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
    }
  };

  app.post('/workbooks/:id/operations', guards.requireRole(WRITER_ROLES), sizeLimit, (c) =>
    runIdempotent(c, store, async (raw) => {
      const actor = c.get('actor');
      const id = workbookIdOf(c);
      const body = parseJsonBody(c, raw, WorkbookOperationsRequest);
      if (id === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      if (!hasRole(actor, ADMIN_ROLES)) return saveToDraft(c, actor, id, body);

      // The worker may write values between the load and the save (keeping the revision): the
      // save is then refused with values_changed, and the batch is applied again on them.
      let saved: SaveWorkbookResult = { status: 'not_found' };
      let report: WorkbookOperationsResult | null = null;
      let savedWorkbook: Workbook | null = null;
      for (let attempt = 0; attempt < maxValueWriteAttempts; attempt += 1) {
        const state = await store.loadWorkbookState(actor, id);
        if (state === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
        const loaded = state.workbook;
        if (loaded.revision !== body.baseRevision) {
          return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
            revision: loaded.revision,
          });
        }

        const computed = applyBatch(loaded, body.operations, deps);
        if (!computed.ok) return problemOutcome(c, computed.problem);
        const next: Workbook = { ...computed.workbook, revision: loaded.revision + 1 };
        const unknown = await unknownSecretRefs(deps.secrets, actor, loaded, next);
        if (unknown.length > 0) {
          return failure(c, 'VALIDATION', 'errors.workbook.unknownSecretRef', {
            secretRefs: unknown,
          });
        }
        saved = await store.saveWorkbookParts(actor, loaded, next, {
          valuesVersion: state.valuesVersion,
          cells: runUpdates(computed.runs),
          operations: body.operations,
        });
        report = { revision: next.revision, ...computed.report };
        savedWorkbook = next;
        if (saved.status !== 'values_changed') break;
      }
      switch (saved.status) {
        case 'saved': {
          if (report === null) throw new Error('saved without a report');
          await deps.events.record(c, actor, savedBatchEvents(body.operations, savedWorkbook), id);
          const data: WorkbookOperationsResult = { ...report, revision: saved.revision };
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
          // Only a merge (P43) is answered so; this save merges nothing.
          throw new Error('a save without a merge reported a draft change');
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      }
    }),
  );
};
