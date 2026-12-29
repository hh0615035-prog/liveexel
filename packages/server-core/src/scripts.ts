// The `migrate`, `seed`, `rotate-keys`, `backup` and `restore` scripts, as functions the thin
// entry files in ./cli call. Kept apart from those files so tests can run them with a fake
// environment and output.
import { isAbsolute } from 'node:path';
import type { EnvSource } from '@livetables/contracts';
import {
  loadEnvOrExit,
  parseBackupEnv,
  parseDatabaseEnv,
  type StartupIo,
} from '@livetables/contracts/server-env';
import type { Logger } from '@livetables/logger';
import { pruneBackups, readBackupLines, writeBackupFile } from './backup/files.js';
import type { BackupSummary } from './backup/format.js';
import { restoreBackup } from './backup/restore.js';
import { createDatabase } from './db/database.js';
import { runMigrations } from './migrate.js';
import { createSecretRotationRepository } from './repositories/secret-rotation.js';
import { seedDatabase } from './seed.js';
import { vaultKeyringFromEnv } from './vault/keyring.js';
import { rotateSecretKeys, type RotationReport } from './vault/rotate.js';

export interface ScriptContext {
  /** Usually `process.env` (with .env loaded by node --env-file-if-exists). */
  readonly env: EnvSource;
  readonly io: StartupIo;
  readonly logger: Logger;
}

/**
 * What is logged when a script fails: the error's name, message and PostgreSQL / Node code, no
 * stack. The logger redacts every line, so a connection URL in a message loses its password.
 */
const failure = (error: unknown): Record<string, string> => {
  if (!(error instanceof Error)) return { errorName: typeof error };
  const code = 'code' in error && typeof error.code === 'string' ? { code: error.code } : {};
  return { errorName: error.name, errorMessage: error.message, ...code };
};

/** The migration tool's messages, on the script's logger (progress at debug level). */
const migrationLog = (logger: Logger) => ({
  info: (message: string) => {
    logger.debug(message);
  },
  warn: (message: string) => {
    logger.warn(message);
  },
  error: (message: string) => {
    logger.error(message);
  },
});

/** `pnpm db:migrate`: applies every pending migration. Exit code 1 on failure. */
export const migrateScript = async ({ env, io, logger }: ScriptContext): Promise<void> => {
  const { DATABASE_URL } = loadEnvOrExit(parseDatabaseEnv, env, io);
  try {
    const ran = await runMigrations({ databaseUrl: DATABASE_URL, log: migrationLog(logger) });
    logger.info({ applied: ran }, ran.length > 0 ? 'migrations applied' : 'database up to date');
  } catch (error) {
    logger.error(failure(error), 'migration failed: nothing was changed');
    io.exit(1);
  }
};

/** `pnpm db:seed`: inserts the development data (see seed.ts). Exit code 1 on failure. */
export const seedScript = async ({ env, io, logger }: ScriptContext): Promise<void> => {
  const { DATABASE_URL } = loadEnvOrExit(parseDatabaseEnv, env, io);
  const db = createDatabase({ url: DATABASE_URL });
  try {
    const result = await seedDatabase(db);
    logger.info(result, 'seed data in place');
  } catch (error) {
    logger.error(failure(error), 'seeding failed (run pnpm db:migrate first)');
    io.exit(1);
  } finally {
    await db.close();
  }
};

/**
 * `pnpm secrets:rotate`: re-encrypts every secret under the newest key version (the highest
 * SECRET_KEY_V<n> set). Keep the older keys set until it reports nothing left under them. Exit
 * code 1 when a secret could not be re-encrypted (its key is not set) or the database fails.
 */
export const rotateKeysScript = async ({ env, io, logger }: ScriptContext): Promise<void> => {
  const { DATABASE_URL } = loadEnvOrExit(parseDatabaseEnv, env, io);
  const keyring = loadEnvOrExit(vaultKeyringFromEnv, env, io);
  const db = createDatabase({ url: DATABASE_URL });
  let report: RotationReport;
  try {
    report = await rotateSecretKeys({ repository: createSecretRotationRepository(db), keyring });
  } catch (error) {
    logger.error(failure(error), 'key rotation failed (run pnpm db:migrate first)');
    return io.exit(1);
  } finally {
    await db.close();
  }
  const summary = {
    currentVersion: report.currentVersion,
    rotated: report.rotated,
    failed: report.failed,
    skipped: report.skipped,
    secretsByKeyVersion: Object.fromEntries(report.secretsByKeyVersion),
  };
  if (report.failed > 0) {
    logger.error(summary, 'some secrets could not be re-encrypted: set their key version again');
    io.exit(1);
  }
  logger.info(summary, 'secrets re-encrypted under the current key');
};

/**
 * Row counts as a list, not as fields named after the tables: the logger masks every field named
 * like a secret, and with it the counts of `secrets` and `webhook_tokens`.
 */
const tableCounts = (rows: BackupSummary['rows']) =>
  Object.entries(rows).map(([table, count]) => ({ table, rows: count }));

/**
 * `pnpm db:backup`: writes a backup of the whole database into BACKUP_DIR now (the worker also
 * makes one every day), then deletes all but the newest backupRetentionCount. Exit code 1 on
 * failure; a failed backup leaves no file.
 */
export const backupScript = async ({ env, io, logger }: ScriptContext): Promise<void> => {
  const { DATABASE_URL, BACKUP_DIR } = loadEnvOrExit(parseBackupEnv, env, io);
  const db = createDatabase({ url: DATABASE_URL });
  const now = () => Date.now();
  try {
    const backup = await writeBackupFile(db, BACKUP_DIR, now);
    const deleted = await pruneBackups(BACKUP_DIR, now);
    logger.info(
      { file: backup.file, totalRows: backup.totalRows, tables: tableCounts(backup.rows), deleted },
      'backup written',
    );
  } catch (error) {
    logger.error(failure(error), 'backup failed (run pnpm db:migrate first)');
    io.exit(1);
  } finally {
    await db.close();
  }
};

/**
 * `pnpm db:restore <file>`: restores a backup file (its absolute path) into the EMPTY database of
 * DATABASE_URL, then applies newer migrations. See docs/runbook.md. Exit code 1 on failure; a
 * failure while loading rows leaves the tables empty (drop and re-create the database to retry).
 */
export const restoreScript = async (
  { env, io, logger }: ScriptContext,
  file: string | undefined,
): Promise<void> => {
  const { DATABASE_URL } = loadEnvOrExit(parseDatabaseEnv, env, io);
  if (file === undefined || !isAbsolute(file)) {
    io.writeError(
      'Usage: pnpm db:restore <absolute path of a livetables-backup-*.ndjson.gz file>\n',
    );
    return io.exit(1);
  }
  const db = createDatabase({ url: DATABASE_URL });
  try {
    const result = await restoreBackup({
      databaseUrl: DATABASE_URL,
      db,
      lines: readBackupLines(file),
      log: migrationLog(logger),
    });
    logger.info(
      {
        createdAt: result.createdAt,
        totalRows: result.totalRows,
        tables: tableCounts(result.rows),
        migrated: result.migrated,
      },
      'backup restored',
    );
  } catch (error) {
    logger.error(failure(error), 'restore failed');
    io.exit(1);
  } finally {
    await db.close();
  }
};
