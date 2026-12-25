import { z } from 'zod';
import { EmailAddress } from './auth.js';
import { maxOidcSubjectLength } from './limits.js';

/**
 * What the API accepts from an OpenID Connect identity provider (single sign-on). Providers
 * send more fields than listed; unknown ones are dropped. Every endpoint must be https.
 */

const HttpsUrl = z.url({ protocol: /^https$/ });

/** 32 random bytes, base64url: state, nonce and PKCE verifier. */
const RandomToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The provider's `/.well-known/openid-configuration` document. */
export const OidcDiscovery = z.object({
  issuer: z.string(),
  authorization_endpoint: HttpsUrl,
  token_endpoint: HttpsUrl,
  jwks_uri: HttpsUrl,
  code_challenge_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});
export type OidcDiscovery = z.infer<typeof OidcDiscovery>;

/** The token endpoint's answer to an authorization code. Only the ID token is used. */
export const OidcTokenResponse = z.object({
  id_token: z.string().min(1),
  token_type: z.string(),
});
export type OidcTokenResponse = z.infer<typeof OidcTokenResponse>;

/** One public signing key of the provider (JWK); only the fields needed to verify. */
export const OidcJwk = z.object({
  kty: z.string(),
  kid: z.string().optional(),
  use: z.string().optional(),
  alg: z.string().optional(),
  n: z.string().optional(),
  e: z.string().optional(),
  crv: z.string().optional(),
  x: z.string().optional(),
  y: z.string().optional(),
});
export type OidcJwk = z.infer<typeof OidcJwk>;

/** The provider's key set (`jwks_uri`). */
export const OidcJwks = z.object({ keys: z.array(OidcJwk) });

/** Claims of a verified ID token that the API relies on. An email address is required. */
export const OidcIdTokenClaims = z.object({
  iss: z.string(),
  sub: z.string().min(1).max(maxOidcSubjectLength),
  aud: z.union([z.string(), z.array(z.string()).min(1)]),
  azp: z.string().optional(),
  exp: z.number(),
  iat: z.number(),
  nonce: z.string(),
  email: EmailAddress,
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
});
export type OidcIdTokenClaims = z.infer<typeof OidcIdTokenClaims>;

/** Random values a started sign-in keeps (signed, in a short-lived cookie) until the callback. */
export const OidcLoginFlow = z
  .object({
    state: RandomToken,
    nonce: RandomToken,
    verifier: RandomToken,
    /** Epoch milliseconds after which the sign-in is refused. */
    expiresAt: z.number().int(),
  })
  .strict();
export type OidcLoginFlow = z.infer<typeof OidcLoginFlow>;
