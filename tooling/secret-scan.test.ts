import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  isForbiddenEnvFile,
  isHighEntropyToken,
  isIgnoredPath,
  looksBinary,
  scanLine,
  scanText,
} from './secret-scan.ts';

// Fake credentials are assembled from short pieces so this file never contains a full one
// (the repository-wide scan would flag it otherwise).
const fake = {
  aws: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
  github: ['ghp_', 'A1b2'.repeat(9)].join(''),
  stripe: ['sk_', 'live_', '4eC39HqLyjWDarjtT1zdp7dc'].join(''),
  google: ['AIza', 'SyA', 'x1Y2'.repeat(8)].join(''),
  privateKey: ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
  anthropic: ['sk-', 'ant-', 'api03-', 'Ab1'.repeat(10)].join(''),
  slack: ['xox', 'b-', '1234567890-abcdefABCDEF'].join(''),
  npm: ['npm_', 'A1b2C3d4'.repeat(4), 'E5F6'].join(''),
  jwt: [
    'eyJ',
    'hbGciOiJIUzI1NiJ9',
    '.eyJ',
    'zdWIiOiIxMjM0NTY3ODkwIn0',
    '.',
    'dozjgNryP4J3jVmNHl0w5N',
    '_XgL0n3I9PlFUP0THsR8U',
  ].join(''),
  randomKey: ['q7Rz', 'X2mK9pLw4Nf8Bv3T', 'y6Hc1Jd5Gs0QaE4u'].join(''),
};

describe('scanLine', () => {
  it.each([
    ['an AWS access key id', `const id = "${fake.aws}";`, 'aws-access-key-id'],
    ['a GitHub token', `token=${fake.github}`, 'github-token'],
    ['a Stripe live key', `stripe(${JSON.stringify(fake.stripe)})`, 'stripe-key'],
    ['a Google API key', `key: '${fake.google}'`, 'google-api-key'],
    ['a private key block', fake.privateKey, 'private-key'],
    ['an Anthropic key', `ANTHROPIC=${fake.anthropic}`, 'anthropic-api-key'],
    ['a Slack token', `"${fake.slack}"`, 'slack-token'],
    ['an npm token', `//registry.npmjs.org/:_authToken=${fake.npm}`, 'npm-token'],
    ['a JWT', `Authorization: Bearer ${fake.jwt}`, 'jwt'],
    [
      'a quoted password',
      ['const password = "', 'Tr0ub4dor&3xyz', '";'].join(''),
      'secret-assignment',
    ],
    ['an apiKey property', ["apiKey: '", 'abcd1234efgh5678', "'"].join(''), 'secret-assignment'],
    ['an env-file secret', ['SESSION_SECRET=', 'abcdefgh1234'].join(''), 'secret-env-assignment'],
    ['a random-looking token', `value = "${fake.randomKey}"`, 'high-entropy-string'],
  ])('flags %s', (_case, line, rule) => {
    expect(scanLine(line)).toContain(rule);
  });

  it.each([
    ['a commit SHA', 'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7'],
    ['a UUID', "id: '3f2b8c1e-9a4d-4c2b-8f1e-2d3c4b5a6978'"],
    ['a long identifier', 'export const maxCellsWithSchemaPerWorkbookAndMore = 2000;'],
    ['a short secretRef', "secretRef: 'sec_1'"],
    ['a placeholder with spaces', "password: 'change me later'"],
    ['an empty env secret', 'SESSION_SECRET='],
    ['a public URL variable', 'PUBLIC_APP_URL=http://localhost:5173'],
    ['an allowed line', `const example = "${fake.aws}"; // secret-scan:allow AWS docs example`],
    ['an i18n key', "message: 'errors.workbook.revisionConflict'"],
  ])('does not flag %s', (_case, line) => {
    expect(scanLine(line)).toEqual([]);
  });

  it('never includes the secret in a finding', () => {
    const findings = scanText('a.ts', `ok\nconst k = "${fake.aws}";\n`);
    expect(findings).toEqual([{ file: 'a.ts', line: 2, rule: 'aws-access-key-id' }]);
    expect(JSON.stringify(findings)).not.toContain(fake.aws);
  });
});

describe('helpers', () => {
  it.each([
    ['.env', true],
    ['.env.local', true],
    ['.env.production', true],
    ['apps/api/.env', true],
    ['apps\\api\\.env.test', true],
    ['.env.example', false],
    ['env.ts', false],
    ['.envrc', false],
    ['docs/.environment.md', false],
  ])('isForbiddenEnvFile(%s) = %s', (path, expected) => {
    expect(isForbiddenEnvFile(path)).toBe(expected);
  });

  it('ignores the lockfile and golden files only', () => {
    expect(isIgnoredPath('pnpm-lock.yaml')).toBe(true);
    expect(isIgnoredPath('packages/contracts/src/__golden__/json-schemas.json')).toBe(true);
    expect(isIgnoredPath('apps/api/src/app.ts')).toBe(false);
  });

  it('skips binary content', () => {
    expect(looksBinary(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toBe(true);
    expect(looksBinary(new TextEncoder().encode('plain text'))).toBe(false);
  });

  it('requires mixed case, digits and length for high entropy', () => {
    expect(isHighEntropyToken(fake.randomKey)).toBe(true);
    expect(isHighEntropyToken(fake.randomKey.toLowerCase())).toBe(false);
    expect(isHighEntropyToken('Aa1'.repeat(11))).toBe(false);
  });
});

describe('scan-secrets CLI and pre-commit hook (in a throwaway git repo)', () => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const hooksPath = join(repoRoot, '.githooks');
  const cli = join(repoRoot, 'tooling', 'scan-secrets.ts');
  let dir = '';

  const run = (command: string, args: readonly string[]) => {
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf8' });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };
  const git = (...args: string[]) => run('git', args);
  const commit = () => git('-c', `core.hooksPath=${hooksPath}`, 'commit', '-q', '-m', 'test');

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'livetables-secret-scan-'));
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('lets a clean commit through', () => {
    writeFileSync(join(dir, 'clean.ts'), 'export const answer = 42;\n');
    git('add', 'clean.ts');
    const result = commit();
    expect(result.output).toContain('Secret scan passed');
    expect(result.status).toBe(0);
  });

  it('blocks committing a .env file', () => {
    writeFileSync(join(dir, '.env'), 'PUBLIC_APP_URL=http://localhost:5173\n');
    git('add', '.env');
    const result = commit();
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('.env: .env files must never be committed');
    git('rm', '-q', '--cached', '.env');
  });

  it('blocks committing a secret without printing it', () => {
    writeFileSync(join(dir, 'leak.ts'), `export const key = "${fake.aws}";\n`);
    git('add', 'leak.ts');
    const result = commit();
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('leak.ts:1: possible secret (aws-access-key-id)');
    expect(result.output).not.toContain(fake.aws);
    git('rm', '-q', '--cached', 'leak.ts');
  });

  it('scans the staged version, not the working copy', () => {
    writeFileSync(join(dir, 'later.ts'), 'export const fine = true;\n');
    git('add', 'later.ts');
    writeFileSync(join(dir, 'later.ts'), `export const key = "${fake.aws}";\n`);
    expect(commit().status).toBe(0);
  });

  it('full scan (pnpm scan:secrets) reports secrets and .env files in the working tree', () => {
    const result = run('node', [cli]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('later.ts:1: possible secret (aws-access-key-id)');
    expect(result.output).toContain('leak.ts:1: possible secret (aws-access-key-id)');
    expect(result.output).toContain('.env: .env files must never be committed');
  });
});
