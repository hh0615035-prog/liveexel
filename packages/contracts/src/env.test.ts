import { describe, expect, it } from 'vitest';
import { EnvValidationError, PUBLIC_CLIENT_ENV_PREFIX, parseWebEnv } from './env.js';
import {
  loadEnvOrExit,
  parseApiEnv,
  parseDatabaseEnv,
  parseServerEnv,
  serverEnvNames,
  type StartupIo,
} from './server-env.js';

const DATABASE_URL = 'postgres://livetables:local-only@localhost:5432/livetables';
const valid = { PUBLIC_APP_URL: 'https://app.example.com', DATABASE_URL };

/** Runs `fn`, expecting an EnvValidationError; returns it. */
const envError = (fn: () => unknown): EnvValidationError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof EnvValidationError) return error;
    throw error;
  }
  throw new Error('expected an EnvValidationError');
};

describe('parseServerEnv', () => {
  it('parses a minimal environment, feature flags default to false', () => {
    expect(parseServerEnv(valid)).toEqual({
      PUBLIC_APP_URL: 'https://app.example.com',
      DATABASE_URL,
      FEATURE_AI: false,
      FEATURE_WEBHOOKS: false,
    });
  });

  it('reads feature flags', () => {
    const env = parseServerEnv({ ...valid, FEATURE_AI: 'true', FEATURE_WEBHOOKS: 'false' });
    expect([env.FEATURE_AI, env.FEATURE_WEBHOOKS]).toEqual([true, false]);
  });

  it('accepts http for local development', () => {
    expect(
      parseServerEnv({ PUBLIC_APP_URL: 'http://localhost:5173', DATABASE_URL }).PUBLIC_APP_URL,
    ).toBe('http://localhost:5173');
  });

  it('ignores unrelated variables', () => {
    expect(() => parseServerEnv({ ...valid, PATH: '/usr/bin', HOME: '/root' })).not.toThrow();
  });

  it('treats an empty value as unset', () => {
    expect(parseServerEnv({ ...valid, FEATURE_AI: '' }).FEATURE_AI).toBe(false);
    expect(envError(() => parseServerEnv({ PUBLIC_APP_URL: '', DATABASE_URL })).problems).toEqual([
      { name: 'PUBLIC_APP_URL', problem: 'missing', expected: 'an http(s) URL' },
    ]);
  });

  it('lists every missing or invalid variable in one error', () => {
    const error = envError(() => parseServerEnv({ FEATURE_AI: 'yes', FEATURE_WEBHOOKS: '1' }));
    expect(error.problems).toEqual([
      { name: 'DATABASE_URL', problem: 'missing', expected: 'a postgres:// or postgresql:// URL' },
      { name: 'FEATURE_AI', problem: 'invalid', expected: '"true" or "false"' },
      { name: 'FEATURE_WEBHOOKS', problem: 'invalid', expected: '"true" or "false"' },
      { name: 'PUBLIC_APP_URL', problem: 'missing', expected: 'an http(s) URL' },
    ]);
    expect(error.message).toBe(
      [
        'Invalid environment variables (values are not shown):',
        '  - DATABASE_URL: missing, expected a postgres:// or postgresql:// URL',
        '  - FEATURE_AI: invalid, expected "true" or "false"',
        '  - FEATURE_WEBHOOKS: invalid, expected "true" or "false"',
        '  - PUBLIC_APP_URL: missing, expected an http(s) URL',
      ].join('\n'),
    );
  });

  it.each([
    ['a non-URL', 'super-secret-token-123'],
    ['a javascript: URL', 'javascript:alert(document.cookie)'],
    ['an ftp URL', 'ftp://files.example.com/private'],
  ])('rejects %s without printing the value', (_case, value) => {
    const error = envError(() =>
      parseServerEnv({ PUBLIC_APP_URL: value, DATABASE_URL, FEATURE_AI: 'hunter2' }),
    );
    expect(error.problems.map((p) => p.name)).toEqual(['FEATURE_AI', 'PUBLIC_APP_URL']);
    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain('hunter2');
    expect(JSON.stringify(error.problems)).not.toContain(value);
  });

  it('exposes the server-only variable names', () => {
    expect([...serverEnvNames].sort()).toEqual([
      'CORS_ALLOWED_ORIGINS',
      'DATABASE_URL',
      'FEATURE_AI',
      'FEATURE_WEBHOOKS',
      'PUBLIC_APP_URL',
    ]);
  });
});

describe('parseApiEnv', () => {
  it('parses the CORS allowlist into exact origins', () => {
    const env = parseApiEnv({
      ...valid,
      CORS_ALLOWED_ORIGINS: 'https://app.example.com, http://localhost:5173',
    });
    expect(env.CORS_ALLOWED_ORIGINS).toEqual(['https://app.example.com', 'http://localhost:5173']);
  });

  it('requires the CORS allowlist', () => {
    expect(envError(() => parseApiEnv(valid)).problems).toEqual([
      {
        name: 'CORS_ALLOWED_ORIGINS',
        problem: 'missing',
        expected: 'comma-separated http(s) origins without paths or wildcards',
      },
    ]);
  });

  it.each([
    ['a wildcard', '*'],
    ['a wildcard subdomain', 'https://*.example.com'],
    ['a path', 'https://app.example.com/app'],
    ['a trailing slash', 'https://app.example.com/'],
    ['a non-http scheme', 'chrome-extension://abcdef'],
    ['a bare host', 'app.example.com'],
    ['an empty entry', 'https://app.example.com,,'],
    ['null origin', 'null'],
  ])('rejects %s', (_case, value) => {
    const error = envError(() => parseApiEnv({ ...valid, CORS_ALLOWED_ORIGINS: value }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([
      ['CORS_ALLOWED_ORIGINS', 'invalid'],
    ]);
  });

  it('does not require API-only variables in the shared server env', () => {
    expect(() => parseServerEnv(valid)).not.toThrow();
  });
});

describe('DATABASE_URL', () => {
  it.each([
    ['postgres://livetables:local-only@localhost:5432/livetables'],
    ['postgresql://db.internal:5432/app?sslmode=require'],
  ])('accepts %s', (url) => {
    expect(parseServerEnv({ ...valid, DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it.each([
    ['an http URL', 'http://localhost:5432/livetables'],
    ['a mysql URL', 'mysql://root:hunter2@localhost/app'],
    ['a bare host', 'localhost:5432'],
  ])('rejects %s without printing the value', (_case, value) => {
    const error = envError(() => parseServerEnv({ ...valid, DATABASE_URL: value }));
    expect(error.problems).toEqual([
      { name: 'DATABASE_URL', problem: 'invalid', expected: 'a postgres:// or postgresql:// URL' },
    ]);
    expect(error.message).not.toContain(value);
  });

  it('is required by the api as well', () => {
    const error = envError(() =>
      parseApiEnv({
        PUBLIC_APP_URL: valid.PUBLIC_APP_URL,
        CORS_ALLOWED_ORIGINS: 'https://app.example.com',
      }),
    );
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([['DATABASE_URL', 'missing']]);
  });
});

describe('parseDatabaseEnv', () => {
  it('needs only DATABASE_URL', () => {
    expect(parseDatabaseEnv({ DATABASE_URL })).toEqual({ DATABASE_URL });
  });

  it('reports a missing DATABASE_URL', () => {
    expect(envError(() => parseDatabaseEnv({ PUBLIC_APP_URL: 'x' })).problems).toEqual([
      { name: 'DATABASE_URL', problem: 'missing', expected: 'a postgres:// or postgresql:// URL' },
    ]);
  });
});

describe('parseWebEnv', () => {
  it('accepts public variables and Vite built-ins', () => {
    expect(
      parseWebEnv({
        [`${PUBLIC_CLIENT_ENV_PREFIX}SOMETHING`]: 'x',
        MODE: 'production',
        DEV: false,
        BASE_URL: '/',
      }),
    ).toEqual({});
  });

  it('rejects every VITE_ variable without the public prefix, without printing values', () => {
    const error = envError(() =>
      parseWebEnv({
        VITE_SECRET_KEY: 'sk_live_abc',
        VITE_API_TOKEN: 'tok_123',
        VITE_PUBLIC_X: '1',
      }),
    );
    expect(error.problems).toEqual([
      { name: 'VITE_API_TOKEN', problem: 'not allowed in the browser' },
      { name: 'VITE_SECRET_KEY', problem: 'not allowed in the browser' },
    ]);
    expect(error.message).not.toContain('sk_live_abc');
    expect(error.message).not.toContain('tok_123');
  });
});

describe('loadEnvOrExit', () => {
  class Exit extends Error {
    constructor(readonly code: number) {
      super(`exit ${String(code)}`);
    }
  }

  const fakeIo = () => {
    const written: string[] = [];
    const io: StartupIo = {
      writeError: (text) => {
        written.push(text);
      },
      exit: (code) => {
        throw new Exit(code);
      },
    };
    return { io, written };
  };

  it('returns the parsed environment and writes nothing when valid', () => {
    const { io, written } = fakeIo();
    expect(loadEnvOrExit(parseServerEnv, valid, io).PUBLIC_APP_URL).toBe('https://app.example.com');
    expect(written).toEqual([]);
  });

  it('writes one message listing every problem, then exits with code 1', () => {
    const { io, written } = fakeIo();
    expect(() => loadEnvOrExit(parseServerEnv, { FEATURE_AI: 'secret-xyz' }, io)).toThrow(
      new Exit(1),
    );
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('FEATURE_AI: invalid');
    expect(written[0]).toContain('PUBLIC_APP_URL: missing');
    expect(written[0]).not.toContain('secret-xyz');
  });
});
