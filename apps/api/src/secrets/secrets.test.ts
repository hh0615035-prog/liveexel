import {
  CELL_SCHEMA_VERSION,
  CellSchema,
  CreatedWorkbook,
  DeletedSecret,
  SecretList,
  SecretSummary,
  WorkbookDetail,
  maxSecretValueLength,
  secretRefsOfWorkbook,
  successEnvelope,
  type Workbook,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { devUserId } from '../auth/identity.js';
import { devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { testApp } from '../testing/test-app.js';
import { IDEMPOTENT_REPLAY_HEADER } from '../workbooks/idempotent.js';
import { maxSecretBodyBytes } from './routes.js';

const Summary = successEnvelope(SecretSummary);
const List = successEnvelope(SecretList);
const Deleted = successEnvelope(DeletedSecret);
const Created = successEnvelope(CreatedWorkbook);
const Detail = successEnvelope(WorkbookDetail);

/** A value that must never come back from the API or reach a log. */
const VALUE = 'sk-live-PLAINTEXT-0123456789abcdef'; // secret-scan:allow made-up test value
const NEW_VALUE = 'sk-live-REPLACED-fedcba9876543210'; // secret-scan:allow made-up test value

/** Alice (admin) with Mia (member) and Vic (viewer) in her workspace; Bob has his own. */
const team = async () => {
  const logLines: string[] = [];
  const ctx = testApp({ logLines });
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
type Who = 'alice' | 'mia' | 'vic' | 'bob';

const createSecret = (
  ctx: Team,
  body: unknown = { name: 'Weather API', value: VALUE },
  key = 'secret-key-000000001',
  who: Who = 'alice',
) => ctx[who].request('/secrets', jsonMutation('POST', body, key));

const created = async (ctx: Team, name = 'Weather API', key = 'secret-key-000000001') => {
  const res = await createSecret(ctx, { name, value: VALUE }, key);
  expect(res.status).toBe(200);
  return Summary.parse(await res.json()).data;
};

/** Everything a client or an operator could see: response texts and every log line. */
const everythingSeen = (ctx: Team, texts: readonly string[]) =>
  [...texts, ...ctx.logLines, JSON.stringify(ctx.memory.events)].join('\n');

describe('POST /secrets', () => {
  it('stores the value encrypted and answers with metadata only', async () => {
    const ctx = await team();
    const res = await createSecret(ctx);
    expect(res.status).toBe(200);
    const text = await res.text();
    const summary = Summary.parse(JSON.parse(text)).data;
    expect(Object.keys(summary).sort()).toEqual([
      'createdAt',
      'id',
      'lastUsedAt',
      'name',
      'updatedAt',
    ]);
    expect(summary).toMatchObject({ name: 'Weather API', lastUsedAt: null });
    expect(text).not.toContain(VALUE);

    const [stored] = ctx.secrets.secrets;
    if (stored === undefined) throw new Error('nothing stored');
    expect(stored.sealed.keyVersion).toBe(1);
    expect(Buffer.from(stored.sealed.ciphertext).toString('latin1')).not.toContain(VALUE);
    expect(ctx.memory.events.map((e) => e.event)).toContain('secret.created');
    expect(ctx.memory.events.find((e) => e.event === 'secret.created')?.detail).toEqual({
      ref: summary.id,
      name: 'Weather API',
    });
    expect(everythingSeen(ctx, [text])).not.toContain(VALUE);
  });

  it('a retry with the same Idempotency-Key returns the same secret and stores one', async () => {
    const ctx = await team();
    const first = await created(ctx);
    const again = await createSecret(ctx);
    expect(again.status).toBe(200);
    expect(Summary.parse(await again.json()).data).toEqual(first);
    expect(ctx.secrets.secrets).toHaveLength(1);
    expect(ctx.memory.events.filter((e) => e.event === 'secret.created')).toHaveLength(1);

    const misuse = await createSecret(ctx, { name: 'Other', value: VALUE });
    expect(misuse.status).toBe(400);
    expect((await errorOf(misuse)).message).toBe('errors.idempotencyKey.reused');
  });

  it('refuses a second secret with the same name', async () => {
    const ctx = await team();
    await created(ctx);
    const res = await createSecret(ctx, undefined, 'secret-key-000000002');
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toBe('errors.secret.nameTaken');
  });

  it.each([
    ['no name', { value: VALUE }],
    ['a blank name', { name: '   ', value: VALUE }],
    ['an empty value', { name: 'A', value: '' }],
    ['a value over the limit', { name: 'A', value: 'x'.repeat(maxSecretValueLength + 1) }],
    ['another field', { name: 'A', value: VALUE, id: 'mine' }],
  ])('refuses %s', async (_label, body) => {
    const ctx = await team();
    const res = await createSecret(ctx, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.secret.invalid');
    expect(ctx.secrets.secrets).toEqual([]);
  });

  it('refuses a body over the size limit before reading it', async () => {
    const ctx = await team();
    const res = await createSecret(ctx, { name: 'A', value: 'x'.repeat(maxSecretBodyBytes) });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      message: 'errors.secret.tooLarge',
      details: { maxBytes: maxSecretBodyBytes },
    });
  });

  it('needs an Idempotency-Key', async () => {
    const ctx = await team();
    const res = await ctx.alice.request('/secrets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', value: VALUE }),
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.idempotencyKey.required');
  });

  it('refuses members and viewers', async () => {
    const ctx = await team();
    for (const who of ['mia', 'vic'] as const) {
      const res = await createSecret(ctx, undefined, `secret-key-${who}-0000001`, who);
      expect(res.status).toBe(403);
    }
    expect(ctx.secrets.secrets).toEqual([]);
  });
});

describe('GET /secrets', () => {
  it('lists metadata to every member, never a value; another workspace sees none', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    await created(ctx, 'Another API', 'secret-key-000000002');
    ctx.secrets.markUsed(ctx.ws, secret.id);
    const texts: string[] = [];
    for (const who of ['alice', 'mia', 'vic'] as const) {
      const res = await ctx[who].request('/secrets');
      expect(res.status).toBe(200);
      const text = await res.text();
      texts.push(text);
      const list = List.parse(JSON.parse(text)).data.secrets;
      expect(list.map((s) => s.name)).toEqual(['Another API', 'Weather API']);
      expect(list[1]?.lastUsedAt).not.toBeNull();
    }
    const bob = await ctx.bob.request('/secrets');
    expect(List.parse(await bob.json()).data.secrets).toEqual([]);
    expect(everythingSeen(ctx, texts)).not.toContain(VALUE);
  });
});

describe('PUT /secrets/:id', () => {
  it('replaces the value, keeps the name and id, and logs it', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const before = ctx.secrets.secrets[0]?.sealed;
    ctx.clock.ms += 60_000;
    const res = await ctx.alice.request(
      `/secrets/${secret.id}`,
      jsonMutation('PUT', { value: NEW_VALUE }, 'replace-key-00000001'),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    const replaced = Summary.parse(JSON.parse(text)).data;
    expect(replaced).toMatchObject({ id: secret.id, name: secret.name });
    expect(replaced.updatedAt > secret.updatedAt).toBe(true);
    expect(ctx.secrets.secrets[0]?.sealed).not.toEqual(before);
    expect(ctx.memory.events.find((e) => e.event === 'secret.replaced')?.detail).toEqual({
      ref: secret.id,
      name: secret.name,
    });
    expect(everythingSeen(ctx, [text])).not.toContain(NEW_VALUE);
  });

  it('refuses members and viewers; IDOR: another workspace gets 404', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const before = ctx.secrets.secrets[0]?.sealed;
    const put = (who: Who) =>
      ctx[who].request(
        `/secrets/${secret.id}`,
        jsonMutation('PUT', { value: NEW_VALUE }, `replace-key-${who}-00001`),
      );
    expect((await put('mia')).status).toBe(403);
    expect((await put('vic')).status).toBe(403);
    const bob = await put('bob');
    expect(bob.status).toBe(404);
    expect((await errorOf(bob)).message).toBe('errors.secret.notFound');
    expect(ctx.secrets.secrets[0]?.sealed).toBe(before);
    expect(ctx.memory.events.map((e) => e.event)).not.toContain('secret.replaced');
  });

  it('refuses a body with a name (the name stays)', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const res = await ctx.alice.request(
      `/secrets/${secret.id}`,
      jsonMutation('PUT', { name: 'New', value: NEW_VALUE }, 'replace-key-00000001'),
    );
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.secret.invalid');
  });
});

describe('DELETE /secrets/:id', () => {
  it('deletes and logs it; a retry gets the stored response', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const del = () =>
      ctx.alice.request(
        `/secrets/${secret.id}`,
        jsonMutation('DELETE', undefined, 'del-key-000000001'),
      );
    const res = await del();
    expect(res.status).toBe(200);
    expect(Deleted.parse(await res.json()).data).toEqual({ id: secret.id, deleted: true });
    expect(ctx.secrets.secrets).toEqual([]);
    expect(ctx.memory.events.find((e) => e.event === 'secret.deleted')?.detail).toEqual({
      ref: secret.id,
      name: secret.name,
    });
    const again = await del();
    expect(again.status).toBe(200);
    expect(again.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe('true');
    expect(ctx.memory.events.filter((e) => e.event === 'secret.deleted')).toHaveLength(1);
  });

  it('refuses members and viewers; IDOR: another workspace gets 404', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const del = (who: Who) =>
      ctx[who].request(
        `/secrets/${secret.id}`,
        jsonMutation('DELETE', undefined, `del-key-${who}-0000001`),
      );
    expect((await del('mia')).status).toBe(403);
    expect((await del('vic')).status).toBe(403);
    expect((await del('bob')).status).toBe(404);
    expect(ctx.secrets.secrets).toHaveLength(1);
  });
});

// Blocks hold only a secretRef. Save checks and import stripping, through the workbook routes.
const httpGetSchema = (secretRef: string) => ({
  schemaVersion: CELL_SCHEMA_VERSION,
  nodes: [
    {
      id: 'fetch',
      kind: 'httpGet',
      kindVersion: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'any' }],
      config: { urlTemplate: 'https://api.example.com/rate', cacheTtlSeconds: 60, secretRef },
    },
  ],
  edges: [],
});

const NOTES_CELL = {
  tableId: 'order',
  cellId: 'order-quantity-1',
  rowId: 'order-r1',
  columnId: 'order-quantity',
};

const createSeed = async (ctx: Team, workbook: unknown = SEED_WORKBOOK) => {
  const res = await ctx.alice.request(
    '/workbooks',
    jsonMutation('POST', workbook, 'wb-key-0000000001'),
  );
  expect(res.status).toBe(200);
  return Created.parse(await res.json()).data.id;
};

const load = async (ctx: Team, id: string): Promise<Workbook> =>
  Detail.parse(await (await ctx.alice.request(`/workbooks/${id}`)).json()).data.workbook;

const setSchema = (ctx: Team, id: string, revision: number, secretRef: string, key: string) =>
  ctx.alice.request(
    `/workbooks/${id}/operations`,
    jsonMutation(
      'POST',
      {
        baseRevision: revision,
        operations: [
          {
            id: `op-${key}`,
            at: '2026-01-01T00:00:00Z',
            kind: 'setCellSchema',
            cell: NOTES_CELL,
            presence: 'existing',
            from: null,
            to: httpGetSchema(secretRef),
          },
        ],
      },
      key,
    ),
  );

describe('secretRefs in workbooks', () => {
  it('a save may refer to a secret of its own workspace', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const id = await createSeed(ctx);
    const res = await setSchema(ctx, id, 0, secret.id, 'ops-key-0000000001');
    expect(res.status).toBe(200);
    expect(secretRefsOfWorkbook(await load(ctx, id))).toEqual([secret.id]);
  });

  it("refuses a save that refers to another workspace's secret or to none", async () => {
    const ctx = await team();
    const id = await createSeed(ctx);
    const bobs = await ctx.bob.request(
      '/secrets',
      jsonMutation('POST', { name: 'Bob API', value: VALUE }, 'bob-secret-00000001'),
    );
    const bobSecret = Summary.parse(await bobs.json()).data;
    for (const [ref, key] of [
      [bobSecret.id, 'ops-key-0000000001'],
      ['sec_made_up', 'ops-key-0000000002'],
    ] as const) {
      const res = await setSchema(ctx, id, 0, ref, key);
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatchObject({
        message: 'errors.workbook.unknownSecretRef',
        details: { secretRefs: [ref] },
      });
    }
    const workbook = await load(ctx, id);
    expect(workbook.revision).toBe(0);
    expect(secretRefsOfWorkbook(workbook)).toEqual([]);
  });

  it('a deleted secret does not block other edits of the workbook', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const id = await createSeed(ctx);
    expect((await setSchema(ctx, id, 0, secret.id, 'ops-key-0000000001')).status).toBe(200);
    await ctx.alice.request(
      `/secrets/${secret.id}`,
      jsonMutation('DELETE', undefined, 'del-key-000000001'),
    );
    const order = (await load(ctx, id)).tables.find((t) => t.id === 'order');
    if (order === undefined) throw new Error('seed changed');
    const res = await ctx.alice.request(
      `/workbooks/${id}/operations`,
      jsonMutation(
        'POST',
        {
          baseRevision: 1,
          operations: [
            {
              id: 'op-rename',
              at: '2026-01-01T00:00:00Z',
              kind: 'renameTable',
              tableId: 'order',
              from: order.name,
              to: 'Renamed',
            },
          ],
        },
        'ops-key-0000000002',
      ),
    );
    expect(res.status).toBe(200);
  });

  it('strips every secretRef from a workbook created from outside (import)', async () => {
    const ctx = await team();
    const secret = await created(ctx);
    const upload: Workbook = structuredClone(SEED_WORKBOOK);
    const cell = upload.tables[0]?.cells[0];
    if (cell === undefined) throw new Error('seed changed');
    const withRef = { ...upload };
    const table = withRef.tables[0];
    if (table === undefined) throw new Error('seed changed');
    table.cells[0] = { ...cell, schema: CellSchema.parse(httpGetSchema(secret.id)) };
    expect(secretRefsOfWorkbook(withRef)).toEqual([secret.id]);

    const id = await createSeed(ctx, withRef);
    const stored = await load(ctx, id);
    expect(secretRefsOfWorkbook(stored)).toEqual([]);
    const node = stored.tables[0]?.cells.find((c) => c.id === cell.id)?.schema?.nodes[0];
    expect(node).toMatchObject({ kind: 'httpGet', config: { needsSecret: true } });
  });
});
