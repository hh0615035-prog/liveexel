import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

const SESSION_KEY = 's'.repeat(40);

describe('api startup', () => {
  it('validates the environment once at startup', async () => {
    vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.com');
    vi.stubEnv('DATABASE_URL', 'postgres://livetables:local-only@localhost:5432/livetables');
    vi.stubEnv('FEATURE_AI', 'true');
    vi.stubEnv('FEATURE_WEBHOOKS', '');
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://app.example.com');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OIDC_ISSUER', 'https://id.example.com');
    vi.stubEnv('OIDC_CLIENT_ID', 'live-tables');
    vi.stubEnv('OIDC_CLIENT_SECRET', 'x1-dummy');
    vi.stubEnv('OIDC_REDIRECT_URI', 'https://api.example.com/auth/callback');
    vi.stubEnv('SESSION_SECRET', SESSION_KEY);
    const { env, logger } = await import('./main.js');
    expect(env).toEqual({
      PUBLIC_APP_URL: 'https://app.example.com',
      DATABASE_URL: 'postgres://livetables:local-only@localhost:5432/livetables',
      FEATURE_AI: true,
      FEATURE_WEBHOOKS: false,
      CORS_ALLOWED_ORIGINS: ['https://app.example.com'],
      NODE_ENV: 'production',
      OIDC_ISSUER: 'https://id.example.com',
      OIDC_CLIENT_ID: 'live-tables',
      OIDC_CLIENT_SECRET: 'x1-dummy',
      OIDC_REDIRECT_URI: 'https://api.example.com/auth/callback',
      SESSION_SECRET: SESSION_KEY,
    });
    expect(logger.bindings()).toEqual({ name: 'api' });
  });

  it('starts without single sign-on in development', async () => {
    vi.stubEnv('PUBLIC_APP_URL', 'http://localhost:5173');
    vi.stubEnv('DATABASE_URL', 'postgres://livetables:local-only@localhost:5432/livetables');
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'http://localhost:5173');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SESSION_SECRET', SESSION_KEY);
    for (const name of [
      'OIDC_ISSUER',
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
      'OIDC_REDIRECT_URI',
    ]) {
      vi.stubEnv(name, '');
    }
    const { env } = await import('./main.js');
    expect(env.NODE_ENV).toBe('development');
    expect(env.OIDC_ISSUER).toBeUndefined();
  });

  it('fails fast: one message listing every problem, no values, exit code 1', async () => {
    vi.stubEnv('PUBLIC_APP_URL', '');
    vi.stubEnv('DATABASE_URL', 'mysql://root:secret-db-password@localhost/app');
    vi.stubEnv('FEATURE_AI', 'secret-xyz');
    vi.stubEnv('FEATURE_WEBHOOKS', '');
    vi.stubEnv('CORS_ALLOWED_ORIGINS', '');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OIDC_ISSUER', '');
    vi.stubEnv('SESSION_SECRET', 'short');
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await expect(import('./main.js')).rejects.toThrow('exit 1');

    expect(exit).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledTimes(1);
    const message = String(stderr.mock.calls[0]?.[0]);
    expect(message).toContain('FEATURE_AI: invalid');
    expect(message).toContain('PUBLIC_APP_URL: missing');
    expect(message).toContain('DATABASE_URL: invalid');
    expect(message).not.toContain('secret-db-password');
    expect(message).toContain('CORS_ALLOWED_ORIGINS: missing');
    expect(message).toContain('OIDC_ISSUER: missing');
    expect(message).toContain('SESSION_SECRET: invalid');
    expect(message).not.toContain('secret-xyz');
  });
});
