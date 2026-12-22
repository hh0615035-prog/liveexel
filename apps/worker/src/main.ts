// Process entry point of the worker. Validates the environment once, before anything else, and
// exits with one message listing every missing or invalid variable (never their values).
import { loadEnvOrExit, parseServerEnv, type ServerEnv } from '@livetables/contracts/server-env';

export const env: ServerEnv = loadEnvOrExit(parseServerEnv, process.env, {
  writeError: (text) => {
    process.stderr.write(text);
  },
  exit: (code) => process.exit(code),
});
