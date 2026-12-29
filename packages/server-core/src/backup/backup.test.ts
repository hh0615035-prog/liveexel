import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { backupFetchRows, backupJobTimeoutMinutes } from '@livetables/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db/database.js';
import { FETCH_ROWS } from './dump.js';
import { backupFileName, pruneBackups, readBackupLines } from './files.js';
import { BackupFormatError, BackupHeader, parseLine } from './format.js';
import { knownMigrations, restoreBackup } from './restore.js';
import { BACKUP_TABLES } from './tables.js';

/** A database that must not be used: the checks fail before any statement. */
const unusedDb: Database = {
  query: () => Promise.reject(new Error('the database was used')),
  transaction: () => Promise.reject(new Error('the database was used')),
  close: () => Promise.resolve(),
};
const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

async function* linesFrom(...lines: string[]): AsyncGenerator<string> {
  await Promise.resolve();
  yield* lines;
}

const restore = (...lines: string[]) =>
  restoreBackup({
    databaseUrl: 'postgres://u:p@127.0.0.1:1/x_test',
    db: unusedDb,
    lines: linesFrom(...lines),
    log: quietLog,
  });

describe('backup tables', () => {
  it('writes each name as a literal fragment without parameters', () => {
    for (const { name, ident } of BACKUP_TABLES) {
      expect(ident.text).toBe(name);
      expect(ident.values).toEqual([]);
    }
    const names = BACKUP_TABLES.map((table) => table.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain('pgmigrations');
  });

  it('fetches backupFetchRows rows at a time', () => {
    expect(FETCH_ROWS.text).toBe(`FETCH FORWARD ${String(backupFetchRows)} FROM backup_rows`);
    expect(FETCH_ROWS.values).toEqual([]);
  });
});

describe('backup files', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'livetables-backup-unit-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('names a backup by its UTC time, so names sort by age', () => {
    expect(backupFileName(Date.parse('2026-01-02T03:04:05.678Z'))).toBe(
      'livetables-backup-20260102T030405Z.ndjson.gz',
    );
  });

  it('keeps the newest backups and stale partial files only, never other files', async () => {
    const now = Date.parse('2026-01-10T12:00:00Z');
    const names = [
      backupFileName(Date.parse('2026-01-07T02:30:00Z')),
      backupFileName(Date.parse('2026-01-08T02:30:00Z')),
      backupFileName(Date.parse('2026-01-09T02:30:00Z')),
      `${backupFileName(now - (backupJobTimeoutMinutes + 1) * 60_000)}.partial`,
      `${backupFileName(now - 60_000)}.partial`,
      'notes.txt',
    ];
    for (const name of names) await writeFile(join(dir, name), 'x');
    expect(await pruneBackups(dir, () => now, 2)).toEqual([names[0], names[3]].sort());
    expect((await readdir(dir)).sort()).toEqual([names[1], names[2], names[4], 'notes.txt'].sort());
  });

  it('reads the lines of a gzipped file and fails on a missing one', async () => {
    const path = join(dir, 'b.ndjson.gz');
    await writeFile(path, gzipSync('one\r\ntwo\n'));
    const lines: string[] = [];
    for await (const line of readBackupLines(path)) lines.push(line);
    expect(lines).toEqual(['one', 'two']);
    const read = async () => {
      for await (const line of readBackupLines(join(dir, 'missing.gz'))) lines.push(line);
    };
    await expect(read()).rejects.toThrow(/ENOENT/);
  });
});

describe('restoreBackup checks the file before touching the database', () => {
  const header = async (migrations?: string[]) =>
    JSON.stringify({
      format: 'livetables-backup',
      version: 1,
      createdAt: '2026-01-01T02:30:00.000Z',
      migrations: migrations ?? (await knownMigrations()),
    });

  it.each([
    ['an empty file', []],
    ['a file that is not JSON', ['PGDMP binary']],
    ['another format', [JSON.stringify({ format: 'other', version: 1 })]],
    ['a newer format version', [JSON.stringify({ format: 'livetables-backup', version: 2 })]],
  ])('rejects %s', async (_case, lines: string[]) => {
    await expect(restore(...lines)).rejects.toThrow(BackupFormatError);
  });

  it('rejects a backup made with migrations this version does not have', async () => {
    const known = await knownMigrations();
    await expect(restore(await header([...known, '9999_future']))).rejects.toThrow(
      /migrations this version does not have/,
    );
    await expect(restore(await header(['0001_other']))).rejects.toThrow(BackupFormatError);
  });

  it('knows the migrations in order', async () => {
    const known = await knownMigrations();
    expect(known[0]).toMatch(/^0001_/);
    expect([...known].sort()).toEqual(known);
    expect(BackupHeader.parse(JSON.parse(await header())).migrations).toEqual(known);
  });

  it('names the missing part of a control line', () => {
    expect(() => parseLine(BackupHeader, undefined, 'header')).toThrow(
      'the file ends before the header',
    );
  });
});
