import { maxImportProblemsListed } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, translatorFor, type Locale } from '../i18n/translate.js';
import type { ImportPlan, ImportProblem } from './import-plan.js';
import { ImportSummary, SchemaNotice, csvChoiceFor, describeProblem } from './TransferDialogs.js';

const en = translatorFor('en');
const render = (element: React.ReactElement, locale: Locale = 'en') =>
  renderToStaticMarkup(<I18nProvider locale={locale}>{element}</I18nProvider>);

const PROBLEMS: readonly ImportProblem[] = [
  { code: 'fieldCount', line: 4, expected: 3, found: 2 },
  { code: 'unclosedQuote', line: 9 },
  { code: 'tooManyRows', line: 100_002, max: 100_000 },
  { code: 'tooManyColumns', max: 200, found: 250 },
];

const plan = (problems: readonly ImportProblem[], columns = 2): ImportPlan => ({
  columns: Array.from({ length: columns }, (_, index) => ({
    name: `c${String(index)}`,
    type: 'text' as const,
  })),
  rows: [[], [], []],
  problems,
});

describe('describeProblem', () => {
  it('says what went wrong with its line and numbers, in every language', () => {
    expect(PROBLEMS.map((problem) => describeProblem(problem, en))).toEqual([
      'Line 4: the number of fields is 2, not 3. This row is not imported.',
      'Line 9: a quoted field never closes. The file is read up to this line.',
      'Line 100002 and below are not imported: a table holds at most 100000 rows.',
      'The file has 250 columns; only the first 200 are imported.',
    ]);
    for (const locale of LOCALES) {
      for (const problem of PROBLEMS) {
        expect(describeProblem(problem, translatorFor(locale))).not.toMatch(/\{|\}/);
      }
    }
  });
});

describe('ImportSummary', () => {
  it('says how many rows and columns it will import, as a polite live region', () => {
    const html = render(<ImportSummary plan={plan([])} />);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(en('import.summary', { rows: 3, columns: 2 }));
    expect(html).not.toContain('<ul');
  });

  it('says when there is nothing to import', () => {
    expect(render(<ImportSummary plan={plan([], 0)} />)).toContain(en('import.nothing'));
  });

  it('lists each problem in a labelled list, in words', () => {
    const html = render(<ImportSummary plan={plan(PROBLEMS)} />);
    expect(html).toContain(
      `<ul class="diagnostics import__problems" aria-label="${en('import.problems')}">`,
    );
    for (const problem of PROBLEMS) expect(html).toContain(describeProblem(problem, en));
  });

  it('lists the first problems and counts the rest', () => {
    const many = Array.from({ length: maxImportProblemsListed + 7 }, (_, index): ImportProblem => ({
      code: 'unclosedQuote',
      line: index + 1,
    }));
    const html = render(<ImportSummary plan={plan(many)} />);
    expect(html.split('<li').length - 1).toBe(maxImportProblemsListed + 1);
    expect(html).toContain(en('import.problem.more', { count: 7 }));
    expect(html).not.toContain(`Line ${String(maxImportProblemsListed + 1)}:`);
  });
});

describe('SchemaNotice', () => {
  it('says that schemas are not exported, as a note, in every language', () => {
    for (const locale of LOCALES) {
      const html = render(<SchemaNotice />, locale);
      expect(html).toBe(
        `<p class="export__notice" role="note">${translatorFor(locale)('export.schemaNotice')}</p>`,
      );
    }
    expect(en('export.schemaNotice')).toContain('Schemas are not exported');
  });
});

describe('csvChoiceFor', () => {
  it('uses semicolons and decimal commas where the locale writes decimal commas', () => {
    expect(csvChoiceFor(',')).toEqual({ delimiter: 'semicolon', decimal: 'comma' });
    expect(csvChoiceFor('.')).toEqual({ delimiter: 'comma', decimal: 'dot' });
  });
});
