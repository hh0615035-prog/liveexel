import {
  AskWorkbookRequest,
  CellId,
  DebugCellRequest,
  GenerateSchemaRequest,
  TableId,
  UpdateAiSettingsRequest,
  WorkbookId,
  type AiAnswer,
  type CellDebugChat,
  type DebugCellAnswer,
  type DeletedCellChat,
  type GeneratedSchema,
  type AiSettings,
  type AiUsage,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  WRITER_ROLES,
  usageDayOf,
  type CellAddress,
  type SecurityLogRepository,
} from '@livetables/server-core';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import type { Guards } from '../auth/guards.js';
import { hasIdempotencyKey, readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';
import {
  failure,
  parseJsonBody,
  runIdempotent,
  success,
  type IdempotencyStore,
} from '../workbooks/idempotent.js';
import type { WorkbookStore } from '../workbooks/store.js';
import { debugCell } from './cell-debugger.js';
import { buildWorkbookContext } from './context.js';
import { debugSiteOf } from './debug-evidence.js';
import type { AiGateway } from './gateway.js';
import { explainWorkbookPrompt } from './prompt.js';
import { generateSchema, targetSiteOf } from './schema-generation.js';
import type { AiStore } from './store.js';

export interface AiRouteDeps {
  /** Null while FEATURE_AI is off: every AI route then answers 404. */
  readonly gateway: AiGateway | null;
  readonly store: AiStore;
  readonly workbooks: Pick<WorkbookStore, 'loadWorkbook' | 'loadWorkbookValues'>;
  readonly guards: Guards;
  readonly idempotency: IdempotencyStore;
  readonly securityLog: Pick<SecurityLogRepository, 'logSecurityEvent'>;
  /** Clock, epoch milliseconds: the UTC day of the usage shown. */
  readonly now: () => number;
}

/**
 * The AI assistant's routes (P45), only with FEATURE_AI on (404 errors.ai.disabled otherwise).
 * The provider key, the prompts and the models stay on the server; answers are plain text.
 * - GET /ai/usage: the workspace's AI settings, the member's own tokens today and whether the
 *   service's daily cap still allows calls (any role).
 * - PUT /ai/settings: turns redacted sample values on or off for the workspace (admins only,
 *   Idempotency-Key required; logged to security_log).
 * - POST /workbooks/:id/ai/explain: answers a question about the workbook's structure (any role
 *   that can read it; Idempotency-Key required, so a retry never spends tokens twice).
 * - POST /workbooks/:id/ai/schema (P46): writes a cell schema from a description, checked with
 *   the contracts and the engine and repaired at most maxAiSchemaRepairs times (admins and
 *   members, who can edit; Idempotency-Key required). Never applied here: the editor previews it
 *   and applies it only when the member confirms, as a setCellSchema operation.
 * - POST /workbooks/:id/tables/:tableId/cells/:cellId/ai/debug (P47): explains why a cell with a
 *   schema fails, from the evidence the server gathers (the run's trace and errors, the last
 *   run's error codes, analyzeChange's diagnostics; no raw values), and suggests checked fixes
 *   that are never applied here (any role that can read it; Idempotency-Key required). The
 *   question and the answer are stored in the member's own chat about the cell.
 * - GET …/cells/:cellId/ai/chat (P47): the member's own chat about the cell (any role).
 * - DELETE …/cells/:cellId/ai/chat (P47): deletes it (any role; Idempotency-Key required). It
 *   works with FEATURE_AI off too, so a member can always delete what was stored.
 * Chats live in their own table, outside the workbook: public links, snapshots and exports never
 * include them.
 */
export const registerAiRoutes = (app: Hono<AppEnv>, deps: AiRouteDeps) => {
  const { store, guards } = deps;

  const aiEnabled: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    if (deps.gateway === null) return errorResponse(c, 'NOT_FOUND', 'errors.ai.disabled');
    await next();
  });

  /** The cell a chat route names; null when an ID is malformed. */
  const cellOf = (c: Context<AppEnv>): CellAddress | null => {
    const workbookId = WorkbookId.safeParse(c.req.param('id'));
    const tableId = TableId.safeParse(c.req.param('tableId'));
    const cellId = CellId.safeParse(c.req.param('cellId'));
    if (!workbookId.success || !tableId.success || !cellId.success) return null;
    return { workbookId: workbookId.data, tableId: tableId.data, cellId: cellId.data };
  };

  app.get('/ai/usage', guards.requireRole(ANY_ROLE), aiEnabled, async (c) => {
    const actor = c.get('actor');
    const settings = await store.getAiSettings(actor);
    if (settings === null || deps.gateway === null) {
      return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
    }
    const data: AiUsage = {
      settings,
      today: await store.getAiUsage(actor, usageDayOf(deps.now())),
      available: await deps.gateway.available(),
    };
    return successResponse(c, data);
  });

  app.put('/ai/settings', guards.requireRole(ADMIN_ROLES), aiEnabled, async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const body = await readJsonBody(c, UpdateAiSettingsRequest);
    if (body === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const result = await store.setAiSettings(actor, body);
    if (result.status === 'forbidden')
      return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
    await deps.securityLog.logSecurityEvent(actor, 'ai.settings_changed', {
      includeSampleValues: result.settings.includeSampleValues,
    });
    const data: AiSettings = result.settings;
    return successResponse(c, data);
  });

  app.post('/workbooks/:id/ai/explain', guards.requireRole(ANY_ROLE), aiEnabled, (c) =>
    runIdempotent(c, deps.idempotency, async (raw) => {
      const gateway = deps.gateway;
      if (gateway === null) return failure(c, 'NOT_FOUND', 'errors.ai.disabled');
      const id = WorkbookId.safeParse(c.req.param('id'));
      const body = parseJsonBody(c, raw, AskWorkbookRequest);
      if (!id.success || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      const actor = c.get('actor');
      const workbook = await deps.workbooks.loadWorkbook(actor, id.data);
      if (workbook === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      const settings = await store.getAiSettings(actor);
      if (settings === null) return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
      const context = buildWorkbookContext(workbook, {
        sampleValues: settings.includeSampleValues,
      });
      const result = await gateway.run(
        actor,
        'explainWorkbook',
        explainWorkbookPrompt(context, body.question),
        c.get('requestId'),
      );
      switch (result.status) {
        case 'cap_reached':
          return failure(c, 'RATE_LIMITED', 'errors.ai.dailyCapReached');
        case 'refused':
          return failure(c, 'UPSTREAM_FAILED', 'errors.ai.refused');
        case 'failed':
          return failure(c, 'UPSTREAM_FAILED', 'errors.ai.unavailable');
        case 'ok': {
          const data: AiAnswer = {
            text: result.text,
            truncated: result.truncated,
            tokens: result.tokens,
          };
          return success(c, data);
        }
      }
    }),
  );

  app.post('/workbooks/:id/ai/schema', guards.requireRole(WRITER_ROLES), aiEnabled, (c) =>
    runIdempotent(c, deps.idempotency, async (raw) => {
      const gateway = deps.gateway;
      if (gateway === null) return failure(c, 'NOT_FOUND', 'errors.ai.disabled');
      const id = WorkbookId.safeParse(c.req.param('id'));
      const body = parseJsonBody(c, raw, GenerateSchemaRequest);
      if (!id.success || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      const actor = c.get('actor');
      const workbook = await deps.workbooks.loadWorkbook(actor, id.data);
      if (workbook === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      const site = targetSiteOf(workbook, body);
      if (site === null) return failure(c, 'NOT_FOUND', 'errors.ai.cellNotFound');
      const settings = await store.getAiSettings(actor);
      if (settings === null) return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
      const result = await generateSchema({
        gateway,
        actor,
        requestId: c.get('requestId'),
        workbook,
        request: body,
        site,
        sampleValues: settings.includeSampleValues,
        at: new Date(deps.now()).toISOString(),
      });
      switch (result.status) {
        case 'cap_reached':
          return failure(c, 'RATE_LIMITED', 'errors.ai.dailyCapReached');
        case 'refused':
          return failure(c, 'UPSTREAM_FAILED', 'errors.ai.refused');
        case 'unavailable':
          return failure(c, 'UPSTREAM_FAILED', 'errors.ai.unavailable');
        case 'ok':
        case 'failed': {
          const data: GeneratedSchema = result;
          return success(c, data);
        }
      }
    }),
  );

  const CHAT = '/workbooks/:id/tables/:tableId/cells/:cellId/ai';

  app.post(`${CHAT}/debug`, guards.requireRole(ANY_ROLE), aiEnabled, (c) =>
    runIdempotent(c, deps.idempotency, async (raw) => {
      const gateway = deps.gateway;
      if (gateway === null) return failure(c, 'NOT_FOUND', 'errors.ai.disabled');
      const cell = cellOf(c);
      const body = parseJsonBody(c, raw, DebugCellRequest);
      if (cell === null || body === null) return failure(c, 'VALIDATION', 'errors.validation');
      const actor = c.get('actor');
      const workbook = await deps.workbooks.loadWorkbook(actor, cell.workbookId);
      if (workbook === null) return failure(c, 'NOT_FOUND', 'errors.workbook.notFound');
      const found = debugSiteOf(workbook, cell.tableId, cell.cellId);
      if (found.status === 'notFound') return failure(c, 'NOT_FOUND', 'errors.ai.cellNotFound');
      if (found.status === 'noSchema') return failure(c, 'NOT_FOUND', 'errors.ai.noSchema');
      const settings = await store.getAiSettings(actor);
      if (settings === null) return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
      const values = await deps.workbooks.loadWorkbookValues(actor, cell.workbookId, 0);
      const state = values?.cells.find((candidate) => candidate.cellId === cell.cellId);
      const result = await debugCell({
        gateway,
        actor,
        requestId: c.get('requestId'),
        workbook,
        site: found.site,
        lastRun: { errors: state?.errors ?? [], unavailableSince: state?.unavailableSince ?? null },
        history: await store.listCellChat(actor, cell),
        ...(body.question === undefined ? {} : { question: body.question }),
        sampleValues: settings.includeSampleValues,
        now: deps.now,
      });
      switch (result.status) {
        case 'cap_reached':
          return failure(c, 'RATE_LIMITED', 'errors.ai.dailyCapReached');
        case 'refused':
          return failure(c, 'UPSTREAM_FAILED', 'errors.ai.refused');
        case 'unavailable':
          return failure(c, 'UPSTREAM_FAILED', 'errors.ai.unavailable');
        case 'ok': {
          const saved = await store.appendCellChat(actor, cell, [
            { role: 'user', text: body.question ?? '', fixes: [] },
            { role: 'assistant', text: result.explanation, fixes: result.fixes },
          ]);
          const [question, answer] = saved ?? [];
          if (question === undefined || answer === undefined) {
            return failure(c, 'NOT_FOUND', 'errors.ai.cellNotFound');
          }
          const data: DebugCellAnswer = {
            question,
            answer,
            droppedFixes: result.droppedFixes,
            truncated: result.truncated,
            tokens: result.tokens,
          };
          return success(c, data);
        }
      }
    }),
  );

  app.get(`${CHAT}/chat`, guards.requireRole(ANY_ROLE), aiEnabled, async (c) => {
    const cell = cellOf(c);
    if (cell === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const data: CellDebugChat = { messages: await store.listCellChat(c.get('actor'), cell) };
    return successResponse(c, data);
  });

  app.delete(`${CHAT}/chat`, guards.requireRole(ANY_ROLE), (c) =>
    runIdempotent(c, deps.idempotency, async () => {
      const cell = cellOf(c);
      if (cell === null) return failure(c, 'VALIDATION', 'errors.validation');
      const data: DeletedCellChat = { deleted: await store.deleteCellChat(c.get('actor'), cell) };
      return success(c, data);
    }),
  );
};
