import {
  AbuseReportId,
  AbuseReportRequest,
  CreatePublicLinkRequest,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  PUBLIC_ROBOTS,
  PublicLinkId,
  PublicLinkToken,
  PublicView,
  WorkbookId,
  maxAbuseReportDetailsLength,
  newId,
  publicLinkExpiryProblem,
  publicViewLink,
  type AbuseReportReceipt,
  type CreatedPublicLink,
  type IdGenerator,
  type PublicLinkList,
  type PublicLinkStatus,
  type PublicLinkSummary,
  type RevokedPublicLink,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  type Actor,
  type PublicLinkInfo,
  type SecurityLogRepository,
} from '@livetables/server-core';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env.js';
import { hashAbuseReporter, randomToken, sha256Hex, type AuthKeys } from '../auth/crypto.js';
import type { Guards } from '../auth/guards.js';
import { limitBody } from '../middleware/body-limit.js';
import type { RateLimiter } from '../rate-limit/rate-limiter.js';
import { readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';
import { failure, runIdempotent, success, type IdempotencyStore } from '../workbooks/idempotent.js';
import type { ProductEvents } from '../observability/product-events.js';
import type { PublicLinkStore } from './store.js';
import { effectStylesOf, publicViewKey, publicViewOf, type PublicViewCache } from './view.js';

export interface PublicLinkRouteDeps {
  readonly store: PublicLinkStore;
  readonly keys: AuthKeys;
  readonly guards: Guards;
  /** Idempotency-Keys of DELETE (the workbook store keeps them). */
  readonly idempotency: IdempotencyStore;
  readonly securityLog: Pick<SecurityLogRepository, 'logSecurityEvent'>;
  /** PUBLIC_APP_URL: the origin of the links. */
  readonly appUrl: string;
  /** Requests per link (by its token's hash): publicViewRequestsPerMinutePerLink per minute. */
  readonly byLink: RateLimiter;
  /** Requests to public links per client IP: publicViewRequestsPerMinutePerIp per minute. */
  readonly byIp: RateLimiter;
  /** The client IP, as the server adapter or a trusted proxy reports it (never a header). */
  readonly clientIp: (c: Context<AppEnv>) => string | undefined;
  /** Computed views by workbook version (in memory, per API process). */
  readonly cache: PublicViewCache;
  /** IDs of abuse reports. */
  readonly generateId: IdGenerator;
  /** Clock, epoch milliseconds: expiry, Retry-After and the time of clock blocks. */
  readonly now: () => number;
  /** Product events: the workspace's first public link. */
  readonly events: ProductEvents;
}

const MS_PER_SECOND = 1000;
/** Unknown client IPs share one bucket, and count as one visitor for reports (fail closed). */
const UNKNOWN_IP = 'unknown';

/**
 * Largest report body: details of maxAbuseReportDetailsLength characters, each at most 6 bytes
 * once JSON-escaped (`\uXXXX`), plus room for the reason and the JSON around them.
 */
export const maxAbuseReportBodyBytes = maxAbuseReportDetailsLength * 6 + 1_024;

/** Whether a link works at `now`, ran out of time, or was disabled by abuse reports. */
export const publicLinkStatusOf = (info: PublicLinkInfo, now: number): PublicLinkStatus => {
  if (info.disabledAt !== null) return 'disabled';
  return info.expiresAt !== null && info.expiresAt.getTime() <= now ? 'expired' : 'active';
};

/** The metadata a response may carry: never the token or its hash. */
export const publicLinkSummaryOf = (info: PublicLinkInfo, now: number): PublicLinkSummary => ({
  id: info.id,
  workbookId: info.workbookId,
  tableId: info.tableId,
  createdAt: info.createdAt.toISOString(),
  expiresAt: info.expiresAt === null ? null : info.expiresAt.toISOString(),
  status: publicLinkStatusOf(info, now),
  reports: info.reports,
});

/**
 * The id of the link a create request makes: derived from the workspace, the user and the
 * Idempotency-Key, so a retried create finds the link it made instead of making a second one.
 */
export const publicLinkIdFor = (actor: Actor, key: IdempotencyKey): PublicLinkId =>
  PublicLinkId.parse(`pl_${sha256Hex(`${actor.workspaceId}\u0000${actor.userId}\u0000${key}`)}`);

/** What the database stores for a public link token: its SHA-256, 64 hex digits. */
export const hashPublicLinkToken = (token: string): string => sha256Hex(token);

/**
 * Public view links (P40).
 * - GET /public/:token: the link's view (values and styles only), no session. Revoked, expired
 *   and disabled links answer 404 like unknown ones.
 * - POST /public/:token/reports: a visitor reports the link (no session; Idempotency-Key
 *   required, not stored: one report per visitor and link). After abuseReportsToDisableLink
 *   visitors, the link is disabled.
 * Both: X-Robots-Tag noindex, no caching, at most publicViewRequestsPerMinutePerIp per client IP
 * and publicViewRequestsPerMinutePerLink per link (in memory, per API process).
 * - GET /workbooks/:id/public-links: the workbook's links that are not revoked (any role).
 * - POST /workbooks/:id/public-links: a new link (admins only, Idempotency-Key required). The
 *   answer is the only one that carries the link; a retry with the same key cannot show it again.
 * - DELETE /workbooks/:id/public-links/:linkId: revokes a link (admins only).
 * Creating and revoking go to security_log (a link disabled by reports too, by the database).
 */
export const registerPublicLinkRoutes = (app: Hono<AppEnv>, deps: PublicLinkRouteDeps) => {
  const { store, guards } = deps;

  /** Every public answer, errors included: no search engine listing, no caching. */
  const robots: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    await next();
    c.res.headers.set('X-Robots-Tag', PUBLIC_ROBOTS);
    c.res.headers.set('Cache-Control', 'no-store');
  });

  /** A token of the wrong shape is refused before any work (and costs the IP's budget only). */
  const tokenShape: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    if (!PublicLinkToken.safeParse(c.req.param('token')).success) {
      return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.notFound');
    }
    await next();
  });

  /** 429 with Retry-After when the IP or the link is over its budget. */
  const limited: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    const decisions = [
      await deps.byIp.consume(`public-ip:${deps.clientIp(c) ?? UNKNOWN_IP}`),
      await deps.byLink.consume(`public-link:${hashPublicLinkToken(c.req.param('token') ?? '')}`),
    ];
    const denied = decisions.find((decision) => !decision.allowed);
    if (denied !== undefined) {
      const retryAfter = Math.max(1, Math.ceil((denied.resetAtMs - deps.now()) / MS_PER_SECOND));
      c.header('Retry-After', String(retryAfter));
      return errorResponse(c, 'RATE_LIMITED', 'errors.rateLimited');
    }
    await next();
  });

  app.get('/public/:token', guards.allowAnonymous(), robots, tokenShape, limited, async (c) => {
    const tokenHash = hashPublicLinkToken(PublicLinkToken.parse(c.req.param('token')));
    const at = new Date(deps.now());
    const target = await store.findPublicLink(tokenHash, at);
    if (target === null) return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.notFound');
    const cached = deps.cache.get(publicViewKey(target));
    if (cached !== undefined) return successResponse(c, cached);

    const loaded = await store.loadPublicWorkbook(tokenHash, at);
    if (loaded === null) return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.notFound');
    const { workbook } = loaded.state;
    const built = publicViewOf(workbook, loaded.target.tableId, effectStylesOf(workbook, deps.now));
    if (built === null) return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.notFound');
    // The contract is strict: anything that is not a value, a style or the layout fails here.
    const view = PublicView.parse(built);
    deps.cache.set(publicViewKey(loaded.target), view);
    return successResponse(c, view);
  });

  app.post(
    '/public/:token/reports',
    guards.allowAnonymous(),
    robots,
    tokenShape,
    limited,
    limitBody(maxAbuseReportBodyBytes, 'errors.publicLink.reportInvalid'),
    async (c) => {
      if (!IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER)).success) {
        return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
      }
      const body = await readJsonBody(c, AbuseReportRequest);
      if (body === null) return errorResponse(c, 'VALIDATION', 'errors.publicLink.reportInvalid');
      const tokenHash = hashPublicLinkToken(PublicLinkToken.parse(c.req.param('token')));
      const at = new Date(deps.now());
      const target = await store.findPublicLink(tokenHash, at);
      if (target === null) return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.notFound');
      const result = await store.reportPublicLink(tokenHash, at, {
        id: newId(AbuseReportId, deps.generateId),
        reason: body.reason,
        details: body.details,
        reporterHash: hashAbuseReporter(deps.keys, deps.clientIp(c) ?? UNKNOWN_IP, target.linkId),
      });
      if (result.status === 'not_found') {
        return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.notFound');
      }
      const receipt: AbuseReportReceipt = { received: true };
      return successResponse(c, receipt);
    },
  );

  const linksPath = '/workbooks/:id/public-links';

  app.get(linksPath, guards.requireRole(ANY_ROLE), async (c) => {
    const workbookId = WorkbookId.safeParse(c.req.param('id'));
    if (!workbookId.success) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const now = deps.now();
    const links = await store.listPublicLinks(c.get('actor'), workbookId.data);
    const list: PublicLinkList = { links: links.map((info) => publicLinkSummaryOf(info, now)) };
    return successResponse(c, list);
  });

  app.post(linksPath, guards.requireRole(ADMIN_ROLES), async (c) => {
    const key = IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER));
    if (!key.success) return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    const workbookId = WorkbookId.safeParse(c.req.param('id'));
    if (!workbookId.success) return errorResponse(c, 'VALIDATION', 'errors.validation');
    const body = await readJsonBody(c, CreatePublicLinkRequest);
    if (body === null) return errorResponse(c, 'VALIDATION', 'errors.publicLink.invalid');
    const now = deps.now();
    if (body.expiresAt !== null) {
      const problem = publicLinkExpiryProblem(body.expiresAt, now);
      if (problem === 'past') {
        return errorResponse(c, 'VALIDATION', 'errors.publicLink.expiryPast');
      }
      if (problem === 'tooLate') {
        return errorResponse(c, 'VALIDATION', 'errors.publicLink.expiryTooLate');
      }
    }
    const actor = c.get('actor');
    const token = randomToken();
    const result = await store.createPublicLink(actor, {
      id: publicLinkIdFor(actor, key.data),
      workbookId: workbookId.data,
      tableId: body.tableId,
      expiresAt: body.expiresAt === null ? null : new Date(body.expiresAt),
      tokenHash: hashPublicLinkToken(token),
    });
    switch (result.status) {
      case 'created': {
        await deps.securityLog.logSecurityEvent(actor, 'public_link.created', {
          link: result.link.id,
          workbook: result.link.workbookId,
          table: result.link.tableId,
          expires: result.link.expiresAt === null ? null : result.link.expiresAt.toISOString(),
        });
        await deps.events.record(c, actor, ['first_public_link'], result.link.workbookId);
        const data: CreatedPublicLink = {
          link: publicLinkSummaryOf(result.link, now),
          url: publicViewLink(deps.appUrl, PublicLinkToken.parse(token)),
        };
        return successResponse(c, data);
      }
      case 'id_taken':
        // A retry: the first request's link stays, but only its hash was kept.
        return errorResponse(c, 'CONFLICT', 'errors.publicLink.shownOnce');
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.publicLink.targetNotFound');
      case 'too_many':
        return errorResponse(c, 'CONFLICT', 'errors.publicLink.tooMany');
    }
  });

  app.delete(`${linksPath}/:linkId`, guards.requireRole(ADMIN_ROLES), (c) =>
    runIdempotent(c, deps.idempotency, async () => {
      const workbookId = WorkbookId.safeParse(c.req.param('id'));
      const id = PublicLinkId.safeParse(c.req.param('linkId'));
      if (!workbookId.success || !id.success) {
        return failure(c, 'VALIDATION', 'errors.validation');
      }
      const actor = c.get('actor');
      const result = await store.revokePublicLink(actor, workbookId.data, id.data);
      switch (result.status) {
        case 'revoked': {
          await deps.securityLog.logSecurityEvent(actor, 'public_link.revoked', {
            link: id.data,
            workbook: workbookId.data,
          });
          const data: RevokedPublicLink = { id: id.data, revoked: true };
          return success(c, data);
        }
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.publicLink.notFound');
      }
    }),
  );
};
