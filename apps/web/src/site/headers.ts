// Security headers of the static web hosting (P49), written to dist/_headers when the app is
// built (the format of Netlify and Cloudflare Pages; other hosts need them copied into their
// own configuration, see docs/runbook.md) and sent by `vite preview`, which the end-to-end tests
// use. The same headers as the API sends (tooling/web-headers.test.ts compares them), except
// that the Content-Security-Policy allows what the app needs: its own scripts and styles, the
// engine's worker, images from data: and blob: URLs, and requests to the API. Imports nothing
// from the workspace packages: vite.config.ts loads it before they are built.

/** Two years, as the API's HSTS header. */
const HSTS_MAX_AGE_SECONDS = 63_072_000;

/** The origin of an http(s) URL, e.g. "https://api.example.com" for ".../v1". */
const originOf = (url: string): string => new URL(url).origin;

/**
 * The Content-Security-Policy of the web app. `apiUrl` (VITE_PUBLIC_API_URL) is the only other
 * origin it may call. Styles allow 'unsafe-inline' because the dialogs' scroll lock adds a
 * <style> element at run time; scripts never do.
 */
export const contentSecurityPolicy = (apiUrl: string | undefined): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${apiUrl === undefined ? '' : ` ${originOf(apiUrl)}`}`,
    "worker-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

/** The headers of every response of the web hosting. */
export const webSecurityHeaders = (
  apiUrl: string | undefined,
): Readonly<Record<string, string>> => ({
  'Strict-Transport-Security': `max-age=${String(HSTS_MAX_AGE_SECONDS)}; includeSubDomains`,
  'Content-Security-Policy': contentSecurityPolicy(apiUrl),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
});

/**
 * Public view links (P40, PUBLIC_VIEW_PATH with or without a trailing slash) are kept out of
 * search engines by a header too, as the API does (PUBLIC_ROBOTS). A test checks both values.
 */
export const PUBLIC_VIEW_HEADER_PATHS = ['/view', '/view/'] as const;
export const PUBLIC_VIEW_ROBOTS = 'noindex, nofollow, noarchive';

/** The _headers file: the security headers on every path, and X-Robots-Tag on public links. */
export const headersFile = (apiUrl: string | undefined): string =>
  [
    '# Written by the build (apps/web/src/site/headers.ts); do not edit dist/_headers by hand.',
    '/*',
    ...Object.entries(webSecurityHeaders(apiUrl)).map(([name, value]) => `  ${name}: ${value}`),
    ...PUBLIC_VIEW_HEADER_PATHS.flatMap((path) => [path, `  X-Robots-Tag: ${PUBLIC_VIEW_ROBOTS}`]),
    '',
  ].join('\n');
