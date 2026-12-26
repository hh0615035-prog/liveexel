import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Small crypto helpers for sign-in. Everything is keyed with keys derived from SESSION_SECRET,
 * one per purpose, so a value made for one purpose never verifies for another.
 */

/** Bytes of randomness in session tokens, state, nonce and PKCE verifiers. */
const TOKEN_BYTES = 32;

/** A fresh random token: 32 bytes, base64url (43 characters). */
export const randomToken = (): string => randomBytes(TOKEN_BYTES).toString('base64url');

/** The shape `randomToken` produces. Anything else from a client is refused before any work. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface AuthKeys {
  /** Hashes session tokens for storage (the database never sees a usable token). */
  readonly session: Buffer;
  /** Derives the CSRF token of a session. */
  readonly csrf: Buffer;
  /** Signs the short-lived sign-in cookie (state, nonce, PKCE verifier). */
  readonly loginCookie: Buffer;
  /** Hashes webhook tokens for storage (webhook_tokens.token_hash, P37). */
  readonly webhookToken: Buffer;
  /** Derives the signing key of a webhook token (never stored, shown once). */
  readonly webhookSigning: Buffer;
  /** Hashes the IP address of a visitor who reports a public link (abuse_reports, P40). */
  readonly abuseReporter: Buffer;
}

const derive = (secret: string, purpose: string): Buffer =>
  createHmac('sha256', secret).update(`livetables:${purpose}`).digest();

/** Derives the per-purpose keys from SESSION_SECRET. */
export const deriveAuthKeys = (secret: string): AuthKeys => ({
  session: derive(secret, 'session-token'),
  csrf: derive(secret, 'csrf-token'),
  loginCookie: derive(secret, 'login-cookie'),
  webhookToken: derive(secret, 'webhook-token'),
  webhookSigning: derive(secret, 'webhook-signing'),
  abuseReporter: derive(secret, 'abuse-reporter'),
});

/** What the database stores for a session token: HMAC-SHA256, 64 hex digits. */
export const hashSessionToken = (keys: AuthKeys, token: string): string =>
  createHmac('sha256', keys.session).update(token).digest('hex');

/** What the database stores for a webhook token: HMAC-SHA256, 64 hex digits. */
export const hashWebhookToken = (keys: AuthKeys, token: string): string =>
  createHmac('sha256', keys.webhookToken).update(token).digest('hex');

/**
 * Who reported a public link, as the database stores it: HMAC-SHA256 of the visitor's IP address
 * and the link's id (64 hex digits). One visitor counts once per link; the address cannot be
 * read back, and reports of one visitor cannot be matched across links.
 */
export const hashAbuseReporter = (keys: AuthKeys, ip: string, linkId: string): string =>
  createHmac('sha256', keys.abuseReporter).update(`${linkId}\u0000${ip}`).digest('hex');

/**
 * The signing key of a webhook token (base64url, 43 characters): recomputed from the token on
 * every request, so it is stored nowhere and shown once, together with the token's URL.
 */
export const webhookSigningKey = (keys: AuthKeys, token: string): string =>
  createHmac('sha256', keys.webhookSigning).update(token).digest('base64url');

/**
 * The signature a sender puts in X-LiveTables-Signature after `sha256=`: HMAC-SHA256 of the raw
 * request body under the signing key (its UTF-8 bytes), as 64 lowercase hex digits.
 */
export const webhookSignatureOf = (signingKey: string, body: Uint8Array): string =>
  createHmac('sha256', signingKey).update(body).digest('hex');

/** The CSRF token of a session: tied to it, unguessable without SESSION_SECRET. */
export const csrfTokenFor = (keys: AuthKeys, sessionToken: string): string =>
  createHmac('sha256', keys.csrf).update(sessionToken).digest('base64url');

/** Compares two strings in constant time (for equal lengths). */
export const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** PKCE S256 code challenge of a verifier (RFC 7636). */
export const pkceChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');

/** `payload.signature`, both base64url. */
export const signValue = (key: Buffer, payload: string): string => {
  const encoded = Buffer.from(payload).toString('base64url');
  const signature = createHmac('sha256', key).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
};

/** The payload of a value made by `signValue` with the same key, or null. */
export const verifySignedValue = (key: Buffer, value: string): string | null => {
  const [encoded, signature, extra] = value.split('.');
  if (encoded === undefined || signature === undefined || extra !== undefined) return null;
  const expected = createHmac('sha256', key).update(encoded).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  return Buffer.from(encoded, 'base64url').toString('utf8');
};

/** Hex SHA-256, used to derive stable user IDs. */
export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
