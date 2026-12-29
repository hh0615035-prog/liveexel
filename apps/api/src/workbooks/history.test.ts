import {
  CellId,
  CellValueHistory,
  ChangeHistory,
  CreatedWorkbook,
  RollbackResult,
  SnapshotList,
  SnapshotSummary,
  TableId,
  WorkbookDetail,
  successEnvelope,
  type Workbook,
  type WorkbookId,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { devUserId } from '../auth/identity.js';
import { devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { testApp } from '../testing/test-app.js';

const Created = successEnvelope(CreatedWorkbook);
const Detail = successEnvelope(WorkbookDetail);
const Summary = successEnvelope(SnapshotSummary);
const Snapshots = successEnvelope(SnapshotList);
const Rolled = successEnvelope(RollbackResult);
const History = successEnvelope(ChangeHistory);
const PastValues = successEnvelope(CellValueHistory);

const AT = '2026-01-01T00:00:00Z';

/** Sets the quantity of order row `row` (1..3). */
const setQuantity = (row: number, from: string, to: string, id: string) => ({
  id,
  at: AT,
  kind: 'setCellValue',
  cell: {
    tableId: 'order',
    cellId: `order-quantity-${String(row)}`,
    rowId: `order-r${String(row)}`,
    columnId: 'order-quantity',
  },
  presence: 'existing',
  from: { type: 'number', value: from },
  to: { type: 'number', value: to },
});

const renameOrder = (from: string, to: string, id: string) => ({
  id,
  at: AT,
  kind: 'renameTable',
  tableId: 'order',
  from,
  to,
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
  ctx.workbooks.names.set(devUserId('alice@example.com'), 'Alice');
  ctx.workbooks.names.set(devUserId('mia@example.com'), 'Mia');
  const res = await alice.request(
    '/workbooks',
    jsonMutation('POST', SEED_WORKBOOK, 'create-key-0000000001'),
  );
  expect(res.status).toBe(200);
  const id: WorkbookId = Created.parse(await res.json()).data.id;
  return { ...ctx, alice, mia, vic, bob, ws, id };
};
type Team = Awaited<ReturnType<typeof team>>;
type Who = 'alice' | 'mia' | 'vic' | 'bob';

let keys = 0;
const nextKey = () => {
  keys += 1;
  return `history-key-${String(keys).padStart(8, '0')}`;
};

const post = (ctx: Team, who: Who, path: string, body: unknown, key = nextKey()) =>
  ctx[who].request(`/workbooks/${ctx.id}${path}`, jsonMutation('POST', body, key));

/** An admin's batch on main revision `baseRevision`. */
const edit = async (ctx: Team, baseRevision: number, operations: unknown[]) => {
  const res = await post(ctx, 'alice', '/operations', { baseRevision, operations });
  expect(res.status).toBe(200);
};

const main = async (ctx: Team) => {
  const res = await ctx.alice.request(`/workbooks/${ctx.id}`);
  expect(res.status).toBe(200);
  return Detail.parse(await res.json()).data.workbook;
};

const snapshot = async (ctx: Team, who: Who, name: string) => {
  const res = await post(ctx, who, '/snapshots', { name });
  expect(res.status).toBe(200);
  return Summary.parse(await res.json()).data;
};

const history = async (ctx: Team, who: Who, query = '') => {
  const res = await ctx[who].request(`/workbooks/${ctx.id}/history${query}`);
  expect(res.status).toBe(200);
  return History.parse(await res.json()).data;
};

describe('snapshots', () => {
  it('lets admins and members take them under a name unique in the workbook', async () => {
    const ctx = await team();
    const first = await snapshot(ctx, 'alice', 'Before');
    expect(first).toMatchObject({ name: 'Before', revision: 0, createdByName: 'Alice' });
    await edit(ctx, 0, [setQuantity(1, '2', '9', 'op-a')]);
    const second = await snapshot(ctx, 'mia', 'Mia’s copy');
    expect(second).toMatchObject({ revision: 1, createdByName: 'Mia' });

    const taken = await post(ctx, 'mia', '/snapshots', { name: 'BEFORE' });
    expect(taken.status).toBe(409);
    expect((await errorOf(taken)).message).toBe('errors.snapshot.nameTaken');
    const viewer = await post(ctx, 'vic', '/snapshots', { name: 'Mine' });
    expect(viewer.status).toBe(403);
    const empty = await post(ctx, 'alice', '/snapshots', { name: '' });
    expect(empty.status).toBe(400);

    const listed = await ctx.vic.request(`/workbooks/${ctx.id}/snapshots`);
    expect(Snapshots.parse(await listed.json()).data.snapshots.map((s) => s.id)).toEqual([
      second.id,
      first.id,
    ]);
    // Another workspace sees none and cannot take one.
    const foreign = await ctx.bob.request(`/workbooks/${ctx.id}/snapshots`);
    expect(Snapshots.parse(await foreign.json()).data.snapshots).toEqual([]);
    expect((await post(ctx, 'bob', '/snapshots', { name: 'Theirs' })).status).toBe(404);
  });

  it('answers a retried request with the same snapshot', async () => {
    const ctx = await team();
    const key = nextKey();
    const once = await post(ctx, 'alice', '/snapshots', { name: 'Once' }, key);
    const again = await post(ctx, 'alice', '/snapshots', { name: 'Once' }, key);
    expect(Summary.parse(await again.json()).data).toEqual(Summary.parse(await once.json()).data);
    expect(ctx.workbooks.snapshots).toHaveLength(1);
  });
});

describe('rollback', () => {
  it('restores an earlier revision as a new one, recomputing what depends on it', async () => {
    const ctx = await team();
    const before = await main(ctx);
    await edit(ctx, 0, [setQuantity(1, '2', '9', 'op-a')]);
    await edit(ctx, 1, [renameOrder('Order', 'Orders', 'op-b'), setQuantity(2, '1', '5', 'op-c')]);
    expect(cellValue(await main(ctx), 'order-total-1')).not.toEqual(
      cellValue(before, 'order-total-1'),
    );

    const res = await post(ctx, 'alice', '/rollback', {
      baseRevision: 2,
      target: { kind: 'revision', revision: 0 },
    });
    expect(res.status).toBe(200);
    expect(Rolled.parse(await res.json()).data).toEqual({
      revision: 3,
      restoredRevision: 0,
      undone: 3,
    });
    const after = await main(ctx);
    expect(after.revision).toBe(3);
    expect({ ...after, revision: 0 }).toEqual(before);

    // History is never rewritten: the rollback is one more revision, logged with the admin.
    const listed = await history(ctx, 'vic');
    expect(listed.revisions.map((r) => r.revision)).toEqual([3, 2, 1]);
    expect(listed.revisions[0]).toMatchObject({
      authorName: 'Alice',
      branchId: null,
      operations: 3,
      rollback: { revision: 0, snapshotId: null, snapshotName: null },
    });
    expect(listed.revisions[1]?.kinds).toEqual([
      { kind: 'setCellValue', count: 1 },
      { kind: 'renameTable', count: 1 },
    ]);
  });

  it('restores a snapshot, and records which one', async () => {
    const ctx = await team();
    await edit(ctx, 0, [setQuantity(1, '2', '9', 'op-a')]);
    const taken = await snapshot(ctx, 'mia', 'Nine');
    const atSnapshot = await main(ctx);
    await edit(ctx, 1, [setQuantity(1, '9', '4', 'op-b')]);
    const res = await post(ctx, 'alice', '/rollback', {
      baseRevision: 2,
      target: { kind: 'snapshot', snapshotId: taken.id },
    });
    expect(Rolled.parse(await res.json()).data).toMatchObject({ restoredRevision: 1, undone: 1 });
    expect({ ...(await main(ctx)), revision: 1 }).toEqual(atSnapshot);
    expect((await history(ctx, 'alice')).revisions[0]?.rollback).toEqual({
      revision: 1,
      snapshotId: taken.id,
      snapshotName: 'Nine',
    });
  });

  it('is for admins only, on the current revision', async () => {
    const ctx = await team();
    await edit(ctx, 0, [setQuantity(1, '2', '9', 'op-a')]);
    const body = { baseRevision: 1, target: { kind: 'revision', revision: 0 } };
    expect((await post(ctx, 'mia', '/rollback', body)).status).toBe(403);
    expect((await post(ctx, 'vic', '/rollback', body)).status).toBe(403);
    expect((await post(ctx, 'bob', '/rollback', body)).status).toBe(404);
    const stale = await post(ctx, 'alice', '/rollback', { ...body, baseRevision: 0 });
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).message).toBe('errors.workbook.revisionConflict');
    expect((await main(ctx)).revision).toBe(1);
  });

  it('is busy while the worker keeps writing values; the same key works once it stops', async () => {
    const ctx = await team();
    await edit(ctx, 0, [setQuantity(1, '2', '9', 'op-a')]);
    const body = { baseRevision: 1, target: { kind: 'revision', revision: 0 } };
    const key = nextKey();
    ctx.workbooks.hooks.beforeSave = () => {
      const stored = ctx.workbooks.peek(ctx.id);
      if (stored !== undefined) stored.valuesVersion += 1;
    };
    const busy = await post(ctx, 'alice', '/rollback', body, key);
    expect(busy.status).toBe(409);
    expect((await errorOf(busy)).message).toBe('errors.workbook.busy');
    ctx.workbooks.hooks.beforeSave = null;
    const retry = await post(ctx, 'alice', '/rollback', body, key);
    expect(retry.status).toBe(200);
    expect(Rolled.parse(await retry.json()).data).toMatchObject({ revision: 2, undone: 1 });
  });

  it('refuses what cannot be undone', async () => {
    const ctx = await team();
    const refused = async (body: unknown, status: number, message: string) => {
      const res = await post(ctx, 'alice', '/rollback', body);
      expect(res.status).toBe(status);
      expect((await errorOf(res)).message).toBe(message);
    };
    await refused(
      { baseRevision: 0, target: { kind: 'revision', revision: 0 } },
      400,
      'errors.rollback.nothingToUndo',
    );
    await refused(
      { baseRevision: 0, target: { kind: 'snapshot', snapshotId: 'no-such-snapshot' } },
      404,
      'errors.snapshot.notFound',
    );
    await edit(ctx, 0, [setQuantity(1, '2', '9', 'op-a')]);
    await edit(ctx, 1, [setQuantity(1, '9', '2', 'op-b')]);
    // Revision 2 undid revision 1 already: main is as it was.
    await refused(
      { baseRevision: 2, target: { kind: 'revision', revision: 0 } },
      400,
      'errors.rollback.nothingToUndo',
    );
    // A revision missing from the log (saved before the log existed) cannot be undone.
    ctx.workbooks.log.splice(0, 1);
    await refused(
      { baseRevision: 2, target: { kind: 'revision', revision: 0 } },
      400,
      'errors.rollback.historyIncomplete',
    );
    await refused({ baseRevision: 2, target: { kind: 'revision' } }, 400, 'errors.validation');
    expect((await main(ctx)).revision).toBe(2);
  });
});

describe('change history', () => {
  it('pages revisions newest first, for any member of the workspace only', async () => {
    const ctx = await team();
    await edit(ctx, 0, [setQuantity(1, '2', '3', 'op-a')]);
    await edit(ctx, 1, [setQuantity(1, '3', '4', 'op-b')]);
    await edit(ctx, 2, [setQuantity(1, '4', '5', 'op-c')]);
    const all = await history(ctx, 'mia');
    expect(all).toMatchObject({ nextBefore: null });
    expect(all.revisions.map((r) => r.revision)).toEqual([3, 2, 1]);
    expect(all.revisions[0]).toMatchObject({
      authorName: 'Alice',
      branchName: null,
      operations: 1,
      kinds: [{ kind: 'setCellValue', count: 1 }],
    });
    expect((await history(ctx, 'vic', '?before=3')).revisions.map((r) => r.revision)).toEqual([
      2, 1,
    ]);
    expect((await history(ctx, 'bob')).revisions).toEqual([]);
    for (const bad of ['?before=0', '?before=x', '?before=-1']) {
      expect((await ctx.alice.request(`/workbooks/${ctx.id}/history${bad}`)).status).toBe(400);
    }
  });
});

describe('cell past values', () => {
  it('lists the values of a cell with history on, newest first, to its workspace only', async () => {
    const ctx = await team();
    const value = (amount: string) => ({ type: 'number' as const, value: amount });
    for (const [at, amount] of [
      ['2026-01-01T10:00:00Z', '1'],
      ['2026-01-02T10:00:00Z', '2'],
    ] as const) {
      ctx.workbooks.recordCellValue(
        ctx.ws,
        ctx.id,
        TableId.parse('order'),
        CellId.parse('order-total-1'),
        { value: value(amount), recordedAt: new Date(at) },
      );
    }
    const path = `/workbooks/${ctx.id}/tables/order/cells/order-total-1/history`;
    const res = await ctx.vic.request(path);
    expect(res.status).toBe(200);
    expect(PastValues.parse(await res.json()).data).toEqual({
      tableId: 'order',
      cellId: 'order-total-1',
      entries: [
        { value: value('2'), recordedAt: '2026-01-02T10:00:00.000Z' },
        { value: value('1'), recordedAt: '2026-01-01T10:00:00.000Z' },
      ],
    });
    const foreign = await ctx.bob.request(path);
    expect(PastValues.parse(await foreign.json()).data.entries).toEqual([]);
    const bad = await ctx.alice.request(`/workbooks/${ctx.id}/tables/order/cells/bad id/history`);
    expect(bad.status).toBe(400);
  });
});
