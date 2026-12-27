// Test support only (excluded from the build): builds the API with in-memory sign-in, a fake
// identity provider, counter IDs, a settable clock and a logger that collects lines.
import { createLogger } from '@livetables/logger';
import { AI_TASK_CONFIG } from '../ai/config.js';
import { createAiGateway } from '../ai/gateway.js';
import { createApp, type AuthDeps } from '../app.js';
import { createOidcClient } from '../auth/oidc.js';
import { createInMemoryRateLimiter } from '../rate-limit/rate-limiter.js';
import {
  IDP_CLIENT_CREDENTIAL,
  IDP_CLIENT_ID,
  IDP_ISSUER,
  IDP_REDIRECT_URI,
  createFakeIdp,
} from './fake-idp.js';
import { createFakeAiProvider } from './fake-ai-provider.js';
import { createTestProxy } from './fake-proxy.js';
import { createMemoryAiStore } from './memory-ai-store.js';
import { createMemoryAuthStore } from './memory-auth-store.js';
import { createMemoryNotificationStore } from './memory-notification-store.js';
import { createMemoryPublicLinkStore } from './memory-public-link-store.js';
import { createMemorySecretStore } from './memory-secret-store.js';
import { createMemoryWebhookStore } from './memory-webhook-store.js';
import { createMemoryWorkbookStore } from './memory-workbook-store.js';
import { testObservability } from './test-observability.js';

export const APP_URL = 'https://app.example.com';
export const ALLOWED_ORIGIN = APP_URL;
export const OTHER_ALLOWED_ORIGIN = 'http://localhost:5173';
/** SESSION_SECRET of the test apps (48 characters, not a real secret). */
export const TEST_SESSION_KEY = 'k'.repeat(48);

export interface TestAuthOptions {
  /** Enables POST /auth/dev-login (NODE_ENV=development). Default true. */
  readonly devLogin?: boolean;
  /** Configures single sign-on with the fake provider. Default true. */
  readonly sso?: boolean;
}

/** Sign-in dependencies for tests, with handles to look inside. */
export const testAuth = ({ devLogin = true, sso = true }: TestAuthOptions = {}) => {
  const clock = { ms: Date.UTC(2026, 0, 1) };
  const memory = createMemoryAuthStore(() => clock.ms);
  const idp = createFakeIdp();
  const auth: AuthDeps = {
    store: memory.store,
    sessionSecret: TEST_SESSION_KEY,
    appUrl: APP_URL,
    oidc: sso
      ? createOidcClient(
          {
            issuer: IDP_ISSUER,
            clientId: IDP_CLIENT_ID,
            clientSecret: IDP_CLIENT_CREDENTIAL,
            redirectUri: IDP_REDIRECT_URI,
          },
          idp.fetch,
        )
      : null,
    devLogin,
    now: () => clock.ms,
  };
  return { auth, memory, idp, clock };
};

export interface TestAppOptions extends TestAuthOptions {
  readonly ipLimit?: number;
  readonly userLimit?: number;
  /** Receives every (redacted) log line the app writes. */
  readonly logLines?: string[];
  /** FEATURE_WEBHOOKS. Default true. */
  readonly webhooks?: boolean;
  /** Requests per webhook token per minute. Default 1000. */
  readonly webhookLimit?: number;
  /** Requests per public link per minute. Default 1000. */
  readonly publicLinkLimit?: number;
  /** Requests to public links per client IP per minute. Default 1000. */
  readonly publicIpLimit?: number;
  /** FEATURE_AI. Default true. */
  readonly ai?: boolean;
  /** AI_DAILY_TOKEN_CAP. Default 1000000. */
  readonly aiDailyTokenCap?: number;
  /** DEGRADATION_BANNER. Default none. */
  readonly degradationBanner?: string | null;
  /** METRICS_TOKEN. Default none. */
  readonly metricsToken?: string | null;
  /** Reports to POST /client-errors per client IP per minute. Default 1000. */
  readonly clientErrorLimit?: number;
}

/** The API with test dependencies; IP and user for rate limits come from test headers. */
export const testApp = ({
  ipLimit = 1000,
  userLimit = 1000,
  logLines = [],
  webhooks = true,
  webhookLimit = 1000,
  publicLinkLimit = 1000,
  publicIpLimit = 1000,
  ai = true,
  aiDailyTokenCap = 1_000_000,
  degradationBanner = null,
  metricsToken = null,
  clientErrorLimit = 1000,
  ...authOptions
}: TestAppOptions = {}) => {
  let n = 0;
  const now = () => 1_000_000;
  const limiter = (limit: number) =>
    createInMemoryRateLimiter({ limit, windowMs: 60_000, maxKeys: 100, now });
  const handles = testAuth(authOptions);
  const workbooks = createMemoryWorkbookStore(() => handles.clock.ms);
  const secrets = createMemorySecretStore(() => handles.clock.ms, handles.memory.store);
  const proxy = createTestProxy();
  const hooks = createMemoryWebhookStore(() => handles.clock.ms, workbooks.peek);
  const notifications = createMemoryNotificationStore(() => handles.clock.ms);
  const publicLinks = createMemoryPublicLinkStore(() => handles.clock.ms, workbooks.peek);
  const aiStore = createMemoryAiStore();
  const aiProvider = createFakeAiProvider();
  const logger = createLogger({
    name: 'api',
    destination: { write: (line: string) => logLines.push(line) },
  });
  const observability = testObservability({
    logger,
    now: () => handles.clock.ms,
    degradationBanner,
    metricsToken,
    clientErrorLimit,
  });
  const publicLimiter = (limit: number) =>
    createInMemoryRateLimiter({
      limit,
      windowMs: 60_000,
      maxKeys: 100,
      now: () => handles.clock.ms,
    });
  const app = createApp({
    allowedOrigins: [ALLOWED_ORIGIN, OTHER_ALLOWED_ORIGIN],
    generateId: () => `req${String((n += 1))}`,
    rateLimit: {
      byIp: limiter(ipLimit),
      byUser: limiter(userLimit),
      clientIp: (c) => c.req.header('x-test-client-ip'),
      userId: (c) => c.req.header('x-test-user'),
      now,
    },
    logger,
    auth: handles.auth,
    workbooks: { store: workbooks.store, now: () => handles.clock.ms },
    secrets: { store: secrets.store },
    proxy: { proxy: proxy.proxy },
    webhooks: {
      enabled: webhooks,
      store: hooks.store,
      limiter: createInMemoryRateLimiter({
        limit: webhookLimit,
        windowMs: 60_000,
        maxKeys: 100,
        now: () => handles.clock.ms,
      }),
    },
    notifications: { store: notifications.store },
    publicLinks: {
      store: publicLinks.store,
      byLink: publicLimiter(publicLinkLimit),
      byIp: publicLimiter(publicIpLimit),
    },
    ai: {
      gateway: ai
        ? createAiGateway({
            provider: aiProvider.provider,
            store: aiStore.store,
            dailyTokenCap: aiDailyTokenCap,
            tasks: AI_TASK_CONFIG,
            now: () => handles.clock.ms,
            logger,
          })
        : null,
      store: aiStore.store,
    },
    observability: observability.deps,
  });
  return {
    app,
    logLines,
    workbooks,
    secrets,
    hooks,
    notifications,
    publicLinks,
    aiStore,
    aiProvider,
    upstream: proxy.upstream,
    observability,
    ...handles,
  };
};

/** The value of the `__Host-<name>` cookie a response sets, if any. */
export const setCookieValue = (res: Response, name: string): string | undefined => {
  for (const header of res.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const [cookieName, value] = (pair ?? '').split('=');
    if (cookieName === `__Host-${name}`) return value;
  }
  return undefined;
};

/** The full Set-Cookie header for the `__Host-<name>` cookie, if any. */
export const setCookieHeader = (res: Response, name: string): string | undefined =>
  res.headers.getSetCookie().find((header) => header.startsWith(`__Host-${name}=`));
