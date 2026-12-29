import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const rootCiScript = (): string => {
  const pkg: unknown = JSON.parse(read('package.json'));
  const scripts = isRecord(pkg) ? pkg['scripts'] : undefined;
  const ci = isRecord(scripts) ? scripts['ci'] : undefined;
  if (typeof ci !== 'string') throw new Error('root package.json has no "ci" script');
  return ci;
};

const workflow = read('.github/workflows/ci.yml');

const ciScriptSteps = (): string[] =>
  rootCiScript()
    .split('&&')
    .map((step) => step.trim());

const workflowRunSteps = (): string[] =>
  [...workflow.matchAll(/^\s*run:\s*(.+?)\s*$/gm)].map((m) => m[1] ?? '');

describe('CI workflow', () => {
  it('runs on every push and pull request', () => {
    expect(workflow).toMatch(/^on:\s*\n\s+push:\s*\n\s+pull_request:\s*$/m);
  });

  it('runs exactly the same steps, in the same order, as the root ci script', () => {
    expect(workflowRunSteps()).toEqual(ciScriptSteps());
  });

  it('installs with the frozen lockfile, then typechecks, lints, tests (end to end too) and audits', () => {
    expect(ciScriptSteps()).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm scan:secrets',
      'pnpm typecheck',
      'pnpm lint',
      'pnpm test',
      'pnpm e2e:install',
      'pnpm test:e2e',
      'pnpm audit --audit-level high',
    ]);
  });

  it('uses the Node version from .nvmrc and caches the pnpm store', () => {
    expect(workflow).toMatch(/^\s+node-version-file:\s*\.nvmrc\s*$/m);
    expect(workflow).toMatch(/^\s+cache:\s*pnpm\s*$/m);
  });

  it('pins every action to a full commit SHA', () => {
    const uses = [...workflow.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)].map((m) => m[1] ?? '');
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it('has read-only permissions and no deployment steps', () => {
    expect(workflow).toMatch(/^permissions:\s*\n\s+contents:\s*read\s*$/m);
    expect(workflow).not.toMatch(/deploy|secrets\.|environment:/i);
  });
});
