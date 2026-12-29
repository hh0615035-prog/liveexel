// Process entry point of the worker. Validates the environment once, before anything else, and
// exits with one message listing every missing or invalid variable (never their values). Run as
// the process (`pnpm worker:start`), it then starts the worker and stops it gracefully on SIGINT
// or SIGTERM: no new polls or jobs, running jobs finish (up to workerShutdownMillis).
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnvOrExit, parseServerEnv, type ServerEnv } from '@livetables/contracts/server-env';
import { createLogger, type Logger } from '@livetables/logger';
import { startWorker } from './service.js';

export const env: ServerEnv = loadEnvOrExit(parseServerEnv, process.env, {
  writeError: (text) => {
    process.stderr.write(text);
  },
  exit: (code) => process.exit(code),
});

/** The worker's only logger; every line it writes is redacted (see @livetables/logger). */
export const logger: Logger = createLogger({ name: 'worker' });

logger.info(
  {
    featureAi: env.FEATURE_AI,
    featureWebhooks: env.FEATURE_WEBHOOKS,
    emailEnabled: env.EMAIL_API_KEY !== undefined,
    backupEnabled: env.BACKUP_DIR !== undefined,
  },
  'environment validated',
);

/** Starts the worker and installs the shutdown signals. */
const run = async (): Promise<void> => {
  const service = await startWorker(env, logger);
  let signalled = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (signalled) return;
    signalled = true;
    logger.info({ signal }, 'shutting down');
    service.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        logger.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

const entry = process.argv[1];
if (entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url) {
  run().catch((error: unknown) => {
    logger.error({ err: error }, 'worker failed to start');
    process.exit(1);
  });
}
