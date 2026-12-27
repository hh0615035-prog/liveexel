// PII scrubbing for error reports (P48), shared by the web app, the API and the worker. An error
// report keeps what helps find a bug (the error's name, its message and stack with personal data
// and secrets masked, the page path) and never carries an email address, an IP address, a token,
// a URL's query string or fragment, a long number (a phone or card number) or the value of a
// field whose name says it is secret or personal. Pure: no I/O.
import { maxLogRedactionDepth } from './limits.js';

/** What replaces each kind of masked text. */
export const SCRUBBED = {
  email: '[email]',
  ip: '[ip]',
  token: '[token]',
  number: '[number]',
  query: '[query]',
  redacted: '[redacted]',
} as const;

const URL_WITH_QUERY = /\b(https?:\/\/[^\s?#"'<>`]*)[?#][^\s"'<>`]*/gi;
const AUTH_SCHEME = /\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const SECRET_ASSIGNMENT =
  /\b(token|secret|password|passwd|pwd|api[_-]?key|apikey|authorization|cookie|session[_-]?id|access[_-]?key|private[_-]?key|signature)(["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6 = /\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;
const LONG_NUMBER = /(?<![\w.:])\+?\d(?:[\d \-().]{6,}\d)(?![\w.])/g;

/**
 * `text` with personal data and secrets masked: URL query strings and fragments, credentials
 * after an auth scheme, JWTs, values assigned to secret-like names, email and IP addresses,
 * long random-looking tokens and long numbers.
 */
export const scrubText = (text: string): string =>
  text
    .replace(URL_WITH_QUERY, `$1?${SCRUBBED.query}`)
    .replace(AUTH_SCHEME, `$1 ${SCRUBBED.token}`)
    .replace(JWT, SCRUBBED.token)
    .replace(SECRET_ASSIGNMENT, `$1$2${SCRUBBED.redacted}`)
    .replace(EMAIL, SCRUBBED.email)
    .replace(IPV4, SCRUBBED.ip)
    .replace(IPV6, SCRUBBED.ip)
    .replace(LONG_TOKEN, SCRUBBED.token)
    .replace(LONG_NUMBER, SCRUBBED.number);

/** `text` scrubbed, then cut to `max` characters (the cut ends with "…"). */
export const scrubAndCut = (text: string, max: number): string => {
  const scrubbed = scrubText(text);
  return scrubbed.length > max ? `${scrubbed.slice(0, max - 1)}…` : scrubbed;
};

/** The path of a page or request without its query string and fragment (tokens live there). */
export const scrubPath = (path: string): string => {
  const end = path.search(/[?#]/);
  return scrubText(end === -1 ? path : path.slice(0, end));
};

/** Field names whose values are never kept (compared lowercase, without "_" and "-"). */
const SENSITIVE_SUFFIXES = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'session',
  'email',
  'phone',
  'useragent',
  'displayname',
  'question',
  'description',
];
/** Short names kept out only as the whole field name ("ip", not "tooltip"). */
const SENSITIVE_NAMES = [
  'ip',
  'name',
  'address',
  'body',
  'headers',
  'value',
  'values',
  'text',
  'content',
];

const isSensitiveKey = (key: string): boolean => {
  const plain = key.toLowerCase().replace(/[_-]/g, '');
  return SENSITIVE_NAMES.includes(plain) || SENSITIVE_SUFFIXES.some((name) => plain.endsWith(name));
};

/**
 * Error context with every string scrubbed and the values of sensitive fields (secrets, personal
 * data, cell values, user text) replaced. Nesting deeper than maxLogRedactionDepth is dropped.
 */
export const scrubValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= maxLogRedactionDepth) return SCRUBBED.redacted;
  if (Array.isArray(value)) return value.map((item: unknown) => scrubValue(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      isSensitiveKey(key) ? SCRUBBED.redacted : scrubValue(inner, depth + 1),
    ]),
  );
};
