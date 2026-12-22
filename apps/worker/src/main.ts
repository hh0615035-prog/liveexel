// Process entry point of the worker. Validates the environment once, before anything else, and
// exits with one message listing every missing or invalid variable (never their values).
import { loadServerEnvOrExit, type ServerEnv } from '@livetables/contracts/server-env';

export const env: ServerEnv = loadServerEnvOrExit(process.env, {
  writeError: (text) => {
    process.stderr.write(text);
  },
  exit: (code) => process.exit(code),
});
