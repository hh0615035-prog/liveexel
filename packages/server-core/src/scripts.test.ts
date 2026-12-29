import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StartupIo } from '@livetables/contracts/server-env';
import { createLogger } from '@livetables/logger';
import { describe, expect, it } from 'vitest';
import {
  backupScript,
  migrateScript,
  restoreScript,
  rotateKeysScript,
  seedScript,
  type ScriptContext,
} from './scripts.js';

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${String(code)}`);
  }
}

/** A script context whose exit throws and whose output is collected. */
const context = (env: Record<string, string>): ScriptContext & { output: () => string } => {
  const lines: string[] = [];
  const io: StartupIo = {
    writeError: (text) => {
      lines.push(text);
    },
    exit: (code) => {
      throw new Exit(code);
    },
  };
  const logger = createLogger({
    name: 'test',
    destination: {
      write: (line) => {
        lines.push(line);
      },
    },
  });
  return { env, io, logger, output: () => lines.join('\n') };
};

// Nothing listens on port 1, so connecting fails at once.
const unreachable = 'postgres://livetables:secret-db-password@127.0.0.1:1/livetables';

describe.each([
  ['migrate', migrateScript],
  ['seed', seedScript],
])('%s script', (_name, script) => {
  it('stops with exit code 1 when DATABASE_URL is missing', async () => {
    const ctx = context({});
    await expect(script(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('DATABASE_URL: missing');
  });

  it('never prints an invalid DATABASE_URL', async () => {
    const ctx = context({ DATABASE_URL: 'mysql://root:hunter2@localhost/app' });
    await expect(script(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('DATABASE_URL: invalid');
    expect(ctx.output()).not.toContain('hunter2');
  });

  it('logs the failure without the password when the database is unreachable', async () => {
    const ctx = context({ DATABASE_URL: unreachable });
    await expect(script(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('ECONNREFUSED');
    expect(ctx.output()).not.toContain('secret-db-password');
  });
});

describe('rotate-keys script', () => {
  const key = 'K'.repeat(43);

  it('stops with exit code 1 when no vault key is set', async () => {
    const ctx = context({ DATABASE_URL: unreachable });
    await expect(rotateKeysScript(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('SECRET_KEY_V1: missing');
  });

  it('never prints a malformed key', async () => {
    const ctx = context({ DATABASE_URL: unreachable, SECRET_KEY_V2: 'not-a-key-hunter2' }); // secret-scan:allow malformed on purpose
    await expect(rotateKeysScript(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('SECRET_KEY_V2: invalid');
    expect(ctx.output()).not.toContain('hunter2');
  });

  it('logs the failure without the password or the key when the database is unreachable', async () => {
    const ctx = context({ DATABASE_URL: unreachable, SECRET_KEY_V1: key });
    await expect(rotateKeysScript(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('ECONNREFUSED');
    expect(ctx.output()).not.toContain('secret-db-password');
    expect(ctx.output()).not.toContain(key);
  });
});

describe('backup script', () => {
  it('stops with exit code 1 when BACKUP_DIR is missing', async () => {
    const ctx = context({ DATABASE_URL: unreachable });
    await expect(backupScript(ctx)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('BACKUP_DIR: missing');
  });

  it('leaves no file and logs no password when the database is unreachable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'livetables-backup-script-'));
    try {
      const ctx = context({ DATABASE_URL: unreachable, BACKUP_DIR: dir });
      await expect(backupScript(ctx)).rejects.toThrow(new Exit(1));
      expect(ctx.output()).toContain('backup failed');
      expect(ctx.output()).not.toContain('secret-db-password');
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('restore script', () => {
  it.each([
    ['no file', undefined],
    ['a relative path', 'backups/livetables-backup-20260101T023000Z.ndjson.gz'],
  ])('prints the usage for %s', async (_case, file) => {
    const ctx = context({ DATABASE_URL: unreachable });
    await expect(restoreScript(ctx, file)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('Usage: pnpm db:restore <absolute path');
  });

  it('logs a missing file without the password', async () => {
    const ctx = context({ DATABASE_URL: unreachable });
    const missing = join(tmpdir(), 'livetables-no-such-backup.ndjson.gz');
    await expect(restoreScript(ctx, missing)).rejects.toThrow(new Exit(1));
    expect(ctx.output()).toContain('restore failed');
    expect(ctx.output()).toContain('ENOENT');
    expect(ctx.output()).not.toContain('secret-db-password');
  });
});
