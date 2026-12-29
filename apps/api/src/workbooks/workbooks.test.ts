import {
  CELL_SCHEMA_VERSION,
  CellId,
  CellSchema,
  CreatedWorkbook,
  DeletedWorkbook,
  OperationId,
  WORKBOOK_SCHEMA_VERSION,
  WorkbookDetail,
  WorkbookId,
  WorkbookList,
  WorkbookOperationsResult,
  WorkbookValues,
  maxChangesPerDraft,
  maxValueWriteAttempts,
  maxWorkbookBytes,
  successEnvelope,
  type Workbook,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { devUserId } from '../auth/identity.js';
import { devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { testApp } from '../testing/test-app.js';
import { IDEMPOTENT_REPLAY_HEADER } from './idempotent.js';

const Created = successEnvelope(CreatedWorkbook);
const Detail = successEnvelope(WorkbookDetail);
const List = successEnvelope(WorkbookList);
const Deleted = successEnvelope(DeletedWorkbook);
const Result = successEnvelope(WorkbookOperationsResult);
const Values = successEnvelope(WorkbookValues);

const AT = '2026-01-01T00:00:00Z';

const setQuantity1 = (from: string, to: string, id = 'op-q1') => ({
  id,
  at: AT,
  kind: 'setCellValue',
  cell: {
    tableId: 'order',
    cellId: 'order-quantity-1',
    rowId: 'order-r1',
    columnId: 'order-quantity',
  },
  presence: 'existing',
  from: { type: 'number', value: from },
  to: { type: 'number', value: to },
});

const cellValue = (workbook: Workbook, id: string) =>
  workbook.tables.flatMap((t) => t.cells).find((c) => c.id === id)?.value;

/** Alice (admin) with Mia (member) and Vic (viewer) in her workspace; Bob has his own. */
const team = async () => {
  const ctx = testApp();
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  ctx.memory.addMember(ws, devUserId('mia@example.com'), 'member');
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  return { ...ctx, alice, mia, vic, bob, ws };
};
type Team = Awaited<ReturnType<typeof team>>;

/** Alice creates the seed workbook; returns its new ID. */
const createSeed = async (ctx: Team, key = 'create-key-0000000001'): Promise<WorkbookId> => {
  const res = await ctx.alice.request('/workbooks', jsonMutation('POST', SEED_WORKBOOK, key));
  expect(res.status).toBe(200);
  return Created.parse(await res.json()).data.id;
};

const load = async (ctx: Team, id: string): Promise<Workbook> => {
  const res = await ctx.alice.request(`/workbooks/${id}`);
  expect(res.status).toBe(200);
  return Detail.parse(await res.json()).data.workbook;
};

const postOperations = (
  ctx: Team,
  id: string,
  body: unknown,
  key = 'ops-key-00000000001',
  who: 'alice' | 'mia' | 'vic' | 'bob' = 'alice',
) => ctx[who].request(`/workbooks/${id}/operations`, jsonMutation('POST', body, key));

describe('POST /workbooks', () => {
  it('stores a full workbook under a new ID in the signed-in workspace, computed by the server', async () => {
    const ctx = await team();
    // A stale value in the upload: the server recomputes it before storing.
    const upload = structuredClone(SEED_WORKBOOK);
    const total = upload.tables[1]?.cells.find((c) => c.id === 'order-total-4');
    if (total === undefined) throw new Error('seed changed');
    total.value = { type: 'empty' };
    const res = await ctx.alice.request(
      '/workbooks',
      jsonMutation('POST', { ...upload, revision: 41, workspaceId: 'someone-else' }),
    );
    expect(res.status).toBe(200);
    const created = Created.parse(await res.json()).data;
    expect(created).toMatchObject({ name: SEED_WORKBOOK.name, revision: 0 });
    expect(created.id).not.toBe(SEED_WORKBOOK.id);

    const stored = await load(ctx, created.id);
    expect(stored.workspaceId).toBe(ctx.ws);
    expect(stored.revision).toBe(0);
    expect(cellValue(stored, 'order-total-4')).toEqual(cellValue(SEED_WORKBOOK, 'order-total-4'));
  });

  it('refuses members and viewers (they never write the main workbook here)', async () => {
    const ctx = await team();
    for (const who of [ctx.mia, ctx.vic]) {
      const res = await who.request('/workbooks', jsonMutation('POST', SEED_WORKBOOK));
      expect(res.status).toBe(403);
      expect((await errorOf(res)).message).toBe('errors.auth.forbidden');
    }
  });

  it.each([
    ['not a workbook', { name: 'x' }],
    ['a newer data format', { ...SEED_WORKBOOK, schemaVersion: WORKBOOK_SCHEMA_VERSION + 1 }],
    ['an unknown field', { ...SEED_WORKBOOK, owner: 'me' }],
  ])('refuses %s', async (_name, body) => {
    const ctx = await team();
    const res = await ctx.alice.request('/workbooks', jsonMutation('POST', body));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      code: 'VALIDATION',
      message: 'errors.workbook.invalid',
    });
  });

  it('refuses a body that is not JSON, and a missing Idempotency-Key', async () => {
    const ctx = await team();
    const text = await ctx.alice.request('/workbooks', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'Idempotency-Key': 'create-key-text-0001' },
      body: JSON.stringify(SEED_WORKBOOK),
    });
    expect(text.status).toBe(400);
    const noKey = await ctx.alice.request('/workbooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(SEED_WORKBOOK),
    });
    expect(noKey.status).toBe(400);
    expect((await errorOf(noKey)).message).toBe('errors.idempotencyKey.required');
    const list = List.parse(await (await ctx.alice.request('/workbooks')).json()).data;
    expect(list).toEqual({ workbooks: [] });
  });

  it('refuses a body larger than maxWorkbookBytes before parsing it', async () => {
    const ctx = await team();
    const res = await ctx.alice.request('/workbooks', {
      ...jsonMutation('POST'),
      body: `{"pad":"${'x'.repeat(maxWorkbookBytes)}"}`,
    });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      message: 'errors.workbook.tooLarge',
      details: { maxBytes: maxWorkbookBytes },
    });
  });

  it('refuses a workbook with a dependency cycle, naming its cells', async () => {
    const ctx = await team();
    const cyclic = structuredClone(SEED_WORKBOOK);
    const quantity = cyclic.tables[1]?.cells.find((c) => c.id === 'order-quantity-1');
    if (quantity === undefined) throw new Error('seed changed');
    quantity.schema = CellSchema.parse({
      schemaVersion: CELL_SCHEMA_VERSION,
      nodes: [
        {
          id: 'total',
          kind: 'cellRef',
          kindVersion: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'currency' }],
          config: { ref: { kind: 'cell', id: 'order-total-1', label: 'Order / Line total / 1' } },
        },
      ],
      edges: [],
    });
    const res = await ctx.alice.request('/workbooks', jsonMutation('POST', cyclic));
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.message).toBe('errors.workbook.cycle');
    expect(JSON.stringify(error.details)).toContain('order-total-1');
  });

  it('a retry with the same key creates nothing new and gets the same answer', async () => {
    const ctx = await team();
    const first = await createSeed(ctx, 'create-key-retry-0001');
    const again = await ctx.alice.request(
      '/workbooks',
      jsonMutation('POST', SEED_WORKBOOK, 'create-key-retry-0001'),
    );
    expect(again.status).toBe(200);
    expect(again.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe('true');
    expect(Created.parse(await again.json()).data.id).toBe(first);
    const list = List.parse(await (await ctx.alice.request('/workbooks')).json()).data;
    expect(list.workbooks).toHaveLength(1);
  });
});

describe('GET /workbooks and GET /workbooks/:id', () => {
  it('lists and shows the workspace workbooks to every role', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    for (const who of [ctx.alice, ctx.mia, ctx.vic]) {
      const list = List.parse(await (await who.request('/workbooks')).json()).data;
      expect(list.workbooks).toEqual([
        { id, name: SEED_WORKBOOK.name, revision: 0, updatedAt: '2026-01-01T00:00:00.000Z' },
      ]);
      expect((await who.request(`/workbooks/${id}`)).status).toBe(200);
    }
  });

  it('IDOR: another workspace sees nothing, and gets 404 for the ID', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const list = List.parse(await (await ctx.bob.request('/workbooks')).json()).data;
    expect(list.workbooks).toEqual([]);
    const res = await ctx.bob.request(`/workbooks/${id}`);
    expect(res.status).toBe(404);
    expect((await errorOf(res)).message).toBe('errors.workbook.notFound');
  });

  it('refuses an invalid ID, and requires a session', async () => {
    const ctx = await team();
    expect((await ctx.alice.request('/workbooks/not%20an%20id')).status).toBe(400);
    expect((await ctx.app.request('/workbooks')).status).toBe(401);
  });
});

describe('POST /workbooks/:id/operations', () => {
  it('applies the batch, recomputes, stores and returns the new revision with the values', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await postOperations(ctx, id, {
      baseRevision: 0,
      operations: [setQuantity1('2', '4')],
    });
    expect(res.status).toBe(200);
    const result = Result.parse(await res.json()).data;
    expect(result.revision).toBe(1);
    expect(result.values.map((v) => v.cellId)).toEqual([
      'order-quantity-1',
      'order-total-1',
      'order-total-4',
    ]);
    expect(result.errors).toEqual([]);

    const stored = await load(ctx, id);
    expect(stored.revision).toBe(1);
    const total1 = cellValue(stored, 'order-total-1');
    expect(total1?.type === 'currency' && Number(total1.amount)).toBe(14);
    expect(result.values.find((v) => v.cellId === 'order-total-1')?.value).toEqual(total1);
  });

  it('a revision mismatch is a CONFLICT with the current revision, and changes nothing', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    await postOperations(ctx, id, { baseRevision: 0, operations: [setQuantity1('2', '4')] });
    const res = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('4', '5', 'op-q1b')] },
      'ops-key-00000000002',
    );
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatchObject({
      code: 'CONFLICT',
      message: 'errors.workbook.revisionConflict',
      details: { revision: 1 },
    });
    expect(cellValue(await load(ctx, id), 'order-quantity-1')).toEqual({
      type: 'number',
      value: '4',
    });
  });

  it('a save that loses the race is a CONFLICT too', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    ctx.workbooks.hooks.beforeSave = () => {
      const stored = ctx.workbooks.peek(WorkbookId.parse(id));
      if (stored !== undefined) stored.workbook = { ...stored.workbook, revision: 7 };
    };
    const res = await postOperations(ctx, id, {
      baseRevision: 0,
      operations: [setQuantity1('2', '4')],
    });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).details).toEqual({ revision: 7 });
  });

  it('a replay of the same Idempotency-Key returns the stored result without applying twice', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const body = { baseRevision: 0, operations: [setQuantity1('2', '4')] };
    const first = await postOperations(ctx, id, body);
    const firstData = Result.parse(await first.json()).data;
    const replay = await postOperations(ctx, id, body);
    expect(replay.status).toBe(200);
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe('true');
    const replayed = Result.parse(await replay.json());
    expect(replayed.data).toEqual(firstData);
    // The envelope carries the request ID of the replaying request.
    expect(replayed.requestId).toBe(replay.headers.get('X-Request-Id'));
    expect((await load(ctx, id)).revision).toBe(1);
  });

  it('refuses the same key for a different request', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    await postOperations(ctx, id, { baseRevision: 0, operations: [setQuantity1('2', '4')] });
    const res = await postOperations(ctx, id, {
      baseRevision: 1,
      operations: [setQuantity1('4', '6')],
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.idempotencyKey.reused');
  });

  it('rejects the whole batch when one operation fails, naming it', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await postOperations(ctx, id, {
      baseRevision: 0,
      operations: [setQuantity1('2', '4'), setQuantity1('2', '5', 'op-q1-stale')],
    });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      message: 'errors.workbook.operationRejected',
      details: { index: 1, error: { code: 'Conflict', field: 'from' } },
    });
    const stored = await load(ctx, id);
    expect(stored.revision).toBe(0);
    expect(cellValue(stored, 'order-quantity-1')).toEqual({ type: 'number', value: '2' });
  });

  it.each([
    ['no operations', { baseRevision: 0, operations: [] }],
    ['no base revision', { operations: [setQuantity1('2', '4')] }],
    ['an unknown operation', { baseRevision: 0, operations: [{ kind: 'dropDatabase' }] }],
  ])('refuses a body with %s', async (_name, body) => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await postOperations(ctx, id, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('VALIDATION');
  });

  it('refuses viewers, keeps a member off main; IDOR: another workspace gets 404', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const body = { baseRevision: 0, operations: [setQuantity1('2', '9')] };
    const vic = await postOperations(ctx, id, body, 'ops-key-vic-0000001', 'vic');
    expect(vic.status).toBe(403);
    expect((await errorOf(vic)).message).toBe('errors.auth.forbidden');
    const bob = await postOperations(ctx, id, body, 'ops-key-bob-0000001', 'bob');
    expect(bob.status).toBe(404);
    // A member's batch goes to their draft (see "drafts" below), never to main.
    expect((await postOperations(ctx, id, body, 'ops-key-mia-0000001', 'mia')).status).toBe(200);
    const stored = await load(ctx, id);
    expect(stored.revision).toBe(0);
    expect(cellValue(stored, 'order-quantity-1')).toEqual({ type: 'number', value: '2' });
    expect(ctx.workbooks.drafts.size).toBe(1);
    expect(ctx.workbooks.log).toEqual([]);
  });

  it('refuses a request without the CSRF token of the session', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await ctx.alice.request(`/workbooks/${id}/operations`, {
      ...jsonMutation('POST', { baseRevision: 0, operations: [setQuantity1('2', '4')] }),
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'ops-key-csrf-000001',
        'X-CSRF-Token': 'forged',
      },
    });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).message).toBe('errors.csrf.invalid');
  });

  it('after an unexpected failure the key is released, so a retry runs', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const body = { baseRevision: 0, operations: [setQuantity1('2', '4')] };
    ctx.workbooks.hooks.beforeSave = () => {
      throw new Error('database went away');
    };
    const failed = await postOperations(ctx, id, body);
    expect(failed.status).toBe(500);
    expect((await errorOf(failed)).code).toBe('INTERNAL');
    ctx.workbooks.hooks.beforeSave = null;
    const retry = await postOperations(ctx, id, body);
    expect(retry.status).toBe(200);
    expect(retry.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBeNull();
  });
});

describe('DELETE /workbooks/:id', () => {
  it('soft deletes: the workbook disappears from list, get and operations', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await ctx.alice.request(
      `/workbooks/${id}`,
      jsonMutation('DELETE', undefined, 'delete-key-00000001'),
    );
    expect(res.status).toBe(200);
    expect(Deleted.parse(await res.json()).data).toEqual({ id, deleted: true });
    expect(ctx.workbooks.peek(WorkbookId.parse(id))?.deleted).toBe(true);

    expect((await ctx.alice.request(`/workbooks/${id}`)).status).toBe(404);
    const list = List.parse(await (await ctx.alice.request('/workbooks')).json()).data;
    expect(list.workbooks).toEqual([]);
    const ops = await postOperations(ctx, id, {
      baseRevision: 0,
      operations: [setQuantity1('2', '4')],
    });
    expect(ops.status).toBe(404);
    const again = await ctx.alice.request(
      `/workbooks/${id}`,
      jsonMutation('DELETE', undefined, 'delete-key-00000002'),
    );
    expect(again.status).toBe(404);
  });

  it('refuses members and viewers; IDOR: another workspace gets 404', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    expect((await ctx.mia.request(`/workbooks/${id}`, jsonMutation('DELETE'))).status).toBe(403);
    expect((await ctx.vic.request(`/workbooks/${id}`, jsonMutation('DELETE'))).status).toBe(403);
    expect((await ctx.bob.request(`/workbooks/${id}`, jsonMutation('DELETE'))).status).toBe(404);
    expect(ctx.workbooks.peek(WorkbookId.parse(id))?.deleted).toBe(false);
  });
});

const valuesOf = async (
  ctx: Team,
  id: string,
  since: number | string,
  who: 'alice' | 'vic' = 'alice',
) => {
  const res = await ctx[who].request(`/workbooks/${id}/values?since=${String(since)}`);
  expect(res.status).toBe(200);
  return Values.parse(await res.json()).data;
};

/** An operation that turns order-quantity-1 into an httpGet cell (it waits for the worker). */
const setHttpGetSchema = {
  id: 'op-http',
  at: AT,
  kind: 'setCellSchema',
  cell: {
    tableId: 'order',
    cellId: 'order-quantity-1',
    rowId: 'order-r1',
    columnId: 'order-quantity',
  },
  presence: 'existing',
  from: null,
  to: CellSchema.parse({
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
  }),
};

describe('GET /workbooks/:id/values', () => {
  it('reports every live cell after version 0, then only what changed', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const first = await valuesOf(ctx, id, 0, 'vic');
    expect(first.valuesVersion).toBe(1);
    expect(first.revision).toBe(0);
    expect(first.cells.map((c) => c.cellId)).toEqual([
      'order-total-1',
      'order-total-2',
      'order-total-3',
      'order-total-4',
    ]);
    expect(first.cells[0]).toMatchObject({ errors: [], unavailableSince: null });
    expect(await valuesOf(ctx, id, 1)).toEqual({ valuesVersion: 1, revision: 0, cells: [] });

    await postOperations(ctx, id, { baseRevision: 0, operations: [setQuantity1('2', '4')] });
    const changed = await valuesOf(ctx, id, 1);
    expect(changed.valuesVersion).toBe(2);
    expect(changed.revision).toBe(1);
    expect(changed.cells.map((c) => c.cellId)).toEqual(['order-total-1', 'order-total-4']);
    const stored = await load(ctx, id);
    expect(changed.cells[0]?.value).toEqual(cellValue(stored, 'order-total-1'));
  });

  it('asks the worker to run a recomputed httpGet cell, which keeps its value', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await postOperations(ctx, id, { baseRevision: 0, operations: [setHttpGetSchema] });
    expect(res.status).toBe(200);
    expect(Result.parse(await res.json()).data.pending).toEqual(['order-quantity-1']);
    const state = ctx.workbooks
      .peek(WorkbookId.parse(id))
      ?.cells.get(CellId.parse('order-quantity-1'));
    expect(state?.runRequested).toBe(true);
  });

  it.each([
    [true, true],
    [false, false],
  ])(
    'with triggerOnDependencyChange %s, a changed dependency requests a run: %s',
    async (trigger, requested) => {
      const ctx = await team();
      const id = await createSeed(ctx);
      const address = {
        tableId: 'order',
        cellId: 'order-quantity-2',
        rowId: 'order-r2',
        columnId: 'order-quantity',
      };
      // order-quantity-2 fetches a URL built from order-quantity-1.
      const live = {
        id: 'op-live',
        at: AT,
        kind: 'setCellSchema',
        cell: address,
        presence: 'existing',
        from: null,
        to: CellSchema.parse({
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [
            {
              id: 'q',
              kind: 'cellRef',
              kindVersion: 1,
              inputs: [],
              outputs: [{ key: 'value', type: 'any' }],
              config: { ref: { kind: 'cell', id: 'order-quantity-1', label: 'Q1' } },
            },
            {
              id: 'fetch',
              kind: 'httpGet',
              kindVersion: 1,
              inputs: [{ key: 'q', type: 'any' }],
              outputs: [{ key: 'value', type: 'any' }],
              config: { urlTemplate: 'https://api.example.com/items/{q}', cacheTtlSeconds: 60 },
            },
          ],
          edges: [{ from: { nodeId: 'q', port: 'value' }, to: { nodeId: 'fetch', port: 'q' } }],
        }),
      };
      const settings = {
        id: 'op-settings',
        at: AT,
        kind: 'setCellSettings',
        cell: address,
        presence: 'existing',
        from: null,
        to: {
          paused: false,
          triggerOnDependencyChange: trigger,
          webhookTrigger: false,
          historyEnabled: false,
        },
      };
      const first = await postOperations(ctx, id, {
        baseRevision: 0,
        operations: [live, settings],
      });
      expect(first.status).toBe(200);
      const state = () =>
        ctx.workbooks.peek(WorkbookId.parse(id))?.cells.get(CellId.parse('order-quantity-2'));
      // Its own change always asks for a run; the worker then ran it.
      expect(state()?.runRequested).toBe(true);
      const ran = state();
      if (ran !== undefined) ran.runRequested = false;

      const res = await postOperations(
        ctx,
        id,
        { baseRevision: 1, operations: [setQuantity1('2', '5')] },
        'ops-key-00000000002',
      );
      expect(res.status).toBe(200);
      expect(state()?.runRequested).toBe(requested);
    },
  );

  it('refuses a missing or malformed since and an invalid ID; IDOR: another workspace gets 404', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    for (const query of ['', '?since=', '?since=-1', '?since=01', '?since=abc', '?since=1e3']) {
      const res = await ctx.alice.request(`/workbooks/${id}/values${query}`);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('VALIDATION');
    }
    expect((await ctx.alice.request('/workbooks/bad%20id/values?since=0')).status).toBe(400);
    const other = await ctx.bob.request(`/workbooks/${id}/values?since=0`);
    expect(other.status).toBe(404);
    expect((await errorOf(other)).message).toBe('errors.workbook.notFound');
  });
});

describe('POST /workbooks/:id/operations with worker writes', () => {
  it('applies the batch again on values the worker wrote meanwhile, keeping them', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    let writes = 0;
    ctx.workbooks.hooks.beforeSave = () => {
      const stored = ctx.workbooks.peek(WorkbookId.parse(id));
      if (stored === undefined || writes > 0) return;
      writes += 1;
      // The worker stores a new value of an unrelated cell, keeping the revision.
      const table = stored.workbook.tables.find((t) => t.id === 'prices');
      const cell = table?.cells[0];
      if (cell === undefined) throw new Error('seed changed');
      cell.value = { type: 'text', value: 'from the worker' };
      stored.valuesVersion += 1;
    };
    const res = await postOperations(ctx, id, {
      baseRevision: 0,
      operations: [setQuantity1('2', '4')],
    });
    expect(res.status).toBe(200);
    expect(Result.parse(await res.json()).data.revision).toBe(1);
    const stored = await load(ctx, id);
    expect(stored.tables.find((t) => t.id === 'prices')?.cells[0]?.value).toEqual({
      type: 'text',
      value: 'from the worker',
    });
    expect(cellValue(stored, 'order-quantity-1')).toEqual({ type: 'number', value: '4' });
  });

  it(`is busy after ${String(maxValueWriteAttempts)} attempts; the same key works once the writes stop`, async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    let attempts = 0;
    ctx.workbooks.hooks.beforeSave = () => {
      attempts += 1;
      const stored = ctx.workbooks.peek(WorkbookId.parse(id));
      if (stored !== undefined) stored.valuesVersion += 1;
    };
    const body = { baseRevision: 0, operations: [setQuantity1('2', '4')] };
    const busy = await postOperations(ctx, id, body);
    expect(busy.status).toBe(409);
    // Not a revision conflict: nobody else changed the workbook, so the user has nothing to decide.
    expect(await errorOf(busy)).toMatchObject({
      code: 'CONFLICT',
      message: 'errors.workbook.busy',
    });
    expect(attempts).toBe(maxValueWriteAttempts);
    expect((await load(ctx, id)).revision).toBe(0);

    ctx.workbooks.hooks.beforeSave = null;
    const retry = await postOperations(ctx, id, body);
    expect(retry.status).toBe(200);
    expect(retry.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBeNull();
    expect(Result.parse(await retry.json()).data.revision).toBe(1);
    expect(cellValue(await load(ctx, id), 'order-quantity-1')).toEqual({
      type: 'number',
      value: '4',
    });
  });
});

describe('drafts and the operations log (P41)', () => {
  const asMember = async (ctx: Team, id: string) => {
    const res = await ctx.mia.request(`/workbooks/${id}`);
    expect(res.status).toBe(200);
    return Detail.parse(await res.json()).data;
  };
  const total = (workbook: Workbook) => {
    const value = cellValue(workbook, 'order-total-1');
    return value?.type === 'currency' ? Number(value.amount) : undefined;
  };

  it('logs an admin batch on main with its revision and author, once per batch', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const body = { baseRevision: 0, operations: [setQuantity1('2', '4')] };
    expect((await postOperations(ctx, id, body)).status).toBe(200);
    // A retry with the same key replays the answer: nothing is applied or logged again.
    const replay = await postOperations(ctx, id, body);
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).not.toBeNull();
    expect(
      ctx.workbooks.log.map((e) => [e.workbookId, e.revision, e.seq, e.operation.id, e.authorId]),
    ).toEqual([[id, 1, 0, 'op-q1', devUserId('alice@example.com')]]);
    // The server's computed values are not user operations: not in the log.
    expect(ctx.workbooks.log.map((entry) => entry.operation.kind)).toEqual(['setCellValue']);
    expect(ctx.workbooks.drafts.size).toBe(0);
  });

  it('stores a member batch on their open draft; only they see main plus the draft', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('2', '9')] },
      'ops-key-mia-0000001',
      'mia',
    );
    expect(res.status).toBe(200);
    const result = Result.parse(await res.json()).data;
    expect(result.revision).toBe(0);
    expect(result.draftId).toBeDefined();
    const shown = result.values.find((v) => v.cellId === 'order-total-1')?.value;
    expect(shown?.type === 'currency' && Number(shown.amount)).toBe(31.5);

    // Main, its revision and its log are untouched.
    const main = await load(ctx, id);
    expect(main.revision).toBe(0);
    expect(cellValue(main, 'order-quantity-1')).toEqual({ type: 'number', value: '2' });
    expect(total(main)).toBe(7);
    expect(ctx.workbooks.log).toEqual([]);

    // The author sees main with the draft applied and recomputed.
    const view = await asMember(ctx, id);
    expect(view.workbook.revision).toBe(0);
    expect(cellValue(view.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '9' });
    expect(total(view.workbook)).toBe(31.5);
    expect(view.draft).toEqual({
      branchId: result.draftId,
      baseRevision: 0,
      changes: 1,
      skipped: [],
    });

    // Everyone else sees main.
    for (const who of [ctx.vic, ctx.alice]) {
      const other = Detail.parse(await (await who.request(`/workbooks/${id}`)).json()).data;
      expect(other.draft).toBeUndefined();
      expect(cellValue(other.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '2' });
    }

    // The next batch goes to the same draft, made on the member's view.
    const second = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('9', '5', 'op-q2')] },
      'ops-key-mia-0000002',
      'mia',
    );
    expect(second.status).toBe(200);
    expect(Result.parse(await second.json()).data.draftId).toBe(result.draftId);
    const again = await asMember(ctx, id);
    expect(cellValue(again.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '5' });
    expect(again.draft?.changes).toBe(2);
  });

  it('leaves out draft changes main overtook, and answers a moved main with a CONFLICT', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const mia = (body: unknown, key: string) => postOperations(ctx, id, body, key, 'mia');
    expect(
      (await mia({ baseRevision: 0, operations: [setQuantity1('2', '9')] }, 'ops-key-mia-0000001'))
        .status,
    ).toBe(200);
    // Alice changes the same cell on main.
    const admin = await postOperations(ctx, id, {
      baseRevision: 0,
      operations: [setQuantity1('2', '4', 'op-admin')],
    });
    expect(admin.status).toBe(200);

    const view = await asMember(ctx, id);
    expect(view.workbook.revision).toBe(1);
    expect(cellValue(view.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '4' });
    expect(view.draft).toMatchObject({ baseRevision: 0, changes: 1, skipped: ['op-q1'] });

    const stale = await mia(
      { baseRevision: 0, operations: [setQuantity1('4', '7', 'op-q3')] },
      'ops-key-mia-0000002',
    );
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).details).toEqual({ revision: 1 });
    const fresh = await mia(
      { baseRevision: 1, operations: [setQuantity1('4', '7', 'op-q3')] },
      'ops-key-mia-0000003',
    );
    expect(fresh.status).toBe(200);
    const after = await asMember(ctx, id);
    expect(cellValue(after.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '7' });
    expect(after.draft).toMatchObject({ changes: 2, skipped: ['op-q1'] });
  });

  it('checks a member batch on their view: a stale change stores nothing', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const res = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('3', '9')] },
      'ops-key-mia-0000001',
      'mia',
    );
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.workbook.operationRejected');
    expect(ctx.workbooks.drafts.size).toBe(0);
    expect((await asMember(ctx, id)).draft).toBeUndefined();
  });

  it('builds the view again when another request of the member appended meanwhile', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const first = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('2', '9')] },
      'ops-key-mia-0000001',
      'mia',
    );
    expect(first.status).toBe(200);
    ctx.workbooks.hooks.beforeAppend = () => {
      ctx.workbooks.hooks.beforeAppend = null;
      const draft = [...ctx.workbooks.drafts.values()][0];
      const change = draft?.changes[0];
      if (draft === undefined || change === undefined) throw new Error('no draft');
      draft.changes.push({
        ...change,
        seq: 2,
        operation: { ...change.operation, id: OperationId.parse('op-dup') },
      });
    };
    const res = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('9', '5', 'op-q2')] },
      'ops-key-mia-0000002',
      'mia',
    );
    expect(res.status).toBe(200);
    const view = await asMember(ctx, id);
    expect(cellValue(view.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '5' });
    expect(view.draft).toMatchObject({ changes: 3, skipped: ['op-dup'] });
  });

  it('is busy when the draft keeps changing; the same key works once it stops', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const send = (key: string, operation: ReturnType<typeof setQuantity1>) =>
      postOperations(ctx, id, { baseRevision: 0, operations: [operation] }, key, 'mia');
    expect((await send('ops-key-mia-0000001', setQuantity1('2', '9'))).status).toBe(200);
    let added = 0;
    ctx.workbooks.hooks.beforeAppend = () => {
      const draft = [...ctx.workbooks.drafts.values()][0];
      const change = draft?.changes[0];
      if (draft === undefined || change === undefined) throw new Error('no draft');
      added += 1;
      draft.changes.push({
        ...change,
        seq: draft.changes.length + 1,
        operation: { ...change.operation, id: OperationId.parse(`op-dup-${String(added)}`) },
      });
    };
    const busy = await send('ops-key-mia-0000002', setQuantity1('9', '5', 'op-q2'));
    expect(busy.status).toBe(409);
    expect((await errorOf(busy)).message).toBe('errors.workbook.busy');
    expect(added).toBe(maxValueWriteAttempts);

    ctx.workbooks.hooks.beforeAppend = null;
    const retry = await send('ops-key-mia-0000002', setQuantity1('9', '5', 'op-q2'));
    expect(retry.status).toBe(200);
    const view = await asMember(ctx, id);
    expect(cellValue(view.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '5' });
  });

  it('refuses more than maxChangesPerDraft changes on one draft', async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('2', '9')] },
      'ops-key-mia-0000001',
      'mia',
    );
    const draft = [...ctx.workbooks.drafts.values()][0];
    const change = draft?.changes[0];
    if (draft === undefined || change === undefined) throw new Error('no draft');
    while (draft.changes.length < maxChangesPerDraft) {
      draft.changes.push({ ...change, seq: draft.changes.length + 1 });
    }
    const res = await postOperations(
      ctx,
      id,
      { baseRevision: 0, operations: [setQuantity1('9', '5', 'op-q2')] },
      'ops-key-mia-0000002',
      'mia',
    );
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.message).toBe('errors.workbook.limitExceeded');
    expect(error.details).toEqual({ limit: 'maxChangesPerDraft', max: maxChangesPerDraft });
    expect(draft.changes).toHaveLength(maxChangesPerDraft);
  });
});
