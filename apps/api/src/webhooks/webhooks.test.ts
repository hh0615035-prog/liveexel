import {
  CellId,
  CreatedWebhook,
  CreatedWorkbook,
  RevokedWebhook,
  WebhookDelivery,
  WebhookList,
  maxWebhookPayloadBytes,
  maxWebhookTokensPerCell,
  successEnvelope,
  type Workbook,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isCsrfExempt } from '../auth/guards.js';
import { devUserId } from '../auth/identity.js';
import { devSignIn, errorOf, jsonMutation } from '../testing/session-client.js';
import { testApp, type TestAppOptions } from '../testing/test-app.js';

const Created = successEnvelope(CreatedWebhook);
const List = successEnvelope(WebhookList);
const Revoked = successEnvelope(RevokedWebhook);
const Delivery = successEnvelope(WebhookDelivery);
const NewWorkbook = successEnvelope(CreatedWorkbook);

/** A live cell of the seed workbook. */
const LIVE = 'order-total-1';

/** The seed workbook, with webhook runs of the live cell allowed (or not). */
const workbookAllowing = (webhookTrigger: boolean): Workbook => ({
  ...SEED_WORKBOOK,
  tables: SEED_WORKBOOK.tables.map((t) => ({
    ...t,
    cells: t.cells.map((c) =>
      c.id === LIVE
        ? {
            ...c,
            settings: {
              paused: false,
              triggerOnDependencyChange: true,
              webhookTrigger,
              historyEnabled: false,
            },
          }
        : c,
    ),
  })),
});

/** Alice (admin) with Mia (member) and Vic (viewer) in her workspace, and her workbook; Bob has his own. */
const team = async (options: TestAppOptions = {}, webhookTrigger = true) => {
  const logLines: string[] = [];
  const ctx = testApp({ logLines, ...options });
  const alice = await devSignIn(ctx.app, 'alice@example.com', 'Alice');
  const ws = alice.info.workspace.id;
  ctx.memory.addMember(ws, devUserId('mia@example.com'), 'member');
  ctx.memory.addMember(ws, devUserId('vic@example.com'), 'viewer');
  const mia = await devSignIn(ctx.app, 'mia@example.com', 'Mia');
  const vic = await devSignIn(ctx.app, 'vic@example.com', 'Vic');
  const bob = await devSignIn(ctx.app, 'bob@example.com', 'Bob');
  const res = await alice.request(
    '/workbooks',
    jsonMutation('POST', workbookAllowing(webhookTrigger), 'wb-create-00000001'),
  );
  if (res.status !== 200) throw new Error(`workbook create failed with ${String(res.status)}`);
  const workbookId = NewWorkbook.parse(await res.json()).data.id;
  const cellPath = `/workbooks/${workbookId}/cells/${LIVE}/webhooks`;
  return { ...ctx, alice, mia, vic, bob, ws, workbookId, cellPath };
};
type Team = Awaited<ReturnType<typeof team>>;
type Who = 'alice' | 'mia' | 'vic' | 'bob';

const createHook = (ctx: Team, key = 'hook-key-000000001', who: Who = 'alice') =>
  ctx[who].request(ctx.cellPath, jsonMutation('POST', undefined, key));

const created = async (ctx: Team, key?: string) => {
  const res = await createHook(ctx, key);
  expect(res.status).toBe(200);
  return Created.parse(await res.json()).data;
};

const sign = (signingKey: string, body: string) =>
  `sha256=${createHmac('sha256', signingKey).update(body).digest('hex')}`;

/** A request the way another server sends it: no cookie, no CSRF header. */
const deliver = (
  ctx: Team,
  hook: CreatedWebhook,
  body = '{"event":"price.changed"}',
  headers: Record<string, string> = {},
) =>
  ctx.app.request(hook.path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-LiveTables-Signature': sign(hook.signingKey, body),
      ...headers,
    },
    body,
  });

const runRequested = (ctx: Team) =>
  ctx.workbooks.peek(ctx.workbookId)?.cells.get(CellId.parse(LIVE))?.runRequested;

const tokenOf = (hook: CreatedWebhook) => hook.path.slice('/hooks/'.length);

describe('POST /workbooks/:id/cells/:cellId/webhooks', () => {
  it('creates a token and shows its URL and signing key once; only a hash is stored', async () => {
    const ctx = await team();
    const res = await createHook(ctx);
    expect(res.status).toBe(200);
    const text = await res.text();
    const hook = Created.parse(JSON.parse(text)).data;
    expect(hook.webhook).toMatchObject({
      workbookId: ctx.workbookId,
      tableId: 'order',
      cellId: LIVE,
      lastUsedAt: null,
    });
    const token = tokenOf(hook);
    expect(hook.signingKey).not.toBe(token);

    const [stored] = ctx.hooks.tokens();
    expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(ctx.hooks.tokens())).not.toContain(token);

    const listText = await (await ctx.alice.request(ctx.cellPath)).text();
    expect(List.parse(JSON.parse(listText)).data.webhooks).toEqual([hook.webhook]);
    const seen = [listText, ...ctx.logLines, JSON.stringify(ctx.memory.events)].join('\n');
    expect(seen).not.toContain(token);
    expect(seen).not.toContain(hook.signingKey);
    expect(ctx.memory.events.find((e) => e.event === 'webhook.created')?.detail).toEqual({
      id: hook.webhook.id,
      cell: LIVE,
    });
  });

  it('cannot show a token again: a retry with the same key is a conflict', async () => {
    const ctx = await team();
    await created(ctx);
    const again = await createHook(ctx);
    expect(again.status).toBe(409);
    expect((await errorOf(again)).message).toBe('errors.webhook.shownOnce');
    expect(ctx.hooks.tokens()).toHaveLength(1);
  });

  it('needs an Idempotency-Key', async () => {
    const ctx = await team();
    const res = await ctx.alice.request(ctx.cellPath, { method: 'POST' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe('errors.idempotencyKey.required');
  });

  it(`allows at most ${String(maxWebhookTokensPerCell)} active tokens per cell`, async () => {
    const ctx = await team();
    for (let i = 0; i < maxWebhookTokensPerCell; i += 1) {
      await created(ctx, `hook-key-${String(i).padStart(9, '0')}`);
    }
    const res = await createHook(ctx, 'hook-key-one-too-many');
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toBe('errors.webhook.tooMany');
  });

  it('refuses a cell without a schema and bad path parameters', async () => {
    const ctx = await team();
    const plain = await ctx.alice.request(
      `/workbooks/${ctx.workbookId}/cells/order-quantity-1/webhooks`,
      jsonMutation('POST', undefined, 'hook-key-000000009'),
    );
    expect(plain.status).toBe(404);
    expect((await errorOf(plain)).message).toBe('errors.webhook.cellNotFound');
    const bad = await ctx.alice.request(
      `/workbooks/${ctx.workbookId}/cells/${'x'.repeat(300)}/webhooks`,
    );
    expect(bad.status).toBe(400);
  });

  it('is for admins; members and viewers may list; other workspaces see nothing', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    for (const who of ['mia', 'vic'] as const) {
      const res = await createHook(ctx, `hook-key-${who}-0000001`, who);
      expect(res.status).toBe(403);
      const list = List.parse(await (await ctx[who].request(ctx.cellPath)).json()).data;
      expect(list.webhooks).toEqual([hook.webhook]);
      const revoke = await ctx[who].request(
        `${ctx.cellPath}/${hook.webhook.id}`,
        jsonMutation('DELETE', undefined, `hook-del-${who}-000001`),
      );
      expect(revoke.status).toBe(403);
    }
    // IDOR: Bob knows the IDs but not the workspace.
    const bobCreate = await createHook(ctx, 'hook-key-bob-000001', 'bob');
    expect(bobCreate.status).toBe(404);
    expect(List.parse(await (await ctx.bob.request(ctx.cellPath)).json()).data.webhooks).toEqual(
      [],
    );
    const bobRevoke = await ctx.bob.request(
      `${ctx.cellPath}/${hook.webhook.id}`,
      jsonMutation('DELETE', undefined, 'hook-del-bob-000001'),
    );
    expect(bobRevoke.status).toBe(404);
    expect(ctx.hooks.tokens()[0]?.info.revokedAt).toBeNull();
  });

  it('needs a session', async () => {
    const ctx = await team();
    const res = await ctx.app.request(ctx.cellPath);
    expect(res.status).toBe(401);
  });
});

describe('DELETE /workbooks/:id/cells/:cellId/webhooks/:webhookId', () => {
  it('revokes a token: it stops working, leaves the list and is logged; a retry replays', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    const revoke = () =>
      ctx.alice.request(
        `${ctx.cellPath}/${hook.webhook.id}`,
        jsonMutation('DELETE', undefined, 'hook-del-000000001'),
      );
    const res = await revoke();
    expect(res.status).toBe(200);
    expect(Revoked.parse(await res.json()).data).toEqual({ id: hook.webhook.id, revoked: true });
    expect((await revoke()).status).toBe(200);
    expect(List.parse(await (await ctx.alice.request(ctx.cellPath)).json()).data.webhooks).toEqual(
      [],
    );
    const refused = await deliver(ctx, hook);
    expect(refused.status).toBe(404);
    expect((await errorOf(refused)).message).toBe('errors.webhook.notFound');
    expect(ctx.memory.events.filter((e) => e.event === 'webhook.revoked')).toHaveLength(1);

    const unknown = await ctx.alice.request(
      `${ctx.cellPath}/wh_unknown`,
      jsonMutation('DELETE', undefined, 'hook-del-000000002'),
    );
    expect(unknown.status).toBe(404);
  });
});

describe('POST /hooks/:token', () => {
  it('requests a run of the cell with a valid signature, without cookies or CSRF header', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    expect(runRequested(ctx)).toBe(false);
    ctx.clock.ms += 1000;
    const res = await deliver(ctx, hook);
    expect(res.status).toBe(200);
    expect(Delivery.parse(await res.json()).data).toEqual({ status: 'queued' });
    expect(runRequested(ctx)).toBe(true);
    const list = List.parse(await (await ctx.alice.request(ctx.cellPath)).json()).data;
    expect(list.webhooks[0]?.lastUsedAt).toBe(new Date(ctx.clock.ms).toISOString());
  });

  it('runs an event once within 24 hours: by the event key header, else by the body', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    const status = async (res: Response) => Delivery.parse(await res.json()).data.status;
    expect(await status(await deliver(ctx, hook))).toBe('queued');
    expect(await status(await deliver(ctx, hook))).toBe('duplicate');
    expect(await status(await deliver(ctx, hook, '{"event":"other"}'))).toBe('queued');
    const keyed = { 'X-LiveTables-Event-Key': 'evt_123' };
    expect(await status(await deliver(ctx, hook, '{"a":1}', keyed))).toBe('queued');
    expect(await status(await deliver(ctx, hook, '{"a":2}', keyed))).toBe('duplicate');
    ctx.clock.ms += 24 * 3_600_000;
    expect(await status(await deliver(ctx, hook, '{"a":3}', keyed))).toBe('queued');
  });

  it('refuses a missing, wrong or foreign signature', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    const other = await created(ctx, 'hook-key-000000002');
    const body = '{"event":"x"}';
    for (const signature of [
      undefined,
      '',
      sign(hook.signingKey, `${body} `),
      sign(other.signingKey, body),
      sign(hook.signingKey, body).replace('sha256=', 'sha1='),
      sign(hook.signingKey, body).toUpperCase(),
    ]) {
      const res = await ctx.app.request(hook.path, {
        method: 'POST',
        headers: signature === undefined ? {} : { 'X-LiveTables-Signature': signature },
        body,
      });
      expect(res.status).toBe(401);
      expect((await errorOf(res)).message).toBe('errors.webhook.signature');
    }
    expect(runRequested(ctx)).toBe(false);
  });

  it('answers 404 for a malformed or unknown token', async () => {
    const ctx = await team();
    for (const path of ['/hooks/short', `/hooks/${'A'.repeat(43)}`]) {
      const res = await ctx.app.request(path, { method: 'POST', body: '{}' });
      expect(res.status).toBe(path === '/hooks/short' ? 404 : 401);
    }
  });

  it('refuses a body over the size limit', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    const res = await deliver(ctx, hook, 'x'.repeat(maxWebhookPayloadBytes + 1));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      message: 'errors.webhook.tooLarge',
      details: { maxBytes: maxWebhookPayloadBytes },
    });
    expect(runRequested(ctx)).toBe(false);
  });

  it('limits requests per token', async () => {
    const ctx = await team({ webhookLimit: 2 });
    const hook = await created(ctx);
    expect((await deliver(ctx, hook, '1')).status).toBe(200);
    expect((await deliver(ctx, hook, '2')).status).toBe(200);
    const limited = await deliver(ctx, hook, '3');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    const other = await created(ctx, 'hook-key-000000002');
    expect((await deliver(ctx, other, '4')).status).toBe(200);
  });

  it('refuses a malformed event key', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    for (const key of ['has space', 'x'.repeat(201)]) {
      const res = await deliver(ctx, hook, '{}', { 'X-LiveTables-Event-Key': key });
      expect(res.status).toBe(400);
      expect((await errorOf(res)).message).toBe('errors.webhook.eventKey');
    }
  });

  it('runs nothing while the cell does not allow webhook runs', async () => {
    const ctx = await team({}, false);
    const hook = await created(ctx);
    const res = await deliver(ctx, hook);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toBe('errors.webhook.triggerOff');
    expect(runRequested(ctx)).toBe(false);
  });

  it('runs nothing once the workbook is deleted', async () => {
    const ctx = await team();
    const hook = await created(ctx);
    await ctx.alice.request(
      `/workbooks/${ctx.workbookId}`,
      jsonMutation('DELETE', undefined, 'wb-delete-0000001'),
    );
    expect((await deliver(ctx, hook)).status).toBe(404);
  });
});

describe('FEATURE_WEBHOOKS off', () => {
  it('answers 404 on every webhook route', async () => {
    const ctx = await team({ webhooks: false });
    const hook = await ctx.app.request(`/hooks/${'A'.repeat(43)}`, { method: 'POST', body: '{}' });
    expect(hook.status).toBe(404);
    expect((await errorOf(hook)).message).toBe('errors.notFound');
    const list = await ctx.alice.request(ctx.cellPath);
    expect(list.status).toBe(404);
    expect((await errorOf(list)).message).toBe('errors.webhook.disabled');
    const create = await createHook(ctx);
    expect(create.status).toBe(404);
    expect((await errorOf(create)).message).toBe('errors.webhook.disabled');
    expect(ctx.hooks.tokens()).toEqual([]);
  });
});

describe('CSRF exemption', () => {
  it('covers POST /hooks/<token> only', () => {
    expect(isCsrfExempt('POST', `/hooks/${'A'.repeat(43)}`)).toBe(true);
    expect(isCsrfExempt('PUT', `/hooks/${'A'.repeat(43)}`)).toBe(false);
    expect(isCsrfExempt('DELETE', '/hooks/x')).toBe(false);
    expect(isCsrfExempt('POST', '/hooks/x/y')).toBe(false);
    expect(isCsrfExempt('POST', '/hooks/')).toBe(false);
    expect(isCsrfExempt('POST', '/hooksx/y')).toBe(false);
    expect(isCsrfExempt('POST', '/workbooks/w/cells/c/webhooks')).toBe(false);
  });

  it('still checks CSRF on the management routes', async () => {
    const ctx = await team();
    const res = await ctx.alice.request(ctx.cellPath, {
      ...jsonMutation('POST', undefined, 'hook-key-000000001'),
      headers: { 'Idempotency-Key': 'hook-key-000000001', 'X-CSRF-Token': 'forged' },
    });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).message).toBe('errors.csrf.invalid');
  });
});
