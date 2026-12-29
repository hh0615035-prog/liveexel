import { SEED } from '@livetables/server-core';
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  TOKEN_PATTERN,
  csrfTokenFor,
  deriveAuthKeys,
  hashSessionToken,
  hashWebhookToken,
  pkceChallenge,
  randomToken,
  safeEqual,
  signValue,
  verifySignedValue,
  webhookSignatureOf,
  webhookSigningKey,
} from './crypto.js';
import { devUserId, oidcUserId } from './identity.js';

const keys = deriveAuthKeys('a'.repeat(40));
const otherKeys = deriveAuthKeys('b'.repeat(40));

describe('auth crypto', () => {
  it('makes unique 32-byte base64url tokens', () => {
    const tokens = new Set(Array.from({ length: 100 }, randomToken));
    expect(tokens.size).toBe(100);
    for (const token of tokens) expect(token).toMatch(TOKEN_PATTERN);
  });

  it('derives a different key per purpose and per secret', () => {
    const all = [
      keys.session,
      keys.csrf,
      keys.loginCookie,
      keys.webhookToken,
      keys.webhookSigning,
      otherKeys.session,
    ];
    expect(new Set(all.map((k) => k.toString('hex'))).size).toBe(6);
  });

  it('stores only a keyed hash of the session token', () => {
    const token = randomToken();
    const hash = hashSessionToken(keys, token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hash).toBe(hashSessionToken(keys, token));
    expect(hash).not.toBe(hashSessionToken(otherKeys, token));
    // Not a plain SHA-256: useless without SESSION_SECRET.
    expect(hash).not.toBe(createHash('sha256').update(token).digest('hex'));
  });

  it('ties the CSRF token to the session, distinct from the session hash', () => {
    const token = randomToken();
    const csrf = csrfTokenFor(keys, token);
    expect(csrf).not.toBe(token);
    expect(csrf).not.toBe(hashSessionToken(keys, token));
    expect(csrf).not.toBe(csrfTokenFor(keys, randomToken()));
    expect(csrf).not.toBe(csrfTokenFor(otherKeys, token));
  });

  it('hashes webhook tokens apart from session tokens and derives their signing key', () => {
    const token = randomToken();
    const hash = hashWebhookToken(keys, token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(hashSessionToken(keys, token));
    expect(hash).not.toBe(hashWebhookToken(otherKeys, token));
    const signingKey = webhookSigningKey(keys, token);
    expect(signingKey).toMatch(TOKEN_PATTERN);
    expect(signingKey).not.toBe(token);
    expect(signingKey).toBe(webhookSigningKey(keys, token));
    expect(signingKey).not.toBe(webhookSigningKey(otherKeys, token));
    expect(signingKey).not.toBe(webhookSigningKey(keys, randomToken()));
  });

  it('signs a webhook body as hex HMAC-SHA256 under the signing key', () => {
    const body = new TextEncoder().encode('{"a":1}');
    const signature = webhookSignatureOf('key', body);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    // HMAC-SHA256("key", '{"a":1}') computed independently.
    expect(signature).toBe(createHmac('sha256', 'key').update('{"a":1}').digest('hex'));
    expect(webhookSignatureOf('other', body)).not.toBe(signature);
  });

  it('computes the RFC 7636 S256 challenge', () => {
    // Example from RFC 7636, appendix B (public test values).
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'; // secret-scan:allow RFC 7636
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'; // secret-scan:allow RFC 7636
    expect(pkceChallenge(verifier)).toBe(challenge);
  });

  it('compares strings safely, including different lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });

  it('signs values and refuses tampered, foreign or malformed ones', () => {
    const signed = signValue(keys.loginCookie, '{"a":1}');
    expect(verifySignedValue(keys.loginCookie, signed)).toBe('{"a":1}');
    const [payload = '', signature = ''] = signed.split('.');
    const tampered = `${Buffer.from('{"a":2}').toString('base64url')}.${signature}`;
    expect(verifySignedValue(keys.loginCookie, tampered)).toBeNull();
    expect(verifySignedValue(keys.session, signed)).toBeNull();
    expect(verifySignedValue(otherKeys.loginCookie, signed)).toBeNull();
    expect(verifySignedValue(keys.loginCookie, payload)).toBeNull();
    expect(verifySignedValue(keys.loginCookie, `${signed}.x`)).toBeNull();
    expect(verifySignedValue(keys.loginCookie, '')).toBeNull();
  });
});

describe('derived user IDs', () => {
  it('derives a stable SSO user ID from issuer and subject, never from the email', () => {
    const id = oidcUserId('https://id.example.com', 'subject-1');
    expect(id).toMatch(/^oidc_[0-9a-f]{40}$/);
    expect(oidcUserId('https://id.example.com', 'subject-1')).toBe(id);
    expect(oidcUserId('https://id.example.com', 'subject-2')).not.toBe(id);
    expect(oidcUserId('https://other.example.com', 'subject-1')).not.toBe(id);
    // The separator keeps issuer and subject apart.
    expect(oidcUserId('https://a', 'b\nc')).not.toBe(oidcUserId('https://a\nb', 'c'));
  });

  it('derives development user IDs from the email address, case-insensitively', () => {
    expect(devUserId('Ada@Example.com')).toBe(devUserId('ada@example.com'));
    expect(devUserId('ada@example.com')).toMatch(/^dev_[0-9a-f]{40}$/);
    // Otherwise the login would refuse the users pnpm db:seed creates: their address is taken.
    for (const user of SEED.users) expect(user.id).toBe(devUserId(user.email));
    expect(devUserId('ada@example.com')).not.toBe(devUserId('bob@example.com'));
  });
});
