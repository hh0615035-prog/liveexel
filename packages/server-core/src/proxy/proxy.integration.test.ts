// The proxy against a real PostgreSQL database: the secret comes out of the vault into the
// request header only, its use goes to security_log, and every hop goes to request_log with host,
// path, status and error code. The network is faked (resolver and transport); the real transport
// has its own tests. Skipped unless TEST_DATABASE_URL is set; it refuses any database whose name
// does not end in "_test".
import { SecretRef } from '@livetables/contracts';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../actor.js';
import { createDatabase, type Database } from '../db/database.js';
import { sql } from '../db/sql.js';
import { runMigrations } from '../migrate.js';
import { SEED, SEED_ACTOR, seedDatabase } from '../seed.js';
import { vaultKeyringFromEnv } from '../vault/keyring.js';
import { createPostgresSecretVault } from '../vault/vault.js';
import { createPostgresProxy, type ProxyRateLimiter, type TransportRequest } from './index.js';

const url = process.env['TEST_DATABASE_URL'] ?? '';
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

const alice: Actor = SEED_ACTOR;
const bob: Actor = { userId: SEED.users[1].id, workspaceId: SEED.workspaces[1].id, role: 'admin' };

const keyring = vaultKeyringFromEnv({ SECRET_KEY_V1: randomBytes(32).toString('base64') });
const run = randomBytes(6).toString('hex');
const REF = SecretRef.parse(`proxy-it-${run}`);
const PLAINTEXT = `sk-proxy-${run}`;
const HOST = `proxy-it-${run}.example`;
const allowAll: ProxyRateLimiter = { consume: () => Promise.resolve({ allowed: true }) };

describe.skipIf(url === '')('proxy on PostgreSQL', () => {
  let db: Database;
  const sent: TransportRequest[] = [];

  beforeAll(async () => {
    const name = new URL(url).pathname.slice(1);
    if (!name.endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must name a database ending in "_test"');
    }
    db = createDatabase({ url });
    await runMigrations({ databaseUrl: url, log: quietLog });
    await seedDatabase(db);
    await createPostgresSecretVault(db, keyring).createSecret(alice, {
      id: REF,
      name: `Proxy ${run}`,
      value: PLAINTEXT,
    });
  });

  afterAll(async () => {
    await db.close();
  });

  const proxy = () =>
    createPostgresProxy(db, keyring, {
      limiters: { user: allowAll, workspace: allowAll },
      resolve: (hostname) =>
        Promise.resolve(hostname === HOST ? ['93.184.215.14'] : ['169.254.169.254']),
      transport: (request) => {
        sent.push(request);
        return Promise.resolve({
          status: 200,
          contentType: 'application/json',
          body: new TextEncoder().encode(
            JSON.stringify({ echo: request.headers['X-Key'] ?? null }),
          ),
        });
      },
    });

  const logged = async (host: string) =>
    db.query(sql`
      SELECT row_to_json(r)::text AS row FROM request_log r
      WHERE r.host = ${host} ORDER BY r.id`);

  it('injects the secret on the server, never echoes it, and logs host and path only', async () => {
    const result = await proxy().get(alice, {
      url: `https://${HOST}/v1/me?apikey=hidden`,
      secretRef: REF,
      headers: [{ name: 'X-Key', value: '{secret}' }],
    });
    expect(result).toMatchObject({ ok: true, status: 200, contentType: 'json' });
    expect(JSON.stringify(result)).not.toContain(PLAINTEXT);
    expect(sent.at(-1)?.headers).toEqual({ 'X-Key': PLAINTEXT });

    const rows = (await logged(HOST)).map((raw) => String((raw as { row: string }).row));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('"path":"/v1/me"');
    expect(rows[0]).toContain('"status":200');
    expect(rows[0]).not.toMatch(/apikey|hidden|X-Key|sk-proxy/);

    const [used] = await db.query(sql`
      SELECT detail::text AS detail FROM security_log
      WHERE workspace_id = ${alice.workspaceId} AND event = 'secret.used'
      ORDER BY id DESC LIMIT 1`);
    expect(String((used as { detail: string }).detail)).toContain(REF);
  });

  it('refuses another workspace secret', async () => {
    const before = sent.length;
    expect(await proxy().get(bob, { url: `https://${HOST}/v1/me`, secretRef: REF })).toEqual({
      ok: false,
      error: 'SECRET_NOT_FOUND',
    });
    expect(sent).toHaveLength(before);
  });

  it('logs a blocked address with its error code', async () => {
    const host = `blocked-${run}.example`;
    expect(await proxy().get(alice, { url: `https://${host}/latest/meta-data` })).toEqual({
      ok: false,
      error: 'BLOCKED_ADDRESS',
    });
    const rows = (await logged(host)).map((raw) => String((raw as { row: string }).row));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('"error_code":"BLOCKED_ADDRESS"');
    expect(rows[0]).toContain('"status":null');
  });
});
