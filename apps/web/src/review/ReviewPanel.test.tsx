import { Row, Workbook } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translate, type Locale } from '../i18n/translate.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity, setQuantity } from '../workbook/test-kit.js';
import { ReviewPanel, WorkbookReview, type ReviewPanelProps } from './ReviewPanel.js';
import { DEFAULT_REVIEW_FILTER, REVIEW_PAGE_SIZE } from './entries.js';

const render = (props: ReviewPanelProps, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <ReviewPanel {...props} />
    </I18nProvider>,
  );

const en = (key: keyof typeof MESSAGES.en, params?: Record<string, string | number>) =>
  translate('en', key, params);
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const draftOf = (change: (draft: Workbook) => void): Workbook => {
  const draft = structuredClone(sampleWorkbook);
  change(draft);
  return Workbook.parse(draft);
};

const cellOf = (workbook: Workbook, cellId: string) => {
  const found = workbook.tables.flatMap((table) => table.cells).find((cell) => cell.id === cellId);
  if (found === undefined) throw new Error(`no cell ${cellId}`);
  return found;
};

/** A typed quantity, its recomputed total, a renamed table and a bold cell. */
const DRAFT = draftOf((draft) => {
  cellOf(draft, 'order-quantity-1').value = { type: 'number', value: '5' };
  cellOf(draft, 'order-total-1').value = { type: 'currency', amount: '17.5', currency: 'USD' };
  cellOf(draft, 'order-item-1').style = { bold: true };
  const prices = draft.tables[0];
  if (prices !== undefined) prices.name = 'Price list';
});

const noop = () => undefined;

describe('ReviewPanel', () => {
  it('says so when nothing changed, without filters', () => {
    const html = render({ base: sampleWorkbook, draft: sampleWorkbook });
    expect(html).toContain(en('review.intro'));
    expect(html).toContain(`<p class="review__empty">${en('review.empty')}</p>`);
    expect(html).not.toContain('review__filters');
  });

  it('lists the changes in groups, structure first, with their kind in words', () => {
    const html = render({ base: sampleWorkbook, draft: DRAFT, onLocate: noop });
    const headings = [...html.matchAll(/<h3 class="review__heading">([^<]+) <span/g)].map(
      (match) => match[1],
    );
    expect(headings).toEqual([
      en('review.group.structure'),
      en('review.group.content'),
      en('review.group.style'),
    ]);
    expect(html).toContain(
      `<li class="review__entry review__entry--changed"><span class="review__badge">${en('review.change.changed')}</span><button type="button" class="review__locate">Order.Quantity, row 1</button><p class="review__detail">Value: 2 → 5</p></li>`,
    );
    expect(html).toContain('Table Price list');
    expect(html).toContain('Style: bold');
  });

  it('hides computed values until asked for', () => {
    const hidden = render({ base: sampleWorkbook, draft: DRAFT });
    expect(hidden).toContain(en('review.count', { shown: 3, total: 3 }));
    expect(hidden).not.toContain('Computed value');
    const shown = render({
      base: sampleWorkbook,
      draft: DRAFT,
      initialFilter: { ...DEFAULT_REVIEW_FILTER, computed: true },
    });
    expect(shown).toContain(en('review.count', { shown: 4, total: 4 }));
    expect(shown).toContain('Computed value: 7 USD → 17.5 USD');
  });

  it('has labelled filters for the group, the kinds of change and computed values', () => {
    const html = render({ base: sampleWorkbook, draft: DRAFT });
    expect(html).toContain(`role="group" aria-label="${en('review.filters')}"`);
    expect(html).toContain(`<legend>${en('review.changeFilter')}</legend>`);
    for (const key of [
      'review.groupFilter',
      'review.group.all',
      'review.change.added',
      'review.change.removed',
      'review.computed',
    ] as const) {
      expect(html).toContain(en(key));
    }
    expect(html.match(/type="checkbox"/g)).toHaveLength(4);
  });

  it('says when no change matches the filters', () => {
    const html = render({
      base: sampleWorkbook,
      draft: DRAFT,
      initialFilter: { ...DEFAULT_REVIEW_FILTER, changes: new Set(['removed']) },
    });
    expect(html).toContain(`<p class="review__empty">${en('review.noMatch')}</p>`);
  });

  it('shows plain titles when nothing can locate them', () => {
    const html = render({ base: sampleWorkbook, draft: DRAFT });
    expect(html).not.toContain('review__locate');
    expect(html).toContain('<span class="review__title">Order.Quantity, row 1</span>');
  });

  it('shows the first page of a long list, with a button for more', () => {
    const many = draftOf((draft) => {
      const prices = draft.tables[0];
      if (prices === undefined) return;
      for (let index = 0; index <= REVIEW_PAGE_SIZE; index += 1) {
        prices.rows.push(Row.parse({ id: `extra-${String(index)}` }));
      }
    });
    const html = render({ base: sampleWorkbook, draft: many });
    const total = REVIEW_PAGE_SIZE + 1;
    expect(html).toContain(en('review.count', { shown: REVIEW_PAGE_SIZE, total }));
    expect(html.match(/<li /g)).toHaveLength(REVIEW_PAGE_SIZE);
    expect(html).toContain(`>${en('review.more')}</button>`);
  });

  it.each(['ru', 'es'] as const)('renders in %s without leaking keys', (locale) => {
    const html = render({ base: sampleWorkbook, draft: DRAFT, onLocate: noop }, locale);
    expect(html).toContain(translate(locale, 'review.intro'));
    expect(html).toContain(translate(locale, 'review.group.structure'));
    expect(leakedKeys(html)).toEqual([]);
  });
});

describe('WorkbookReview', () => {
  it('compares the workbook as opened with the workbook now', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const view = () =>
      renderToStaticMarkup(
        <I18nProvider locale="en">
          <WorkbookProvider store={store}>
            <WorkbookReview />
          </WorkbookProvider>
        </I18nProvider>,
      );
    expect(view()).toContain(en('review.empty'));
    // A static render reads the store's first state (Zustand's server snapshot), so the change
    // made since is checked on the two states the browser view compares.
    expect(store.dispatch(setQuantity('2', '4')).ok).toBe(true);
    expect(store.getInitialState().workbook).not.toBe(store.getState().workbook);
    expect(
      render({ base: store.getInitialState().workbook, draft: store.getState().workbook }),
    ).toContain('Value: 2 → 4');
  });
});
