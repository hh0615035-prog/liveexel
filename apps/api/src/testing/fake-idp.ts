// Test support only (excluded from the build): a fake OpenID Connect identity provider behind an
// injected fetch. It signs real RS256 ID tokens, checks PKCE and client authentication, and can
// be told to misbehave.
import { createHash, generateKeyPairSync, type JsonWebKey } from 'node:crypto';
import { Jwt } from 'hono/utils/jwt';

export const IDP_ISSUER = 'https://id.example.test';
export const IDP_CLIENT_ID = 'live-tables';
/** The client credential the fake provider expects (a test value, not a secret). */
export const IDP_CLIENT_CREDENTIAL = 'idp-dummy';
export const IDP_REDIRECT_URI = 'https://api.example.test/auth/callback';

const AUTHORIZE_URL = `${IDP_ISSUER}/authorize`;
const TOKEN_URL = `${IDP_ISSUER}/token`; // secret-scan:allow a URL
const JWKS_URL = `${IDP_ISSUER}/jwks`;
const DISCOVERY_URL = `${IDP_ISSUER}/.well-known/openid-configuration`;
const SECONDS = 1000;

type Claims = Record<string, unknown>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const createFakeIdp = () => {
  const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { publicKey, privateKey } = keyPair();
  const kid = 'key-1';
  const publicJwk: JsonWebKey & { kid: string } = {
    ...publicKey.export({ format: 'jwk' }),
    kid,
    alg: 'RS256',
    use: 'sig',
  };
  const privateJwk: JsonWebKey & { kid: string } = {
    ...privateKey.export({ format: 'jwk' }),
    kid,
    alg: 'RS256',
  };
  /** A key the provider does not publish, with the same kid (a forged token). */
  const forgedJwk: JsonWebKey & { kid: string } = {
    ...keyPair().privateKey.export({ format: 'jwk' }),
    kid,
    alg: 'RS256',
  };

  const codes = new Map<string, { challenge: string; nonce: string; redirectUri: string }>();
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  let issued = 0;

  const settings = {
    discovery: {
      issuer: IDP_ISSUER,
      authorization_endpoint: AUTHORIZE_URL,
      token_endpoint: TOKEN_URL,
      jwks_uri: JWKS_URL,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    } as Claims,
    /** Changes to the ID token claims. `undefined` values remove a claim. */
    claims: {} as Claims,
    /** Signs ID tokens with an unpublished key. */
    forgeSignature: false,
    /** Answers every request with this status, or fails the connection. */
    failure: undefined as number | 'network' | undefined,
    /** Pads the JWKS response to this many bytes. */
    jwksPadding: 0,
  };

  const signIdToken = async (nonce: string): Promise<string> => {
    const now = Math.floor(Date.now() / SECONDS);
    const claims: Claims = {
      iss: IDP_ISSUER,
      sub: 'subject-1',
      aud: IDP_CLIENT_ID,
      exp: now + 300,
      iat: now,
      nonce,
      email: 'Ada@Example.com',
      email_verified: true,
      name: 'Ada Lovelace',
      ...settings.claims,
    };
    for (const [name, value] of Object.entries(claims)) {
      if (value === undefined) Reflect.deleteProperty(claims, name);
    }
    return Jwt.sign(claims, settings.forgeSignature ? forgedJwk : privateJwk);
  };

  const token = async (init: RequestInit | undefined): Promise<Response> => {
    const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams();
    const headers = new Headers(init?.headers);
    const basic = `Basic ${Buffer.from(`${IDP_CLIENT_ID}:${IDP_CLIENT_CREDENTIAL}`).toString('base64')}`;
    const authenticated =
      headers.get('Authorization') === basic ||
      (body.get('client_id') === IDP_CLIENT_ID &&
        body.get('client_secret') === IDP_CLIENT_CREDENTIAL);
    const entry = codes.get(body.get('code') ?? '');
    const verifier = body.get('code_verifier') ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (
      init?.method !== 'POST' ||
      !authenticated ||
      body.get('grant_type') !== 'authorization_code' ||
      entry === undefined ||
      entry.challenge !== challenge ||
      entry.redirectUri !== body.get('redirect_uri')
    ) {
      return json({ error: 'invalid_grant' }, 400);
    }
    codes.delete(body.get('code') ?? '');
    return json({
      id_token: await signIdToken(entry.nonce),
      token_type: 'Bearer',
      access_token: 'unused',
    });
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url, init });
    if (settings.failure === 'network') throw new TypeError('fetch failed');
    if (settings.failure !== undefined) return json({ error: 'server_error' }, settings.failure);
    if (url === DISCOVERY_URL) return json(settings.discovery);
    if (url === JWKS_URL) {
      return json({ keys: [publicJwk], padding: 'x'.repeat(settings.jwksPadding) });
    }
    if (url === TOKEN_URL) return token(init);
    return json({ error: 'not_found' }, 404);
  };

  return {
    fetch: fetchImpl,
    settings,
    requests,
    /**
     * What the provider does when the browser arrives at the authorization URL and the user
     * signs in: checks the request and returns the code it would redirect back with.
     */
    authorize: (authorizationUrl: string): { code: string; state: string } => {
      const url = new URL(authorizationUrl);
      const p = url.searchParams;
      if (
        `${url.origin}${url.pathname}` !== AUTHORIZE_URL ||
        p.get('response_type') !== 'code' ||
        p.get('client_id') !== IDP_CLIENT_ID ||
        p.get('code_challenge_method') !== 'S256' ||
        !(p.get('scope') ?? '').split(' ').includes('openid')
      ) {
        throw new Error('invalid authorization request');
      }
      issued += 1;
      const code = `code-${String(issued)}`;
      codes.set(code, {
        challenge: p.get('code_challenge') ?? '',
        nonce: p.get('nonce') ?? '',
        redirectUri: p.get('redirect_uri') ?? '',
      });
      return { code, state: p.get('state') ?? '' };
    },
    /** An ID token signed with the provider's key, for verification tests. */
    signIdToken,
  };
};

export type FakeIdp = ReturnType<typeof createFakeIdp>;
