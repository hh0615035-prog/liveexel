import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PUBLIC_CLIENT_ENV_PREFIX, WebEnv } from '../packages/contracts/src/env.js';
import { serverEnvNames } from '../packages/contracts/src/server-env.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webRoot = join(repoRoot, 'apps', 'web');
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage']);

/** Every file under `dir`, skipping dependencies and build output. */
const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : filesUnder(path);
    return entry.isFile() ? [path] : [];
  });

/**
 * Finds whole-word occurrences of the given variable names. "PUBLIC_APP_URL" matches, but
 * "VITE_PUBLIC_APP_URL" does not: it is a different (public) variable.
 */
const findVariableNames = (text: string, names: readonly string[]): string[] =>
  names.filter((name) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text));

describe('findVariableNames', () => {
  it.each([
    ['process.env.FEATURE_AI', ['FEATURE_AI']],
    ["import.meta.env['PUBLIC_APP_URL']", ['PUBLIC_APP_URL']],
    ['const url = env.PUBLIC_APP_URL;', ['PUBLIC_APP_URL']],
    ['FEATURE_WEBHOOKS=true', ['FEATURE_WEBHOOKS']],
    ['import.meta.env.VITE_PUBLIC_APP_URL', []],
    ['FEATURE_AI_LABEL', []],
    ['nothing here', []],
  ])('finds the server variables in %s', (text, expected) => {
    expect(findVariableNames(text, serverEnvNames)).toEqual(expected);
  });
});

describe('apps/web never mentions a server-only variable', () => {
  it('has server variable names to check', () => {
    expect(serverEnvNames.length).toBeGreaterThan(0);
  });

  it('finds none of them in any apps/web file', () => {
    const files = filesUnder(webRoot);
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((file) =>
      findVariableNames(readFileSync(file, 'utf8'), serverEnvNames).map(
        (name) => `${relative(repoRoot, file)}: ${name}`,
      ),
    );
    expect(hits).toEqual([]);
  });

  it('keeps server env out of the main contracts entry that apps/web imports', async () => {
    const contracts: Record<string, unknown> = await import('../packages/contracts/src/index.js');
    const serverEnv: Record<string, unknown> =
      await import('../packages/contracts/src/server-env.js');
    const leaked = Object.keys(serverEnv).filter((name) => name in contracts);
    expect(leaked).toEqual([]);
  });

  it('lets only VITE_PUBLIC_ variables into the browser bundle', () => {
    const viteConfig = readFileSync(join(webRoot, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain(`envPrefix: '${PUBLIC_CLIENT_ENV_PREFIX}'`);
  });
});

describe('.env.example', () => {
  const names = readFileSync(join(repoRoot, '.env.example'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => line.split('=')[0] ?? '');

  it('lists every server variable exactly once', () => {
    const server = names.filter((name) => !name.startsWith(PUBLIC_CLIENT_ENV_PREFIX));
    expect([...server].sort()).toEqual([...serverEnvNames].sort());
  });

  it('lists every browser variable exactly once', () => {
    const browser = names.filter((name) => name.startsWith(PUBLIC_CLIENT_ENV_PREFIX));
    expect([...browser].sort()).toEqual(Object.keys(WebEnv.shape).sort());
  });

  it('has no VITE_ variable without the public prefix', () => {
    const leaky = names.filter(
      (name) => name.startsWith('VITE_') && !name.startsWith(PUBLIC_CLIENT_ENV_PREFIX),
    );
    expect(leaky).toEqual([]);
  });
});
