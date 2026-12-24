import { z } from 'zod';
import { EnvValidationError, presentStrings, validateEnv, type EnvSource } from './env-core.js';

/**
 * Server-only environment variables of apps/api and apps/worker (and the database scripts of
 * packages/server-core), validated once at startup.
 * The process stops with one message listing every problem; values are never printed (they
 * may be secrets).
 *
 * Imported as `@livetables/contracts/server-env`. Not exported from the package's main entry,
 * so the names never reach the browser bundle; only api, worker and server-core may import it
 * (ESLint boundaries rule).
 */

/** "true" or "false"; absent means false. */
const featureFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

/**
 * An exact web origin as browsers send it: http(s), lowercase host (or bracketed IPv6),
 * optional port. No path, no trailing slash, no wildcard.
 */
const ExactOrigin = z
  .string()
  .regex(/^https?:\/\/([a-z0-9-]+(\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(:[0-9]{1,5})?$/);

/** Comma-separated exact origins, e.g. "https://app.example.com,http://localhost:5173". */
const originList = z
  .string()
  .transform((value) => value.split(',').map((origin) => origin.trim()))
  .pipe(z.array(ExactOrigin).min(1));

/**
 * PostgreSQL connection URL, e.g. postgres://user:password@localhost:5432/livetables. It holds
 * the database password: never log it or send it anywhere.
 */
const DatabaseUrl = z.url({ protocol: /^postgres(?:ql)?$/ });

/** Variables every server process needs. */
export const ServerEnv = z.object({
  /** Public base URL of the web app, e.g. https://app.example.com (used for links). */
  PUBLIC_APP_URL: z.url({ protocol: /^https?$/ }),
  /** PostgreSQL connection URL of the app database. */
  DATABASE_URL: DatabaseUrl,
  /** Enables the AI assistant. */
  FEATURE_AI: featureFlag,
  /** Enables webhook triggers. */
  FEATURE_WEBHOOKS: featureFlag,
});
export type ServerEnv = z.infer<typeof ServerEnv>;

/** Variables of apps/api: the shared server variables plus API-only ones. */
export const ApiEnv = ServerEnv.extend({
  /** Browser origins allowed to call the API (CORS allowlist). Every other origin is rejected. */
  CORS_ALLOWED_ORIGINS: originList,
});
export type ApiEnv = z.infer<typeof ApiEnv>;

/** Variables of the database scripts (migrate, seed) in packages/server-core. */
export const DatabaseEnv = ServerEnv.pick({ DATABASE_URL: true });
export type DatabaseEnv = z.infer<typeof DatabaseEnv>;

/** Names of all server-only variables. */
export const serverEnvNames = Object.keys(ApiEnv.shape) as readonly (keyof ApiEnv)[];

/** What each server variable must look like, for error messages. Never includes values. */
const serverEnvHints: Readonly<Record<keyof ApiEnv, string>> = {
  PUBLIC_APP_URL: 'an http(s) URL',
  DATABASE_URL: 'a postgres:// or postgresql:// URL',
  FEATURE_AI: '"true" or "false"',
  FEATURE_WEBHOOKS: '"true" or "false"',
  CORS_ALLOWED_ORIGINS: 'comma-separated http(s) origins without paths or wildcards',
};

const parseWith =
  <S extends z.ZodObject>(schema: S) =>
  (source: EnvSource): z.output<S> => {
    const { data, problems } = validateEnv(schema, presentStrings(source), serverEnvHints);
    if (data === undefined || problems.length > 0) throw new EnvValidationError(problems);
    return data;
  };

/**
 * Validates the variables every server process needs (apps/worker).
 * @throws EnvValidationError listing every missing or invalid variable.
 */
export const parseServerEnv: (source: EnvSource) => ServerEnv = parseWith(ServerEnv);

/**
 * Validates the variables of apps/api.
 * @throws EnvValidationError listing every missing or invalid variable.
 */
export const parseApiEnv: (source: EnvSource) => ApiEnv = parseWith(ApiEnv);

/**
 * Validates the variables of the database scripts (DATABASE_URL only).
 * @throws EnvValidationError when DATABASE_URL is missing or invalid.
 */
export const parseDatabaseEnv: (source: EnvSource) => DatabaseEnv = parseWith(DatabaseEnv);

/** How a process reports a fatal startup error. Injected so it can be tested. */
export interface StartupIo {
  readonly writeError: (text: string) => void;
  readonly exit: (code: number) => never;
}

/**
 * Startup helper for apps/api and apps/worker: validates the variables once with `parse` and,
 * on failure, writes the single problem list (no values) and exits with code 1. Fail fast.
 */
export const loadEnvOrExit = <T>(
  parse: (source: EnvSource) => T,
  source: EnvSource,
  io: StartupIo,
): T => {
  try {
    return parse(source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      io.writeError(`${error.message}\n`);
      return io.exit(1);
    }
    throw error;
  }
};
