// What the proxy checks on a URL before resolving it: https only, no user name or password, an
// allowed port and a sane length. Applied to the first URL and to every redirect target.
import { maxProxyUrlLength, proxyAllowedPorts, type ProxyErrorCode } from '@livetables/contracts';

export type UrlCheck =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly error: ProxyErrorCode; readonly url?: URL };

/** The port a URL connects to (an https URL without one uses 443). */
export const portOf = (url: URL): number => (url.port === '' ? 443 : Number(url.port));

/** The host name to resolve: IPv6 literals lose their brackets. */
export const hostnameOf = (url: URL): string => url.hostname.replace(/^\[(.*)\]$/, '$1');

/**
 * Checks a URL the proxy is asked to fetch (or is redirected to). `url` on a failure is the parsed
 * URL when there is one, so the attempt can still be logged by host and path.
 */
export const checkProxyUrl = (raw: string | URL, base?: URL): UrlCheck => {
  const text = typeof raw === 'string' ? raw : raw.href;
  if (text.length > maxProxyUrlLength) return { ok: false, error: 'INVALID_URL' };
  let url: URL;
  try {
    url = new URL(text, base);
  } catch {
    return { ok: false, error: 'INVALID_URL' };
  }
  if (url.href.length > maxProxyUrlLength) return { ok: false, error: 'INVALID_URL' };
  if (url.protocol === 'http:') return { ok: false, error: 'HTTPS_REQUIRED', url };
  if (url.protocol !== 'https:') return { ok: false, error: 'HTTPS_REQUIRED' };
  if (url.hostname === '') return { ok: false, error: 'INVALID_URL' };
  if (url.username !== '' || url.password !== '') {
    return { ok: false, error: 'CREDENTIALS_IN_URL', url };
  }
  if (!proxyAllowedPorts.includes(portOf(url))) {
    return { ok: false, error: 'PORT_NOT_ALLOWED', url };
  }
  url.hash = '';
  return { ok: true, url };
};
