import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { boundaryConfigs } from './eslint-boundaries.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser, sourceType: 'module' },
    },
    ...boundaryConfigs,
  ],
});

async function violations(member: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${member}/src/fixture.ts` });
  if (!result) throw new Error('ESLint returned no result');
  return result.messages.map((m) => m.ruleId ?? `fatal: ${m.message}`);
}

const imp = (specifier: string) => `import x from '${specifier}';\nexport { x };\n`;

type Case = readonly [member: string, specifier: string, allowed: boolean];

const cases: readonly Case[] = [
  // contracts imports nothing from this repo
  ['packages/contracts', '@livetables/engine', false],
  ['packages/contracts', '@livetables/contracts', false],
  ['packages/contracts', '../../engine/src/index.js', false],
  ['packages/contracts', './local.js', true],
  ['packages/contracts', 'zod', true],
  // engine imports only contracts
  ['packages/engine', '@livetables/contracts', true],
  ['packages/engine', '@livetables/contracts/limits', true],
  ['packages/engine', '@livetables/contractsx', false],
  ['packages/engine', '@livetables/web', false],
  ['packages/engine', '@livetables/api', false],
  ['packages/engine', '@livetables/worker', false],
  ['packages/engine', '@livetables/logger', false],
  ['packages/engine', '@livetables/server-core', false],
  ['packages/engine', '../../contracts/src/index.js', false],
  ['packages/engine', '../../../apps/web/src/App.js', false],
  // engine: no network, database or filesystem library
  ['packages/engine', 'fs', false],
  ['packages/engine', 'node:fs', false],
  ['packages/engine', 'fs/promises', false],
  ['packages/engine', 'node:fs/promises', false],
  ['packages/engine', 'http', false],
  ['packages/engine', 'node:https', false],
  ['packages/engine', 'net', false],
  ['packages/engine', 'axios', false],
  ['packages/engine', 'undici', false],
  ['packages/engine', 'pg', false],
  ['packages/engine', 'pg-boss', false],
  ['packages/engine', 'mongodb', false],
  ['packages/engine', 'fs-extra', false],
  ['packages/engine', 'drizzle-orm/pg-core', false],
  ['packages/engine', '@prisma/client', false],
  ['packages/engine', '@prisma/client/runtime', false],
  ['packages/engine', './graph.js', true],
  // web, api and worker may import engine and contracts
  ['apps/web', '@livetables/engine', true],
  ['apps/web', '@livetables/contracts', true],
  ['apps/web', '@livetables/api', false],
  ['apps/web', '@livetables/worker', false],
  ['apps/web', '@livetables/logger', false],
  ['apps/web', '@livetables/server-core', false],
  ['apps/web', '../../../packages/engine/src/index.js', false],
  ['apps/web', './api/client.js', true],
  ['apps/web', 'react', true],
  ['apps/api', '@livetables/engine', true],
  ['apps/api', '@livetables/contracts', true],
  ['apps/api', '@livetables/web', false],
  ['apps/api', '@livetables/worker', false],
  ['apps/api', 'hono', true],
  ['apps/worker', '@livetables/engine', true],
  ['apps/worker', '@livetables/contracts', true],
  ['apps/worker', '@livetables/web', false],
  ['apps/worker', '@livetables/api', false],
  ['apps/worker', '../../api/src/index.js', false],
  // logger: imports only contracts; only api and worker import it; engine and web never log
  ['packages/logger', '@livetables/contracts', true],
  ['packages/logger', '@livetables/engine', false],
  ['packages/logger', '@livetables/api', false],
  ['packages/logger', '../../contracts/src/limits.js', false],
  ['packages/logger', 'pino', true],
  ['packages/logger', './redact.js', true],
  ['apps/api', '@livetables/logger', true],
  ['apps/worker', '@livetables/logger', true],
  ['packages/engine', '../../logger/src/index.js', false],
  ['apps/web', '../../../packages/logger/src/index.js', false],
  ['packages/engine', 'pino', false],
  ['packages/engine', 'pino/file', false],
  ['apps/web', 'pino', false],
  ['apps/web', 'pino/browser', false],
  ['packages/contracts', '@livetables/logger', false],
  // server-core: imports contracts, engine and logger; only api and worker import it
  ['packages/server-core', '@livetables/contracts', true],
  ['packages/server-core', '@livetables/engine', true],
  ['packages/server-core', '@livetables/logger', true],
  ['packages/server-core', '@livetables/api', false],
  ['packages/server-core', '@livetables/worker', false],
  ['packages/server-core', '@livetables/web', false],
  ['packages/server-core', '../../logger/src/index.js', false],
  ['packages/server-core', '../../../apps/api/src/app.js', false],
  ['packages/server-core', 'pg', true],
  ['packages/server-core', 'node-pg-migrate', true],
  ['packages/server-core', 'node:fs/promises', true],
  ['packages/server-core', './repositories/workbooks.js', true],
  ['apps/api', '@livetables/server-core', true],
  ['apps/worker', '@livetables/server-core', true],
  ['packages/contracts', '@livetables/server-core', false],
  ['packages/logger', '@livetables/server-core', false],
  ['packages/engine', '../../server-core/src/index.js', false],
  ['apps/web', '../../../packages/server-core/src/index.js', false],
  // the database is server-side only: no database library in web or the engine
  ['apps/web', 'pg', false],
  ['apps/web', 'pg/lib/client', false],
  ['apps/web', 'node-pg-migrate', false],
  ['apps/web', 'drizzle-orm', false],
  ['apps/web', 'drizzle-kit', false],
  ['packages/engine', 'node-pg-migrate', false],
  ['packages/engine', 'drizzle-kit', false],
  // server-only entry points: api, worker and server-core only
  ['apps/api', '@livetables/contracts/server-env', true],
  ['apps/worker', '@livetables/contracts/server-env', true],
  ['packages/server-core', '@livetables/contracts/server-env', true],
  ['packages/logger', '@livetables/contracts/server-env', false],
  ['apps/web', '@livetables/contracts/server-env', false],
  ['packages/engine', '@livetables/contracts/server-env', false],
  // decrypting secrets: the worker only (the API manages secrets but never decrypts one)
  ['apps/worker', '@livetables/server-core/secret-access', true],
  ['apps/api', '@livetables/server-core/secret-access', false],
  ['apps/api', '@livetables/server-core', true],
  ['packages/server-core', './vault/open.js', false],
  ['packages/server-core', './vault/secret-access.js', false],
  ['packages/server-core', '../vault/open.js', false],
  ['packages/server-core', './vault/vault.js', true],
  ['packages/server-core', './vault/seal.js', true],
  // the outbound proxy (it decrypts inside server-core): the API's "Test request" and the worker
  ['apps/api', '@livetables/server-core/proxy', true],
  ['apps/worker', '@livetables/server-core/proxy', true],
  ['apps/web', '@livetables/server-core/proxy', false],
  ['packages/engine', '@livetables/server-core/proxy', false],
  ['packages/server-core', './proxy/index.js', true],
];

describe('decryption inside server-core', () => {
  const lint = async (file: string, specifier: string) => {
    const [result] = await eslint.lintText(imp(specifier), {
      filePath: `packages/server-core/src/${file}`,
    });
    return result?.messages.map((m) => m.ruleId) ?? [];
  };

  it.each([
    ['vault/secret-access.ts', './open.js'],
    ['vault/rotate.ts', './open.js'],
    ['proxy/fetch.ts', '../vault/secret-access.js'],
  ])('lets %s import %s', async (file, specifier) => {
    expect(await lint(file, specifier)).toEqual([]);
  });

  it.each([
    ['cli/rotate-keys.ts', '../vault/open.js'],
    ['repositories/secrets.ts', '../vault/secret-access.js'],
    ['index.ts', './vault/open.js'],
  ])('refuses %s importing %s', async (file, specifier) => {
    expect(await lint(file, specifier)).toEqual(['no-restricted-imports']);
  });

  it('keeps the other boundaries in the vault and proxy folders', async () => {
    expect(await lint('vault/vault.ts', '@livetables/api')).toEqual(['no-restricted-imports']);
  });
});

describe('import boundaries', () => {
  it.each(cases)('%s importing %s -> allowed: %s', async (member, specifier, allowed) => {
    const found = await violations(member, imp(specifier));
    expect(found).toEqual(allowed ? [] : ['no-restricted-imports']);
  });

  it('forbids network globals in the engine', async () => {
    const found = await violations('packages/engine', "export const r = fetch('https://x');\n");
    expect(found).toEqual(['no-restricted-globals']);
  });

  it('allows network globals outside the engine', async () => {
    const found = await violations('apps/api', "export const r = fetch('https://x');\n");
    expect(found).toEqual([]);
  });
});
