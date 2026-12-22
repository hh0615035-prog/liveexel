// Process entry point of the API. Validates the environment once, before anything else, and
// exits with one message listing every missing or invalid variable (never their values).
import { loadEnvOrExit, parseApiEnv, type ApiEnv } from '@livetables/contracts/server-env';

export const env: ApiEnv = loadEnvOrExit(parseApiEnv, process.env, {
  writeError: (text) => {
    process.stderr.write(text);
  },
  exit: (code) => process.exit(code),
});
