import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** The real repository config, type-aware rules included. */
const eslint = new ESLint({ cwd: repoRoot });

const SECURITY_RULES = new Set([
  'no-eval',
  'no-new-func',
  '@typescript-eslint/no-implied-eval',
  'no-restricted-syntax',
]);

/** Lints `code` as if it were the given (existing) browser file; returns security rule hits. */
const securityHits = async (code: string, filePath = 'apps/web/src/index.ts') => {
  const [result] = await eslint.lintText(code, { filePath });
  if (!result) throw new Error('ESLint returned no result');
  const fatal = result.messages.filter((m) => m.fatal === true);
  if (fatal.length > 0) throw new Error(fatal.map((m) => m.message).join('\n'));
  return result.messages.flatMap((m) =>
    m.ruleId !== null && SECURITY_RULES.has(m.ruleId) ? [m.ruleId] : [],
  );
};

describe('security lint rules', () => {
  it.each([
    ['eval', "eval('1 + 1');", 'no-eval'],
    ['window.eval', "window.eval('1 + 1');", 'no-eval'],
    ['globalThis.eval', "globalThis.eval('1 + 1');", 'no-eval'],
    ['indirect eval', "(0, eval)('1 + 1');", 'no-eval'],
    ['new Function', "export const f = new Function('a', 'return a');", 'no-new-func'],
    ['Function()', "export const f = Function('return 1');", 'no-new-func'],
    [
      'setTimeout with a string',
      "setTimeout('alert(1)', 10);",
      '@typescript-eslint/no-implied-eval',
    ],
    [
      'setInterval with a string variable',
      'const code: string = String(Date.now());\nsetInterval(code, 10);',
      '@typescript-eslint/no-implied-eval',
    ],
    ['innerHTML assignment', "document.body.innerHTML = '<b>x</b>';", 'no-restricted-syntax'],
    ['innerHTML +=', "document.body.innerHTML += '<b>x</b>';", 'no-restricted-syntax'],
    ['computed innerHTML', "document.body['innerHTML'] = '<b>x</b>';", 'no-restricted-syntax'],
    ['outerHTML assignment', "document.body.outerHTML = '<b>x</b>';", 'no-restricted-syntax'],
    [
      'insertAdjacentHTML',
      "document.body.insertAdjacentHTML('beforeend', '<b>x</b>');",
      'no-restricted-syntax',
    ],
  ])('bans %s', async (_case, code, rule) => {
    expect(await securityHits(code)).toContain(rule);
  });

  it('bans dangerouslySetInnerHTML', async () => {
    const code =
      "export const X = () => <div dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} />;\n";
    expect(await securityHits(code, 'apps/web/src/App.tsx')).toEqual(['no-restricted-syntax']);
  });

  it.each([
    ['setTimeout with a function', 'setTimeout(() => undefined, 10);'],
    ['reading innerHTML', 'export const html = document.body.innerHTML;'],
    ['setting textContent', "document.body.textContent = '<b>x</b>';"],
    ['a method named evaluate', 'const o = { evaluate: () => 1 };\nexport const v = o.evaluate();'],
  ])('allows %s', async (_case, code) => {
    expect(await securityHits(code)).toEqual([]);
  });
});
