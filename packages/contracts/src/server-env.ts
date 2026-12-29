import { z } from 'zod';
import {
  EnvValidationError,
  presentStrings,
  validateEnv,
  type EnvProblem,
  type EnvSource,
} from './env-core.js';
import {
  maxAiDailyTokenCap,
  maxDegradationBannerChars,
  minMetricsTokenLength,
  minSessionSecretLength,
} from './limits.js';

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

/**
 * A 256-bit key for the secrets vault (AES-256-GCM), base64 or base64url: 43 characters, or 44
 * ending in "=". Generate one with
 * node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"
 */
export const SecretKey = z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/);

/** Names of the vault keys: SECRET_KEY_V1, SECRET_KEY_V2, … (the number is the key version). */
export const SECRET_KEY_NAME = /^SECRET_KEY_V([1-9][0-9]{0,5})$/;

/**
 * The sender of notification emails: an address, optionally with a display name, e.g.
 * "Live Tables <notify@example.com>". One line (no header injection); its domain must have the
 * SPF, DKIM and DMARC records of docs/runbook.md.
 */
export const EmailFrom = z
  .string()
  .max(320)
  .regex(/^(?:[^<>\r\n"]{1,100} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/);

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
  /**
   * Key version 1 of the secrets vault. Later versions are SECRET_KEY_V2, SECRET_KEY_V3, … (see
   * parseSecretKeyring); at least one version must be set. A secret: never log or send it.
   */
  SECRET_KEY_V1: SecretKey.optional(),
  /**
   * Server API token of the transactional email provider (Postmark), used by apps/worker only.
   * Absent: notifications stay in the app and no email is sent. A secret: never log or send it.
   */
  EMAIL_API_KEY: z
    .string()
    .max(200)
    .regex(/^[\x21-\x7e]+$/)
    .optional(),
  /** Sender of notification emails (required with EMAIL_API_KEY). */
  EMAIL_FROM: EmailFrom.optional(),
  /**
   * Public base URL of the API, e.g. https://api.example.com: the one-click unsubscribe link of
   * every email points there (required with EMAIL_API_KEY).
   */
  PUBLIC_API_URL: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * Folder of the database backups (P49): an absolute path on the worker's machine, e.g.
   * /var/backups/livetables. Absent: the worker makes no daily backup. A backup holds personal
   * data and encrypted secrets: keep the folder private and copy it off the machine.
   */
  BACKUP_DIR: z
    .string()
    .max(1000)
    .regex(/^(?:\/|[A-Za-z]:[\\/])\P{Cc}*$/u)
    .optional(),
});
export type ServerEnv = z.infer<typeof ServerEnv>;

/** The variables sending emails needs besides EMAIL_API_KEY. */
export const emailEnvNames = ['EMAIL_FROM', 'PUBLIC_API_URL'] as const;

/**
 * Variables of apps/api: the shared server variables plus API-only ones. The OIDC variables are
 * optional here because the development login can replace single sign-on; `parseApiEnv` requires
 * all four unless NODE_ENV is "development" (and all four as soon as one is set).
 */
export const ApiEnv = ServerEnv.extend({
  /** Browser origins allowed to call the API (CORS allowlist). Every other origin is rejected. */
  CORS_ALLOWED_ORIGINS: originList,
  /** "development" enables the development login (never in production). Default: production. */
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  /** Issuer URL of the OpenID Connect identity provider (https), e.g. https://id.example.com. */
  OIDC_ISSUER: z.url({ protocol: /^https$/ }).optional(),
  /** Client ID of this app at the identity provider. */
  OIDC_CLIENT_ID: z.string().max(255).optional(),
  /** Client secret of this app at the identity provider. A secret: never log or send it. */
  OIDC_CLIENT_SECRET: z.string().optional(),
  /** The API's /auth/callback URL, exactly as registered at the identity provider. */
  OIDC_REDIRECT_URI: z.url({ protocol: /^https?$/ }).optional(),
  /** Key for session token hashes and the sign-in cookie. A secret: never log or send it. */
  SESSION_SECRET: z.string().min(minSessionSecretLength),
  /**
   * API key of the AI provider, used by the API's AI gateway only (required with FEATURE_AI=true).
   * A secret: never log it, never send it anywhere but to the provider.
   */
  AI_API_KEY: z
    .string()
    .max(500)
    .regex(/^[\x21-\x7e]+$/)
    .optional(),
  /**
   * Tokens (input plus output) the whole service may use per UTC day (required with
   * FEATURE_AI=true). When the day's total reaches it, every AI call is refused until midnight UTC.
   */
  AI_DAILY_TOKEN_CAP: z
    .string()
    .regex(/^[1-9][0-9]{0,12}$/)
    .transform(Number)
    .pipe(z.int().max(maxAiDailyTokenCap))
    .optional(),
  /**
   * The degradation banner (P48): one line of plain text the web app shows on every page while
   * it is set (served by GET /status). Absent: no banner. Not a secret; never markup.
   */
  DEGRADATION_BANNER: z
    .string()
    .trim()
    .min(1)
    .max(maxDegradationBannerChars)
    .regex(/^\P{Cc}+$/u)
    .optional(),
  /**
   * Bearer token a metrics scraper sends to GET /metrics (P48). Absent: GET /metrics answers 404.
   * A secret: never log it or send it anywhere.
   */
  METRICS_TOKEN: z
    .string()
    .min(minMetricsTokenLength)
    .max(500)
    .regex(/^[\x21-\x7e]+$/)
    .optional(),
});
export type ApiEnv = z.infer<typeof ApiEnv>;

/** The variables the AI gateway needs with FEATURE_AI=true; see `parseApiEnv`. */
export const aiEnvNames = ['AI_API_KEY', 'AI_DAILY_TOKEN_CAP'] as const;

/** The variables single sign-on needs; see `parseApiEnv`. */
export const oidcEnvNames = [
  'OIDC_ISSUER',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'OIDC_REDIRECT_URI',
] as const;

/** Variables of the database scripts (migrate, seed) in packages/server-core. */
export const DatabaseEnv = ServerEnv.pick({ DATABASE_URL: true });
export type DatabaseEnv = z.infer<typeof DatabaseEnv>;

/** Variables of the manual backup script (`pnpm db:backup`): BACKUP_DIR is required there. */
export const BackupEnv = ServerEnv.pick({ DATABASE_URL: true, BACKUP_DIR: true }).required({
  BACKUP_DIR: true,
});
export type BackupEnv = z.infer<typeof BackupEnv>;

/** Names of all server-only variables. */
export const serverEnvNames = Object.keys(ApiEnv.shape) as readonly (keyof ApiEnv)[];

const SECRET_KEY_HINT =
  'a 32-byte key in base64 (43 characters, or 44 ending in "="); at least one SECRET_KEY_V<n> is required';

/** The vault keys by version, and which one encrypts new secrets. */
export interface SecretKeyring {
  /** The highest version set: new and re-encrypted secrets use it. */
  readonly current: number;
  /** Every key set, by version, as base64 text. Old versions decrypt secrets not rotated yet. */
  readonly keys: ReadonlyMap<number, string>;
}

/** The vault keys in `vars` and the problems with them (no values). */
const readSecretKeys = (
  vars: Readonly<Record<string, string>>,
): { readonly keys: Map<number, string>; readonly problems: EnvProblem[] } => {
  const keys = new Map<number, string>();
  const problems: EnvProblem[] = [];
  for (const [name, value] of Object.entries(vars)) {
    const match = SECRET_KEY_NAME.exec(name);
    if (match === null) continue;
    if (SecretKey.safeParse(value).success) keys.set(Number(match[1]), value);
    else problems.push({ name, problem: 'invalid', expected: SECRET_KEY_HINT });
  }
  if (keys.size === 0 && problems.length === 0) {
    problems.push({ name: 'SECRET_KEY_V1', problem: 'missing', expected: SECRET_KEY_HINT });
  }
  return { keys, problems };
};

/**
 * The secrets vault keys: every SECRET_KEY_V<n> that is set. The highest version encrypts; the
 * others only decrypt secrets that the rotation command has not re-encrypted yet.
 * @throws EnvValidationError when none is set or one is not a 32-byte base64 key.
 */
export const parseSecretKeyring = (source: EnvSource): SecretKeyring => {
  const { keys, problems } = readSecretKeys(presentStrings(source));
  if (problems.length > 0) throw new EnvValidationError(problems);
  return { current: Math.max(...keys.keys()), keys };
};

/** What each server variable must look like, for error messages. Never includes values. */
const serverEnvHints: Readonly<Record<keyof ApiEnv, string>> = {
  PUBLIC_APP_URL: 'an http(s) URL',
  DATABASE_URL: 'a postgres:// or postgresql:// URL',
  FEATURE_AI: '"true" or "false"',
  FEATURE_WEBHOOKS: '"true" or "false"',
  CORS_ALLOWED_ORIGINS: 'comma-separated http(s) origins without paths or wildcards',
  NODE_ENV: '"development", "test" or "production"',
  OIDC_ISSUER:
    'the https issuer URL of the identity provider (required unless NODE_ENV=development)',
  OIDC_CLIENT_ID: 'the client ID at the identity provider (required unless NODE_ENV=development)',
  OIDC_CLIENT_SECRET:
    'the client secret at the identity provider (required unless NODE_ENV=development)',
  OIDC_REDIRECT_URI:
    'the http(s) URL of the API route /auth/callback (required unless NODE_ENV=development)',
  SESSION_SECRET: `at least ${String(minSessionSecretLength)} random characters`,
  SECRET_KEY_V1: SECRET_KEY_HINT,
  EMAIL_API_KEY: 'the server API token of the email provider (visible ASCII, no spaces)',
  EMAIL_FROM: 'a sender address such as notify@example.com or "Live Tables <notify@example.com>"',
  PUBLIC_API_URL: 'the http(s) URL of the API (required with EMAIL_API_KEY)',
  BACKUP_DIR: 'an absolute folder path, e.g. /var/backups/livetables',
  AI_API_KEY:
    'the API key of the AI provider (visible ASCII, no spaces; required with FEATURE_AI=true)',
  AI_DAILY_TOKEN_CAP: `a whole number of tokens from 1 to ${String(maxAiDailyTokenCap)} (required with FEATURE_AI=true)`,
  DEGRADATION_BANNER: `one line of plain text, at most ${String(maxDegradationBannerChars)} characters`,
  METRICS_TOKEN: `at least ${String(minMetricsTokenLength)} visible ASCII characters, no spaces`,
};

/** EMAIL_FROM and PUBLIC_API_URL when EMAIL_API_KEY is set but they are not. */
const emailProblems = (vars: Readonly<Record<string, string>>): EnvProblem[] =>
  vars['EMAIL_API_KEY'] === undefined
    ? []
    : emailEnvNames
        .filter((name) => vars[name] === undefined)
        .map((name): EnvProblem => ({ name, problem: 'missing', expected: serverEnvHints[name] }));

const byName = (a: EnvProblem, b: EnvProblem) => (a.name < b.name ? -1 : 1);

/** Problems of the vault keys not reported by the schema already (SECRET_KEY_V1 is in it). */
const extraKeyProblems = (
  vars: Readonly<Record<string, string>>,
  reported: readonly EnvProblem[],
): EnvProblem[] =>
  readSecretKeys(vars).problems.filter(
    (problem) => !reported.some((other) => other.name === problem.name),
  );

const parseWith =
  <S extends z.ZodObject>(schema: S, withKeys: boolean) =>
  (source: EnvSource): z.output<S> => {
    const vars = presentStrings(source);
    const { data, problems } = validateEnv(schema, vars, serverEnvHints);
    const all = withKeys
      ? [...problems, ...extraKeyProblems(vars, problems), ...emailProblems(vars)].sort(byName)
      : problems;
    if (data === undefined || all.length > 0) throw new EnvValidationError(all);
    return data;
  };

/**
 * Validates the variables every server process needs (apps/worker), the vault keys included
 * (at least one SECRET_KEY_V<n>, each a 32-byte base64 key), and with EMAIL_API_KEY also
 * EMAIL_FROM and PUBLIC_API_URL.
 * @throws EnvValidationError listing every missing or invalid variable.
 */
export const parseServerEnv: (source: EnvSource) => ServerEnv = parseWith(ServerEnv, true);

/**
 * Validates the variables of apps/api. Single sign-on (the OIDC variables) is required unless
 * NODE_ENV is "development"; there, it is optional but must then be complete. FEATURE_AI=true
 * requires AI_API_KEY and AI_DAILY_TOKEN_CAP.
 * @throws EnvValidationError listing every missing or invalid variable.
 */
export const parseApiEnv = (source: EnvSource): ApiEnv => {
  const vars = presentStrings(source);
  const { data, problems } = validateEnv(ApiEnv, vars, serverEnvHints);
  const oidcNeeded =
    vars['NODE_ENV'] !== 'development' || oidcEnvNames.some((name) => vars[name] !== undefined);
  const missing = oidcNeeded
    ? oidcEnvNames
        .filter((name) => vars[name] === undefined)
        .map((name): EnvProblem => ({ name, problem: 'missing', expected: serverEnvHints[name] }))
    : [];
  const aiMissing =
    vars['FEATURE_AI'] === 'true'
      ? aiEnvNames
          .filter((name) => vars[name] === undefined)
          .map((name): EnvProblem => ({ name, problem: 'missing', expected: serverEnvHints[name] }))
      : [];
  const all = [...problems, ...missing, ...aiMissing, ...extraKeyProblems(vars, problems)].sort(
    byName,
  );
  if (data === undefined || all.length > 0) throw new EnvValidationError(all);
  return data;
};

/**
 * Validates the variables of the database scripts (DATABASE_URL only).
 * @throws EnvValidationError when DATABASE_URL is missing or invalid.
 */
export const parseDatabaseEnv: (source: EnvSource) => DatabaseEnv = parseWith(DatabaseEnv, false);

/**
 * Validates the variables of the manual backup script: DATABASE_URL and BACKUP_DIR.
 * @throws EnvValidationError when either is missing or invalid.
 */
export const parseBackupEnv: (source: EnvSource) => BackupEnv = parseWith(BackupEnv, false);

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
