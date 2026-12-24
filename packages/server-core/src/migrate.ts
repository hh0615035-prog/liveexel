import { runner } from 'node-pg-migrate';
import { fileURLToPath } from 'node:url';

/**
 * Folder of the SQL migrations (packages/server-core/migrations). One file per change, named
 * `<4-digit number>_<what>.sql`, with `-- Up Migration` and `-- Down Migration` sections. Applied
 * migrations are never edited: a later change adds a new file.
 */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/** Table where node-pg-migrate records which migrations ran. */
export const MIGRATIONS_TABLE = 'pgmigrations';

/** Receives the migration tool's progress messages (no connection details). */
export interface MigrationLog {
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
}

export interface MigrateOptions {
  /** PostgreSQL connection URL. Never logged. */
  readonly databaseUrl: string;
  readonly log: MigrationLog;
  /** `up` (default) applies every pending migration; `down` reverts the last `count`. */
  readonly direction?: 'up' | 'down';
  /** How many migrations to run. Default: all pending ones (up), one (down). */
  readonly count?: number;
}

/**
 * Applies pending migrations in order, all in one transaction (all or nothing), holding
 * node-pg-migrate's advisory lock so two runs never overlap. Returns the names that ran.
 */
export const runMigrations = async (options: MigrateOptions): Promise<string[]> => {
  const direction = options.direction ?? 'up';
  const ran = await runner({
    databaseUrl: options.databaseUrl,
    dir: MIGRATIONS_DIR,
    migrationsTable: MIGRATIONS_TABLE,
    direction,
    count: options.count ?? (direction === 'up' ? Infinity : 1),
    checkOrder: true,
    singleTransaction: true,
    logger: { ...options.log, debug: () => undefined },
  });
  return ran.map((migration) => migration.name);
};
