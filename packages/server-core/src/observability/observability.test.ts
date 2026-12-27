import { UserId, WorkspaceId, type ProxyErrorCode } from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../actor.js';
import type { Queryable } from '../db/database.js';
import type { Proxy, ProxyResult } from '../proxy/proxy.js';
import { createErrorTracker, logErrorSink, trackedErrorOf } from './error-tracker.js';
import { instrumentProxy, pingDatabase, proxyUpstreamOutcome } from './health.js';
import { METRICS, createMetrics, statusClassOf, upstreamErrorRate } from './metrics.js';

const actor: Actor = {
  userId: UserId.parse('user-under-test'),
  workspaceId: WorkspaceId.parse('workspace-under-test'),
  role: 'admin',
};

const capturedLog = () => {
  const lines: string[] = [];
  const logger = createLogger({
    name: 'test',
    destination: {
      write: (line) => {
        lines.push(line);
      },
    },
  });
  return { logger, lines };
};

describe('metrics', () => {
  it('counts, sets and renders in the Prometheus text format', () => {
    const metrics = createMetrics();
    metrics.increment(METRICS.responses, { status: '4xx' });
    metrics.increment(METRICS.responses, { status: '4xx' }, 2);
    metrics.set(METRICS.queueDepth, 7, { queue: 'run-cell', state: 'queued' });
    metrics.set(METRICS.queueDepth, 3, { queue: 'run-cell', state: 'queued' });
    expect(metrics.value(METRICS.responses, { status: '4xx' })).toBe(3);
    expect(metrics.value(METRICS.responses, { status: '5xx' })).toBe(0);
    const text = metrics.render();
    expect(text).toContain('# TYPE http_responses_total counter');
    expect(text).toContain('http_responses_total{status="4xx"} 3');
    expect(text).toContain('worker_queue_depth{queue="run-cell",state="queued"} 3');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('keeps one series per label set, whatever the label order', () => {
    const metrics = createMetrics();
    metrics.increment(METRICS.upstreamRequests, { upstream: 'ai', outcome: 'ok' });
    metrics.increment(METRICS.upstreamRequests, { outcome: 'ok', upstream: 'ai' });
    expect(metrics.value(METRICS.upstreamRequests, { upstream: 'ai', outcome: 'ok' })).toBe(2);
  });

  it('records histogram buckets cumulatively with sum and count', () => {
    const metrics = createMetrics();
    const labels = { method: 'GET', route: '/health', status: '2xx' };
    metrics.observe(METRICS.requestDuration, 3, labels);
    metrics.observe(METRICS.requestDuration, 40, labels);
    metrics.observe(METRICS.requestDuration, 60_000, labels);
    const text = metrics.render();
    expect(text).toContain(
      'http_request_duration_ms_bucket{method="GET",route="/health",status="2xx",le="5"} 1',
    );
    expect(text).toContain(
      'http_request_duration_ms_bucket{method="GET",route="/health",status="2xx",le="50"} 2',
    );
    expect(text).toContain(
      'http_request_duration_ms_bucket{method="GET",route="/health",status="2xx",le="+Inf"} 3',
    );
    expect(text).toContain(
      'http_request_duration_ms_sum{method="GET",route="/health",status="2xx"} 60043',
    );
    expect(text).toContain(
      'http_request_duration_ms_count{method="GET",route="/health",status="2xx"} 3',
    );
    const [series] =
      metrics.snapshot().find((m) => m.definition.name === METRICS.requestDuration.name)?.series ??
      [];
    expect(series?.value).toMatchObject({ count: 3, sum: 60_043 });
  });

  it('escapes label values', () => {
    const metrics = createMetrics();
    metrics.increment(METRICS.responses, { status: 'a"b\\c\nd' });
    expect(metrics.render()).toContain('http_responses_total{status="a\\"b\\\\c\\nd"} 1');
  });

  it('refuses unknown metrics, a wrong type and a counter going down', () => {
    const metrics = createMetrics([METRICS.responses]);
    expect(() => {
      metrics.increment(METRICS.jobFailures);
    }).toThrow(/unknown counter/);
    expect(() => {
      metrics.set(METRICS.responses, 1);
    }).toThrow(/unknown gauge/);
    expect(() => {
      metrics.increment(METRICS.responses, {}, -1);
    }).toThrow(RangeError);
  });

  it('gives status classes and the upstream error rate', () => {
    expect([200, 304, 404, 503].map(statusClassOf)).toEqual(['2xx', '3xx', '4xx', '5xx']);
    const metrics = createMetrics();
    expect(upstreamErrorRate(metrics, 'http')).toBe(0);
    metrics.increment(METRICS.upstreamRequests, { upstream: 'http', outcome: 'ok' }, 3);
    metrics.increment(METRICS.upstreamRequests, { upstream: 'http', outcome: 'error' });
    expect(upstreamErrorRate(metrics, 'http')).toBe(0.25);
  });
});

describe('error tracker', () => {
  it('scrubs personal data and secrets before any sink sees the error', () => {
    const seen: string[] = [];
    const tracker = createErrorTracker({
      sinks: [
        (error) => {
          seen.push(JSON.stringify(error));
        },
      ],
    });
    const error = new TypeError(
      'failed for jane@example.com from 203.0.113.9 with Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    );
    const tracked = tracker.capture(error, 'api', {
      requestId: 'req-1',
      method: 'GET',
      route: '/public/:token',
      extra: { email: 'jane@example.com', count: 2 },
    });
    expect(tracked.name).toBe('TypeError');
    expect(tracked.source).toBe('api');
    expect(tracked.context).toMatchObject({ requestId: 'req-1', route: '/public/:token' });
    const text = seen.join('\n');
    expect(text).not.toContain('jane@example.com');
    expect(text).not.toContain('203.0.113.9');
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('groups the same error by fingerprint and tells different ones apart', () => {
    const tracker = createErrorTracker({ sinks: [] });
    const a = tracker.capture(new Error('row 123456789 missing'), 'worker');
    const b = tracker.capture(new Error('row 987654321 missing'), 'worker');
    const c = tracker.capture(new Error('row 987654321 missing'), 'api');
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(c.fingerprint);
  });

  it('describes values that are not errors without their content', () => {
    const tracker = createErrorTracker({ sinks: [] });
    expect(tracker.capture({ password: 'x' }, 'api')).toMatchObject({
      name: 'NonError',
      message: 'object',
    });
    expect(tracker.capture('plain text', 'api').message).toBe('plain text');
  });

  it('cuts long messages and stacks and replaces odd names', () => {
    const tracked = trackedErrorOf(
      { name: 'not a name!', message: 'x'.repeat(5_000), stack: 'y'.repeat(20_000) },
      'web',
    );
    expect(tracked.name).toBe('Error');
    expect(tracked.message.length).toBeLessThanOrEqual(1_000);
    expect(tracked.stack?.length).toBeLessThanOrEqual(8_000);
  });

  it('survives a failing sink and counts every capture by source', () => {
    const metrics = createMetrics();
    const delivered: string[] = [];
    const tracker = createErrorTracker({
      metrics,
      sinks: [
        () => {
          throw new Error('sink down');
        },
        (error) => {
          delivered.push(error.message);
        },
      ],
    });
    tracker.captureReport({ name: 'Error', message: 'boom' }, 'web', { path: '/w/abc?x=1' });
    expect(delivered).toEqual(['boom']);
    expect(metrics.value(METRICS.errorsCaptured, { source: 'web' })).toBe(1);
  });

  it('logs one "error.captured" line without the query string of a page', () => {
    const { logger, lines } = capturedLog();
    const tracker = createErrorTracker({ sinks: [logErrorSink(logger)] });
    tracker.captureReport({ name: 'RangeError', message: 'bad', stack: 'at f' }, 'web', {
      path: '/view/abc?token=secret-value',
    });
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(line).toMatchObject({
      event: 'error.captured',
      source: 'web',
      errorName: 'RangeError',
      errorMessage: 'bad',
      errorStack: 'at f',
    });
    expect(lines[0]).not.toContain('secret-value');
  });
});

describe('database ping', () => {
  let clock = 0;
  const now = () => clock;
  const answering = (delay: number, fail = false): Queryable => ({
    query: () => {
      clock += delay;
      return fail ? Promise.reject(new Error('connection refused')) : Promise.resolve([{ ok: 1 }]);
    },
  });

  it('is ok when fast, degraded when slow and down when failing', async () => {
    clock = 0;
    expect(await pingDatabase(answering(5), { now })).toEqual({ status: 'ok', latencyMillis: 5 });
    expect(await pingDatabase(answering(1_500), { now })).toEqual({
      status: 'degraded',
      latencyMillis: 1_500,
    });
    expect(await pingDatabase(answering(1, true), { now })).toEqual({
      status: 'down',
      latencyMillis: 1,
    });
  });

  it('is down when the database does not answer in time', async () => {
    const hanging: Queryable = { query: () => new Promise(() => undefined) };
    expect(await pingDatabase(hanging, { now: Date.now, timeoutMillis: 10 })).toMatchObject({
      status: 'down',
    });
  });
});

describe('proxy upstream instrumentation', () => {
  const ok = (status: number, cached: 'miss' | 'hit' | 'stale' = 'miss'): ProxyResult => ({
    ok: true,
    status,
    contentType: 'json',
    body: '{}',
    cached,
  });
  const failed = (error: ProxyErrorCode): ProxyResult => ({ ok: false, error });

  it('counts calls that left the server and ignores refusals and fresh cache hits', () => {
    expect(proxyUpstreamOutcome(ok(200))).toBe('ok');
    expect(proxyUpstreamOutcome(ok(404))).toBe('ok');
    expect(proxyUpstreamOutcome(ok(502))).toBe('error');
    expect(proxyUpstreamOutcome(ok(200, 'hit'))).toBeNull();
    expect(proxyUpstreamOutcome(ok(200, 'stale'))).toBe('error');
    expect(proxyUpstreamOutcome(failed('TIMEOUT'))).toBe('error');
    expect(proxyUpstreamOutcome(failed('DNS_FAILED'))).toBe('error');
    expect(proxyUpstreamOutcome(failed('BLOCKED_ADDRESS'))).toBeNull();
    expect(proxyUpstreamOutcome(failed('RATE_LIMITED'))).toBeNull();
  });

  it('wraps a proxy and passes its results through unchanged', async () => {
    const metrics = createMetrics();
    const results = [ok(200), failed('CONNECT_TIMEOUT'), failed('INVALID_URL')];
    const fake: Pick<Proxy, 'get'> = { get: () => Promise.resolve(results.shift() ?? ok(200)) };
    const proxy = instrumentProxy(fake, metrics);
    const request = { url: 'https://api.example.com/x' };
    expect(await proxy.get(actor, request)).toEqual(ok(200));
    expect(await proxy.get(actor, request)).toEqual(failed('CONNECT_TIMEOUT'));
    expect(await proxy.get(actor, request)).toEqual(failed('INVALID_URL'));
    expect(metrics.value(METRICS.upstreamRequests, { upstream: 'http', outcome: 'ok' })).toBe(1);
    expect(metrics.value(METRICS.upstreamRequests, { upstream: 'http', outcome: 'error' })).toBe(1);
    expect(upstreamErrorRate(metrics, 'http')).toBe(0.5);
  });
});
