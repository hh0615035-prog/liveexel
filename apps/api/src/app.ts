import {
  makeError,
  maxCachedPublicViews,
  minSessionSecretLength,
  type HealthCheck,
  type IdGenerator,
} from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import { instrumentProxy, type ErrorTracker, type Metrics } from '@livetables/server-core';
import { Hono } from 'hono';
import type { AiGateway } from './ai/gateway.js';
import { registerAiRoutes } from './ai/routes.js';
import type { AiStore } from './ai/store.js';
import type { AppEnv } from './app-env.js';
import { deriveAuthKeys } from './auth/crypto.js';
import { assertEveryRouteGuarded, createGuards, csrfProtection } from './auth/guards.js';
import type { OidcClient } from './auth/oidc.js';
import { registerAuthRoutes } from './auth/routes.js';
import type { AuthStore } from './auth/store.js';
import { registerInvitationRoutes } from './invitations/routes.js';
import { registerMemberRoutes } from './members/routes.js';
import { registerNotificationRoutes } from './notifications/routes.js';
import type { NotificationStore } from './notifications/store.js';
import { registerProxyRoutes, type ProxyRouteDeps } from './proxy/routes.js';
import { registerPublicLinkRoutes } from './public-links/routes.js';
import type { PublicLinkStore } from './public-links/store.js';
import { createPublicViewCache } from './public-links/view.js';
import { cors } from './middleware/cors.js';
import { requestMetrics, routePatternOf } from './middleware/metrics.js';
import { createProductEvents, type ProductEventStore } from './observability/product-events.js';
import { registerObservabilityRoutes } from './observability/routes.js';
import { instrumentAiGateway } from './observability/upstream.js';
import { rateLimit, type RateLimitOptions } from './middleware/rate-limit.js';
import { requestId } from './middleware/request-id.js';
import { securityHeaders } from './middleware/security-headers.js';
import type { RateLimiter } from './rate-limit/rate-limiter.js';
import { registerSecretRoutes } from './secrets/routes.js';
import type { SecretStore } from './secrets/store.js';
import { registerHistoryRoutes } from './workbooks/history-routes.js';
import { registerDraftReviewRoutes } from './workbooks/review-routes.js';
import { registerWorkbookRoutes } from './workbooks/routes.js';
import type { WorkbookStore } from './workbooks/store.js';
import { registerWebhookRoutes } from './webhooks/routes.js';
import type { WebhookStore } from './webhooks/store.js';

export interface AuthDeps {
  /** Sessions, users, members, invitations and the security log (Postgres in production). */
  readonly store: AuthStore;
  /** SESSION_SECRET (at least minSessionSecretLength characters). */
  readonly sessionSecret: string;
  /** PUBLIC_APP_URL: where single sign-on returns the browser. */
  readonly appUrl: string;
  /** Single sign-on; null only in development without OIDC variables. */
  readonly oidc: OidcClient | null;
  /** Enables POST /auth/dev-login. True only when NODE_ENV=development. */
  readonly devLogin: boolean;
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
}

export interface WorkbookDeps {
  /** Workbooks and Idempotency-Keys (Postgres in production). */
  readonly store: WorkbookStore;
  /** Clock, epoch milliseconds: clock blocks and the run time budget of recomputes. */
  readonly now: () => number;
}

export interface SecretDeps {
  /**
   * The secrets vault (Postgres in production): encrypts values and lists metadata, and checks
   * the secretRefs of workbook saves. It cannot decrypt.
   */
  readonly store: SecretStore;
}

export interface ProxyDeps {
  /**
   * The outbound proxy of server-core (createPostgresProxy in production): SSRF checks, the
   * secret injected into the request on the server, rate limits, request_log.
   */
  readonly proxy: ProxyRouteDeps['proxy'];
}

export interface WebhookDeps {
  /** FEATURE_WEBHOOKS: when false, every webhook route answers 404. */
  readonly enabled: boolean;
  /** Webhook tokens and deliveries (Postgres in production); only token hashes reach it. */
  readonly store: WebhookStore;
  /** Requests to /hooks/<token> per token: webhookRequestsPerMinute per minute. */
  readonly limiter: RateLimiter;
}

export interface NotificationDeps {
  /**
   * The member's notifications and email settings, and one-click unsubscribe (Postgres in
   * production). The worker creates notifications and sends emails; the API never does.
   */
  readonly store: NotificationStore;
}

export interface PublicLinkDeps {
  /** Public links, their views and abuse reports (Postgres in production); only token hashes. */
  readonly store: PublicLinkStore;
  /** Requests to one public link: publicViewRequestsPerMinutePerLink per minute. */
  readonly byLink: RateLimiter;
  /** Requests to public links per client IP: publicViewRequestsPerMinutePerIp per minute. */
  readonly byIp: RateLimiter;
}

export interface AiDeps {
  /**
   * The AI gateway (aiGatewayFromEnv): the provider, the task models and the daily token cap.
   * Null while FEATURE_AI is off: every AI route then answers 404.
   */
  readonly gateway: AiGateway | null;
  /** AI settings and token usage (Postgres in production). */
  readonly store: AiStore;
}

export interface ObservabilityDeps {
  /**
   * Request latency, 4xx and 5xx counts and the upstream error rate (in memory, per API process),
   * served by GET /metrics.
   */
  readonly metrics: Metrics;
  /** Error tracking: unhandled errors and the web app's reports, scrubbed of personal data. */
  readonly errors: ErrorTracker;
  /** Product events (Postgres in production). */
  readonly productEvents: ProductEventStore;
  /** The database check of GET /health (server-core's pingDatabase in production). */
  readonly checkDatabase: () => Promise<HealthCheck>;
  /** DEGRADATION_BANNER: the text GET /status serves to the web app; null when not set. */
  readonly degradationBanner: string | null;
  /** METRICS_TOKEN: the Bearer token GET /metrics requires; null: GET /metrics answers 404. */
  readonly metricsToken: string | null;
  /** Reports to POST /client-errors per client IP: clientErrorReportsPerMinutePerIp per minute. */
  readonly clientErrorLimiter: RateLimiter;
  /** When the API process started, epoch milliseconds (the uptime of GET /health). */
  readonly startedAt: number;
  /** Milliseconds for request latency (performance.now in production). */
  readonly clock: () => number;
}

export interface AppDeps {
  /** CORS allowlist (CORS_ALLOWED_ORIGINS). */
  readonly allowedOrigins: readonly string[];
  /**
   * Source of request IDs, new workspace and workbook IDs, and server operation IDs
   * (crypto.randomUUID in production).
   */
  readonly generateId: IdGenerator;
  readonly rateLimit: RateLimitOptions;
  /** Redacting logger from @livetables/logger; unhandled errors are logged here. */
  readonly logger: Logger;
  readonly auth: AuthDeps;
  readonly workbooks: WorkbookDeps;
  readonly secrets: SecretDeps;
  readonly proxy: ProxyDeps;
  readonly webhooks: WebhookDeps;
  readonly notifications: NotificationDeps;
  readonly publicLinks: PublicLinkDeps;
  readonly ai: AiDeps;
  readonly observability: ObservabilityDeps;
}

/**
 * Builds the API. Middleware order matters: the request ID comes first so every response and
 * error carries it; security headers wrap everything, errors included; CORS rejects foreign
 * origins before any work; rate limiting runs before routes; CSRF protection refuses forged
 * state-changing requests before any handler (`POST /hooks/<token>` and
 * `POST /email/unsubscribe/<token>` are the exemptions: they are authenticated by their tokens,
 * never by cookies). Request metrics wrap everything after the request ID, refusals included.
 * Every route starts with an access guard
 * (`requireRole` or `allowAnonymous`); building the app fails if one does not.
 */
export const createApp = (deps: AppDeps) => {
  if (deps.auth.sessionSecret.length < minSessionSecretLength) {
    throw new RangeError('SESSION_SECRET is too short');
  }
  const keys = deriveAuthKeys(deps.auth.sessionSecret);
  const guards = createGuards({ store: deps.auth.store, keys });
  const app = new Hono<AppEnv>();
  const { observability } = deps;
  const events = createProductEvents(observability.productEvents, observability.errors);
  const proxy = instrumentProxy(deps.proxy.proxy, observability.metrics);
  const gateway =
    deps.ai.gateway === null ? null : instrumentAiGateway(deps.ai.gateway, observability.metrics);

  app.use(requestId(deps.generateId));
  app.use(requestMetrics(observability.metrics, observability.clock));
  app.use(securityHeaders());
  app.use(cors(deps.allowedOrigins));
  app.use(rateLimit(deps.rateLimit));
  app.use(csrfProtection(keys));

  registerObservabilityRoutes(app, {
    guards,
    metrics: observability.metrics,
    errors: observability.errors,
    checkDatabase: observability.checkDatabase,
    degradationBanner: observability.degradationBanner,
    metricsToken: observability.metricsToken,
    clientErrorLimiter: observability.clientErrorLimiter,
    clientIp: deps.rateLimit.clientIp,
    features: { ai: deps.ai.gateway !== null, webhooks: deps.webhooks.enabled },
    startedAt: observability.startedAt,
    now: deps.workbooks.now,
  });
  registerAuthRoutes(app, {
    ...deps.auth,
    keys,
    guards,
    generateId: deps.generateId,
    logger: deps.logger,
    events,
  });
  registerMemberRoutes(app, { store: deps.auth.store, guards });
  registerInvitationRoutes(app, {
    store: deps.auth.store,
    keys,
    guards,
    idempotency: deps.workbooks.store,
    generateId: deps.generateId,
  });
  const workbookRouteDeps = {
    store: deps.workbooks.store,
    guards,
    now: deps.workbooks.now,
    generateId: deps.generateId,
    secrets: deps.secrets.store,
    events,
  };
  registerWorkbookRoutes(app, workbookRouteDeps);
  registerDraftReviewRoutes(app, workbookRouteDeps);
  registerHistoryRoutes(app, workbookRouteDeps);
  registerSecretRoutes(app, {
    store: deps.secrets.store,
    guards,
    idempotency: deps.workbooks.store,
  });
  registerProxyRoutes(app, { proxy, guards });
  registerNotificationRoutes(app, { store: deps.notifications.store, guards });
  registerWebhookRoutes(app, {
    ...deps.webhooks,
    keys,
    guards,
    idempotency: deps.workbooks.store,
    securityLog: deps.auth.store,
    now: deps.workbooks.now,
  });
  registerPublicLinkRoutes(app, {
    ...deps.publicLinks,
    keys,
    guards,
    idempotency: deps.workbooks.store,
    securityLog: deps.auth.store,
    appUrl: deps.auth.appUrl,
    clientIp: deps.rateLimit.clientIp,
    cache: createPublicViewCache(maxCachedPublicViews),
    generateId: deps.generateId,
    now: deps.workbooks.now,
    events,
  });

  registerAiRoutes(app, {
    ...deps.ai,
    gateway,
    workbooks: deps.workbooks.store,
    guards,
    idempotency: deps.workbooks.store,
    securityLog: deps.auth.store,
    now: deps.workbooks.now,
  });

  app.notFound((c) =>
    c.json(
      makeError({ code: 'NOT_FOUND', message: 'errors.notFound', requestId: c.get('requestId') }),
      404,
    ),
  );
  app.onError((error, c) => {
    const requestId = c.get('requestId');
    // The client only gets the generic envelope; details go to error tracking (scrubbed of
    // personal data, then the redacted log), keyed by the request ID the client sees. The route
    // is its pattern: raw paths may carry IDs and tokens.
    observability.errors.capture(error, 'api', {
      requestId,
      method: c.req.method,
      route: routePatternOf(c),
    });
    return c.json(makeError({ code: 'INTERNAL', message: 'errors.internal', requestId }), 500);
  });

  assertEveryRouteGuarded(app);
  return app;
};
