import { z } from 'zod';
import { EnvValidationError, presentStrings, validateEnv, type EnvSource } from './env-core.js';

/**
 * Server-only environment variables of apps/api and apps/worker, validated once at startup.
 * The process stops with one message listing every problem; values are never printed (they
 * may be secrets).
 *
 * Imported as `@livetables/contracts/server-env`. Not exported from the package's main entry,
 * so the names never reach the browser bundle; apps/web and the engine may not import it
 * (ESLint boundaries rule).
 */

/** "true" or "false"; absent means false. */
const featureFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const ServerEnv = z.object({
  /** Public base URL of the web app, e.g. https://app.example.com (used for links). */
  PUBLIC_APP_URL: z.url({ protocol: /^https?$/ }),
  /** Enables the AI assistant. */
  FEATURE_AI: featureFlag,
  /** Enables webhook triggers. */
  FEATURE_WEBHOOKS: featureFlag,
});
export type ServerEnv = z.infer<typeof ServerEnv>;

/** Names of all server-only variables. */
export const serverEnvNames = Object.keys(ServerEnv.shape) as readonly (keyof ServerEnv)[];

/** What each server variable must look like, for error messages. Never includes values. */
const serverEnvHints: Readonly<Record<keyof ServerEnv, string>> = {
  PUBLIC_APP_URL: 'an http(s) URL',
  FEATURE_AI: '"true" or "false"',
  FEATURE_WEBHOOKS: '"true" or "false"',
};

/**
 * Validates the server variables.
 * @throws EnvValidationError listing every missing or invalid variable.
 */
export const parseServerEnv = (source: EnvSource): ServerEnv => {
  const { data, problems } = validateEnv(ServerEnv, presentStrings(source), serverEnvHints);
  if (data === undefined || problems.length > 0) throw new EnvValidationError(problems);
  return data;
};

/** How a process reports a fatal startup error. Injected so it can be tested. */
export interface StartupIo {
  readonly writeError: (text: string) => void;
  readonly exit: (code: number) => never;
}

/**
 * Startup helper for apps/api and apps/worker: validates the server variables once and, on
 * failure, writes the single problem list (no values) and exits with code 1. Fail fast.
 */
export const loadServerEnvOrExit = (source: EnvSource, io: StartupIo): ServerEnv => {
  try {
    return parseServerEnv(source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      io.writeError(`${error.message}\n`);
      return io.exit(1);
    }
    throw error;
  }
};
