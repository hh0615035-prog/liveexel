import { parseApiEnv } from '@livetables/contracts/server-env';
import { createLogger } from '@livetables/logger';
import type { Queryable } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { createInMemoryRateLimiter } from '../rate-limit/rate-limiter.js';
import { createMemoryProductEventStore } from '../testing/memory-product-event-store.js';
import { observabilityFromEnv } from './env.js';

const TOKEN = 'metrics-env-test-token-000000000000'; // secret-scan:allow test value, not a real token

const base = {
  PUBLIC_APP_URL: 'https://app.example.com',
  DATABASE_URL: 'postgres://livetables:local-only@localhost:5432/livetables',
  CORS_ALLOWED_ORIGINS: 'https://app.example.com',
  NODE_ENV: 'development',
  SESSION_SECRET: 's'.repeat(40),
  /** A well-formed vault key (43 base64 characters), not a real key. */
  SECRET_KEY_V1: 'k'.repeat(43),
};

const runtime = (lines: string[] = [], db: Queryable = { query: () => Promise.resolve([]) }) => ({
  db,
  productEvents: createMemoryProductEventStore().store,
  logger: createLogger({ name: 'api', destination: { write: (line: string) => lines.push(line) } }),
  clientErrorLimiter: createInMemoryRateLimiter({
    limit: 1,
    windowMs: 60_000,
    maxKeys: 10,
    now: () => 0,
  }),
  now: () => 5_000,
  clock: () => 0,
});

describe('observabilityFromEnv', () => {
  it('has no banner and no metrics token unless the environment sets them', () => {
    const deps = observabilityFromEnv(parseApiEnv(base), runtime());
    expect(deps.degradationBanner).toBeNull();
    expect(deps.metricsToken).toBeNull();
    expect(deps.startedAt).toBe(5_000);
  });

  it('takes the banner and the metrics token from the environment', () => {
    const deps = observabilityFromEnv(
      parseApiEnv({ ...base, DEGRADATION_BANNER: '  Saving is slow.  ', METRICS_TOKEN: TOKEN }),
      runtime(),
    );
    expect(deps.degradationBanner).toBe('Saving is slow.');
    expect(deps.metricsToken).toBe(TOKEN);
  });

  it('checks the database and tracks errors to the log, counting them', async () => {
    const lines: string[] = [];
    const failing: Queryable = { query: () => Promise.reject(new Error('refused')) };
    const deps = observabilityFromEnv(parseApiEnv(base), runtime(lines, failing));
    expect(await deps.checkDatabase()).toMatchObject({ status: 'down' });
    deps.errors.capture(new Error('mail to jane@example.com failed'), 'api');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('error.captured');
    expect(lines[0]).not.toContain('jane@example.com');
    expect(deps.metrics.render()).toContain('errors_captured_total{source="api"} 1');
  });
});
