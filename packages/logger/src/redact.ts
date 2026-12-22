// Redaction layer for log entries. It runs on the finished JSON line, after pino has merged the
// message, child bindings and serialized errors, so nothing reaches the output unredacted:
// credential headers are removed, secret-named fields are masked, and secrets or emails found
// inside any string are replaced. Every function here is pure, bounded and never throws.
import { maxLogRedactionDepth, maxLogStringLength } from '@livetables/contracts';

/** Replacement for a masked secret. */
export const REDACTED = '[REDACTED]';
/** Replacement for a masked email address. */
export const REDACTED_EMAIL = '[REDACTED_EMAIL]';
/** Replacement for a value nested deeper than `maxLogRedactionDepth`. */
export const TRUNCATED = '[TRUNCATED]';
/** Appended to a string cut at `maxLogStringLength`. */
export const STRING_CUT_MARKER = '…[cut]';
/** Message of the line written in place of a log line that is not valid JSON. */
export const UNPARSABLE_LINE_MESSAGE = 'log line dropped: not valid JSON';
/** pino's number for the `error` level, used for the notice above. */
const ERROR_LEVEL_NUMBER = 50;

/** Keys removed entirely, wherever they appear (headers objects included). Case-insensitive. */
const REMOVED_KEY = /^(?:authorization|proxy-authorization|cookie|set-cookie)$/i;

/** Keys whose value is masked, whatever its type. Case-insensitive, matches anywhere in the key. */
const SECRET_KEY =
  /passw(?:or)?d|passphrase|secret|token|api[-_]?key|private[-_]?key|access[-_]?key|credential|session[-_]?id|^auth$/i;

// Regexes below bound every repetition that could otherwise rescan the rest of the string from
// each start position (quadratic time on hostile log text).

/** `scheme://user:password@host` → `scheme://[REDACTED]@host`. */
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/:@]+:[^\s/@]+@/gi;

/** `Authorization: …`, `Cookie: …` header text inside a string → the whole value is masked. */
const CREDENTIAL_HEADER_TEXT =
  /\b((?:proxy-)?authorization|(?:set-)?cookie)(["']?\s{0,8}[:=]\s{0,8}["']?)[^\r\n"']+/gi;

/**
 * `Bearer <token>` → keeps the scheme, masks the token. A repeated scheme word ("bearer Bearer
 * <token>", e.g. from a format string) is skipped, so it is never mistaken for the token.
 */
const BEARER_CREDENTIALS = /\b(Bearer)\s+(?:Bearer\s+)*[A-Za-z0-9\-._~+/]+=*/gi;

/** `Basic <base64 user:password>` → keeps the scheme, masks the credentials. */
const BASIC_CREDENTIALS = /\b(Basic)\s+[A-Za-z0-9+/]{8,}={0,2}/gi;

/**
 * `password=…`, `api_key: …`, `?token=…` inside free text and query strings. Matches from the
 * secret word (no leading name prefix), so `client_secret=…` is caught at `secret=…`.
 */
const SECRET_ASSIGNMENT =
  /((?:passw(?:or)?d|secret|token|api[-_]?key|private[-_]?key|access[-_]?key)[A-Za-z0-9_-]{0,64}["']?\s{0,8}[=:]\s{0,8}["']?)[^\s"'&,;]+/gi;

/** Well-known credential formats, masked wherever they appear in a string. */
const KNOWN_SECRET_FORMATS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{60,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g,
  /\bnpm_[A-Za-z0-9]{36}/g,
  /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/**
 * An email address: local part, `@`, a dotted domain with a letters-only top level. Lengths
 * follow RFC 5321 (64-character local part, 63-character labels).
 */
const EMAIL =
  /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;

const WHITESPACE = /\s/;

/**
 * Cuts `text` to `maxLogStringLength`. The partial word at the cut is dropped too, so a secret
 * split by the cut cannot leak its first half.
 */
const cutLongString = (text: string): string => {
  if (text.length <= maxLogStringLength) return text;
  let end = maxLogStringLength;
  while (end > 0 && !WHITESPACE.test(text.charAt(end))) end -= 1;
  return `${text.slice(0, end)}${STRING_CUT_MARKER}`;
};

/** Masks secrets and emails inside one string. */
export const redactString = (input: string): string => {
  let text = cutLongString(input);
  text = text.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
  for (const pattern of KNOWN_SECRET_FORMATS) text = text.replace(pattern, REDACTED);
  text = text.replace(CREDENTIAL_HEADER_TEXT, `$1$2${REDACTED}`);
  text = text.replace(BEARER_CREDENTIALS, `$1 ${REDACTED}`);
  text = text.replace(BASIC_CREDENTIALS, `$1 ${REDACTED}`);
  text = text.replace(SECRET_ASSIGNMENT, `$1${REDACTED}`);
  if (text.includes('@')) text = text.replace(EMAIL, REDACTED_EMAIL);
  return text;
};

/** Whether the field `key` is dropped from log entries. */
export const isRemovedKey = (key: string): boolean => REMOVED_KEY.test(key);

/** Whether the value of field `key` is masked in log entries. */
export const isSecretKey = (key: string): boolean => SECRET_KEY.test(key);

const redactAt = (value: unknown, depth: number): unknown => {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= maxLogRedactionDepth) return TRUNCATED;
  if (Array.isArray(value)) return value.map((item: unknown) => redactAt(item, depth + 1));

  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (isRemovedKey(key)) continue;
    result[key] = isSecretKey(key) ? REDACTED : redactAt(field, depth + 1);
  }
  return result;
};

/**
 * Returns a redacted copy of a JSON value (the result of `JSON.parse`); never mutates it.
 * - fields named like Authorization or Cookie are removed;
 * - fields named like a password, secret, token or API key are replaced with `[REDACTED]`;
 * - inside every string, known key formats, `Bearer …` credentials, `key=value` secrets and
 *   URL credentials become `[REDACTED]`, and emails become `[REDACTED_EMAIL]`;
 * - anything nested deeper than `maxLogRedactionDepth` becomes `[TRUNCATED]`.
 */
export const redactValue = (value: unknown): unknown => redactAt(value, 0);

/**
 * Redacts one newline-terminated JSON log line. A line that is not valid JSON is never passed
 * through: it is replaced with a short notice, because its content cannot be checked.
 */
export const redactLine = (line: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return `${JSON.stringify({ level: ERROR_LEVEL_NUMBER, msg: UNPARSABLE_LINE_MESSAGE })}\n`;
  }
  return `${JSON.stringify(redactValue(parsed))}\n`;
};
