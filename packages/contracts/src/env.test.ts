import { describe, expect, it } from 'vitest';
import { EnvValidationError, PUBLIC_CLIENT_ENV_PREFIX, parseWebEnv } from './env.js';
import {
  maxAiDailyTokenCap,
  maxDegradationBannerChars,
  minMetricsTokenLength,
  minSessionSecretLength,
} from './limits.js';
import {
  loadEnvOrExit,
  oidcEnvNames,
  parseApiEnv,
  parseBackupEnv,
  parseDatabaseEnv,
  parseSecretKeyring,
  parseServerEnv,
  serverEnvNames,
  type StartupIo,
} from './server-env.js';

const DATABASE_URL = 'postgres://livetables:local-only@localhost:5432/livetables';
/** A vault key for tests (43 base64url characters; not a real key). */
const KEY_A = 'A'.repeat(43);
const valid = { PUBLIC_APP_URL: 'https://app.example.com', DATABASE_URL, SECRET_KEY_V1: KEY_A };
const oidc = {
  OIDC_ISSUER: 'https://id.example.com',
  OIDC_CLIENT_ID: 'live-tables',
  OIDC_CLIENT_SECRET: 'x1-dummy',
  OIDC_REDIRECT_URI: 'https://api.example.com/auth/callback',
};
/** A complete production environment of apps/api. */
const apiValid = {
  ...valid,
  ...oidc,
  CORS_ALLOWED_ORIGINS: 'https://app.example.com',
  SESSION_SECRET: 's'.repeat(minSessionSecretLength),
};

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
      SECRET_KEY_V1: KEY_A,
    });
  });

  it('reads feature flags', () => {
    const env = parseServerEnv({ ...valid, FEATURE_AI: 'true', FEATURE_WEBHOOKS: 'false' });
    expect([env.FEATURE_AI, env.FEATURE_WEBHOOKS]).toEqual([true, false]);
  });

  it('accepts http for local development', () => {
    expect(
      parseServerEnv({ ...valid, PUBLIC_APP_URL: 'http://localhost:5173' }).PUBLIC_APP_URL,
    ).toBe('http://localhost:5173');
  });

  it('ignores unrelated variables', () => {
    expect(() => parseServerEnv({ ...valid, PATH: '/usr/bin', HOME: '/root' })).not.toThrow();
  });

  it('treats an empty value as unset', () => {
    expect(parseServerEnv({ ...valid, FEATURE_AI: '' }).FEATURE_AI).toBe(false);
    expect(envError(() => parseServerEnv({ ...valid, PUBLIC_APP_URL: '' })).problems).toEqual([
      { name: 'PUBLIC_APP_URL', problem: 'missing', expected: 'an http(s) URL' },
    ]);
  });

  it('lists every missing or invalid variable in one error', () => {
    const error = envError(() =>
      parseServerEnv({ FEATURE_AI: 'yes', FEATURE_WEBHOOKS: '1', SECRET_KEY_V1: KEY_A }),
    );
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
      parseServerEnv({ ...valid, PUBLIC_APP_URL: value, FEATURE_AI: 'hunter2' }),
    );
    expect(error.problems.map((p) => p.name)).toEqual(['FEATURE_AI', 'PUBLIC_APP_URL']);
    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain('hunter2');
    expect(JSON.stringify(error.problems)).not.toContain(value);
  });

  it('exposes the server-only variable names', () => {
    expect([...serverEnvNames].sort()).toEqual([
      'AI_API_KEY',
      'AI_DAILY_TOKEN_CAP',
      'BACKUP_DIR',
      'CORS_ALLOWED_ORIGINS',
      'DATABASE_URL',
      'DEGRADATION_BANNER',
      'EMAIL_API_KEY',
      'EMAIL_FROM',
      'FEATURE_AI',
      'FEATURE_WEBHOOKS',
      'METRICS_TOKEN',
      'NODE_ENV',
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
      'OIDC_ISSUER',
      'OIDC_REDIRECT_URI',
      'PUBLIC_API_URL',
      'PUBLIC_APP_URL',
      'SECRET_KEY_V1',
      'SESSION_SECRET',
    ]);
  });
});

describe('parseServerEnv: email variables', () => {
  const email = {
    EMAIL_API_KEY: 'pm-test-0000-0000', // secret-scan:allow test value, not a real token
    EMAIL_FROM: 'Live Tables <notify@example.com>',
    PUBLIC_API_URL: 'https://api.example.com',
  };

  it('sends no email without EMAIL_API_KEY, and needs nothing else then', () => {
    const env = parseServerEnv(valid);
    expect(env.EMAIL_API_KEY).toBeUndefined();
    expect(parseServerEnv({ ...valid, EMAIL_API_KEY: '' }).EMAIL_API_KEY).toBeUndefined();
  });

  it('reads the provider token, the sender and the API URL', () => {
    expect(parseServerEnv({ ...valid, ...email })).toMatchObject(email);
    expect(
      parseServerEnv({ ...valid, ...email, EMAIL_FROM: 'notify@example.com' }).EMAIL_FROM,
    ).toBe('notify@example.com');
  });

  it('requires the sender and the API URL with EMAIL_API_KEY', () => {
    const error = envError(() => parseServerEnv({ ...valid, EMAIL_API_KEY: 'pm-test' }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([
      ['EMAIL_FROM', 'missing'],
      ['PUBLIC_API_URL', 'missing'],
    ]);
  });

  it.each([
    ['a header injection', 'notify@example.com\r\nBcc: everyone@example.com'],
    ['no domain', 'notify@localhost'],
    ['two addresses', 'a@example.com, b@example.com'],
    ['a name without brackets', 'Live Tables notify@example.com'],
  ])('rejects a sender with %s', (_case, value) => {
    const error = envError(() => parseServerEnv({ ...valid, ...email, EMAIL_FROM: value }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([['EMAIL_FROM', 'invalid']]);
  });

  it('never prints the provider token', () => {
    const error = envError(() =>
      parseServerEnv({ ...valid, ...email, EMAIL_API_KEY: 'pm secret with spaces' }),
    );
    expect(error.message).not.toContain('pm secret');
  });
});

describe('parseApiEnv', () => {
  it('parses the CORS allowlist into exact origins', () => {
    const env = parseApiEnv({
      ...apiValid,
      CORS_ALLOWED_ORIGINS: 'https://app.example.com, http://localhost:5173',
    });
    expect(env.CORS_ALLOWED_ORIGINS).toEqual(['https://app.example.com', 'http://localhost:5173']);
  });

  it('requires the CORS allowlist', () => {
    const withoutCors: Record<string, string> = { ...apiValid };
    delete withoutCors['CORS_ALLOWED_ORIGINS'];
    expect(envError(() => parseApiEnv(withoutCors)).problems).toEqual([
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
    const error = envError(() => parseApiEnv({ ...apiValid, CORS_ALLOWED_ORIGINS: value }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([
      ['CORS_ALLOWED_ORIGINS', 'invalid'],
    ]);
  });

  it('does not require API-only variables in the shared server env', () => {
    expect(() => parseServerEnv(valid)).not.toThrow();
  });
});

describe('parseApiEnv: AI variables', () => {
  const ai = {
    AI_API_KEY: 'ai-test-key-0000', // secret-scan:allow test value, not a real key
    AI_DAILY_TOKEN_CAP: '2000000',
  };

  it('needs no AI variable while FEATURE_AI is off', () => {
    const env = parseApiEnv(apiValid);
    expect(env.FEATURE_AI).toBe(false);
    expect(env.AI_API_KEY).toBeUndefined();
    expect(env.AI_DAILY_TOKEN_CAP).toBeUndefined();
  });

  it('parses the key and the daily cap as a number', () => {
    const env = parseApiEnv({ ...apiValid, FEATURE_AI: 'true', ...ai });
    expect(env.AI_API_KEY).toBe(ai.AI_API_KEY);
    expect(env.AI_DAILY_TOKEN_CAP).toBe(2_000_000);
  });

  it('requires both with FEATURE_AI=true, without printing the key', () => {
    const missing = envError(() => parseApiEnv({ ...apiValid, FEATURE_AI: 'true' }));
    expect(missing.problems.map((p) => [p.name, p.problem])).toEqual([
      ['AI_API_KEY', 'missing'],
      ['AI_DAILY_TOKEN_CAP', 'missing'],
    ]);
    const capOnly = envError(() =>
      parseApiEnv({ ...apiValid, FEATURE_AI: 'true', AI_API_KEY: ai.AI_API_KEY }),
    );
    expect(capOnly.problems.map((p) => p.name)).toEqual(['AI_DAILY_TOKEN_CAP']);
    expect(capOnly.message).not.toContain(ai.AI_API_KEY);
  });

  it.each([
    ['zero', '0'],
    ['a negative number', '-5'],
    ['a fraction', '1.5'],
    ['an exponent', '1e6'],
    ['text', 'lots'],
    ['too many tokens', String(maxAiDailyTokenCap * 10)],
  ])('rejects %s as the daily cap', (_case, value) => {
    const error = envError(() =>
      parseApiEnv({ ...apiValid, FEATURE_AI: 'true', ...ai, AI_DAILY_TOKEN_CAP: value }),
    );
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([
      ['AI_DAILY_TOKEN_CAP', 'invalid'],
    ]);
  });

  it('rejects a key with spaces and never prints it', () => {
    const error = envError(() =>
      parseApiEnv({ ...apiValid, FEATURE_AI: 'true', ...ai, AI_API_KEY: 'ai secret with spaces' }),
    );
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([['AI_API_KEY', 'invalid']]);
    expect(error.message).not.toContain('ai secret');
  });

  it('keeps the AI variables out of the shared server env', () => {
    const env = parseServerEnv({ ...valid, ...ai });
    expect('AI_API_KEY' in env).toBe(false);
  });
});

describe('parseApiEnv: sign-in variables', () => {
  const without = (...names: string[]): Record<string, string> => {
    const env: Record<string, string> = { ...apiValid };
    for (const name of names) delete env[name];
    return env;
  };

  it('parses a production environment with single sign-on; NODE_ENV defaults to production', () => {
    const env = parseApiEnv(apiValid);
    expect(env.NODE_ENV).toBe('production');
    expect(env.OIDC_ISSUER).toBe('https://id.example.com');
    expect(env.OIDC_CLIENT_ID).toBe('live-tables');
    expect(env.OIDC_REDIRECT_URI).toBe('https://api.example.com/auth/callback');
    expect(env.SESSION_SECRET).toHaveLength(minSessionSecretLength);
  });

  it.each(['production', 'test'])('requires every OIDC variable when NODE_ENV=%s', (nodeEnv) => {
    const error = envError(() =>
      parseApiEnv({ ...without(...oidcEnvNames), NODE_ENV: nodeEnv, OIDC_CLIENT_ID: 'x' }),
    );
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([
      ['OIDC_CLIENT_SECRET', 'missing'],
      ['OIDC_ISSUER', 'missing'],
      ['OIDC_REDIRECT_URI', 'missing'],
    ]);
    expect(error.message).toContain('required unless NODE_ENV=development');
  });

  it('lists missing OIDC variables together with other problems, sorted', () => {
    const error = envError(() => parseApiEnv({ ...without('OIDC_ISSUER'), PUBLIC_APP_URL: 'x' }));
    expect(error.problems.map((p) => p.name)).toEqual(['OIDC_ISSUER', 'PUBLIC_APP_URL']);
  });

  it('makes single sign-on optional in development, but complete once started', () => {
    const dev = { ...without(...oidcEnvNames), NODE_ENV: 'development' };
    const env = parseApiEnv(dev);
    expect(env.NODE_ENV).toBe('development');
    expect(env.OIDC_ISSUER).toBeUndefined();
    expect(parseApiEnv({ ...dev, ...oidc }).OIDC_CLIENT_ID).toBe('live-tables');
    const partial = envError(() => parseApiEnv({ ...dev, OIDC_ISSUER: oidc.OIDC_ISSUER }));
    expect(partial.problems.map((p) => p.name)).toEqual([
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
      'OIDC_REDIRECT_URI',
    ]);
  });

  it.each([
    ['NODE_ENV', 'staging'],
    ['NODE_ENV', 'Development'],
    ['OIDC_ISSUER', 'http://id.example.com'],
    ['OIDC_ISSUER', 'not a url'],
    ['OIDC_REDIRECT_URI', 'javascript:alert(1)'],
    ['OIDC_CLIENT_ID', 'x'.repeat(256)],
    ['SESSION_SECRET', 's'.repeat(minSessionSecretLength - 1)],
  ])('rejects an invalid %s without printing the value', (name, value) => {
    const error = envError(() => parseApiEnv({ ...apiValid, [name]: value }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([[name, 'invalid']]);
    expect(error.message).not.toContain(value);
  });

  it('always requires SESSION_SECRET, also in development', () => {
    const error = envError(() =>
      parseApiEnv({ ...without('SESSION_SECRET', ...oidcEnvNames), NODE_ENV: 'development' }),
    );
    expect(error.problems).toEqual([
      {
        name: 'SESSION_SECRET',
        problem: 'missing',
        expected: `at least ${String(minSessionSecretLength)} random characters`,
      },
    ]);
  });

  it('never prints the client secret or the session secret', () => {
    const error = envError(() =>
      parseApiEnv({ ...apiValid, OIDC_ISSUER: 'ftp://x', SESSION_SECRET: 'too-short' }),
    );
    expect(error.message).not.toContain(apiValid.OIDC_CLIENT_SECRET);
    expect(error.message).not.toContain('too-short');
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
    const error = envError(() => parseApiEnv({ ...apiValid, DATABASE_URL: '' }));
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

describe('BACKUP_DIR', () => {
  it.each(['/var/backups/livetables', 'C:\\backups\\livetables', 'D:/backups'])(
    'accepts the absolute path %s',
    (dir) => {
      expect(parseServerEnv({ ...valid, BACKUP_DIR: dir }).BACKUP_DIR).toBe(dir);
    },
  );

  it.each(['relative-dir', './somewhere', '~/stash', '/srv/x\nrm -rf /'])(
    'rejects %j without printing it',
    (dir) => {
      const error = envError(() => parseServerEnv({ ...valid, BACKUP_DIR: dir }));
      expect(error.problems).toEqual([
        {
          name: 'BACKUP_DIR',
          problem: 'invalid',
          expected: 'an absolute folder path, e.g. /var/backups/livetables',
        },
      ]);
      expect(error.message).not.toContain(dir);
    },
  );

  it('is optional for the worker and required by the backup script', () => {
    expect(parseServerEnv(valid).BACKUP_DIR).toBeUndefined();
    expect(parseBackupEnv({ DATABASE_URL, BACKUP_DIR: '/srv/backups' })).toEqual({
      DATABASE_URL,
      BACKUP_DIR: '/srv/backups',
    });
    expect(envError(() => parseBackupEnv({ DATABASE_URL })).problems.map((p) => p.name)).toEqual([
      'BACKUP_DIR',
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

  it.each([
    ['http://localhost:8787', 'http://localhost:8787'],
    ['https://api.example.com/', 'https://api.example.com'],
    ['https://example.com/api//', 'https://example.com/api'],
  ])('reads the API URL %s as %s', (value, expected) => {
    expect(parseWebEnv({ VITE_PUBLIC_API_URL: value }).VITE_PUBLIC_API_URL).toBe(expected);
  });

  it('leaves the API URL out when it is unset or empty', () => {
    expect(parseWebEnv({}).VITE_PUBLIC_API_URL).toBeUndefined();
    expect(parseWebEnv({ VITE_PUBLIC_API_URL: '' }).VITE_PUBLIC_API_URL).toBeUndefined();
  });

  it.each([
    'api.example.com',
    'ftp://api.example.com',
    'javascript:alert(1)',
    'https://user:pass@api.example.com',
    'https://api.example.com/?x=1',
    'https://api.example.com/?',
    'https://api.example.com/#top',
  ])('rejects the API URL %s without printing it', (value) => {
    const error = envError(() => parseWebEnv({ VITE_PUBLIC_API_URL: value }));
    expect(error.problems).toEqual([
      {
        name: 'VITE_PUBLIC_API_URL',
        problem: 'invalid',
        expected: 'an http(s) URL without user name, query or fragment',
      },
    ]);
    expect(error.message).not.toContain(value);
  });

  it('reads the site URL like the API URL, and rejects it the same way', () => {
    expect(
      parseWebEnv({ VITE_PUBLIC_SITE_URL: 'https://app.example.com/' }).VITE_PUBLIC_SITE_URL,
    ).toBe('https://app.example.com');
    expect(parseWebEnv({}).VITE_PUBLIC_SITE_URL).toBeUndefined();
    const error = envError(() => parseWebEnv({ VITE_PUBLIC_SITE_URL: 'app.example.com' }));
    expect(error.problems.map((problem) => problem.name)).toEqual(['VITE_PUBLIC_SITE_URL']);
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

describe('secrets vault keys', () => {
  const KEY_B = `${'B'.repeat(43)}=`;

  it('reads every key version; the highest encrypts', () => {
    const keyring = parseSecretKeyring({ ...valid, SECRET_KEY_V2: KEY_B, SECRET_KEY_V10: KEY_A });
    expect(keyring.current).toBe(10);
    expect([...keyring.keys.keys()].sort((a, b) => a - b)).toEqual([1, 2, 10]);
    expect(keyring.keys.get(2)).toBe(KEY_B);
  });

  it('works without version 1 once the keys are rotated', () => {
    const env = { ...valid, SECRET_KEY_V1: undefined, SECRET_KEY_V2: KEY_B };
    expect(parseSecretKeyring(env).current).toBe(2);
    expect(parseServerEnv(env).SECRET_KEY_V1).toBeUndefined();
  });

  it('requires at least one key, in the server and API environments', () => {
    const rest = { ...valid, SECRET_KEY_V1: undefined };
    for (const parse of [parseServerEnv, parseSecretKeyring]) {
      expect(envError(() => parse(rest)).problems.map((p) => [p.name, p.problem])).toEqual([
        ['SECRET_KEY_V1', 'missing'],
      ]);
    }
    const api = { ...apiValid, SECRET_KEY_V1: undefined };
    expect(envError(() => parseApiEnv(api)).problems.map((p) => p.name)).toEqual(['SECRET_KEY_V1']);
  });

  it.each([
    ['too short', 'A'.repeat(42)],
    ['too long', 'A'.repeat(45)],
    ['not base64', `${'A'.repeat(42)}!`],
  ])('rejects a key that is %s, without printing it', (_case, value) => {
    const error = envError(() => parseServerEnv({ ...valid, SECRET_KEY_V3: value }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([['SECRET_KEY_V3', 'invalid']]);
    expect(error.message).not.toContain(value);
    expect(() => parseSecretKeyring({ ...valid, SECRET_KEY_V3: value })).toThrow(
      EnvValidationError,
    );
    const v1 = envError(() => parseServerEnv({ ...valid, SECRET_KEY_V1: value }));
    expect(v1.problems.map((p) => [p.name, p.problem])).toEqual([['SECRET_KEY_V1', 'invalid']]);
  });

  it('ignores names that are not a key version', () => {
    const keyring = parseSecretKeyring({ ...valid, SECRET_KEY_V0: 'x', SECRET_KEY_VX: 'y' });
    expect([...keyring.keys.keys()]).toEqual([1]);
  });

  it('does not need the keys for the database scripts', () => {
    expect(() => parseDatabaseEnv({ DATABASE_URL })).not.toThrow();
  });
});

describe('parseApiEnv: observability variables (P48)', () => {
  const TOKEN = 'metrics-token-for-tests-only-0000000000'; // secret-scan:allow test value

  it('needs neither: no banner and no metrics endpoint by default', () => {
    const env = parseApiEnv(apiValid);
    expect(env.DEGRADATION_BANNER).toBeUndefined();
    expect(env.METRICS_TOKEN).toBeUndefined();
  });

  it('reads a one-line banner, trimmed, and a metrics token', () => {
    const env = parseApiEnv({
      ...apiValid,
      DEGRADATION_BANNER: '  Saving is slow right now.  ',
      METRICS_TOKEN: TOKEN,
    });
    expect(env.DEGRADATION_BANNER).toBe('Saving is slow right now.');
    expect(env.METRICS_TOKEN).toBe(TOKEN);
  });

  it.each([
    ['two lines', 'Line one\nline two'],
    ['too long', 'x'.repeat(maxDegradationBannerChars + 1)],
  ])('rejects a banner that is %s', (_case, value) => {
    const error = envError(() => parseApiEnv({ ...apiValid, DEGRADATION_BANNER: value }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([
      ['DEGRADATION_BANNER', 'invalid'],
    ]);
  });

  it('rejects a short metrics token without printing it', () => {
    const short = 'x'.repeat(minMetricsTokenLength - 1);
    const error = envError(() => parseApiEnv({ ...apiValid, METRICS_TOKEN: short }));
    expect(error.problems.map((p) => [p.name, p.problem])).toEqual([['METRICS_TOKEN', 'invalid']]);
    expect(error.message).not.toContain(short);
  });
});
