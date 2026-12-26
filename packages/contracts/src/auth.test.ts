import { describe, expect, it } from 'vitest';
import {
  CSRF_TOKEN_HEADER,
  ChangeRoleRequest,
  DevLoginRequest,
  EmailAddress,
  LogoutResult,
  MemberBlockResult,
  MemberInfo,
  MemberList,
  MemberRoleResult,
  SessionInfo,
} from './auth.js';
import { maxEmailLength, maxNameLength, maxOidcSubjectLength } from './limits.js';
import {
  OidcDiscovery,
  OidcIdTokenClaims,
  OidcJwks,
  OidcLoginFlow,
  OidcTokenResponse,
} from './oidc.js';

const token = 'a'.repeat(43);

describe('auth request and response shapes', () => {
  it('names the CSRF header', () => {
    expect(CSRF_TOKEN_HEADER).toBe('X-CSRF-Token');
  });

  it.each([
    ['ada@example.com', true],
    ['Ada.Lovelace+test@sub.example.org', true],
    ['not-an-email', false],
    ['a@b', false],
    ['', false],
    [`${'a'.repeat(maxEmailLength)}@example.com`, false],
  ])('email %s valid: %s', (value, valid) => {
    expect(EmailAddress.safeParse(value).success).toBe(valid);
  });

  it('accepts a development login with an optional display name, nothing else', () => {
    expect(DevLoginRequest.parse({ email: 'ada@example.com' })).toEqual({
      email: 'ada@example.com',
    });
    expect(
      DevLoginRequest.safeParse({ email: 'ada@example.com', displayName: 'Ada' }).success,
    ).toBe(true);
    expect(
      DevLoginRequest.safeParse({
        email: 'ada@example.com',
        displayName: 'x'.repeat(maxNameLength + 1),
      }).success,
    ).toBe(false);
    // The client never chooses its user ID, workspace or role.
    for (const extra of [{ userId: 'u' }, { workspaceId: 'w' }, { role: 'admin' }]) {
      expect(DevLoginRequest.safeParse({ email: 'ada@example.com', ...extra }).success).toBe(false);
    }
  });

  it('accepts only known roles in a role change', () => {
    expect(ChangeRoleRequest.parse({ role: 'viewer' })).toEqual({ role: 'viewer' });
    expect(ChangeRoleRequest.safeParse({ role: 'owner' }).success).toBe(false);
    expect(ChangeRoleRequest.safeParse({ role: 'viewer', userId: 'x' }).success).toBe(false);
  });

  it('describes a session and members without secrets', () => {
    const session = {
      user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada' },
      workspace: { id: 'w1', name: 'Ada' },
      role: 'admin',
      csrfToken: 'csrf',
    };
    expect(SessionInfo.parse(session)).toEqual(session);
    expect(SessionInfo.safeParse({ ...session, sessionToken: 'x' }).success).toBe(false);
    const member = { userId: 'u2', displayName: 'Bob', role: 'member', blocked: false };
    expect(MemberInfo.parse(member)).toEqual(member);
    expect(MemberInfo.safeParse({ ...member, email: 'bob@example.com' }).success).toBe(false);
    expect(MemberList.parse({ members: [member] })).toEqual({ members: [member] });
  });

  it('confirms a logout and nothing else', () => {
    expect(LogoutResult.parse({ signedOut: true })).toEqual({ signedOut: true });
    expect(LogoutResult.safeParse({ signedOut: false }).success).toBe(false);
    expect(LogoutResult.safeParse({ signedOut: true, extra: 1 }).success).toBe(false);
  });

  it('answers member changes with the member and the new state only', () => {
    expect(MemberRoleResult.parse({ userId: 'u2', role: 'viewer' })).toEqual({
      userId: 'u2',
      role: 'viewer',
    });
    expect(MemberRoleResult.safeParse({ userId: 'u2', role: 'owner' }).success).toBe(false);
    expect(MemberBlockResult.parse({ userId: 'u2', blocked: true })).toEqual({
      userId: 'u2',
      blocked: true,
    });
    expect(MemberBlockResult.safeParse({ userId: 'u2', blocked: 'yes' }).success).toBe(false);
    expect(
      MemberBlockResult.safeParse({ userId: 'u2', blocked: true, role: 'admin' }).success,
    ).toBe(false);
  });
});

describe('OIDC shapes', () => {
  const discovery = {
    issuer: 'https://id.example.com',
    authorization_endpoint: 'https://id.example.com/authorize',
    token_endpoint: 'https://id.example.com/token', // secret-scan:allow a URL
    jwks_uri: 'https://id.example.com/jwks',
    response_types_supported: ['code'],
  };

  it('reads a discovery document, dropping fields it does not use', () => {
    expect(OidcDiscovery.parse(discovery)).toEqual({
      issuer: discovery.issuer,
      authorization_endpoint: discovery.authorization_endpoint,
      token_endpoint: discovery.token_endpoint,
      jwks_uri: discovery.jwks_uri,
    });
  });

  it.each(['authorization_endpoint', 'token_endpoint', 'jwks_uri'])(
    'requires %s to be https',
    (field) => {
      expect(
        OidcDiscovery.safeParse({ ...discovery, [field]: 'http://id.example.com/x' }).success,
      ).toBe(false);
      expect(OidcDiscovery.safeParse({ ...discovery, [field]: undefined }).success).toBe(false);
    },
  );

  it('needs an ID token in the token response', () => {
    expect(OidcTokenResponse.safeParse({ id_token: 'x.y.z', token_type: 'Bearer' }).success).toBe(
      true,
    );
    expect(OidcTokenResponse.safeParse({ access_token: 'x', token_type: 'Bearer' }).success).toBe(
      false,
    );
  });

  it('keeps only the public key fields of a key set', () => {
    const parsed = OidcJwks.parse({
      keys: [{ kty: 'RSA', kid: 'k', n: 'n', e: 'AQAB', d: 'private-part', use: 'sig' }],
    });
    expect(parsed.keys[0]).toEqual({ kty: 'RSA', kid: 'k', n: 'n', e: 'AQAB', use: 'sig' });
  });

  it('requires subject, audience, times, nonce and email in ID token claims', () => {
    const claims = {
      iss: 'https://id.example.com',
      sub: 'subject',
      aud: 'client',
      exp: 2,
      iat: 1,
      nonce: 'n',
      email: 'ada@example.com',
    };
    expect(OidcIdTokenClaims.safeParse(claims).success).toBe(true);
    expect(OidcIdTokenClaims.safeParse({ ...claims, aud: ['client', 'other'] }).success).toBe(true);
    for (const missing of ['sub', 'aud', 'exp', 'iat', 'nonce', 'email']) {
      expect(OidcIdTokenClaims.safeParse({ ...claims, [missing]: undefined }).success).toBe(false);
    }
    expect(OidcIdTokenClaims.safeParse({ ...claims, aud: [] }).success).toBe(false);
    expect(
      OidcIdTokenClaims.safeParse({ ...claims, sub: 'x'.repeat(maxOidcSubjectLength + 1) }).success,
    ).toBe(false);
  });

  it('accepts only well-formed sign-in state', () => {
    const flow = { state: token, nonce: token, verifier: token, expiresAt: 1 };
    expect(OidcLoginFlow.parse(flow)).toEqual(flow);
    expect(OidcLoginFlow.safeParse({ ...flow, state: 'short' }).success).toBe(false);
    expect(OidcLoginFlow.safeParse({ ...flow, verifier: `${token}!` }).success).toBe(false);
    expect(OidcLoginFlow.safeParse({ ...flow, extra: 1 }).success).toBe(false);
    expect(OidcLoginFlow.safeParse({ ...flow, expiresAt: 1.5 }).success).toBe(false);
  });
});
