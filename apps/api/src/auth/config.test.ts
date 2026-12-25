import { parseApiEnv } from '@livetables/contracts/server-env';
import { describe, expect, it } from 'vitest';
import { createMemoryAuthStore } from '../testing/memory-auth-store.js';
import { authDepsFromEnv } from './config.js';

const base = {
  PUBLIC_APP_URL: 'https://app.example.com',
  DATABASE_URL: 'postgres://localhost:5432/livetables',
  CORS_ALLOWED_ORIGINS: 'https://app.example.com',
  SESSION_SECRET: 's'.repeat(40),
  SECRET_KEY_V1: 'k'.repeat(43),
};
const oidc = {
  OIDC_ISSUER: 'https://id.example.com',
  OIDC_CLIENT_ID: 'live-tables',
  OIDC_CLIENT_SECRET: 'x1-dummy',
  OIDC_REDIRECT_URI: 'https://api.example.com/auth/callback',
};
const runtime = { store: createMemoryAuthStore(() => 0).store, now: () => 0 };

describe('authDepsFromEnv', () => {
  it('uses single sign-on and no development login in production', () => {
    const deps = authDepsFromEnv(parseApiEnv({ ...base, ...oidc }), runtime);
    expect(deps.devLogin).toBe(false);
    expect(deps.oidc).not.toBeNull();
    expect(deps.appUrl).toBe('https://app.example.com');
    expect(deps.sessionSecret).toBe(base.SESSION_SECRET);
  });

  it('enables the development login only when NODE_ENV=development', () => {
    expect(
      authDepsFromEnv(parseApiEnv({ ...base, ...oidc, NODE_ENV: 'test' }), runtime).devLogin,
    ).toBe(false);
    const dev = authDepsFromEnv(parseApiEnv({ ...base, NODE_ENV: 'development' }), runtime);
    expect(dev.devLogin).toBe(true);
    expect(dev.oidc).toBeNull();
    const devWithSso = authDepsFromEnv(
      parseApiEnv({ ...base, ...oidc, NODE_ENV: 'development' }),
      runtime,
    );
    expect(devWithSso.oidc).not.toBeNull();
  });

  it('refuses to run without single sign-on outside development', () => {
    // parseApiEnv already refuses this; the check also holds for hand-built settings.
    const env = { ...parseApiEnv({ ...base, ...oidc }), OIDC_ISSUER: undefined };
    expect(() => authDepsFromEnv(env, runtime)).toThrow('single sign-on');
  });
});
