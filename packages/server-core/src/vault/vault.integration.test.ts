// The secrets vault end to end against a real PostgreSQL database, with real AES-256-GCM: create
// through the vault, decrypt through secret access, rotate to a new key. It lives next to the
// vault because only these folders may import the decrypting code. Skipped unless
// TEST_DATABASE_URL is set; it refuses any database whose name does not end in "_test".
import { SecretRef } from '@livetables/contracts';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Actor } from '../actor.js';
import { createDatabase, type Database } from '../db/database.js';
import { sql } from '../db/sql.js';
import { runMigrations } from '../migrate.js';
import { createSecretRotationRepository } from '../repositories/secret-rotation.js';
import { createSecretRepository } from '../repositories/secrets.js';
import { createSecurityLogRepository } from '../repositories/security-log.js';
import { SEED, SEED_ACTOR, seedDatabase } from '../seed.js';
import { vaultKeyringFromEnv } from './keyring.js';
import { rotateSecretKeys } from './rotate.js';
import { createPostgresSecretAccess } from './secret-access.js';
import { createPostgresSecretVault } from './vault.js';

const url = process.env['TEST_DATABASE_URL'] ?? '';
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

const alice: Actor = SEED_ACTOR;
const bob: Actor = { userId: SEED.users[1].id, workspaceId: SEED.workspaces[1].id, role: 'admin' };
/** Bob claiming Alice's workspace: a forged or stale session. */
const forged: Actor = { ...bob, workspaceId: alice.workspaceId };

const keyText = () => randomBytes(32).toString('base64');
const KEY_1 = keyText();
const KEY_2 = keyText();
const v1 = vaultKeyringFromEnv({ SECRET_KEY_V1: KEY_1 });
const v2 = vaultKeyringFromEnv({ SECRET_KEY_V1: KEY_1, SECRET_KEY_V2: KEY_2 });
const onlyV2 = vaultKeyringFromEnv({ SECRET_KEY_V2: KEY_2 });

/** Ids unique to this run, so the test does not depend on what other tests left behind. */
const run = randomBytes(6).toString('hex');
const refOf = (name: string) => SecretRef.parse(`vault-it-${run}-${name}`);
const PLAINTEXT = `sk-live-${run}-plaintext`;

describe.skipIf(url === '')('secrets vault on PostgreSQL', () => {
  let db: Database;

  beforeAll(async () => {
    const name = new URL(url).pathname.slice(1);
    if (!name.endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must name a database ending in "_test"');
    }
    db = createDatabase({ url });
    await runMigrations({ databaseUrl: url, log: quietLog });
    await seedDatabase(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it('stores only ciphertext, and decrypts for one use in the same workspace', async () => {
    const id = refOf('api');
    const created = await createPostgresSecretVault(db, v1).createSecret(alice, {
      id,
      name: `API ${run}`,
      value: PLAINTEXT,
    });
    expect(created.status).toBe('created');
    expect(JSON.stringify(created)).not.toContain(PLAINTEXT);

    // The raw bytes, checked here: random ciphertext may hold any byte, 0x00 included, which
    // no text encoding in SQL accepts.
    const [raw] = await db.query(sql`
      SELECT key_version, ciphertext FROM secrets
      WHERE workspace_id = ${alice.workspaceId} AND id = ${id}`);
    const row = z.object({ key_version: z.int(), ciphertext: z.instanceof(Uint8Array) }).parse(raw);
    expect(row.key_version).toBe(1);
    expect(Buffer.from(row.ciphertext).toString('latin1')).not.toContain(PLAINTEXT);

    const access = createPostgresSecretAccess(db, v1);
    expect(await access.useSecret(alice, id)).toEqual({ status: 'ok', value: PLAINTEXT });
    expect(await access.useSecret(forged, id)).toEqual({ status: 'not_found' });
    expect(await access.useSecret(bob, id)).toEqual({ status: 'not_found' });
    const info = await createSecretRepository(db).getSecretInfo(alice, id);
    expect(info?.lastUsedAt).toBeInstanceOf(Date);

    const events = await createSecurityLogRepository(db).listSecurityEvents(alice);
    const mine = events.filter((e) => e.detail['ref'] === id).map((e) => e.event);
    expect(mine).toEqual(['secret.used', 'secret.created']);
    expect(JSON.stringify(events)).not.toContain(PLAINTEXT);
  });

  it('a row copied to another workspace does not decrypt there', async () => {
    const id = refOf('copied');
    await createPostgresSecretVault(db, v1).createSecret(alice, {
      id,
      name: `Copied ${run}`,
      value: PLAINTEXT,
    });
    await db.query(sql`
      INSERT INTO secrets (workspace_id, id, name, key_version, iv, ciphertext, auth_tag)
      SELECT ${bob.workspaceId}, id, name, key_version, iv, ciphertext, auth_tag FROM secrets
      WHERE workspace_id = ${alice.workspaceId} AND id = ${id}`);
    expect(await createPostgresSecretAccess(db, v1).useSecret(bob, id)).toEqual({
      status: 'unavailable',
      reason: 'tampered',
    });
  });

  it('replaces and deletes; a deleted secret cannot be used', async () => {
    const id = refOf('replaced');
    const vault = createPostgresSecretVault(db, v1);
    await vault.createSecret(alice, { id, name: `Replaced ${run}`, value: 'old value' });
    expect((await vault.replaceSecret(alice, id, 'new value')).status).toBe('replaced');
    const access = createPostgresSecretAccess(db, v1);
    expect(await access.useSecret(alice, id)).toEqual({ status: 'ok', value: 'new value' });
    expect((await vault.deleteSecret(alice, id)).status).toBe('deleted');
    expect(await access.useSecret(alice, id)).toEqual({ status: 'not_found' });
  });

  it('rotates to the new key: old keys are then not needed', async () => {
    const id = refOf('rotated');
    await createPostgresSecretVault(db, v1).createSecret(alice, {
      id,
      name: `Rotated ${run}`,
      value: PLAINTEXT,
    });
    expect(await createPostgresSecretAccess(db, onlyV2).useSecret(alice, id)).toEqual({
      status: 'unavailable',
      reason: 'key_missing',
    });

    const repository = createSecretRotationRepository(db);
    const report = await rotateSecretKeys({ repository, keyring: v2, batchSize: 2 });
    expect(report.currentVersion).toBe(2);
    expect(report.rotated).toBeGreaterThanOrEqual(2);
    expect(await createPostgresSecretAccess(db, onlyV2).useSecret(alice, id)).toEqual({
      status: 'ok',
      value: PLAINTEXT,
    });
    const again = await rotateSecretKeys({ repository, keyring: v2 });
    expect(again.rotated).toBe(0);
  });
});
