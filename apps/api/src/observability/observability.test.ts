import {
  CELL_SCHEMA_VERSION,
  Cell,
  ClientErrorReceipt,
  CreatedWorkbook,
  HealthReport,
  RequestId,
  ServiceStatus,
  UserId,
  WorkspaceId,
  successEnvelope,
  type Workbook,
  type WorkbookId,
} from '@livetables/contracts';
import { SEED_WORKBOOK, createMetrics, METRICS, type Actor } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import type { AiGateway } from '../ai/gateway.js';
import { devUserId } from '../auth/identity.js';
import { ANONYMOUS_CSRF, devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { testApp, type TestAppOptions } from '../testing/test-app.js';
import { createdWorkbookEvents, isLiveCell, savedBatchEvents } from './product-events.js';
import { healthStatusOf } from './routes.js';
import { instrumentAiGateway } from './upstream.js';

const Created = successEnvelope(CreatedWorkbook);
const Status = successEnvelope(ServiceStatus);
const Receipt = successEnvelope(ClientErrorReceipt);
const METRICS_KEY = 'm'.repeat(40);

/** Alice (admin) with Mia (member) in her workspace. */
const team = async (options: TestAppOptions = {}) => {
  const ctx = testApp(options);
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  ctx.memory.addMember(alice.info.workspace.id, devUserId('mia@example.com'), 'member');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  return { ...ctx, alice, mia };
};

type Team = Awaited<ReturnType<typeof team>>;

const eventsOf = (ctx: Team) => ctx.observability.productEvents.events.map((e) => e.event);

/** The seed workbook without any schema. */
const plainWorkbook = (): Workbook => ({
  ...SEED_WORKBOOK,
  tables: SEED_WORKBOOK.tables.map((table) => ({
    ...table,
    cells: table.cells.map((cell) => {
      const copy = { ...cell };
      delete copy.schema;
      return copy;
    }),
  })),
});

const createWorkbook = async (ctx: Team, workbook: unknown, key: string): Promise<WorkbookId> => {
  const res = await ctx.alice.request('/workbooks', jsonMutation('POST', workbook, key));
  expect(res.status).toBe(200);
  return Created.parse(await res.json()).data.id;
};

const QUANTITY_CELL = {
  tableId: 'order',
  cellId: 'order-quantity-1',
  rowId: 'order-r1',
  columnId: 'order-quantity',
};

const fetchSchema = {
  schemaVersion: CELL_SCHEMA_VERSION,
  nodes: [
    {
      id: 'fetch',
      kind: 'httpGet',
      kindVersion: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'any' }],
      config: { urlTemplate: 'https://api.example.com/rate', cacheTtlSeconds: 60 },
    },
  ],
  edges: [],
};

const constantSchema = {
  schemaVersion: CELL_SCHEMA_VERSION,
  nodes: [
    {
      id: 'two',
      kind: 'constant',
      kindVersion: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'number' }],
      config: { value: { type: 'number', value: '2' } },
    },
  ],
  edges: [],
};

const setSchema = (schema: unknown, baseRevision: number, from: unknown = null) => ({
  baseRevision,
  operations: [
    {
      id: `op-${String(baseRevision)}`,
      at: '2026-01-01T00:00:00Z',
      kind: 'setCellSchema',
      cell: QUANTITY_CELL,
      presence: 'existing',
      from,
      to: schema,
    },
  ],
});

const report = (overrides: Record<string, unknown> = {}) => ({
  kind: 'error',
  name: 'TypeError',
  message: 'x is undefined',
  stack: 'TypeError: x is undefined\n    at render (app.js:1:2)',
  path: '/workbooks/wb_1',
  occurredAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const sendReport = (ctx: { app: Team['app'] }, body: unknown, headers = {}) =>
  ctx.app.request('/client-errors', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'client-error-0000000001',
      'X-CSRF-Token': ANONYMOUS_CSRF,
      ...headers,
    },
    body: JSON.stringify(body),
  });

describe('GET /health', () => {
  it('reports the database, uptime and features without personal data', async () => {
    const ctx = testApp({ metricsToken: METRICS_KEY });
    ctx.clock.ms += 90_500;
    const res = await ctx.app.request('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(HealthReport.parse(await res.json())).toEqual({
      status: 'ok',
      checks: { database: { status: 'ok', latencyMillis: 2 } },
      uptimeSeconds: 90,
      features: { ai: true, webhooks: true, metrics: true },
      degradationBanner: false,
    });
  });

  it('is degraded with a slow database or a banner, and 503 when the database is down', async () => {
    const ctx = testApp();
    ctx.observability.database.check = { status: 'degraded', latencyMillis: 1500 };
    expect(await (await ctx.app.request('/health')).json()).toMatchObject({ status: 'degraded' });
    ctx.observability.database.check = 'throw';
    const down = await ctx.app.request('/health');
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({
      status: 'down',
      checks: { database: { status: 'down' } },
    });

    const bannered = testApp({ degradationBanner: 'Slow saves' });
    expect(await (await bannered.app.request('/health')).json()).toMatchObject({
      status: 'degraded',
      degradationBanner: true,
    });
  });

  it('combines the checks', () => {
    const ok = { status: 'ok' as const, latencyMillis: 1 };
    expect(healthStatusOf(ok, false)).toBe('ok');
    expect(healthStatusOf(ok, true)).toBe('degraded');
    expect(healthStatusOf({ ...ok, status: 'down' }, true)).toBe('down');
  });
});

describe('GET /status', () => {
  it('serves the degradation banner without a session, and null when none is set', async () => {
    const quiet = await testApp().app.request('/status');
    expect(quiet.status).toBe(200);
    expect(Status.parse(await quiet.json()).data).toEqual({ banner: null });

    const res = await testApp({ degradationBanner: 'Saving is slow right now.' }).app.request(
      '/status',
    );
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(Status.parse(await res.json()).data).toEqual({ banner: 'Saving is slow right now.' });
  });
});

describe('GET /metrics', () => {
  it('answers 404 while no metrics token is set', async () => {
    const res = await testApp().app.request('/metrics', {
      headers: { Authorization: `Bearer ${METRICS_KEY}` },
    });
    expect(res.status).toBe(404);
  });

  it('requires the metrics token as a Bearer token', async () => {
    const { app } = testApp({ metricsToken: METRICS_KEY });
    for (const headers of [
      {},
      { Authorization: `Bearer ${'x'.repeat(40)}` },
      { Authorization: METRICS_KEY },
      { Authorization: `Bearer ${METRICS_KEY}x` },
    ]) {
      const res = await app.request('/metrics', { headers });
      expect(res.status).toBe(401);
      expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
      expect((await errorOf(res)).code).toBe('UNAUTHENTICATED');
    }
  });

  it('serves latency by route pattern and 4xx and 5xx counts in the Prometheus format', async () => {
    const plain = testApp({ metricsToken: METRICS_KEY });
    // Added before the first request (routes are fixed from then on), like the unguarded test
    // route of security.test.ts.
    plain.app.get('/boom', () => {
      throw new Error('boom');
    });
    const alice = await devSignIn(plain.app, 'alice@example.com', 'Alice');
    const ctx = { ...plain, alice, mia: alice };
    ctx.observability.latency.ms = 30;
    const id = await createWorkbook(ctx, SEED_WORKBOOK, 'create-key-0000000001');
    expect((await ctx.alice.request(`/workbooks/${id}`)).status).toBe(200);
    expect((await ctx.alice.request('/workbooks/not-there')).status).toBe(404);
    expect((await ctx.app.request('/no-such-route')).status).toBe(404);
    expect((await ctx.app.request('/boom')).status).toBe(500);

    const res = await ctx.app.request('/metrics', {
      headers: { Authorization: `Bearer ${METRICS_KEY}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/plain; version=0.0.4; charset=utf-8');
    const text = await res.text();
    expect(text).toMatch(/^http_responses_total\{status="4xx"\} [1-9]/m);
    expect(text).toContain('http_responses_total{status="5xx"} 1');
    expect(text).toContain(
      'http_request_duration_ms_bucket{method="GET",route="/workbooks/:id",status="2xx",le="50"} 1',
    );
    expect(text).toContain('route="unmatched",status="4xx"');
    // Raw paths never become labels: no IDs, no tokens.
    expect(text).not.toContain(id);
    expect(text).not.toContain('not-there');
    expect(text).toContain('errors_captured_total{source="api"} 1');
  });

  it('counts upstream calls of the proxy and the AI provider by outcome', async () => {
    const ctx = await team({ metricsToken: METRICS_KEY });
    const test = (url: string, key: string) =>
      ctx.alice.request('/proxy/test', jsonMutation('POST', { url }, key));
    expect((await test('https://api.example.com/v1/ok', 'proxy-key-0000000001')).status).toBe(200);
    ctx.upstream.respond = () => {
      throw new Error('connection reset');
    };
    await test('https://api.example.com/v1/down', 'proxy-key-0000000002');
    // Refused by the proxy before any call: not an upstream request.
    await test('https://user:pw@api.example.com/v1', 'proxy-key-0000000003');

    const id = await createWorkbook(ctx, SEED_WORKBOOK, 'create-key-0000000001');
    ctx.aiProvider.answerNext({
      status: 'failed',
      reason: 'network',
      usage: { input: 0, output: 0 },
    });
    await ctx.alice.request(
      `/workbooks/${id}/ai/explain`,
      jsonMutation('POST', { question: 'What is this?' }, 'explain-key-0000001'),
    );

    const { metrics } = ctx.observability;
    const count = (upstream: string, outcome: string) =>
      metrics.value(METRICS.upstreamRequests, { upstream, outcome });
    expect(count('http', 'ok')).toBe(1);
    expect(count('http', 'error')).toBe(1);
    expect(count('ai', 'error')).toBe(1);
    expect(count('ai', 'ok')).toBe(0);
  });
});

describe('POST /client-errors', () => {
  it('logs one scrubbed report of the web app and answers with a receipt', async () => {
    const logLines: string[] = [];
    const ctx = testApp({ logLines });
    const res = await sendReport(
      ctx,
      report({
        message: 'failed for jane@example.com at 198.51.100.7',
        stack: 'Error: Bearer abcdefghijklmnopqrstuvwxyz0123456789\n    at x',
      }),
    );
    expect(res.status).toBe(200);
    expect(Receipt.parse(await res.json()).data).toEqual({ received: true });
    expect(logLines).toHaveLength(1);
    const line = JSON.parse(logLines[0] ?? '{}') as Record<string, unknown>;
    expect(line).toMatchObject({
      event: 'error.captured',
      source: 'web',
      errorName: 'TypeError',
      path: '/workbooks/wb_1',
      requestId: 'req1',
    });
    for (const leaked of ['jane@example.com', '198.51.100.7', 'abcdefghijklmnopqrstuvwxyz']) {
      expect(logLines[0]).not.toContain(leaked);
    }
    expect(ctx.observability.metrics.value(METRICS.errorsCaptured, { source: 'web' })).toBe(1);
  });

  it('refuses a report without an Idempotency-Key, a CSRF header or a valid body', async () => {
    const logLines: string[] = [];
    const ctx = testApp({ logLines });
    const noKey = await sendReport(ctx, report(), { 'Idempotency-Key': '' });
    expect(noKey.status).toBe(400);
    expect((await errorOf(noKey)).message).toBe('errors.idempotencyKey.required');
    const noCsrf = await sendReport(ctx, report(), { 'X-CSRF-Token': '' });
    expect(noCsrf.status).toBe(403);
    for (const body of [
      report({ path: '/view/abc?token=secret' }),
      report({ name: 'not a name' }),
      report({ kind: 'other' }),
      report({ extra: 'field' }),
      'not json',
    ]) {
      const res = await sendReport(ctx, body);
      expect(res.status).toBe(400);
    }
    const tooBig = await sendReport(ctx, report({ message: 'x'.repeat(20_000) }));
    expect([400, 413]).toContain(tooBig.status);
    expect(logLines).toEqual([]);
  });

  it('limits reports per client IP', async () => {
    const ctx = testApp({ clientErrorLimit: 2 });
    const from = (ip: string) => sendReport(ctx, report(), { 'x-test-client-ip': ip });
    expect((await from('203.0.113.1')).status).toBe(200);
    expect((await from('203.0.113.1')).status).toBe(200);
    const limited = await from('203.0.113.1');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await from('203.0.113.2')).status).toBe(200);
  });
});

describe('product events', () => {
  it('records signup on the first sign-in only', async () => {
    const ctx = testApp();
    await devSignIn(ctx.app, 'ada@example.com');
    await devSignIn(ctx.app, 'ada@example.com');
    expect(ctx.observability.productEvents.events).toEqual([
      expect.objectContaining({ event: 'signup', userId: devUserId('ada@example.com') }),
    ]);
  });

  it('records workbook_created every time, and the first schema once per workspace', async () => {
    const ctx = await team();
    ctx.observability.productEvents.events.length = 0;
    const first = await createWorkbook(ctx, SEED_WORKBOOK, 'create-key-0000000001');
    await createWorkbook(ctx, SEED_WORKBOOK, 'create-key-0000000002');
    expect(eventsOf(ctx)).toEqual(['workbook_created', 'first_schema_saved', 'workbook_created']);
    expect(ctx.observability.productEvents.events[0]).toMatchObject({
      workspaceId: ctx.alice.info.workspace.id,
      userId: ctx.alice.info.user.id,
      workbookId: first,
    });
  });

  it('does not record again when a request is replayed, nor when it fails', async () => {
    const ctx = await team();
    ctx.observability.productEvents.events.length = 0;
    await createWorkbook(ctx, plainWorkbook(), 'create-key-0000000001');
    await createWorkbook(ctx, plainWorkbook(), 'create-key-0000000001');
    expect(eventsOf(ctx)).toEqual(['workbook_created']);
    const invalid = await ctx.alice.request(
      '/workbooks',
      jsonMutation('POST', { name: '' }, 'create-key-0000000002'),
    );
    expect(invalid.status).toBe(400);
    const viewerless = await ctx.mia.request(
      '/workbooks',
      jsonMutation('POST', plainWorkbook(), 'create-key-0000000003'),
    );
    expect(viewerless.status).toBe(403);
    expect(eventsOf(ctx)).toEqual(['workbook_created']);
  });

  it('records the first schema of an admin save, then the first live cell', async () => {
    const ctx = await team();
    const id = await createWorkbook(ctx, plainWorkbook(), 'create-key-0000000001');
    ctx.observability.productEvents.events.length = 0;
    const save = (body: unknown, key: string) =>
      ctx.alice.request(`/workbooks/${id}/operations`, jsonMutation('POST', body, key));
    expect((await save(setSchema(constantSchema, 0), 'ops-key-0000000001')).status).toBe(200);
    expect(eventsOf(ctx)).toEqual(['first_schema_saved']);
    expect(
      (await save(setSchema(fetchSchema, 1, constantSchema), 'ops-key-0000000002')).status,
    ).toBe(200);
    expect(eventsOf(ctx)).toEqual(['first_schema_saved', 'first_live_cell']);
  });

  it('counts a member draft schema as saved, but not as a live cell', async () => {
    const ctx = await team();
    const id = await createWorkbook(ctx, plainWorkbook(), 'create-key-0000000001');
    ctx.observability.productEvents.events.length = 0;
    const res = await ctx.mia.request(
      `/workbooks/${id}/operations`,
      jsonMutation('POST', setSchema(fetchSchema, 0), 'ops-key-0000000001'),
    );
    expect(res.status).toBe(200);
    expect(ctx.observability.productEvents.events).toEqual([
      expect.objectContaining({ event: 'first_schema_saved', userId: ctx.mia.info.user.id }),
    ]);
  });

  it('records the first public link once', async () => {
    const ctx = await team();
    const id = await createWorkbook(ctx, plainWorkbook(), 'create-key-0000000001');
    ctx.observability.productEvents.events.length = 0;
    for (const key of ['link-key-0000000001', 'link-key-0000000002']) {
      const res = await ctx.alice.request(
        `/workbooks/${id}/public-links`,
        jsonMutation('POST', { tableId: 'order', expiresAt: null }, key),
      );
      expect(res.status).toBe(200);
    }
    expect(ctx.observability.productEvents.events).toEqual([
      expect.objectContaining({ event: 'first_public_link', workbookId: id }),
    ]);
  });

  it('never fails a request when recording fails, and reports the failure', async () => {
    const logLines: string[] = [];
    const ctx = await team({ logLines });
    ctx.observability.productEvents.failing.on = true;
    logLines.length = 0;
    await createWorkbook(ctx, SEED_WORKBOOK, 'create-key-0000000001');
    const captured = logLines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(captured).toEqual([
      expect.objectContaining({ event: 'error.captured', operation: 'record product event' }),
      expect.objectContaining({ event: 'error.captured', operation: 'record product event' }),
    ]);
  });
});

describe('live cells', () => {
  const cell = (schema: unknown, settings?: unknown): Cell =>
    Cell.parse({
      ...SEED_WORKBOOK.tables[0]?.cells[0],
      ...(schema === undefined ? {} : { schema }),
      ...(settings === undefined ? {} : { settings }),
    });

  it('is a schema that fetches, runs on a schedule or by webhook', () => {
    expect(isLiveCell(cell(fetchSchema))).toBe(true);
    expect(isLiveCell(cell(constantSchema))).toBe(false);
    expect(isLiveCell(cell(undefined))).toBe(false);
    expect(
      isLiveCell(
        cell(constantSchema, {
          paused: false,
          triggerOnDependencyChange: true,
          webhookTrigger: true,
          historyEnabled: false,
        }),
      ),
    ).toBe(true);
    const nested = {
      ...constantSchema,
      nodes: [
        {
          id: 'each',
          kind: 'map',
          kindVersion: 1,
          inputs: [{ key: 'array', type: 'array' }],
          outputs: [{ key: 'value', type: 'array' }],
          config: { body: fetchSchema },
        },
      ],
    };
    expect(isLiveCell(cell(nested))).toBe(true);
  });

  it('gives the events of a created workbook and of a saved batch', () => {
    expect(createdWorkbookEvents(plainWorkbook())).toEqual(['workbook_created']);
    expect(createdWorkbookEvents(SEED_WORKBOOK)).toEqual([
      'workbook_created',
      'first_schema_saved',
    ]);
    expect(savedBatchEvents([], SEED_WORKBOOK)).toEqual([]);
  });
});

describe('instrumentAiGateway', () => {
  it('counts provider calls by outcome and skips calls refused by the cap', async () => {
    const metrics = createMetrics();
    const results = [
      { status: 'ok', text: 'a', truncated: false, tokens: { input: 1, output: 1 } },
      { status: 'refused', tokens: { input: 1, output: 0 } },
      { status: 'failed', tokens: { input: 0, output: 0 } },
      { status: 'cap_reached' },
    ] as const;
    let index = 0;
    const gateway: AiGateway = {
      available: () => Promise.resolve(true),
      run: () => Promise.resolve(results[index++] ?? { status: 'cap_reached' }),
    };
    const counted = instrumentAiGateway(gateway, metrics);
    const actor: Actor = {
      userId: UserId.parse('user-1'),
      workspaceId: WorkspaceId.parse('workspace-1'),
      role: 'admin',
    };
    for (let i = 0; i < results.length; i += 1) {
      await counted.run(actor, 'explainWorkbook', 'p', RequestId.parse('req-1'));
    }
    expect(await counted.available()).toBe(true);
    expect(metrics.value(METRICS.upstreamRequests, { upstream: 'ai', outcome: 'ok' })).toBe(2);
    expect(metrics.value(METRICS.upstreamRequests, { upstream: 'ai', outcome: 'error' })).toBe(1);
  });
});
