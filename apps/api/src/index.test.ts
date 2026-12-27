import { createLogger } from '@livetables/logger';
import { describe, expect, it } from 'vitest';
import { createApp, createInMemoryRateLimiter } from './index.js';
import { createMemoryAiStore } from './testing/memory-ai-store.js';
import { createMemoryNotificationStore } from './testing/memory-notification-store.js';
import { createMemoryPublicLinkStore } from './testing/memory-public-link-store.js';
import { createMemorySecretStore } from './testing/memory-secret-store.js';
import { createMemoryWebhookStore } from './testing/memory-webhook-store.js';
import { createMemoryWorkbookStore } from './testing/memory-workbook-store.js';
import { createTestProxy } from './testing/fake-proxy.js';
import { testAuth } from './testing/test-app.js';
import { testObservability } from './testing/test-observability.js';

const now = () => 0;
const limiter = () => createInMemoryRateLimiter({ limit: 10, windowMs: 1000, maxKeys: 10, now });

const { auth } = testAuth();
const app = createApp({
  allowedOrigins: ['https://app.example.com'],
  generateId: () => 'req1',
  rateLimit: {
    byIp: limiter(),
    byUser: limiter(),
    clientIp: () => '127.0.0.1',
    userId: () => undefined,
    now,
  },
  logger: createLogger({ name: 'api', level: 'silent' }),
  auth,
  workbooks: { store: createMemoryWorkbookStore(now).store, now },
  secrets: { store: createMemorySecretStore(now, auth.store).store },
  proxy: { proxy: createTestProxy().proxy },
  webhooks: {
    enabled: false,
    store: createMemoryWebhookStore(now, () => undefined).store,
    limiter: limiter(),
  },
  notifications: { store: createMemoryNotificationStore(now).store },
  publicLinks: {
    store: createMemoryPublicLinkStore(now, () => undefined).store,
    byLink: limiter(),
    byIp: limiter(),
  },
  ai: { gateway: null, store: createMemoryAiStore().store },
  observability: testObservability({ logger: createLogger({ name: 'api', level: 'silent' }) }).deps,
});

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: 'ok',
      checks: { database: { status: 'ok', latencyMillis: 2 } },
      uptimeSeconds: 0,
      features: { ai: false, webhooks: false, metrics: false },
      degradationBanner: false,
    });
  });
});
