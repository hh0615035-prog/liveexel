// The backup and restore procedure of docs/runbook.md against a real PostgreSQL database (P49):
// back up, wipe, restore, back up again and compare. Skipped unless TEST_DATABASE_URL is set; it
// then DELETES EVERYTHING in that database, so it refuses any database whose name does not end
// in "_test".
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createLogger } from '@livetables/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDatabase, type Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';
import { runMigrations } from '../migrate.js';
import { backupScript } from '../scripts.js';
import { SEED, seedDatabase } from '../seed.js';
import { pruneBackups, readBackupLines, writeBackupFile } from './files.js';
import { BackupFormatError } from './format.js';
import { DatabaseNotEmptyError, knownMigrations, restoreBackup } from './restore.js';
import { BACKUP_TABLES } from './tables.js';

const url = process.env['TEST_DATABASE_URL'] ?? '';
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const now = () => Date.parse('2026-03-01T02:30:00Z');
const workspace = SEED.workspaces[0].id;
const user = SEED.users[0].id;

const Name = z.object({ name: z.string() });
const Edge = z.object({ child: z.string(), parent: z.string() });
const Id = z.object({ id: z.union([z.string(), z.number()]) });
const Logged = z.object({
  msg: z.literal('backup written'),
  tables: z.array(z.object({ table: z.string(), rows: z.number() })),
});

/** All lines of a backup file. */
const linesOf = async (path: string): Promise<string[]> => {
  const lines: string[] = [];
  for await (const line of readBackupLines(path)) lines.push(line);
  return lines;
};

describe.skipIf(url === '')('backup and restore on PostgreSQL', () => {
  let db: Database;
  let dir: string;

  const wipe = async (): Promise<void> => {
    await db.query(sql`DROP SCHEMA public CASCADE`);
    await db.query(sql`CREATE SCHEMA public`);
  };

  beforeAll(async () => {
    if (!new URL(url).pathname.slice(1).endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must name a database ending in "_test" (it is wiped)');
    }
    db = createDatabase({ url });
    dir = await mkdtemp(join(tmpdir(), 'livetables-backup-'));
    await wipe();
    await runMigrations({ databaseUrl: url, log: quietLog });
    await seedDatabase(db);
    // Rows with identity ids, bytes, JSON, Unicode and quotes, to make the round trip strict.
    await db.query(sql`
      INSERT INTO security_log (workspace_id, user_id, event, detail) VALUES
        (${workspace}, ${user}, 'login', ${jsonb({ note: 'quote " backslash \\ ünïcødé ✓\n', n: 1.5 })}::jsonb),
        (${workspace}, NULL, 'logout', '{}')`);
    await db.query(sql`
      INSERT INTO product_events (workspace_id, user_id, event) VALUES (${workspace}, ${user}, 'signup')`);
    await db.query(sql`
      INSERT INTO secrets (workspace_id, id, name, key_version, iv, ciphertext, auth_tag)
      VALUES (${workspace}, 'backup-secret', 'API key', 1, ${new Uint8Array(12).fill(7)},
        ${new Uint8Array([0, 1, 2, 255])}, ${new Uint8Array(16).fill(9)})`);
  });

  afterAll(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('logs the row count of every table, also of those named like a secret', async () => {
    const lines: string[] = [];
    const folder = await mkdtemp(join(tmpdir(), 'livetables-backup-log-'));
    try {
      await backupScript({
        env: { DATABASE_URL: url, BACKUP_DIR: folder },
        io: {
          writeError: (text) => {
            lines.push(text);
          },
          exit: (code) => {
            throw new Error(`exit ${String(code)}: ${lines.join('')}`);
          },
        },
        logger: createLogger({
          name: 'test',
          destination: {
            write: (line) => {
              lines.push(line);
            },
          },
        }),
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    const { tables } = Logged.parse(JSON.parse(lines.at(-1) ?? ''));
    expect(tables).toHaveLength(BACKUP_TABLES.length);
    expect(tables).toContainEqual({ table: 'secrets', rows: 1 });
    expect(tables).toContainEqual({ table: 'webhook_tokens', rows: 0 });
  });

  it('lists every table of the migrated database, each after the tables it references', async () => {
    const tables = (
      await db.query(sql`
        SELECT table_name::text AS name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'pgmigrations'`)
    ).map((row) => Name.parse(row).name);
    const names = BACKUP_TABLES.map((table) => table.name);
    expect([...names].sort()).toEqual([...tables].sort());
    const edges = (
      await db.query(sql`
        SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
        FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.contype = 'f' AND n.nspname = 'public'`)
    ).map((row) => Edge.parse(row));
    for (const { child, parent } of edges) {
      if (child !== parent) expect(names.indexOf(parent)).toBeLessThan(names.indexOf(child));
    }
  });

  it('finds no generated columns (a restore inserts every column)', async () => {
    const rows = await db.query(sql`
      SELECT a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND a.attgenerated <> '' AND NOT a.attisdropped`);
    expect(rows).toEqual([]);
  });

  it('backs up, restores into an empty database, and backs up the same rows again', async () => {
    const first = await writeBackupFile(db, dir, now);
    expect(first.file).toBe('livetables-backup-20260301T023000Z.ndjson.gz');
    expect(first.migrations).toBe((await knownMigrations()).length);
    expect(first.rows['security_log']).toBe(2);
    expect(first.rows['secrets']).toBe(1);
    expect(first.totalRows).toBeGreaterThan(10);
    const before = await linesOf(join(dir, first.file));

    await wipe();
    const restored = await restoreBackup({
      databaseUrl: url,
      db,
      lines: readBackupLines(join(dir, first.file)),
      log: quietLog,
    });
    expect(restored.rows).toEqual(first.rows);
    expect(restored.migrated).toEqual([]);

    const second = await writeBackupFile(db, dir, () => now() + 60_000);
    const after = await linesOf(join(dir, second.file));
    // Only the header's time differs.
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(after).toHaveLength(before.length);
    const secret = await db.query(sql`
      SELECT iv, ciphertext, auth_tag FROM secrets WHERE id = 'backup-secret'`);
    expect(secret).toEqual([
      {
        iv: Buffer.alloc(12, 7),
        ciphertext: Buffer.from([0, 1, 2, 255]),
        auth_tag: Buffer.alloc(16, 9),
      },
    ]);
  });

  it('continues identity ids after the restored ones', async () => {
    const [last] = await db.query(sql`SELECT max(id)::text AS id FROM security_log`);
    const [next] = await db.query(sql`
      INSERT INTO security_log (event) VALUES ('restore.check') RETURNING id::text AS id`);
    expect(BigInt(Id.parse(next).id)).toBeGreaterThan(BigInt(Id.parse(last).id));
  });

  it('refuses a database that already has tables, and changes nothing', async () => {
    const [file] = (await readdir(dir)).sort();
    await expect(
      restoreBackup({
        databaseUrl: url,
        db,
        lines: readBackupLines(join(dir, file ?? '')),
        log: quietLog,
      }),
    ).rejects.toThrow(DatabaseNotEmptyError);
    expect(await db.query(sql`SELECT id FROM secrets WHERE id = 'backup-secret'`)).toHaveLength(1);
  });

  it('rejects a cut-off file and leaves the tables empty', async () => {
    const [file = ''] = (await readdir(dir)).sort();
    const lines = await linesOf(join(dir, file));
    const cut = join(dir, 'cut-off.ndjson.gz');
    await writeFile(cut, gzipSync(`${lines.slice(0, -3).join('\n')}\n`));
    await wipe();
    await expect(
      restoreBackup({ databaseUrl: url, db, lines: readBackupLines(cut), log: quietLog }),
    ).rejects.toThrow(BackupFormatError);
    expect(await db.query(sql`SELECT id FROM users`)).toEqual([]);
    await rm(cut);
  });

  it('keeps the newest backups only', async () => {
    expect(await pruneBackups(dir, now, 1)).toEqual([
      'livetables-backup-20260301T023000Z.ndjson.gz',
    ]);
    expect(await readdir(dir)).toEqual(['livetables-backup-20260301T023100Z.ndjson.gz']);
  });
});
