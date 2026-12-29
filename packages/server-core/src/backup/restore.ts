// Restores a backup (P49) into an EMPTY database: runs the migrations the backup was taken at,
// inserts every table's rows in foreign-key order inside one transaction (all or nothing), sets
// each table's id sequence past the restored ids, then applies the migrations added since. It
// refuses a database that already has tables, so it can never overwrite live data.
import { readdir } from 'node:fs/promises';
import { backupRestoreBatchBytes, backupRestoreBatchRows } from '@livetables/contracts';
import { z } from 'zod';
import type { Database, Queryable } from '../db/database.js';
import { sql, type SqlQuery } from '../db/sql.js';
import { MIGRATIONS_DIR, runMigrations, type MigrationLog } from '../migrate.js';
import {
  BackupEnd,
  BackupFormatError,
  BackupHeader,
  BackupSection,
  parseLine,
  type BackupSummary,
} from './format.js';
import { BACKUP_TABLES } from './tables.js';

export interface RestoreOptions {
  /** The empty database to restore into. Never logged. */
  readonly databaseUrl: string;
  readonly db: Database;
  /** The backup file's lines, unzipped, without line ends. */
  readonly lines: AsyncIterable<string>;
  readonly log: MigrationLog;
}

export interface RestoreResult extends BackupSummary {
  /** Migrations newer than the backup, applied after its data. */
  readonly migrated: readonly string[];
}

/** The database to restore into already has tables. */
export class DatabaseNotEmptyError extends Error {
  override readonly name = 'DatabaseNotEmptyError';
}

const Count = z.object({ count: z.number().int() });
const SequenceColumn = z.object({ column: z.string() });
const Control = z.union([BackupEnd, BackupSection]);

/** The names of the migrations this version of the code has, in order. */
export const knownMigrations = async (): Promise<string[]> =>
  (await readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith('.sql'))
    .map((file) => file.slice(0, -'.sql'.length))
    .sort();

const isEmpty = async (db: Database): Promise<boolean> => {
  const [row] = await db.query(sql`
    SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`);
  return Count.parse(row).count === 0;
};

/** Reads lines one at a time. */
const lineReader = (lines: AsyncIterable<string>): (() => Promise<string | undefined>) => {
  const iterator = lines[Symbol.asyncIterator]();
  return async () => {
    const next = await iterator.next();
    return next.done === true ? undefined : next.value;
  };
};

/** Sets every sequence-backed column's sequence (identity and serial) past the restored values. */
const resetSequences = async (tx: Queryable, name: string, ident: SqlQuery): Promise<void> => {
  const columns = await tx.query(sql`
    SELECT attname::text AS column FROM pg_attribute
    WHERE attrelid = ${name}::regclass AND attnum > 0 AND NOT attisdropped
      AND pg_get_serial_sequence(${name}, attname::text) IS NOT NULL`);
  for (const row of columns) {
    const { column } = SequenceColumn.parse(row);
    await tx.query(sql`
      SELECT setval(pg_get_serial_sequence(${name}, ${column}), m.max_value)
      FROM (SELECT max((to_jsonb(t) ->> ${column})::bigint) AS max_value FROM ${ident} t) m
      WHERE m.max_value IS NOT NULL`);
  }
};

/** Inserts the next `count` row lines into the table, in batches. */
const insertRows = async (
  tx: Queryable,
  ident: SqlQuery,
  count: number,
  next: () => Promise<string | undefined>,
): Promise<void> => {
  let batch: string[] = [];
  let bytes = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const rows = `[${batch.join(',')}]`;
    await tx.query(sql`
      INSERT INTO ${ident} OVERRIDING SYSTEM VALUE
      SELECT * FROM jsonb_populate_recordset(NULL::${ident}, ${rows}::jsonb)`);
    batch = [];
    bytes = 0;
  };
  for (let index = 0; index < count; index += 1) {
    const row = await next();
    if (row === undefined || !row.startsWith('{')) {
      throw new BackupFormatError('the file has fewer rows than its table line says (cut off?)');
    }
    const full = batch.length >= backupRestoreBatchRows;
    if (full || (batch.length > 0 && bytes + row.length > backupRestoreBatchBytes)) await flush();
    batch.push(row);
    bytes += row.length;
  }
  await flush();
};

/** Restores the backup whose lines are `lines` into the empty database. */
export const restoreBackup = async (options: RestoreOptions): Promise<RestoreResult> => {
  const { db, log } = options;
  const next = lineReader(options.lines);
  const header = parseLine(BackupHeader, await next(), 'header');
  const known = await knownMigrations();
  const matches = header.migrations.every((name, index) => known[index] === name);
  if (!matches || header.migrations.length > known.length) {
    throw new BackupFormatError(
      'the backup was taken with migrations this version does not have: restore it with the version that made it',
    );
  }
  if (!(await isEmpty(db))) {
    throw new DatabaseNotEmptyError('the database already has tables: restore into an empty one');
  }
  const ran = await runMigrations({
    databaseUrl: options.databaseUrl,
    log,
    count: header.migrations.length,
  });
  if (ran.join() !== header.migrations.join()) {
    throw new BackupFormatError('the migrations did not reach the backup’s version');
  }

  const rows = await db.transaction(async (tx) => {
    const counts: Record<string, number> = {};
    let position = 0;
    for (;;) {
      const control = parseLine(Control, await next(), 'table line or end line');
      if ('end' in control) {
        const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
        if (control.tables !== Object.keys(counts).length || control.rows !== total) {
          throw new BackupFormatError('the end line does not match the rows read');
        }
        break;
      }
      const index = BACKUP_TABLES.findIndex((table) => table.name === control.table);
      const table = BACKUP_TABLES[index];
      if (table === undefined || index < position) {
        throw new BackupFormatError('the file names an unknown table or lists tables out of order');
      }
      position = index + 1;
      await insertRows(tx, table.ident, control.rows, next);
      await resetSequences(tx, table.name, table.ident);
      counts[table.name] = control.rows;
    }
    if ((await next()) !== undefined) {
      throw new BackupFormatError('the file goes on after its end line');
    }
    return counts;
  });

  const migrated = await runMigrations({ databaseUrl: options.databaseUrl, log });
  return {
    createdAt: header.createdAt,
    migrations: header.migrations.length,
    rows,
    totalRows: Object.values(rows).reduce((sum, count) => sum + count, 0),
    migrated,
  };
};
