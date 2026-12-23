import { CellId } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EvaluationProvider } from '../evaluation/EvaluationProvider.js';
import { EMPTY_VIEW, withSnapshot } from '../evaluation/view.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type Locale } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { TerminalPanel } from './TerminalPanel.js';

const AT = Date.UTC(2026, 11, 23, 14, 5, 9);
const id = (value: string) => CellId.parse(value);
const logged = withSnapshot(
  EMPTY_VIEW,
  {
    generation: 1,
    cells: {},
    changed: [],
    raised: [
      { cellId: id('order-total-1'), code: 'BrokenReference' },
      { cellId: id('gone'), code: 'BUDGET_EXCEEDED' },
    ],
  },
  AT,
);

const render = (
  view = logged,
  locale: Locale = 'en',
  store = createWorkbookStore(sampleWorkbook, counterIdentity()),
  timeZone = 'UTC',
) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <TooltipProvider>
        <WorkbookProvider store={store}>
          <EvaluationProvider store={store} createWorker={() => undefined} initialView={view}>
            <TerminalPanel open onToggle={() => undefined} timeZone={timeZone} />
          </EvaluationProvider>
        </WorkbookProvider>
      </TooltipProvider>
    </I18nProvider>,
  );

describe('TerminalPanel', () => {
  const html = render();

  it('lists each error with its time, cell name, code and a short message', () => {
    expect(html).toContain('<ol class="terminal__entries">');
    expect(html).toContain('<time class="terminal__time" dateTime="2026-12-23T14:05:09.000Z">');
    const tokyo = new Intl.DateTimeFormat('en', { timeStyle: 'medium', timeZone: 'Asia/Tokyo' });
    expect(render(logged, 'en', undefined, 'Asia/Tokyo')).toContain(`>${tokyo.format(AT)}</time>`);
    expect(html).toContain('<span class="terminal__cell">Order.Line total, row 1</span>');
    expect(html).toContain('<code class="terminal__code">BrokenReference</code>');
    expect(html).toContain(
      `<span class="terminal__message">${translate('en', 'cellError.BrokenReference')}</span>`,
    );
  });

  it('makes each entry a button named in words', () => {
    expect(html.split('<button type="button" class="terminal__entry"').length - 1).toBe(2);
    expect(html).toMatch(/aria-label="[^"]*Order\.Line total, row 1, BrokenReference: [^"]*"/);
  });

  it('names a cell that no longer exists as deleted', () => {
    expect(html).toContain(
      `<span class="terminal__cell">${translate('en', 'flow.deletedCell')}</span>`,
    );
  });

  it('shows the cell under its current name', () => {
    const renamedOrder = createWorkbookStore(
      {
        ...sampleWorkbook,
        tables: sampleWorkbook.tables.map((table) =>
          table.id === 'order' ? { ...table, name: 'Bill' } : table,
        ),
      },
      counterIdentity(),
    );
    expect(render(logged, 'en', renamedOrder)).toContain(
      '<span class="terminal__cell">Bill.Line total, row 1</span>',
    );
  });

  it('speaks the chosen language', () => {
    const russian = render(logged, 'ru');
    expect(russian).toContain(translate('ru', 'cellError.BrokenReference'));
    expect(russian).toContain('Order.Line total, строка 1');
  });

  it('says there is nothing yet without entries', () => {
    expect(render(EMPTY_VIEW)).toContain(translate('en', 'terminal.empty'));
  });
});
