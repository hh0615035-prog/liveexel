// Writes a database backup (P49) from one consistent snapshot: every table is read inside a
// single read-only REPEATABLE READ transaction, so rows written meanwhile are in it entirely or
// not at all. Rows are read through a cursor, backupFetchRows at a time, so memory stays small.
import { z } from 'zod';
import type { Database, Queryable } from '../db/database.js';
import { sql } from '../db/sql.js';
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  type BackupEnd,
  type BackupHeader,
  type BackupSection,
  type BackupSummary,
} from './format.js';
import { BACKUP_TABLES } from './tables.js';

const RowText = z.object({ row: z.string() });
const MigrationName = z.object({ name: z.string() });
const Count = z.object({ count: z.number().int() });

/** Writes text to the backup file; resolves when it may be called again (back-pressure). */
export type BackupWrite = (text: string) => Promise<void>;

/**
 * FETCH takes no parameters: the row count is written into the statement. Its value is
 * backupFetchRows (a test checks it).
 */
export const FETCH_ROWS = sql`FETCH FORWARD 500 FROM backup_rows`;

const line = (value: BackupHeader | BackupSection | BackupEnd): string =>
  `${JSON.stringify(value)}\n`;

const migrationsOf = async (tx: Queryable): Promise<string[]> =>
  (await tx.query(sql`SELECT name FROM pgmigrations ORDER BY id`)).map(
    (row) => MigrationName.parse(row).name,
  );

/** Writes every row of every table in BACKUP_TABLES; returns how many rows each had. */
export const writeBackup = async (
  db: Database,
  write: BackupWrite,
  now: () => number,
): Promise<BackupSummary> =>
  db.transaction(
    async (tx) => {
      const createdAt = new Date(now()).toISOString();
      const migrations = await migrationsOf(tx);
      await write(
        line({ format: BACKUP_FORMAT, version: BACKUP_FORMAT_VERSION, createdAt, migrations }),
      );
      const rows: Record<string, number> = {};
      let totalRows = 0;
      for (const { name, ident } of BACKUP_TABLES) {
        const [counted] = await tx.query(sql`SELECT count(*)::int AS count FROM ${ident}`);
        const count = Count.parse(counted).count;
        await write(line({ table: name, rows: count }));
        await tx.query(
          sql`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS row FROM ${ident} t`,
        );
        let written = 0;
        for (;;) {
          const batch = await tx.query(FETCH_ROWS);
          if (batch.length === 0) break;
          await write(batch.map((row) => `${RowText.parse(row).row}\n`).join(''));
          written += batch.length;
        }
        await tx.query(sql`CLOSE backup_rows`);
        // The snapshot is fixed, so this only fails if the code above is wrong.
        if (written !== count) throw new Error(`backup of ${name} read ${String(written)} rows`);
        rows[name] = count;
        totalRows += count;
      }
      await write(line({ end: true, tables: BACKUP_TABLES.length, rows: totalRows }));
      return { createdAt, migrations: migrations.length, rows, totalRows };
    },
    { readOnly: true },
  );
