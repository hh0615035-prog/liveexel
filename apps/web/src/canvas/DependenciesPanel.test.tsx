import type { Workbook } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translate, type Locale } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity, operation } from '../workbook/test-kit.js';
import { DependenciesPanel } from './DependenciesPanel.js';
import { cellPlaces, flowGraphOf, type CellPosition } from './flow.js';

const render = (
  selected: CellPosition | undefined,
  workbook: Workbook = sampleWorkbook,
  locale: Locale = 'en',
) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <DependenciesPanel
        workbook={workbook}
        graph={flowGraphOf(workbook)}
        places={cellPlaces(workbook)}
        selected={selected}
        onJump={() => undefined}
      />
    </I18nProvider>,
  );

const en = (key: keyof typeof MESSAGES.en, params?: Record<string, string | number>) =>
  translate('en', key, params);
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));
const LINE_1: CellPosition = { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' };
const link = (label: string) =>
  `<li><button type="button" class="dependencies__link">${label}</button></li>`;

describe('DependenciesPanel', () => {
  it('is a labelled region that asks for a cell until one is selected', () => {
    const html = render(undefined);
    expect(html).toMatch(/^<aside class="dependencies" aria-labelledby="([^"]+)"><h2 id="\1"/);
    expect(html).toContain(`>${en('dependencies.title')}</h2>`);
    expect(html).toContain(`<p class="dependencies__empty">${en('dependencies.none')}</p>`);
  });

  it('lists what the cell uses and what uses it, as Table.Field buttons', () => {
    const html = render(LINE_1);
    expect(html).toContain(
      `<p class="dependencies__cell">${en('dependencies.selected', { cell: 'Order.Line total, row 1' })}</p>`,
    );
    expect(html).toContain(`>${en('dependencies.incoming', { count: 2 })}</h3>`);
    expect(html).toContain(`>${en('dependencies.outgoing', { count: 1 })}</h3>`);
    expect(html).toContain(link('Order.Quantity, row 1') + link('Prices.Unit price, row 1'));
    expect(html).toContain(link('Order.Line total, row 4'));
    expect(html).toContain(`<p class="dependencies__hint">${en('dependencies.hint')}</p>`);
    expect(leakedKeys(html)).toEqual([]);
  });

  it('names the lists for assistive technology by their headings', () => {
    const html = render(LINE_1);
    const groups = [
      ...html.matchAll(
        /<section class="dependencies__group" aria-labelledby="([^"]+)"><h3 id="([^"]+)"/g,
      ),
    ];
    expect(groups).toHaveLength(2);
    for (const group of groups) expect(group[1]).toBe(group[2]);
  });

  it('says so when a cell has no links (or nothing stored)', () => {
    const html = render({ tableId: 'prices', rowId: 'prices-r1', columnId: 'prices-item' });
    expect(html).toContain(en('dependencies.selected', { cell: 'Prices.Item, row 1' }));
    expect(html).toContain(`<p class="dependencies__empty">${en('dependencies.noIncoming')}</p>`);
    expect(html).toContain(`<p class="dependencies__empty">${en('dependencies.noOutgoing')}</p>`);
    expect(html).not.toContain('dependencies__hint');
    const empty = render({ tableId: 'order', rowId: 'order-r4', columnId: 'order-quantity' });
    expect(empty).toContain(en('dependencies.selected', { cell: 'Order.Quantity, row 4' }));
  });

  it('shows a deleted source as text, not as a link', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const prices = sampleWorkbook.tables[0]!;
    const row = prices.rows[0]!;
    store.dispatch(
      operation({
        kind: 'removeRow',
        tableId: 'prices',
        row,
        index: 0,
        cells: prices.cells.filter((cell) => cell.rowId === row.id),
      }),
    );
    const html = render(LINE_1, store.getState().workbook);
    expect(html).toContain(
      `<li><span class="dependencies__broken">${en('flow.deletedCell')}</span></li>`,
    );
    expect(html).toContain(link('Order.Quantity, row 1'));
  });

  it('forgets a selected cell whose table is gone', () => {
    expect(render({ tableId: 'gone', rowId: 'r', columnId: 'c' })).toContain(
      en('dependencies.none'),
    );
  });

  it('speaks the chosen language', () => {
    const html = render(LINE_1, sampleWorkbook, 'ru');
    expect(html).toContain(translate('ru', 'dependencies.title'));
    expect(html).toContain('Prices.Unit price, строка 1');
    expect(leakedKeys(html)).toEqual([]);
  });
});
