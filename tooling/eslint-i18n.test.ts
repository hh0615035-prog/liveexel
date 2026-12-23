import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** The real repository config, type-aware rules included. */
const eslint = new ESLint({ cwd: repoRoot });

const HARDCODED =
  'User-visible text must come from an i18n key via t(...) (AGENTS.md invariant 8).';

/** Lints `code` as if it were the given (existing) web file; returns the restricted-syntax hits. */
const hits = async (code: string, filePath = 'apps/web/src/App.tsx') => {
  const [result] = await eslint.lintText(code, { filePath });
  if (!result) throw new Error('ESLint returned no result');
  const fatal = result.messages.filter((m) => m.fatal === true);
  if (fatal.length > 0) throw new Error(fatal.map((m) => m.message).join('\n'));
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message);
};

const component = (jsx: string) => `
declare const t: (key: string) => string;
declare const count: number;
export function C() {
  return ${jsx};
}
`;

describe('hardcoded UI string check', () => {
  it.each([
    ['text in an element', '<p>Hello</p>'],
    ['text next to a translated string', "<p>{t('a.b')} items</p>"],
    ['a string expression child', "<p>{'Hello'}</p>"],
    ['a template literal child', '<p>{`Hello`}</p>'],
    ['text in a fragment', '<>Hello</>'],
    ['a string in a fragment', "<>{'Hello'}</>"],
    ['an aria-label', '<button aria-label="Close" />'],
    ['an aria-label expression', "<button aria-label={'Close'} />"],
    ['a title', '<span title="More" />'],
    ['an alt text', '<img alt="Logo" />'],
    ['a placeholder template', '<input placeholder={`Name`} />'],
    ['an aria-valuetext', '<div aria-valuetext="half" />'],
    ['punctuation only', '<p>·</p>'],
  ])('rejects %s', async (_name, jsx) => {
    expect(await hits(component(jsx))).toEqual([HARDCODED]);
  });

  it.each([
    ['a translated child', "<p>{t('app.name')}</p>"],
    ['a translated attribute', "<button aria-label={t('topBar.menu')} />"],
    ['whitespace between elements', '<div>\n  <span />\n  <span />\n</div>'],
    ['a number', '<p>{count}</p>'],
    ['a number literal', '<p>{0}</p>'],
    ['technical attributes', '<div className="a b" id="main" role="log" data-density="compact" />'],
    ['an empty alt (decorative image)', '<img alt="" />'],
    ['a style object', "<div style={{ background: 'var(--color-accent)' }} />"],
  ])('allows %s', async (_name, jsx) => {
    expect(await hits(component(jsx))).toEqual([]);
  });

  it('allows literal text in tests', async () => {
    expect(await hits(component('<p>Hello</p>'), 'apps/web/src/App.test.tsx')).toEqual([]);
  });

  it('keeps the security selectors in web components', async () => {
    expect(await hits(component('<div dangerouslySetInnerHTML={{ __html: t("x") }} />'))).toEqual([
      'dangerouslySetInnerHTML is forbidden (AGENTS.md invariant 2).',
    ]);
    expect(await hits('declare const el: HTMLElement;\nel.innerHTML = "x";\n')).toEqual([
      'Assigning innerHTML/outerHTML is forbidden (AGENTS.md invariant 2).',
    ]);
  });

  it('passes on the real web sources', async () => {
    const results = await eslint.lintFiles(['apps/web/src/**/*.tsx']);
    const problems = results.flatMap((result) =>
      result.messages
        .filter((m) => m.ruleId === 'no-restricted-syntax')
        .map((m) => `${result.filePath}:${String(m.line)} ${m.message}`),
    );
    expect(results.length).toBeGreaterThan(5);
    expect(problems).toEqual([]);
  });
});
