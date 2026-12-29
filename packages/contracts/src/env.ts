import { z } from 'zod';
import { EnvValidationError, presentStrings, validateEnv, type EnvProblem } from './env-core.js';

/**
 * Environment variables shared by every app, and the browser (apps/web) variables.
 *
 * Server-only variables live in `./server-env.ts`, exported as `@livetables/contracts/server-env`
 * and deliberately NOT from this package's main entry, so they never end up in the browser
 * bundle. Every variable is documented in `.env.example`.
 */

export { EnvValidationError, type EnvProblem, type EnvSource } from './env-core.js';

/** Prefix of the only variables apps/web may read. Must match `envPrefix` in apps/web/vite.config.ts. */
export const PUBLIC_CLIENT_ENV_PREFIX = 'VITE_PUBLIC_';

/**
 * Base URL of the API as the browser reaches it: http(s), no user name or password, no query or
 * fragment; an optional path prefix is kept. Trailing slashes are dropped, so paths such as
 * "/auth/session" can be appended.
 */
const ApiBaseUrl = z
  .url({ protocol: /^https?$/ })
  .refine((value) => {
    const authority = value.replace(/^https?:\/\//i, '').split('/')[0] ?? '';
    return !authority.includes('@') && !/[?#]/.test(value);
  })
  .transform((value) => value.replace(/\/+$/, ''));

/** Variables of apps/web. Every name starts with `PUBLIC_CLIENT_ENV_PREFIX`. */
export const WebEnv = z.object({
  /**
   * Where the API is, e.g. https://api.example.com. Set: the app signs in through the API and
   * shows the login page without a session. Unset: no sign-in; the app works in this browser only.
   */
  VITE_PUBLIC_API_URL: ApiBaseUrl.optional(),
  /**
   * Where the web app and its public pages are, e.g. https://app.example.com (P49). Read when the
   * app is built: the canonical and Open Graph links of the landing, terms and privacy pages and
   * sitemap.xml use it. Unset: those links and sitemap.xml are left out.
   */
  VITE_PUBLIC_SITE_URL: ApiBaseUrl.optional(),
});
export type WebEnv = z.infer<typeof WebEnv>;

/** What each browser variable must look like (for error messages; never the value). */
const WEB_ENV_HINTS: Readonly<Record<string, string>> = {
  VITE_PUBLIC_API_URL: 'an http(s) URL without user name, query or fragment',
  VITE_PUBLIC_SITE_URL: 'an http(s) URL without user name, query or fragment',
};

/**
 * Validates the browser variables. Any `VITE_*` variable without the public prefix is rejected,
 * as defense in depth on top of Vite's `envPrefix`.
 * @throws EnvValidationError listing every problem.
 */
export const parseWebEnv = (source: Readonly<Record<string, unknown>>): WebEnv => {
  const vars = presentStrings(source);
  const forbidden = Object.keys(vars)
    .filter((name) => name.startsWith('VITE_') && !name.startsWith(PUBLIC_CLIENT_ENV_PREFIX))
    .sort()
    .map((name): EnvProblem => ({ name, problem: 'not allowed in the browser' }));
  const { data, problems } = validateEnv(WebEnv, vars, WEB_ENV_HINTS);
  const all = [...forbidden, ...problems];
  if (data === undefined || all.length > 0) throw new EnvValidationError(all);
  return data;
};
