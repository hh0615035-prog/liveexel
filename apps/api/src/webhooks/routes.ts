import {
  CellId,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  WEBHOOK_EVENT_KEY_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_SIGNATURE_PREFIX,
  WebhookEventKey,
  WebhookId,
  WebhookToken,
  WorkbookId,
  maxWebhookPayloadBytes,
  webhookPath,
  type CreatedWebhook,
  type RevokedWebhook,
  type WebhookDelivery,
  type WebhookList,
  type WebhookSummary,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  type Actor,
  type SecurityLogRepository,
  type WebhookTokenInfo,
} from '@livetables/server-core';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { createHash } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import {
  hashWebhookToken,
  randomToken,
  safeEqual,
  sha256Hex,
  webhookSignatureOf,
  webhookSigningKey,
  type AuthKeys,
} from '../auth/crypto.js';
import type { Guards } from '../auth/guards.js';
import { limitBody } from '../middleware/body-limit.js';
import type { RateLimiter } from '../rate-limit/rate-limiter.js';
import { errorResponse, successResponse } from '../respond.js';
import { failure, runIdempotent, success, type IdempotencyStore } from '../workbooks/idempotent.js';
import type { WebhookStore } from './store.js';

export interface WebhookRouteDeps {
  /** FEATURE_WEBHOOKS: when false, every webhook route answers 404. */
  readonly enabled: boolean;
  readonly store: WebhookStore;
  /** Requests per token (by its hash), webhookRequestsPerMinute per minute. */
  readonly limiter: RateLimiter;
  readonly keys: AuthKeys;
  readonly guards: Guards;
  /** Idempotency-Keys of DELETE (the workbook store keeps them). */
  readonly idempotency: IdempotencyStore;
  readonly securityLog: Pick<SecurityLogRepository, 'logSecurityEvent'>;
  /** Clock, epoch milliseconds: when a request arrived, and Retry-After. */
  readonly now: () => number;
}

const MS_PER_SECOND = 1000;

/** The metadata a response may carry: never the token, its hash or its signing key. */
export const webhookSummaryOf = (info: WebhookTokenInfo): WebhookSummary => ({
  id: info.id,
  workbookId: info.workbookId,
  tableId: info.tableId,
  cellId: info.cellId,
  createdAt: info.createdAt.toISOString(),
  lastUsedAt: info.lastUsedAt === null ? null : info.lastUsedAt.toISOString(),
});

/**
 * The id of the token a create request makes: derived from the workspace, the user and the
 * Idempotency-Key, so a retried create finds the token it made instead of making a second one.
 */
export const webhookIdFor = (actor: Actor, key: IdempotencyKey): WebhookId =>
  WebhookId.parse(`wh_${sha256Hex(`${actor.workspaceId}\u0000${actor.userId}\u0000${key}`)}`);

/** The value the signature header must carry for `body`, signed with `token`'s key. */
export const expectedSignature = (keys: AuthKeys, token: string, body: Uint8Array): string =>
  `${WEBHOOK_SIGNATURE_PREFIX}${webhookSignatureOf(webhookSigningKey(keys, token), body)}`;

/**
 * Incoming webhooks (P37), only with FEATURE_WEBHOOKS on (404 otherwise).
 * - POST /hooks/:token: other servers ask for a run of the token's cell. No session and no CSRF
 *   token: the token in the URL and the HMAC-SHA256 signature of the raw body
 *   (X-LiveTables-Signature) authenticate it. At most maxWebhookPayloadBytes, at most
 *   webhookRequestsPerMinute per token. The same event key (X-LiveTables-Event-Key, or the
 *   body's SHA-256) within webhookDedupeHours runs nothing. A run is requested on the cell
 *   (run_requested_at); the worker picks it up and queues the job.
 * - GET /workbooks/:id/cells/:cellId/webhooks: the cell's active tokens, metadata only (any
 *   role).
 * - POST /workbooks/:id/cells/:cellId/webhooks: a new token (admins only, Idempotency-Key
 *   required). The answer is the only one that carries the token (in the path) and its signing
 *   key; a retry with the same key cannot show them again.
 * - DELETE /workbooks/:id/cells/:cellId/webhooks/:webhookId: revokes a token (admins only).
 * Creating and revoking go to security_log.
 */
export const registerWebhookRoutes = (app: Hono<AppEnv>, deps: WebhookRouteDeps) => {
  const { store, guards, keys } = deps;

  /** 404 like an unknown route while the feature is off. */
  const hooksEnabled: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    if (!deps.enabled) return errorResponse(c, 'NOT_FOUND', 'errors.notFound');
    await next();
  });

  /** 404 the web app recognizes (and hides its webhook controls) while the feature is off. */
  const managementEnabled: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    if (!deps.enabled) return errorResponse(c, 'NOT_FOUND', 'errors.webhook.disabled');
    await next();
  });

  /** An unknown-looking token is refused before its body is read. */
  const tokenShape: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    if (!WebhookToken.safeParse(c.req.param('token')).success) {
      return errorResponse(c, 'NOT_FOUND', 'errors.webhook.notFound');
    }
    await next();
  });

  const sizeLimit = limitBody(maxWebhookPayloadBytes, 'errors.webhook.tooLarge');

  /** The `:id` and `:cellId` path parameters, when both are valid. */
  const cellOf = (c: Context<AppEnv>): { workbookId: WorkbookId; cellId: CellId } | null => {
    const workbookId = WorkbookId.safeParse(c.req.param('id'));
    const cellId = CellId.safeParse(c.req.param('cellId'));
    return workbookId.success && cellId.success
      ? { workbookId: workbookId.data, cellId: cellId.data }
      : null;
  };

  app.post(
    '/hooks/:token',
    guards.allowAnonymous(),
    hooksEnabled,
    tokenShape,
    sizeLimit,
    async (c) => {
      const token = WebhookToken.parse(c.req.param('token'));
      const tokenHash = hashWebhookToken(keys, token);
      const limit = await deps.limiter.consume(`webhook:${tokenHash}`);
      if (!limit.allowed) {
        const retryAfter = Math.max(1, Math.ceil((limit.resetAtMs - deps.now()) / MS_PER_SECOND));
        c.header('Retry-After', String(retryAfter));
        return errorResponse(c, 'RATE_LIMITED', 'errors.rateLimited');
      }
      const body = new Uint8Array(await c.req.arrayBuffer());
      const sent = c.req.header(WEBHOOK_SIGNATURE_HEADER) ?? '';
      if (!safeEqual(sent, expectedSignature(keys, token, body))) {
        return errorResponse(c, 'UNAUTHENTICATED', 'errors.webhook.signature');
      }
      const header = c.req.header(WEBHOOK_EVENT_KEY_HEADER);
      const eventKey = header ?? createHash('sha256').update(body).digest('hex');
      if (!WebhookEventKey.safeParse(eventKey).success) {
        return errorResponse(c, 'VALIDATION', 'errors.webhook.eventKey');
      }
      const result = await store.deliverWebhook(tokenHash, eventKey, new Date(deps.now()));
      switch (result.status) {
        case 'queued':
        case 'duplicate': {
          const data: WebhookDelivery = { status: result.status };
          return successResponse(c, data);
        }
        case 'not_found':
          return errorResponse(c, 'NOT_FOUND', 'errors.webhook.notFound');
        case 'trigger_off':
          return errorResponse(c, 'CONFLICT', 'errors.webhook.triggerOff');
      }
    },
  );

  const cellPath = '/workbooks/:id/cells/:cellId/webhooks';

  app.get(cellPath, guards.requireRole(ANY_ROLE), managementEnabled, async (c) => {
    const cell = cellOf(c);
    if (cell === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const tokens = await store.listWebhookTokens(c.get('actor'), cell.workbookId, cell.cellId);
    const list: WebhookList = { webhooks: tokens.map(webhookSummaryOf) };
    return successResponse(c, list);
  });

  app.post(cellPath, guards.requireRole(ADMIN_ROLES), managementEnabled, async (c) => {
    const key = IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER));
    if (!key.success) return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    const cell = cellOf(c);
    if (cell === null) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const actor = c.get('actor');
    const token = randomToken();
    const result = await store.createWebhookToken(actor, {
      id: webhookIdFor(actor, key.data),
      workbookId: cell.workbookId,
      cellId: cell.cellId,
      tokenHash: hashWebhookToken(keys, token),
    });
    switch (result.status) {
      case 'created': {
        await deps.securityLog.logSecurityEvent(actor, 'webhook.created', {
          id: result.webhook.id,
          cell: result.webhook.cellId,
        });
        const data: CreatedWebhook = {
          webhook: webhookSummaryOf(result.webhook),
          path: webhookPath(token),
          signingKey: webhookSigningKey(keys, token),
        };
        return successResponse(c, data);
      }
      case 'id_taken':
        // A retry: the first request's token stays, but only its hash was kept.
        return errorResponse(c, 'CONFLICT', 'errors.webhook.shownOnce');
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.webhook.cellNotFound');
      case 'too_many':
        return errorResponse(c, 'CONFLICT', 'errors.webhook.tooMany');
    }
  });

  app.delete(`${cellPath}/:webhookId`, guards.requireRole(ADMIN_ROLES), managementEnabled, (c) =>
    runIdempotent(c, deps.idempotency, async () => {
      const cell = cellOf(c);
      const id = WebhookId.safeParse(c.req.param('webhookId'));
      if (cell === null || !id.success) return failure(c, 'VALIDATION', 'errors.validation');
      const actor = c.get('actor');
      const result = await store.revokeWebhookToken(actor, cell.workbookId, cell.cellId, id.data);
      switch (result.status) {
        case 'revoked': {
          await deps.securityLog.logSecurityEvent(actor, 'webhook.revoked', {
            id: id.data,
            cell: cell.cellId,
          });
          const data: RevokedWebhook = { id: id.data, revoked: true };
          return success(c, data);
        }
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.webhook.notFound');
      }
    }),
  );
};
