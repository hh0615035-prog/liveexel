// Process entry point of the worker. Validates the environment once, before anything else, and
// exits with one message listing every missing or invalid variable (never their values).
import { loadEnvOrExit, parseServerEnv, type ServerEnv } from '@livetables/contracts/server-env';
import { createLogger, type Logger } from '@livetables/logger';

export const env: ServerEnv = loadEnvOrExit(parseServerEnv, process.env, {
  writeError: (text) => {
    process.stderr.write(text);
  },
  exit: (code) => process.exit(code),
});

/** The worker's only logger; every line it writes is redacted (see @livetables/logger). */
export const logger: Logger = createLogger({ name: 'worker' });

logger.info(
  { featureAi: env.FEATURE_AI, featureWebhooks: env.FEATURE_WEBHOOKS },
  'environment validated',
);
