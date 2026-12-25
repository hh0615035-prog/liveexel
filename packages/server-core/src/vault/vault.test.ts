// The secrets vault without a database: fakes stand in for the repositories. The real queries
// run against PostgreSQL in db.integration.test.ts.
import {
  EnvValidationError,
  SecretRef,
  UserId,
  WorkspaceId,
  type Role,
} from '@livetables/contracts';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../actor.js';
import type {
  OutdatedSecret,
  RotationCursor,
  SecretRotationRepository,
} from '../repositories/secret-rotation.js';
import type { SealedSecret, SecretInfo } from '../repositories/secrets.js';
import type { SecurityDetail } from '../repositories/security-log.js';
import { vaultKeyringFromEnv, vaultKeyringOf, type VaultKeyring } from './keyring.js';
import { SecretUnavailableError, openSecret } from './open.js';
import { rotateSecretKeys } from './rotate.js';
import { GCM_NONCE_BYTES, GCM_TAG_BYTES, sealSecret } from './seal.js';
import { createSecretAccess } from './secret-access.js';
import { createSecretVault } from './vault.js';

const keyText = () => randomBytes(32).toString('base64url');
const KEY_1 = keyText();
const KEY_2 = keyText();
const v1: VaultKeyring = vaultKeyringFromEnv({ SECRET_KEY_V1: KEY_1 });
const v2: VaultKeyring = vaultKeyringFromEnv({ SECRET_KEY_V1: KEY_1, SECRET_KEY_V2: KEY_2 });
const onlyV2: VaultKeyring = vaultKeyringFromEnv({ SECRET_KEY_V2: KEY_2 });

const PLAINTEXT = 'sk-live-0123456789-plaintext';
const here = { workspaceId: 'ws-a', secretId: 'sec-1' };

const actor = (role: Role = 'admin'): Actor => ({
  userId: UserId.parse('user-a'),
  workspaceId: WorkspaceId.parse('ws-a'),
  role,
});

const bytes = (data: Uint8Array) => Buffer.from(data).toString('hex');
const flipFirst = (data: Uint8Array): Uint8Array => {
  const copy = Uint8Array.from(data);
  copy[0] = (copy[0] ?? 0) ^ 1;
  return copy;
};
const reasonOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof SecretUnavailableError) return error.reason;
    throw error;
  }
  return 'opened';
};

describe('keyring', () => {
  it('uses the highest key version for new secrets', () => {
    expect(v1.current).toBe(1);
    expect(v2.current).toBe(2);
    expect(v2.keys.get(1)).toHaveLength(32);
  });

  it('accepts base64 and base64url', () => {
    const raw = randomBytes(32);
    const a = vaultKeyringFromEnv({ SECRET_KEY_V1: raw.toString('base64') });
    const b = vaultKeyringFromEnv({ SECRET_KEY_V1: raw.toString('base64url') });
    expect(bytes(a.keys.get(1) ?? new Uint8Array())).toBe(bytes(raw));
    expect(bytes(b.keys.get(1) ?? new Uint8Array())).toBe(bytes(raw));
  });

  it('refuses missing or malformed keys without printing them', () => {
    expect(() => vaultKeyringFromEnv({})).toThrow(EnvValidationError);
    expect(() => vaultKeyringFromEnv({ SECRET_KEY_V1: 'short' })).toThrow(/SECRET_KEY_V1/);
    expect(() => vaultKeyringFromEnv({ SECRET_KEY_V1: 'short' })).not.toThrow(/short/);
    expect(() => vaultKeyringOf({ current: 3, keys: new Map([[1, KEY_1]]) })).toThrow(RangeError);
  });
});

describe('sealSecret and openSecret (AES-256-GCM)', () => {
  it('round-trips under the current key, with a 12-byte nonce and a 16-byte tag', () => {
    const sealed = sealSecret(v1, PLAINTEXT, here);
    expect(sealed.keyVersion).toBe(1);
    expect(sealed.iv).toHaveLength(GCM_NONCE_BYTES);
    expect(sealed.authTag).toHaveLength(GCM_TAG_BYTES);
    expect(Buffer.from(sealed.ciphertext).toString('utf8')).not.toContain('plaintext');
    expect(openSecret(v1, sealed, here)).toBe(PLAINTEXT);
  });

  it('uses a fresh nonce every time: the same value seals differently', () => {
    const seals = Array.from({ length: 20 }, () => sealSecret(v1, PLAINTEXT, here));
    expect(new Set(seals.map((s) => bytes(s.iv))).size).toBe(20);
    expect(new Set(seals.map((s) => bytes(s.ciphertext))).size).toBe(20);
  });

  it('keeps any characters', () => {
    const value = 'Ключ 🔑 clé\n\t"quoted"';
    expect(openSecret(v1, sealSecret(v1, value, here), here)).toBe(value);
  });

  it('refuses changed bytes and sealed bytes moved to another secret or workspace', () => {
    const sealed = sealSecret(v1, PLAINTEXT, here);
    const changed: SealedSecret[] = [
      { ...sealed, ciphertext: flipFirst(sealed.ciphertext) },
      { ...sealed, authTag: flipFirst(sealed.authTag) },
      { ...sealed, iv: flipFirst(sealed.iv) },
      { ...sealed, iv: sealed.iv.slice(1) },
      { ...sealed, authTag: sealed.authTag.slice(4) },
    ];
    for (const bad of changed) expect(reasonOf(() => openSecret(v1, bad, here))).toBe('tampered');
    expect(reasonOf(() => openSecret(v1, sealed, { ...here, secretId: 'sec-2' }))).toBe('tampered');
    expect(reasonOf(() => openSecret(v1, sealed, { ...here, workspaceId: 'ws-b' }))).toBe(
      'tampered',
    );
  });

  it('refuses a key version that is not set, and the wrong key under a version', () => {
    const sealed = sealSecret(v1, PLAINTEXT, here);
    expect(reasonOf(() => openSecret(onlyV2, sealed, here))).toBe('key_missing');
    const swapped = vaultKeyringFromEnv({ SECRET_KEY_V1: KEY_2 });
    expect(reasonOf(() => openSecret(swapped, sealed, here))).toBe('tampered');
  });

  it('never puts the plaintext into the error', () => {
    const sealed = sealSecret(v1, PLAINTEXT, here);
    try {
      openSecret(v1, { ...sealed, authTag: flipFirst(sealed.authTag) }, here);
    } catch (error) {
      expect(String(error)).not.toContain(PLAINTEXT);
      expect(JSON.stringify(error)).not.toContain(PLAINTEXT);
    }
  });
});

/** In-memory secrets of one workspace, with the repository rules the vault relies on. */
const fakeSecrets = () => {
  const rows = new Map<string, { info: SecretInfo; sealed: SealedSecret }>();
  const events: { event: string; detail: SecurityDetail }[] = [];
  const now = new Date('2026-12-25T10:00:00Z');
  const isAdmin = (who: Actor) => who.role === 'admin';
  const repository = {
    createSecret: (who: Actor, input: { id: SecretRef; name: string; sealed: SealedSecret }) => {
      if (!isAdmin(who)) return Promise.resolve({ status: 'forbidden' as const });
      const existing = rows.get(input.id);
      if (existing !== undefined) {
        return Promise.resolve({ status: 'id_taken' as const, secret: existing.info });
      }
      if ([...rows.values()].some((row) => row.info.name === input.name)) {
        return Promise.resolve({ status: 'name_taken' as const });
      }
      const info: SecretInfo = {
        id: input.id,
        name: input.name,
        keyVersion: input.sealed.keyVersion,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: null,
      };
      rows.set(input.id, { info, sealed: input.sealed });
      return Promise.resolve({ status: 'created' as const, secret: info });
    },
    replaceSecretValue: (who: Actor, id: SecretRef, sealed: SealedSecret) => {
      if (!isAdmin(who)) return Promise.resolve({ status: 'forbidden' as const });
      const row = rows.get(id);
      if (row === undefined) return Promise.resolve({ status: 'not_found' as const });
      rows.set(id, { info: row.info, sealed });
      return Promise.resolve({ status: 'replaced' as const, secret: row.info });
    },
    deleteSecret: (who: Actor, id: SecretRef) => {
      if (!isAdmin(who)) return Promise.resolve({ status: 'forbidden' as const });
      const row = rows.get(id);
      if (row === undefined) return Promise.resolve({ status: 'not_found' as const });
      rows.delete(id);
      return Promise.resolve({ status: 'deleted' as const, name: row.info.name });
    },
    listSecrets: () => Promise.resolve([...rows.values()].map((row) => row.info)),
    missingSecretRefs: (_who: Actor, refs: readonly SecretRef[]) =>
      Promise.resolve(refs.filter((ref) => !rows.has(ref))),
    getSealedSecret: (_who: Actor, id: SecretRef) => Promise.resolve(rows.get(id)?.sealed ?? null),
    markSecretUsed: (_who: Actor, id: SecretRef) => {
      const row = rows.get(id);
      if (row === undefined) return Promise.resolve(false);
      rows.set(id, { ...row, info: { ...row.info, lastUsedAt: now } });
      return Promise.resolve(true);
    },
  };
  const securityLog = {
    logSecurityEvent: (_who: Actor, event: string, detail: SecurityDetail = {}) => {
      events.push({ event, detail });
      return Promise.resolve();
    },
  };
  return { rows, events, repository, securityLog };
};

const ID = SecretRef.parse('sec-1');

describe('secret vault (management)', () => {
  const setup = () => {
    const fake = fakeSecrets();
    const vault = createSecretVault({ ...fake, keyring: v1 });
    return { ...fake, vault };
  };

  it('stores only sealed bytes, bound to the workspace and id, and logs the creation', async () => {
    const { vault, rows, events } = setup();
    const result = await vault.createSecret(actor(), { id: ID, name: 'Weather', value: PLAINTEXT });
    expect(result.status).toBe('created');
    expect(JSON.stringify(result)).not.toContain(PLAINTEXT);
    const row = rows.get(ID);
    if (row === undefined) throw new Error('expected a stored secret');
    expect(Buffer.from(row.sealed.ciphertext).toString('utf8')).not.toContain(PLAINTEXT);
    expect(openSecret(v1, row.sealed, { workspaceId: 'ws-a', secretId: ID })).toBe(PLAINTEXT);
    expect(events).toEqual([{ event: 'secret.created', detail: { ref: ID, name: 'Weather' } }]);
    expect(JSON.stringify(events)).not.toContain(PLAINTEXT);
  });

  it('answers a retried create with the stored secret, unchanged and not logged again', async () => {
    const { vault, rows, events } = setup();
    await vault.createSecret(actor(), { id: ID, name: 'Weather', value: PLAINTEXT });
    const sealedBefore = rows.get(ID)?.sealed;
    const again = await vault.createSecret(actor(), { id: ID, name: 'Weather', value: 'other' });
    expect(again.status).toBe('id_taken');
    expect(rows.get(ID)?.sealed).toBe(sealedBefore);
    expect(events).toHaveLength(1);
  });

  it('replaces the value with a new seal and logs it; delete removes it and logs it', async () => {
    const { vault, rows, events } = setup();
    await vault.createSecret(actor(), { id: ID, name: 'Weather', value: PLAINTEXT });
    expect((await vault.replaceSecret(actor(), ID, 'new-value')).status).toBe('replaced');
    const row = rows.get(ID);
    if (row === undefined) throw new Error('expected a stored secret');
    expect(openSecret(v1, row.sealed, { workspaceId: 'ws-a', secretId: ID })).toBe('new-value');
    expect(await vault.deleteSecret(actor(), ID)).toEqual({ status: 'deleted', name: 'Weather' });
    expect(rows.size).toBe(0);
    expect(events.map((e) => e.event)).toEqual([
      'secret.created',
      'secret.replaced',
      'secret.deleted',
    ]);
    expect(JSON.stringify(events)).not.toContain('new-value');
  });

  it('logs nothing for refused or missing secrets', async () => {
    const { vault, events } = setup();
    expect((await vault.replaceSecret(actor(), ID, 'x')).status).toBe('not_found');
    expect((await vault.deleteSecret(actor(), ID)).status).toBe('not_found');
    expect(
      (await vault.createSecret(actor('member'), { id: ID, name: 'n', value: 'v' })).status,
    ).toBe('forbidden');
    expect(events).toEqual([]);
  });

  it('offers no way to read a value back', () => {
    const { vault } = setup();
    expect(Object.keys(vault).sort()).toEqual([
      'createSecret',
      'deleteSecret',
      'listSecrets',
      'missingSecretRefs',
      'replaceSecret',
    ]);
  });
});

describe('secret access (use)', () => {
  const setup = async (keyring: VaultKeyring = v1) => {
    const fake = fakeSecrets();
    await createSecretVault({ ...fake, keyring: v1 }).createSecret(actor(), {
      id: ID,
      name: 'Weather',
      value: PLAINTEXT,
    });
    fake.events.length = 0;
    return { ...fake, access: createSecretAccess({ ...fake, keyring }) };
  };

  it('decrypts for one use, logs it and sets the last-used time', async () => {
    const { access, events, rows } = await setup();
    expect(await access.useSecret(actor('viewer'), ID)).toEqual({ status: 'ok', value: PLAINTEXT });
    expect(events).toEqual([{ event: 'secret.used', detail: { ref: ID } }]);
    expect(rows.get(ID)?.info.lastUsedAt).not.toBeNull();
  });

  it('logs a use that failed: unknown secret, or a key that is not set', async () => {
    const missing = await setup();
    expect(await missing.access.useSecret(actor(), SecretRef.parse('nope'))).toEqual({
      status: 'not_found',
    });
    expect(missing.events).toEqual([
      { event: 'secret.use_failed', detail: { ref: 'nope', reason: 'not_found' } },
    ]);

    const lost = await setup(onlyV2);
    expect(await lost.access.useSecret(actor(), ID)).toEqual({
      status: 'unavailable',
      reason: 'key_missing',
    });
    expect(lost.events.map((e) => e.detail['reason'])).toEqual(['key_missing']);
    expect(lost.rows.get(ID)?.info.lastUsedAt).toBeNull();
  });
});

/** In-memory rotation repository over sealed rows of several workspaces. */
const fakeRotation = (secrets: { workspaceId: string; id: string; sealed: SealedSecret }[]) => {
  const rows = new Map(secrets.map((s) => [`${s.workspaceId}/${s.id}`, s]));
  const logged: string[] = [];
  const sorted = () =>
    [...rows.values()].sort((a, b) =>
      `${a.workspaceId}/${a.id}` < `${b.workspaceId}/${b.id}` ? -1 : 1,
    );
  const repository: SecretRotationRepository = {
    listOutdatedSecrets: (current: number, limit: number, cursor: RotationCursor | null) => {
      const after = cursor === null ? '' : `${cursor.workspaceId}/${cursor.id}`;
      const list: OutdatedSecret[] = sorted()
        .filter((s) => s.sealed.keyVersion !== current && `${s.workspaceId}/${s.id}` > after)
        .slice(0, limit)
        .map((s) => ({
          workspaceId: WorkspaceId.parse(s.workspaceId),
          id: SecretRef.parse(s.id),
          sealed: s.sealed,
        }));
      return Promise.resolve(list);
    },
    resealSecret: (secret: RotationCursor, fromVersion: number, sealed: SealedSecret) => {
      const key = `${secret.workspaceId}/${secret.id}`;
      const row = rows.get(key);
      if (row?.sealed.keyVersion !== fromVersion) return Promise.resolve(false);
      rows.set(key, { ...row, sealed });
      logged.push(`secret.rotated ${key}`);
      return Promise.resolve(true);
    },
    countSecretsByKeyVersion: () => {
      const counts = new Map<number, number>();
      for (const row of rows.values()) {
        counts.set(row.sealed.keyVersion, (counts.get(row.sealed.keyVersion) ?? 0) + 1);
      }
      return Promise.resolve(counts);
    },
  };
  return { rows, logged, repository };
};

describe('rotateSecretKeys', () => {
  const sealedAt = (keyring: VaultKeyring, workspaceId: string, id: string, value: string) => ({
    workspaceId,
    id,
    sealed: sealSecret(keyring, value, { workspaceId, secretId: id }),
  });

  it('re-encrypts every older secret under the newest key, across workspaces and batches', async () => {
    const fake = fakeRotation([
      sealedAt(v1, 'ws-a', 's1', 'one'),
      sealedAt(v1, 'ws-a', 's2', 'two'),
      sealedAt(v1, 'ws-b', 's1', 'three'),
      sealedAt(v2, 'ws-b', 's2', 'four'),
    ]);
    const report = await rotateSecretKeys({
      repository: fake.repository,
      keyring: v2,
      batchSize: 2,
    });
    expect(report).toEqual({
      currentVersion: 2,
      rotated: 3,
      failed: 0,
      skipped: 0,
      secretsByKeyVersion: new Map([[2, 4]]),
    });
    for (const [key, row] of fake.rows) {
      const [workspaceId = '', secretId = ''] = key.split('/');
      expect(row.sealed.keyVersion).toBe(2);
      expect(openSecret(onlyV2, row.sealed, { workspaceId, secretId })).toMatch(
        /one|two|three|four/,
      );
    }
    expect(fake.logged).toHaveLength(3);
  });

  it('does nothing on a second run', async () => {
    const fake = fakeRotation([sealedAt(v1, 'ws-a', 's1', 'one')]);
    await rotateSecretKeys({ repository: fake.repository, keyring: v2 });
    const again = await rotateSecretKeys({ repository: fake.repository, keyring: v2 });
    expect([again.rotated, again.failed, again.skipped]).toEqual([0, 0, 0]);
  });

  it('counts the secrets whose key is not set, and keeps them as they are', async () => {
    const v3 = vaultKeyringFromEnv({ SECRET_KEY_V3: keyText() });
    const fake = fakeRotation([
      sealedAt(v1, 'ws-a', 's1', 'one'),
      sealedAt(v1, 'ws-a', 's2', 'two'),
    ]);
    const report = await rotateSecretKeys({
      repository: fake.repository,
      keyring: v3,
      batchSize: 1,
    });
    expect([report.rotated, report.failed]).toEqual([0, 2]);
    expect(report.secretsByKeyVersion).toEqual(new Map([[1, 2]]));
  });
});

describe('the package entry points', () => {
  it('keeps decryption out of the main entry the API imports', async () => {
    const main: Record<string, unknown> = await import('../index.js');
    expect('createSecretVault' in main).toBe(true);
    for (const name of [
      'openSecret',
      'createSecretAccess',
      'createPostgresSecretAccess',
      'rotateSecretKeys',
      'createSecretRotationRepository',
    ]) {
      expect(name in main).toBe(false);
    }
  });

  it('offers secret use through the secret-access entry only', async () => {
    const access: Record<string, unknown> = await import('./secret-access.js');
    expect(Object.keys(access).sort()).toEqual([
      'createPostgresSecretAccess',
      'createSecretAccess',
      'vaultKeyringFromEnv',
    ]);
  });
});
