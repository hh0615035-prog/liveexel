// Process entry point of the API. Validates the environment once, before anything else, and
// exits with one message listing every missing or invalid variable (never their values).
import { loadEnvOrExit, parseApiEnv, type ApiEnv } from '@livetables/contracts/server-env';
import { createLogger, type Logger } from '@livetables/logger';

export const env: ApiEnv = loadEnvOrExit(parseApiEnv, process.env, {
  writeError: (text) => {
    process.stderr.write(text);
  },
  exit: (code) => process.exit(code),
});

/** The API's only logger; every line it writes is redacted (see @livetables/logger). */
export const logger: Logger = createLogger({ name: 'api' });

logger.info(
  {
    featureAi: env.FEATURE_AI,
    featureWebhooks: env.FEATURE_WEBHOOKS,
    singleSignOn: env.OIDC_ISSUER !== undefined,
    // Whether they are set, never their values.
    degradationBanner: env.DEGRADATION_BANNER !== undefined,
    metricsEndpoint: env.METRICS_TOKEN !== undefined,
  },
  'environment validated',
);

if (env.NODE_ENV === 'development') {
  logger.warn(
    'NODE_ENV=development: the development login is enabled; never run it like this on a reachable server',
  );
}
