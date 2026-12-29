import {
  CELL_SCHEMA_VERSION,
  CellSchema,
  CreatedWorkbook,
  DraftDecision,
  DraftList,
  DraftReview,
  DraftSummary,
  MyDrafts,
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
const Mine = successEnvelope(MyDrafts);
const Summary = successEnvelope(DraftSummary);
const List = successEnvelope(DraftList);
const Review = successEnvelope(DraftReview);
const Decision = successEnvelope(DraftDecision);

const AT = '2026-01-01T00:00:00Z';
const Q1_KEY = 'cell:order:order-r1:order-quantity';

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

/** Gives a cell a schema that only reads `target`. */
const refSchema = (
  id: string,
  cell: { tableId: string; cellId: string; rowId: string; columnId: string },
  target: string,
  type: 'currency' | 'number',
) => ({
  id,
  at: AT,
  kind: 'setCellSchema',
  cell,
  presence: 'existing',
  from: null,
  to: CellSchema.parse({
    schemaVersion: CELL_SCHEMA_VERSION,
    nodes: [
      {
        id: 'read',
        kind: 'cellRef',
        kindVersion: 1,
        inputs: [],
        outputs: [{ key: 'value', type }],
        config: { ref: { kind: 'cell', id: target, label: target } },
      },
    ],
    edges: [],
  }),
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
  return `review-key-${String(keys).padStart(8, '0')}`;
};

const post = (ctx: Team, who: Who, path: string, body: unknown, key = nextKey()) =>
  ctx[who].request(`/workbooks/${ctx.id}${path}`, jsonMutation('POST', body, key));

/** A batch by `who` on main revision `baseRevision`. */
const edit = async (ctx: Team, who: Who, baseRevision: number, operations: unknown[]) => {
  const res = await post(ctx, who, '/operations', { baseRevision, operations });
  expect(res.status).toBe(200);
};

const submit = async (ctx: Team, name = 'More coffee') => {
  const res = await post(ctx, 'mia', '/draft/submit', { name });
  expect(res.status).toBe(200);
  return Summary.parse(await res.json()).data;
};

const review = async (ctx: Team, branchId: string) => {
  const res = await ctx.alice.request(`/workbooks/${ctx.id}/drafts/${branchId}`);
  expect(res.status).toBe(200);
  return Review.parse(await res.json()).data;
};

const main = async (ctx: Team) => {
  const res = await ctx.alice.request(`/workbooks/${ctx.id}`);
  expect(res.status).toBe(200);
  return Detail.parse(await res.json()).data.workbook;
};

const mine = async (ctx: Team) => {
  const res = await ctx.mia.request(`/workbooks/${ctx.id}/draft`);
  expect(res.status).toBe(200);
  return Mine.parse(await res.json()).data;
};

describe('submitting a draft', () => {
  it('submits the open draft with a name; later edits start a new draft on top of it', async () => {
    const ctx = await team();
    expect(await mine(ctx)).toEqual({ open: null, submitted: null, lastDecision: null });
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '9', 'op-a')]);
    expect((await mine(ctx)).open).toMatchObject({ status: 'open', changes: 1, name: null });

    const submitted = await submit(ctx);
    expect(submitted).toMatchObject({
      status: 'submitted',
      name: 'More coffee',
      authorName: 'Mia',
      changes: 1,
      baseRevision: 0,
    });
    expect(await mine(ctx)).toMatchObject({ open: null, submitted: { status: 'submitted' } });
    // It waits for review: nothing more to submit.
    const empty = await post(ctx, 'mia', '/draft/submit', { name: 'Again' });
    expect(empty.status).toBe(409);
    expect((await errorOf(empty)).message).toBe('errors.draft.alreadySubmitted');

    // The member keeps editing: a new open draft, shown on top of the submitted one.
    await edit(ctx, 'mia', 0, [setQuantity(2, '1', '5', 'op-b')]);
    const view = await ctx.mia.request(`/workbooks/${ctx.id}`);
    const detail = Detail.parse(await view.json()).data;
    expect(cellValue(detail.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '9' });
    expect(cellValue(detail.workbook, 'order-quantity-2')).toEqual({ type: 'number', value: '5' });
    expect(detail.submitted).toMatchObject({ branchId: submitted.branchId, changes: 1 });
    expect(detail.draft).toMatchObject({ changes: 1 });
    expect(detail.draft?.branchId).not.toBe(submitted.branchId);
    // One submitted draft at a time per member and workbook.
    const second = await post(ctx, 'mia', '/draft/submit', { name: 'Tea' });
    expect(second.status).toBe(409);
    expect((await errorOf(second)).message).toBe('errors.draft.alreadySubmitted');
    // Main is untouched until an admin approves.
    expect((await main(ctx)).revision).toBe(0);
  });

  it('lets only members submit, with a valid name', async () => {
    const ctx = await team();
    for (const who of ['alice', 'vic'] as const) {
      const res = await post(ctx, who, '/draft/submit', { name: 'Mine' });
      expect(res.status).toBe(403);
    }
    const none = await post(ctx, 'mia', '/draft/submit', { name: 'Mine' });
    expect(none.status).toBe(404);
    expect((await errorOf(none)).message).toBe('errors.draft.notFound');
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '9', 'op-a')]);
    for (const body of [{}, { name: '' }, { name: 'x', extra: 1 }]) {
      const res = await post(ctx, 'mia', '/draft/submit', body);
      expect(res.status).toBe(400);
    }
    const missing = await ctx.mia.request(
      '/workbooks/no-such-book/draft/submit',
      jsonMutation('POST', { name: 'Mine' }, nextKey()),
    );
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).message).toBe('errors.workbook.notFound');
  });
});

describe('reviewing drafts', () => {
  it('lists submitted drafts to admins only, never across workspaces', async () => {
    const ctx = await team();
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '9', 'op-a')]);
    const submitted = await submit(ctx);
    const list = await ctx.alice.request(`/workbooks/${ctx.id}/drafts`);
    expect(List.parse(await list.json()).data.drafts).toEqual([submitted]);
    for (const who of [ctx.mia, ctx.vic]) {
      expect((await who.request(`/workbooks/${ctx.id}/drafts`)).status).toBe(403);
      expect((await who.request(`/workbooks/${ctx.id}/drafts/${submitted.branchId}`)).status).toBe(
        403,
      );
    }
    // Bob is the admin of another workspace: he sees nothing of it.
    const other = await ctx.bob.request(`/workbooks/${ctx.id}/drafts`);
    expect(List.parse(await other.json()).data.drafts).toEqual([]);
    const detail = await ctx.bob.request(`/workbooks/${ctx.id}/drafts/${submitted.branchId}`);
    expect(detail.status).toBe(404);
    const approve = await post(ctx, 'bob', `/drafts/${submitted.branchId}/approve`, {
      baseRevision: 0,
      resolutions: [],
    });
    expect(approve.status).toBe(404);
    const reject = await post(ctx, 'bob', `/drafts/${submitted.branchId}/reject`, {});
    expect(reject.status).toBe(404);
    expect(ctx.workbooks.reviews.get(submitted.branchId)?.branch.status).toBe('submitted');
  });

  it('shows main, the merged result and no conflicts for a draft on the current main', async () => {
    const ctx = await team();
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '4', 'op-a')]);
    const submitted = await submit(ctx);
    const shown = await review(ctx, submitted.branchId);
    expect(shown.draft).toEqual(submitted);
    expect(shown.conflicts).toEqual([]);
    expect(cellValue(shown.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '2' });
    expect(cellValue(shown.merged, 'order-quantity-1')).toEqual({ type: 'number', value: '4' });
    // The merged view is recomputed: 4 x 3.5.
    expect(cellValue(shown.merged, 'order-total-1')).toMatchObject({ amount: '14' });
  });
});

describe('approving a draft', () => {
  it('applies the Changes to main in one new revision and logs them with author and name', async () => {
    const ctx = await team();
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '4', 'op-a'), setQuantity(2, '1', '3', 'op-b')]);
    const submitted = await submit(ctx);
    const res = await post(ctx, 'alice', `/drafts/${submitted.branchId}/approve`, {
      baseRevision: 0,
      resolutions: [],
      note: 'Thanks',
    });
    expect(res.status).toBe(200);
    const decision = Decision.parse(await res.json()).data;
    expect(decision).toMatchObject({
      revision: 1,
      draft: { status: 'approved', note: 'Thanks', mergedRevision: 1 },
    });
    const after = await main(ctx);
    expect(after.revision).toBe(1);
    expect(cellValue(after, 'order-quantity-1')).toEqual({ type: 'number', value: '4' });
    expect(cellValue(after, 'order-quantity-2')).toEqual({ type: 'number', value: '3' });
    expect(cellValue(after, 'order-total-1')).toMatchObject({ amount: '14' });
    expect(
      ctx.workbooks.log.map((e) => [e.revision, e.seq, e.operation.id, e.authorId, e.authorName]),
    ).toEqual([
      [1, 0, 'op-a', devUserId('mia@example.com'), 'Mia'],
      [1, 1, 'op-b', devUserId('mia@example.com'), 'Mia'],
    ]);
    expect(ctx.workbooks.log.map((e) => [e.branchId, e.branchName])).toEqual([
      [submitted.branchId, 'More coffee'],
      [submitted.branchId, 'More coffee'],
    ]);
    expect((await mine(ctx)).lastDecision).toMatchObject({
      status: 'approved',
      note: 'Thanks',
      mergedRevision: 1,
    });
    // Decided once: a second approval finds no submitted draft.
    const again = await post(ctx, 'alice', `/drafts/${submitted.branchId}/approve`, {
      baseRevision: 1,
      resolutions: [],
    });
    expect(again.status).toBe(404);
    expect((await errorOf(again)).message).toBe('errors.draft.notFound');
  });

  it('answers a moved main with a CONFLICT and needs an admin and a valid body', async () => {
    const ctx = await team();
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '4', 'op-a')]);
    const submitted = await submit(ctx);
    const path = `/drafts/${submitted.branchId}/approve`;
    const stale = await post(ctx, 'alice', path, { baseRevision: 3, resolutions: [] });
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toMatchObject({
      message: 'errors.workbook.revisionConflict',
      details: { revision: 0 },
    });
    for (const who of ['mia', 'vic'] as const) {
      expect((await post(ctx, who, path, { baseRevision: 0, resolutions: [] })).status).toBe(403);
    }
    expect((await post(ctx, 'alice', path, { baseRevision: 0 })).status).toBe(400);
    const unknown = await post(ctx, 'alice', '/drafts/no-such-draft/approve', {
      baseRevision: 0,
      resolutions: [],
    });
    expect(unknown.status).toBe(404);
    expect((await main(ctx)).revision).toBe(0);
  });

  it('is busy while the worker keeps writing values; the same key works once it stops', async () => {
    const ctx = await team();
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '4', 'op-a')]);
    const { branchId } = await submit(ctx);
    const path = `/drafts/${branchId}/approve`;
    const key = nextKey();
    ctx.workbooks.hooks.beforeSave = () => {
      const stored = ctx.workbooks.peek(ctx.id);
      if (stored !== undefined) stored.valuesVersion += 1;
    };
    const busy = await post(ctx, 'alice', path, { baseRevision: 0, resolutions: [] }, key);
    expect(busy.status).toBe(409);
    expect((await errorOf(busy)).message).toBe('errors.workbook.busy');
    ctx.workbooks.hooks.beforeSave = null;
    const retry = await post(ctx, 'alice', path, { baseRevision: 0, resolutions: [] }, key);
    expect(retry.status).toBe(200);
  });

  describe('with a cell main changed after the draft started', () => {
    /** Mia changes quantity 1 and 2; then Alice changes quantity 1 on main. */
    const conflicted = async () => {
      const ctx = await team();
      await edit(ctx, 'mia', 0, [
        setQuantity(1, '2', '9', 'op-a'),
        setQuantity(2, '1', '5', 'op-b'),
      ]);
      const submitted = await submit(ctx);
      await edit(ctx, 'alice', 0, [setQuantity(1, '2', '4', 'op-main')]);
      return { ctx, branchId: submitted.branchId };
    };

    it('lists the conflict per cell with both values and blocks approval until resolved', async () => {
      const { ctx, branchId } = await conflicted();
      const shown = await review(ctx, branchId);
      expect(shown.conflicts).toHaveLength(1);
      expect(shown.conflicts[0]).toMatchObject({
        key: Q1_KEY,
        reason: 'changedOnMain',
        operations: ['op-a'],
        draftPossible: true,
        editable: true,
        cells: [
          {
            cellId: 'order-quantity-1',
            tableName: 'Order',
            columnName: 'Quantity',
            mainValue: { type: 'number', value: '4' },
            draftValue: { type: 'number', value: '9' },
          },
        ],
      });
      // The changes without a conflict are in the merged view already.
      expect(cellValue(shown.merged, 'order-quantity-2')).toEqual({ type: 'number', value: '5' });
      expect(cellValue(shown.merged, 'order-quantity-1')).toEqual({ type: 'number', value: '4' });

      const path = `/drafts/${branchId}/approve`;
      const blocked = await post(ctx, 'alice', path, { baseRevision: 1, resolutions: [] });
      expect(blocked.status).toBe(409);
      expect(await errorOf(blocked)).toMatchObject({
        message: 'errors.draft.conflicts',
        details: { unresolved: 1 },
      });
      const wrong = await post(ctx, 'alice', path, {
        baseRevision: 1,
        resolutions: [{ key: 'cell:order:order-r9:order-quantity', choice: 'main' }],
      });
      expect(wrong.status).toBe(400);
      expect(await errorOf(wrong)).toMatchObject({
        message: 'errors.draft.resolutionInvalid',
        details: { reason: 'unknownConflict' },
      });
      expect((await main(ctx)).revision).toBe(1);
      expect(ctx.workbooks.reviews.get(branchId)?.branch.status).toBe('submitted');
    });

    it.each([
      ['main', { choice: 'main' }, '4'],
      ['draft', { choice: 'draft' }, '9'],
      ['edit', { choice: 'edit', value: { type: 'number', value: '7' } }, '7'],
    ])('approves with "keep %s"', async (_name, choice, expected) => {
      const { ctx, branchId } = await conflicted();
      const res = await post(ctx, 'alice', `/drafts/${branchId}/approve`, {
        baseRevision: 1,
        resolutions: [{ key: Q1_KEY, ...choice }],
      });
      expect(res.status).toBe(200);
      const after = await main(ctx);
      expect(after.revision).toBe(2);
      expect(cellValue(after, 'order-quantity-1')).toEqual({ type: 'number', value: expected });
      expect(cellValue(after, 'order-quantity-2')).toEqual({ type: 'number', value: '5' });
      expect(cellValue(after, 'order-total-1')).toMatchObject({
        amount: String(Number(expected) * 3.5),
      });
      const merged = ctx.workbooks.log.filter((e) => e.revision === 2);
      expect(merged.every((e) => e.branchId === branchId && e.authorName === 'Mia')).toBe(true);
    });

    it('refuses an approval that applies nothing', async () => {
      const ctx = await team();
      await edit(ctx, 'mia', 0, [setQuantity(1, '2', '9', 'op-a')]);
      const { branchId } = await submit(ctx);
      await edit(ctx, 'alice', 0, [setQuantity(1, '2', '4', 'op-main')]);
      const res = await post(ctx, 'alice', `/drafts/${branchId}/approve`, {
        baseRevision: 1,
        resolutions: [{ key: Q1_KEY, choice: 'main' }],
      });
      expect(res.status).toBe(400);
      expect((await errorOf(res)).message).toBe('errors.draft.nothingToApply');
    });
  });

  it('refuses a merge that creates a cycle', async () => {
    const ctx = await team();
    // Mia: quantity 2 reads line total 1. Alice: unit price 1 (read by line total 1) reads
    // quantity 2. Each is fine alone; together they are a cycle.
    await edit(ctx, 'mia', 0, [
      refSchema(
        'op-mia',
        {
          tableId: 'order',
          cellId: 'order-quantity-2',
          rowId: 'order-r2',
          columnId: 'order-quantity',
        },
        'order-total-1',
        'currency',
      ),
    ]);
    const { branchId } = await submit(ctx);
    await edit(ctx, 'alice', 0, [
      refSchema(
        'op-alice',
        { tableId: 'prices', cellId: 'prices-unit-1', rowId: 'prices-r1', columnId: 'prices-unit' },
        'order-quantity-2',
        'number',
      ),
    ]);
    const res = await post(ctx, 'alice', `/drafts/${branchId}/approve`, {
      baseRevision: 1,
      resolutions: [],
    });
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.message).toBe('errors.workbook.cycle');
    expect(JSON.stringify(error.details)).toContain('order-total-1');
    expect((await main(ctx)).revision).toBe(1);
  });

  it('refuses a merge that breaks a link', async () => {
    const ctx = await team();
    const prices = SEED_WORKBOOK.tables[0];
    const row = prices?.rows[0];
    if (prices === undefined || row === undefined) throw new Error('seed changed');
    // Mia removes the Coffee price row, which line total 1 reads.
    await edit(ctx, 'mia', 0, [
      {
        id: 'op-remove',
        at: AT,
        kind: 'removeRow',
        tableId: 'prices',
        row,
        index: 0,
        cells: prices.cells.filter((c) => c.rowId === row.id),
      },
    ]);
    const { branchId } = await submit(ctx);
    const res = await post(ctx, 'alice', `/drafts/${branchId}/approve`, {
      baseRevision: 0,
      resolutions: [],
    });
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.message).toBe('errors.draft.brokenLinks');
    expect(JSON.stringify(error.details)).toContain('order-total-1');
    expect((await main(ctx)).revision).toBe(0);
  });
});

describe('rejecting a draft', () => {
  it('discards only that draft, with the note; the author keeps their open draft', async () => {
    const ctx = await team();
    await edit(ctx, 'mia', 0, [setQuantity(1, '2', '9', 'op-a')]);
    const submitted = await submit(ctx);
    await edit(ctx, 'mia', 0, [setQuantity(2, '1', '5', 'op-b')]);
    const path = `/drafts/${submitted.branchId}/reject`;
    for (const who of ['mia', 'vic'] as const) {
      expect((await post(ctx, who, path, { note: 'no' })).status).toBe(403);
    }
    const res = await post(ctx, 'alice', path, { note: 'Not this week' });
    expect(res.status).toBe(200);
    expect(Summary.parse(await res.json()).data).toMatchObject({
      status: 'rejected',
      note: 'Not this week',
    });
    const now = await mine(ctx);
    expect(now).toMatchObject({
      submitted: null,
      open: { status: 'open', changes: 1 },
      lastDecision: { status: 'rejected', note: 'Not this week' },
    });
    expect((await main(ctx)).revision).toBe(0);
    // The member's view no longer has the rejected change.
    const view = Detail.parse(await (await ctx.mia.request(`/workbooks/${ctx.id}`)).json()).data;
    expect(cellValue(view.workbook, 'order-quantity-1')).toEqual({ type: 'number', value: '2' });
    expect(cellValue(view.workbook, 'order-quantity-2')).toEqual({ type: 'number', value: '5' });
    const again = await post(ctx, 'alice', path, {});
    expect(again.status).toBe(409);
    expect((await errorOf(again)).message).toBe('errors.draft.notSubmitted');
    const open = now.open?.branchId ?? '';
    const notSubmitted = await post(ctx, 'alice', `/drafts/${open}/reject`, {});
    expect((await errorOf(notSubmitted)).message).toBe('errors.draft.notSubmitted');
    const tooLong = await post(ctx, 'alice', path, { note: 'x'.repeat(1001) });
    expect(tooLong.status).toBe(400);
  });
});
