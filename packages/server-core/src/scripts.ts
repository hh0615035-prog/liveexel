// The `migrate` and `seed` scripts, as functions the thin entry files in ./cli call. Kept apart
// from those files so tests can run them with a fake environment and output.
import type { EnvSource } from '@livetables/contracts';
import { loadEnvOrExit, parseDatabaseEnv, type StartupIo } from '@livetables/contracts/server-env';
import type { Logger } from '@livetables/logger';
import { createDatabase } from './db/database.js';
import { runMigrations } from './migrate.js';
import { seedDatabase } from './seed.js';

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

/** `pnpm db:migrate`: applies every pending migration. Exit code 1 on failure. */
export const migrateScript = async ({ env, io, logger }: ScriptContext): Promise<void> => {
  const { DATABASE_URL } = loadEnvOrExit(parseDatabaseEnv, env, io);
  try {
    const ran = await runMigrations({
      databaseUrl: DATABASE_URL,
      log: {
        info: (message) => logger.debug(message),
        warn: (message) => logger.warn(message),
        error: (message) => logger.error(message),
      },
    });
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
