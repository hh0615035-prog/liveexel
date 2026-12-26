import {
  OidcDiscovery,
  OidcIdTokenClaims,
  OidcJwks,
  OidcTokenResponse,
  maxOidcResponseBytes,
  oidcRequestTimeoutMillis,
  type OidcJwk,
} from '@livetables/contracts';
import { Jwt } from 'hono/utils/jwt';
import type { AsymmetricAlgorithm } from 'hono/utils/jwt/jwa';
import type { JsonWebKey } from 'node:crypto';
import type { ReadableStreamReadResult } from 'node:stream/web';
import { safeEqual } from './crypto.js';

/**
 * OpenID Connect client for single sign-on: authorization code flow with PKCE (S256), a
 * confidential client (client secret), ID token signatures checked against the provider's
 * published keys. Two-factor authentication is up to the provider.
 *
 * Requests go only to the configured provider: https only, no redirects followed, a timeout and
 * a response size limit. (The general outbound proxy with its SSRF guard is for user-defined
 * requests; the provider URL comes from the server's own configuration.)
 */

export interface OidcConfig {
  /** OIDC_ISSUER: must equal the provider's `issuer` exactly. */
  readonly issuer: string;
  readonly clientId: string;
  /** OIDC_CLIENT_SECRET. Sent only to the provider's token endpoint. */
  readonly clientSecret: string;
  /** OIDC_REDIRECT_URI: the API's /auth/callback URL, as registered. */
  readonly redirectUri: string;
}

/** A verified sign-in: who the provider says the user is. */
export interface OidcIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
  readonly name: string | undefined;
  /**
   * The provider confirmed the address (`email_verified: true`); without the claim it is not
   * confirmed and gets no notification emails (P38). `false` is refused at sign-in.
   */
  readonly emailVerified: boolean;
}

/**
 * `unavailable`: the provider could not be reached or answered nonsense (a 502 for the user).
 * `rejected`: the provider or the ID token refused this sign-in (a 400).
 * Messages never contain tokens, codes or secrets.
 */
export class OidcError extends Error {
  constructor(
    readonly kind: 'unavailable' | 'rejected',
    message: string,
  ) {
    super(message);
    this.name = 'OidcError';
  }
}

export interface OidcClient {
  /** Where to send the browser to sign in. */
  authorizationUrl(input: {
    readonly state: string;
    readonly nonce: string;
    readonly codeChallenge: string;
  }): Promise<string>;
  /** Exchanges the code from the callback and verifies the ID token it returns. */
  exchangeCode(input: {
    readonly code: string;
    readonly verifier: string;
    readonly nonce: string;
  }): Promise<OidcIdentity>;
}

/** Signature algorithms accepted for ID tokens: public-key ones only, never HS* or none. */
export const ID_TOKEN_ALGORITHMS: readonly AsymmetricAlgorithm[] = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
];

const SCOPES = 'openid email profile';
const JWK_FIELDS = ['kid', 'alg', 'n', 'e', 'crv', 'x', 'y'] as const;

/** A public key as hono's JWT verifier takes it. */
type VerificationKey = JsonWebKey & { kid?: string };

const toJwk = (key: OidcJwk): VerificationKey => {
  const jwk: VerificationKey = { kty: key.kty };
  for (const field of JWK_FIELDS) {
    const value = key[field];
    if (value !== undefined) jwk[field] = value;
  }
  return jwk;
};

/** Reads at most `max` bytes of a response body; more is an error. */
const readLimited = async (response: Response, max: number): Promise<string> => {
  if (Number(response.headers.get('content-length') ?? 0) > max) {
    throw new OidcError('unavailable', 'identity provider response too large');
  }
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const read: ReadableStreamReadResult<unknown> = await reader.read();
    if (read.done) break;
    const chunk = read.value;
    if (!(chunk instanceof Uint8Array)) throw new OidcError('unavailable', 'unreadable response');
    size += chunk.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new OidcError('unavailable', 'identity provider response too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const isHttps = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/** Form-encodes a client credential for HTTP Basic authentication (RFC 6749, section 2.3.1). */
const formEncode = (value: string): string => encodeURIComponent(value).replace(/%20/g, '+');

export const createOidcClient = (
  config: OidcConfig,
  fetchImpl: typeof fetch = fetch,
): OidcClient => {
  /** Fetches JSON from the provider. 4xx answers count as `rejectedOn4xx`, the rest unavailable. */
  const fetchJson = async (
    url: string,
    init: RequestInit,
    rejectedOn4xx = false,
  ): Promise<unknown> => {
    if (!isHttps(url)) throw new OidcError('unavailable', 'identity provider URL is not https');
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(oidcRequestTimeoutMillis),
      });
    } catch {
      throw new OidcError('unavailable', 'identity provider unreachable');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const rejected = rejectedOn4xx && response.status >= 400 && response.status < 500;
      throw new OidcError(
        rejected ? 'rejected' : 'unavailable',
        `identity provider answered ${String(response.status)}`,
      );
    }
    const text = await readLimited(response, maxOidcResponseBytes);
    try {
      return JSON.parse(text);
    } catch {
      throw new OidcError('unavailable', 'identity provider sent invalid JSON');
    }
  };

  const loadDiscovery = async (): Promise<OidcDiscovery> => {
    const url = `${config.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
    const parsed = OidcDiscovery.safeParse(
      await fetchJson(url, { headers: { Accept: 'application/json' } }),
    );
    if (!parsed.success) throw new OidcError('unavailable', 'invalid discovery document');
    if (parsed.data.issuer !== config.issuer) {
      throw new OidcError('unavailable', 'discovery issuer does not match OIDC_ISSUER');
    }
    const methods = parsed.data.code_challenge_methods_supported;
    if (methods !== undefined && !methods.includes('S256')) {
      throw new OidcError('unavailable', 'identity provider does not support PKCE S256');
    }
    return parsed.data;
  };

  // Loaded once; a failed load is retried on the next sign-in.
  let discovery: Promise<OidcDiscovery> | undefined;
  const discover = (): Promise<OidcDiscovery> => {
    discovery ??= loadDiscovery().catch((error: unknown) => {
      discovery = undefined;
      throw error;
    });
    return discovery;
  };

  const redeemCode = async (
    meta: OidcDiscovery,
    code: string,
    verifier: string,
  ): Promise<string> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
    });
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    // client_secret_basic is the default; client_secret_post only if that is all it supports.
    const methods = meta.token_endpoint_auth_methods_supported;
    if (methods !== undefined && !methods.includes('client_secret_basic')) {
      body.set('client_id', config.clientId);
      body.set('client_secret', config.clientSecret);
    } else {
      const credentials = `${formEncode(config.clientId)}:${formEncode(config.clientSecret)}`;
      headers['Authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
    }
    const tokens = OidcTokenResponse.safeParse(
      await fetchJson(meta.token_endpoint, { method: 'POST', headers, body }, true),
    );
    if (!tokens.success) throw new OidcError('unavailable', 'invalid token response');
    return tokens.data.id_token;
  };

  const verifyIdToken = async (
    meta: OidcDiscovery,
    idToken: string,
    nonce: string,
  ): Promise<OidcIdentity> => {
    const jwks = OidcJwks.safeParse(
      await fetchJson(meta.jwks_uri, { headers: { Accept: 'application/json' } }),
    );
    if (!jwks.success) throw new OidcError('unavailable', 'invalid key set');
    const keys = jwks.data.keys.filter((k) => k.use === undefined || k.use === 'sig').map(toJwk);

    let payload: unknown;
    try {
      payload = await Jwt.verifyWithJwks(idToken, {
        keys,
        allowedAlgorithms: ID_TOKEN_ALGORITHMS,
        verification: { iss: config.issuer, aud: config.clientId },
      });
    } catch {
      throw new OidcError('rejected', 'ID token verification failed');
    }
    const claims = OidcIdTokenClaims.safeParse(payload);
    if (!claims.success) throw new OidcError('rejected', 'ID token claims missing or invalid');
    const { aud, azp } = claims.data;
    // With several audiences, the token must have been issued to this client (OIDC Core 3.1.3.7).
    if (
      (Array.isArray(aud) && aud.length > 1 && azp === undefined) ||
      (azp ?? config.clientId) !== config.clientId
    ) {
      throw new OidcError('rejected', 'ID token issued to another client');
    }
    if (!safeEqual(claims.data.nonce, nonce)) {
      throw new OidcError('rejected', 'ID token nonce mismatch');
    }
    if (claims.data.email_verified === false) {
      throw new OidcError('rejected', 'email address not verified by the identity provider');
    }
    return {
      issuer: claims.data.iss,
      subject: claims.data.sub,
      email: claims.data.email.toLowerCase(),
      name: claims.data.name,
      emailVerified: claims.data.email_verified === true,
    };
  };

  return {
    authorizationUrl: async ({ state, nonce, codeChallenge }) => {
      const meta = await discover();
      const url = new URL(meta.authorization_endpoint);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', config.redirectUri);
      url.searchParams.set('scope', SCOPES);
      url.searchParams.set('state', state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set('code_challenge', codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      return url.toString();
    },

    exchangeCode: async ({ code, verifier, nonce }) => {
      const meta = await discover();
      const idToken = await redeemCode(meta, code, verifier);
      return verifyIdToken(meta, idToken, nonce);
    },
  };
};
