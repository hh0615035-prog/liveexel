import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** A well-formed SECRET_KEY_V1 (43 base64 characters), not a real key. */
const VAULT_KEY = 'k'.repeat(43);

describe('worker startup', () => {
  it('validates the environment once at startup', async () => {
    vi.stubEnv('PUBLIC_APP_URL', 'https://app.example.com');
    vi.stubEnv('DATABASE_URL', 'postgres://livetables:local-only@localhost:5432/livetables');
    vi.stubEnv('FEATURE_AI', 'true');
    vi.stubEnv('FEATURE_WEBHOOKS', '');
    vi.stubEnv('SECRET_KEY_V1', VAULT_KEY);
    const { env, logger } = await import('./main.js');
    expect(env).toEqual({
      PUBLIC_APP_URL: 'https://app.example.com',
      DATABASE_URL: 'postgres://livetables:local-only@localhost:5432/livetables',
      FEATURE_AI: true,
      FEATURE_WEBHOOKS: false,
      SECRET_KEY_V1: VAULT_KEY,
    });
    expect(logger.bindings()).toEqual({ name: 'worker' });
  });

  it('fails fast: one message listing every problem, no values, exit code 1', async () => {
    vi.stubEnv('PUBLIC_APP_URL', '');
    vi.stubEnv('DATABASE_URL', 'mysql://root:secret-db-password@localhost/app');
    vi.stubEnv('FEATURE_AI', 'secret-xyz');
    vi.stubEnv('FEATURE_WEBHOOKS', '');
    vi.stubEnv('SECRET_KEY_V1', '');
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
    // The worker decrypts secrets for blocks, so it needs the vault key.
    expect(message).toContain('SECRET_KEY_V1: missing');
    expect(message).not.toContain('secret-db-password');
    expect(message).not.toContain('secret-xyz');
  });
});
