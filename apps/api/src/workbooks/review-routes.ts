// The approval flow (P43): a member submits their open draft; an admin reviews the submitted
// drafts of a workbook and approves (merges into main) or rejects each one with an optional note.
import {
  ApproveDraftRequest,
  BranchId,
  OperationId,
  RejectDraftRequest,
  SubmitDraftRequest,
  Workbook,
  WorkbookId,
  maxMergeLogEntries,
  maxValueWriteAttempts,
  maxWorkbookBytes,
  newId,
  type CellId,
  type DraftDecision,
  type DraftList,
  type DraftReview,
  type DraftSummary,
  type MergeResolution,
  type MyDrafts,
  type Operation,
} from '@livetables/contracts';
import {
  changedCellsOf,
  compareIds,
  mergeDraft,
  touchedCellKeys,
  type MergeResult,
} from '@livetables/engine';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  DRAFT_ROLES,
  type Actor,
  type SaveWorkbookResult,
  type SubmittedDraft,
} from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { limitBody } from '../middleware/body-limit.js';
import { savedBatchEvents } from '../observability/product-events.js';
import { errorResponse, successResponse } from '../respond.js';
import { limitProblem, recomputeAndStore, type ComputeDeps } from './compute.js';
import { failure, parseJsonBody, runIdempotent, success, type Outcome } from './idempotent.js';
import {
  jsonDetails,
  problemOutcome,
  runUpdates,
  unknownSecretRefs,
  type WorkbookRouteDeps,
} from './routes.js';

/** Recomputes the cells a merge step changed, as a draft view does: no worker runs. */
const settleWith =
  (deps: ComputeDeps) =>
  (workbook: Workbook, changed: readonly CellId[]): Workbook => {
    const result = recomputeAndStore(workbook, [...changed].sort(compareIds), deps, false);
    return result.ok ? result.workbook : workbook;
  };

type Merging =
  | { readonly ok: true; readonly result: MergeResult }
  /** Main has more logged operations since the draft's base revision than a merge reads. */
  | { readonly ok: false };

/**
 * Merges a submitted draft into `main` (engine mergeDraft): conflicts are the cells main changed
 * after the draft's base revision (from the operations log) that the draft changed too. Without
 * `resolutions` it only finds the conflicts and builds the merged view.
 */
const mergeSubmitted = async (
  deps: WorkbookRouteDeps,
  actor: Actor,
  main: Workbook,
  submitted: SubmittedDraft,
  resolutions?: readonly MergeResolution[],
): Promise<Merging> => {
  const since = await deps.store.loadOperationsSince(actor, main.id, submitted.draft.baseRevision);
  if (since.status === 'too_many') return { ok: false };
  const result = mergeDraft({
    main,
    changes: submitted.changes,
    mainTouched: touchedCellKeys(since.operations),
    settle: settleWith(deps),
    nextIdentity: () => ({
      id: newId(OperationId, deps.generateId),
      at: new Date(deps.now()).toISOString(),
    }),
    ...(resolutions === undefined ? {} : { resolutions }),
  });
  return { ok: true, result };
};

/**
 * Routes of the approval flow (P43):
 * - GET /workbooks/:id/draft: the actor's own drafts of the workbook for the "My draft"
 *   indicator: the open one, the submitted one and the latest decided one (any role; only
 *   members have drafts).
 * - POST /workbooks/:id/draft/submit: submits the member's open draft for review with a name
 *   (members only). At most one submitted draft per member and workbook (CONFLICT
 *   errors.draft.alreadySubmitted); their next edits start a new open draft.
 * - GET /workbooks/:id/drafts: the submitted drafts, oldest first (admins only).
 * - GET /workbooks/:id/drafts/:branchId: one submitted draft for review: main, the merged
 *   result and the conflicts (admins only).
 * - POST /workbooks/:id/drafts/:branchId/approve: merges the draft into main with the admin's
 *   resolution of each conflict (keep main, keep draft, or edit), all in one transaction with a
 *   new revision; the applied operations are logged with the draft's author and name. Refused
 *   while a conflict is unresolved, and when the result has a cycle or a broken link (admins
 *   only).
 * - POST /workbooks/:id/drafts/:branchId/reject: rejects the draft with an optional note; the
 *   author's other drafts stay as they are (admins only).
 * Mutations need an Idempotency-Key header.
 */
export const registerDraftReviewRoutes = (app: Hono<AppEnv>, deps: WorkbookRouteDeps) => {
  const { store, guards } = deps;
  const sizeLimit = limitBody(maxWorkbookBytes, 'errors.workbook.tooLarge');

  /** The `:id` and `:branchId` path parameters, when they are valid IDs. */
  const idsOf = (c: Context<AppEnv>) => {
    const id = WorkbookId.safeParse(c.req.param('id'));
    const branchId = BranchId.safeParse(c.req.param('branchId'));
    return id.success && branchId.success ? { id: id.data, branchId: branchId.data } : null;
  };
  const workbookIdOf = (c: Context<AppEnv>): WorkbookId | null => {
    const parsed = WorkbookId.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : null;
  };

  app.get('/workbooks/:id/draft', guards.requireRole(ANY_ROLE), async (c) => {
    const id = workbookIdOf(c);
    if (id === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const mine: MyDrafts | null = await store.loadMyDrafts(c.get('actor'), id);
    if (mine === null) return errorResponse(c, 'NOT_FOUND', 'errors.workbook.notFound');
    return successResponse(c, mine);
  });

  app.post('/workbooks/:id/draft/submit', guards.requireRole(DRAFT_ROLES), sizeLimit, (c) =>
    runIdempotent(c, store, async (raw) => {
      const id = workbookIdOf(c);
      const body = parseJsonBody(c, raw, SubmitDraftRequest);
      if (id === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      const submitted = await store.submitDraft(c.get('actor'), id, body.name);
      switch (submitted.status) {
        case 'submitted': {
          const data: DraftSummary = submitted.draft;
          return success(c, data);
        }
        case 'already_submitted':
          return failure(c, 'CONFLICT', 'errors.draft.alreadySubmitted');
        case 'no_draft':
          return failure(c, 'NOT_FOUND', 'errors.draft.notFound');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
      }
    }),
  );

  app.get('/workbooks/:id/drafts', guards.requireRole(ADMIN_ROLES), async (c) => {
    const id = workbookIdOf(c);
    if (id === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const list: DraftList = { drafts: await store.listSubmittedDrafts(c.get('actor'), id) };
    return successResponse(c, list);
  });

  app.get('/workbooks/:id/drafts/:branchId', guards.requireRole(ADMIN_ROLES), async (c) => {
    const ids = idsOf(c);
    if (ids === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const main = await store.loadWorkbook(actor, ids.id);
    if (main === null) return errorResponse(c, 'NOT_FOUND', 'errors.workbook.notFound');
    const submitted = await store.loadSubmittedDraft(actor, ids.id, ids.branchId);
    if (submitted === null) return errorResponse(c, 'NOT_FOUND', 'errors.draft.notFound');
    const merging = await mergeSubmitted(deps, actor, main, submitted);
    if (!merging.ok) {
      return errorResponse(c, 'VALIDATION', 'errors.draft.tooOld', { max: maxMergeLogEntries });
    }
    // Without resolutions the merge only lists the conflicts.
    if (merging.result.status !== 'conflicts') throw new Error('a review merged the draft');
    const { workbook, unsettled, conflicts } = merging.result;
    const merged = unsettled.length === 0 ? workbook : settleWith(deps)(workbook, unsettled);
    const review: DraftReview = {
      draft: submitted.draft,
      workbook: main,
      merged: { ...merged, revision: main.revision },
      conflicts: [...conflicts],
    };
    return successResponse(c, review);
  });

  app.post(
    '/workbooks/:id/drafts/:branchId/reject',
    guards.requireRole(ADMIN_ROLES),
    sizeLimit,
    (c) =>
      runIdempotent(c, store, async (raw) => {
        const ids = idsOf(c);
        const body = parseJsonBody(c, raw, RejectDraftRequest);
        if (ids === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
        const rejected = await store.rejectDraft(
          c.get('actor'),
          ids.id,
          ids.branchId,
          body.note ?? null,
        );
        switch (rejected.status) {
          case 'rejected': {
            const data: DraftSummary = rejected.draft;
            return success(c, data);
          }
          case 'not_submitted':
            return failure(c, 'CONFLICT', 'errors.draft.notSubmitted');
          case 'not_found':
            return failure(c, 'NOT_FOUND', 'errors.draft.notFound');
          case 'forbidden':
            return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        }
      }),
  );

  app.post(
    '/workbooks/:id/drafts/:branchId/approve',
    guards.requireRole(ADMIN_ROLES),
    sizeLimit,
    (c) =>
      runIdempotent(c, store, async (raw): Promise<Outcome> => {
        const ids = idsOf(c);
        const body = parseJsonBody(c, raw, ApproveDraftRequest);
        if (ids === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
        const actor = c.get('actor');
        const note = body.note ?? null;

        // The worker may write values between the load and the save (keeping the revision): the
        // save is then refused with values_changed, and the merge is done again on them.
        let saved: SaveWorkbookResult = { status: 'not_found' };
        let summary: DraftSummary | null = null;
        let approved: { workbook: Workbook; operations: readonly Operation[] } | null = null;
        for (let attempt = 0; attempt < maxValueWriteAttempts; attempt += 1) {
          const state = await store.loadWorkbookState(actor, ids.id);
          if (state === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
          const main = state.workbook;
          if (main.revision !== body.baseRevision) {
            return failure(c, 'CONFLICT', 'errors.workbook.revisionConflict', {
              revision: main.revision,
            });
          }
          const submitted = await store.loadSubmittedDraft(actor, ids.id, ids.branchId);
          if (submitted === null) return failure(c, 'NOT_FOUND', 'errors.draft.notFound');
          summary = submitted.draft;
          const merging = await mergeSubmitted(deps, actor, main, submitted, body.resolutions);
          if (!merging.ok) {
            return failure(c, 'VALIDATION', 'errors.draft.tooOld', { max: maxMergeLogEntries });
          }
          const merged = merging.result;
          switch (merged.status) {
            case 'conflicts':
              return failure(c, 'CONFLICT', 'errors.draft.conflicts', {
                unresolved: merged.unresolved.length,
              });
            case 'invalid':
              return failure(c, 'VALIDATION', 'errors.draft.resolutionInvalid', {
                key: merged.key,
                reason: merged.reason,
              });
            case 'cycle':
              return failure(
                c,
                'VALIDATION',
                'errors.workbook.cycle',
                jsonDetails({ cycle: merged.cycle }),
              );
            case 'brokenLinks':
              return failure(
                c,
                'VALIDATION',
                'errors.draft.brokenLinks',
                jsonDetails({ links: merged.links }),
              );
            case 'merged':
              break;
          }
          // Every Change was kept out (keep main) or already matches main: nothing to approve.
          if (merged.operations.length === 0) {
            return failure(c, 'VALIDATION', 'errors.draft.nothingToApply');
          }
          const parsed = Workbook.safeParse(merged.workbook);
          if (!parsed.success) return failure(c, 'VALIDATION', 'errors.workbook.invalid');
          const tooBig = limitProblem(parsed.data);
          if (tooBig !== null) return problemOutcome(c, tooBig);
          const changed = new Set<CellId>(merged.unsettled);
          for (const operation of merged.operations) {
            for (const cellId of changedCellsOf(operation)) changed.add(cellId);
          }
          const computed = recomputeAndStore(parsed.data, [...changed].sort(compareIds), deps);
          if (!computed.ok) return problemOutcome(c, computed.problem);
          const next: Workbook = { ...computed.workbook, revision: main.revision + 1 };
          const unknown = await unknownSecretRefs(deps.secrets, actor, main, next);
          if (unknown.length > 0) {
            return failure(c, 'VALIDATION', 'errors.workbook.unknownSecretRef', {
              secretRefs: unknown,
            });
          }
          saved = await store.saveWorkbookParts(actor, main, next, {
            valuesVersion: state.valuesVersion,
            cells: runUpdates(computed.runs),
            operations: [...merged.operations],
            merge: { branchId: ids.branchId, note },
          });
          approved = { workbook: next, operations: merged.operations };
          if (saved.status !== 'values_changed') break;
        }
        switch (saved.status) {
          case 'saved': {
            if (summary === null || approved === null) throw new Error('approved without a draft');
            // The draft's schemas were counted when saved; its live cells run from now on.
            await deps.events.record(
              c,
              actor,
              savedBatchEvents(approved.operations, approved.workbook),
              ids.id,
            );
            const data: DraftDecision = {
              draft: {
                ...summary,
                status: 'approved',
                decidedAt: new Date(deps.now()).toISOString(),
                note,
                mergedRevision: saved.revision,
              },
              revision: saved.revision,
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
            // Approved or rejected by another admin meanwhile.
            return failure(c, 'CONFLICT', 'errors.draft.notSubmitted');
          case 'forbidden':
            return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
          case 'not_found':
            return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
        }
      }),
  );
};
