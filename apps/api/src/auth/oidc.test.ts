import { maxOidcResponseBytes } from '@livetables/contracts';
import { Jwt } from 'hono/utils/jwt';
import { describe, expect, it } from 'vitest';
import {
  IDP_CLIENT_CREDENTIAL,
  IDP_CLIENT_ID,
  IDP_ISSUER,
  IDP_REDIRECT_URI,
  createFakeIdp,
  type FakeIdp,
} from '../testing/fake-idp.js';
import { pkceChallenge, randomToken } from './crypto.js';
import { OidcError, createOidcClient } from './oidc.js';

const config = {
  issuer: IDP_ISSUER,
  clientId: IDP_CLIENT_ID,
  clientSecret: IDP_CLIENT_CREDENTIAL,
  redirectUri: IDP_REDIRECT_URI,
};

const setup = () => {
  const idp = createFakeIdp();
  return { idp, client: createOidcClient(config, idp.fetch) };
};

/** Runs a whole sign-in against the fake provider; returns the identity. */
const signIn = async ({ idp, client }: ReturnType<typeof setup>, nonce = randomToken()) => {
  const verifier = randomToken();
  const url = await client.authorizationUrl({
    state: randomToken(),
    nonce,
    codeChallenge: pkceChallenge(verifier),
  });
  const { code } = idp.authorize(url);
  return client.exchangeCode({ code, verifier, nonce });
};

/** The OidcError `promise` rejects with. */
const failure = async (promise: Promise<unknown>): Promise<OidcError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OidcError) return error;
    throw error;
  }
  throw new Error('expected an OidcError');
};

const tokenRequest = (idp: FakeIdp) => idp.requests.find((r) => r.url.endsWith('/token'));

describe('OIDC authorization URL', () => {
  it('uses the authorization code flow with PKCE S256, state and nonce', async () => {
    const { client } = setup();
    const url = new URL(
      await client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(`${IDP_ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: IDP_CLIENT_ID,
      redirect_uri: IDP_REDIRECT_URI,
      scope: 'openid email profile',
      state: 'S',
      nonce: 'N',
      code_challenge: 'C',
      code_challenge_method: 'S256',
    });
    expect(url.toString()).not.toContain(IDP_CLIENT_CREDENTIAL);
  });

  it('loads the discovery document once', async () => {
    const { idp, client } = setup();
    await client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' });
    await client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' });
    expect(idp.requests.map((r) => r.url)).toEqual([
      `${IDP_ISSUER}/.well-known/openid-configuration`,
    ]);
  });

  it('retries discovery after a failure', async () => {
    const { idp, client } = setup();
    idp.settings.failure = 503;
    expect(
      (await failure(client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' }))).kind,
    ).toBe('unavailable');
    idp.settings.failure = undefined;
    await expect(
      client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' }),
    ).resolves.toContain('code_challenge=C');
  });

  it.each([
    ['another issuer', { issuer: 'https://evil.example' }],
    ['an http endpoint', { token_endpoint: 'http://id.example.test/token' }], // secret-scan:allow a URL
    ['no PKCE S256', { code_challenge_methods_supported: ['plain'] }],
    ['a missing jwks_uri', { jwks_uri: undefined }],
  ])('refuses a discovery document with %s', async (_case, change) => {
    const { idp, client } = setup();
    idp.settings.discovery = { ...idp.settings.discovery, ...change };
    const error = await failure(
      client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' }),
    );
    expect(error.kind).toBe('unavailable');
  });

  it('refuses an http issuer without sending anything', async () => {
    const idp = createFakeIdp();
    const client = createOidcClient({ ...config, issuer: 'http://id.example.test' }, idp.fetch);
    await failure(client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' }));
    expect(idp.requests).toEqual([]);
  });

  it('never follows redirects and always sets a timeout', async () => {
    const { idp, client } = setup();
    await signIn({ idp, client });
    expect(idp.requests.length).toBe(3);
    for (const request of idp.requests) {
      expect(request.init?.redirect).toBe('error');
      expect(request.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });
});

describe('OIDC code exchange', () => {
  it('returns the verified identity, with the email in lowercase', async () => {
    expect(await signIn(setup())).toEqual({
      issuer: IDP_ISSUER,
      subject: 'subject-1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      emailVerified: true,
    });
  });

  it('treats an address without email_verified as not confirmed', async () => {
    const ctx = setup();
    ctx.idp.settings.claims = { email_verified: undefined };
    await expect(signIn(ctx)).resolves.toMatchObject({ emailVerified: false });
  });

  it('authenticates with client_secret_basic, sending the verifier and redirect URI', async () => {
    const ctx = setup();
    await signIn(ctx);
    const request = tokenRequest(ctx.idp);
    const body = request?.init?.body;
    expect(body).toBeInstanceOf(URLSearchParams);
    const params = body instanceof URLSearchParams ? body : new URLSearchParams();
    expect(params.get('grant_type')).toBe('authorization_code');
    expect(params.get('redirect_uri')).toBe(IDP_REDIRECT_URI);
    expect(params.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get('client_secret')).toBeNull();
    expect(new Headers(request?.init?.headers).get('Authorization')).toMatch(/^Basic /);
  });

  it('uses client_secret_post when the provider supports only that', async () => {
    const ctx = setup();
    ctx.idp.settings.discovery = {
      ...ctx.idp.settings.discovery,
      token_endpoint_auth_methods_supported: ['client_secret_post'],
    };
    await signIn(ctx);
    const request = tokenRequest(ctx.idp);
    expect(new Headers(request?.init?.headers).get('Authorization')).toBeNull();
  });

  it('is rejected when the verifier does not match the challenge (PKCE)', async () => {
    const { idp, client } = setup();
    const nonce = randomToken();
    const url = await client.authorizationUrl({
      state: 'S',
      nonce,
      codeChallenge: pkceChallenge(randomToken()),
    });
    const { code } = idp.authorize(url);
    const error = await failure(client.exchangeCode({ code, verifier: randomToken(), nonce }));
    expect(error.kind).toBe('rejected');
  });

  it('is rejected for a code used twice', async () => {
    const { idp, client } = setup();
    const verifier = randomToken();
    const nonce = randomToken();
    const url = await client.authorizationUrl({
      state: 'S',
      nonce,
      codeChallenge: pkceChallenge(verifier),
    });
    const { code } = idp.authorize(url);
    await client.exchangeCode({ code, verifier, nonce });
    expect((await failure(client.exchangeCode({ code, verifier, nonce }))).kind).toBe('rejected');
  });

  it.each([
    ['another nonce', {}, 'nonce'],
    ['another issuer', { iss: 'https://evil.example' }, 'claims'],
    ['another audience', { aud: 'someone-else' }, 'claims'],
    ['several audiences without azp', { aud: [IDP_CLIENT_ID, 'other'] }, 'claims'],
    ['an azp of another client', { azp: 'other' }, 'claims'],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 10 }, 'claims'],
    ['a token issued in the future', { iat: Math.floor(Date.now() / 1000) + 3600 }, 'claims'],
    ['no exp', { exp: undefined }, 'claims'],
    ['no email', { email: undefined }, 'claims'],
    ['an unverified email', { email_verified: false }, 'claims'],
    ['an invalid email', { email: 'not-an-email' }, 'claims'],
    ['no subject', { sub: undefined }, 'claims'],
  ])('is rejected for %s', async (_case, claims, kind) => {
    const ctx = setup();
    ctx.idp.settings.claims = claims;
    const nonce = randomToken();
    const verifier = randomToken();
    const url = await ctx.client.authorizationUrl({
      state: 'S',
      nonce,
      codeChallenge: pkceChallenge(verifier),
    });
    const { code } = ctx.idp.authorize(url);
    const sentNonce = kind === 'nonce' ? randomToken() : nonce;
    const error = await failure(ctx.client.exchangeCode({ code, verifier, nonce: sentNonce }));
    expect(error.kind).toBe('rejected');
  });

  it('accepts several audiences when azp is this client', async () => {
    const ctx = setup();
    ctx.idp.settings.claims = { aud: [IDP_CLIENT_ID, 'other'], azp: IDP_CLIENT_ID };
    await expect(signIn(ctx)).resolves.toMatchObject({ subject: 'subject-1' });
  });

  it('is rejected for a token signed with a key the provider does not publish', async () => {
    const ctx = setup();
    ctx.idp.settings.forgeSignature = true;
    expect((await failure(signIn(ctx))).kind).toBe('rejected');
  });

  it('is rejected for an HS256 token signed with the client secret (algorithm confusion)', async () => {
    const ctx = setup();
    const now = Math.floor(Date.now() / 1000);
    const forged = await Jwt.sign(
      {
        iss: IDP_ISSUER,
        sub: 'attacker',
        aud: IDP_CLIENT_ID,
        exp: now + 60,
        iat: now,
        nonce: 'N',
        email: 'attacker@example.com',
      },
      IDP_CLIENT_CREDENTIAL,
      'HS256',
    );
    const realFetch = ctx.idp.fetch;
    const client = createOidcClient(config, async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/token')) {
        return new Response(JSON.stringify({ id_token: forged, token_type: 'Bearer' }));
      }
      return realFetch(input, init);
    });
    const error = await failure(client.exchangeCode({ code: 'c', verifier: 'v', nonce: 'N' }));
    expect(error.kind).toBe('rejected');
  });

  it('is rejected for an unsigned token (alg none)', async () => {
    const ctx = setup();
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${part({ alg: 'none', kid: 'key-1' })}.${part({ iss: IDP_ISSUER, sub: 'x', aud: IDP_CLIENT_ID, nonce: 'N', email: 'x@example.com', exp: 9e9, iat: 1 })}.`;
    const realFetch = ctx.idp.fetch;
    const client = createOidcClient(config, async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/token')) {
        return new Response(JSON.stringify({ id_token: unsigned, token_type: 'Bearer' }));
      }
      return realFetch(input, init);
    });
    expect(
      (await failure(client.exchangeCode({ code: 'c', verifier: 'v', nonce: 'N' }))).kind,
    ).toBe('rejected');
  });

  it.each([
    ['a server error', 500],
    ['a lost connection', 'network' as const],
  ])('reports the provider as unavailable on %s', async (_case, problem) => {
    const ctx = setup();
    await ctx.client.authorizationUrl({ state: 'S', nonce: 'N', codeChallenge: 'C' });
    ctx.idp.settings.failure = problem;
    const error = await failure(ctx.client.exchangeCode({ code: 'c', verifier: 'v', nonce: 'N' }));
    expect(error.kind).toBe('unavailable');
  });

  it('refuses a response larger than the limit', async () => {
    const ctx = setup();
    ctx.idp.settings.jwksPadding = maxOidcResponseBytes;
    expect((await failure(signIn(ctx))).kind).toBe('unavailable');
  });

  it('never puts the client secret, code or tokens into error messages', async () => {
    const ctx = setup();
    ctx.idp.settings.claims = { aud: 'someone-else' };
    const error = await failure(signIn(ctx));
    expect(error.message).not.toContain(IDP_CLIENT_CREDENTIAL);
    expect(error.message).not.toMatch(/code-\d|eyJ/);
  });
});
