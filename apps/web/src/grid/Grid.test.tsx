import type { CellValue } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { clockTimeOf } from '../evaluation/view.js';
import { translate, type Locale } from '../i18n/translate.js';
import { ExternalLink } from '../ui/ExternalLink.js';
import {
  DEFAULT_ROW_HEIGHT,
  Grid,
  NAMED_ROW_HEADER_WIDTH,
  ROW_HEADER_WIDTH,
  withAnchors,
  type GridProps,
} from './Grid.js';
import { LinkConfirmDialog } from './LinkConfirmDialog.js';
import { SAMPLE_COLUMNS, SAMPLE_ROWS, sampleValueAt } from './sample-grid.js';
import type { CellMark, GridColumn, GridRow } from './types.js';

const SMALL_COLUMNS: GridColumn[] = [
  { id: 'name', name: 'Name', type: 'text', width: 160 },
  { id: 'amount', name: 'Amount', type: 'number', width: 100 },
];
const SMALL_ROWS: GridRow[] = [{ id: 'r1' }, { id: 'r2' }];

const render = (props: Partial<GridProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <Grid
        label="Sample data"
        columns={SMALL_COLUMNS}
        rows={SMALL_ROWS}
        valueAt={(rowId, columnId): CellValue =>
          columnId === 'amount'
            ? { type: 'number', value: rowId === 'r1' ? '12.5' : '-3' }
            : { type: 'text', value: `name ${rowId}` }
        }
        onEdit={() => undefined}
        {...props}
      />
    </I18nProvider>,
  );

const count = (html: string, part: string) => html.split(part).length - 1;
const rowIndexes = (html: string) =>
  [...html.matchAll(/role="row" aria-rowindex="(\d+)"/g)].map((match) => Number(match[1]));

describe('Grid structure and ARIA', () => {
  const html = render();

  it('says it is read only when it takes no edits', () => {
    const markup = renderToStaticMarkup(
      <I18nProvider locale="en">
        <Grid
          label="Read only"
          columns={SMALL_COLUMNS}
          rows={SMALL_ROWS}
          valueAt={(): CellValue => ({ type: 'empty' })}
        />
      </I18nProvider>,
    );
    expect(markup).toContain('aria-readonly="true"');
    expect(html).not.toContain('aria-readonly');
  });

  it('is a labelled, focusable, multi-selectable grid with its full size announced', () => {
    expect(html).toMatch(
      /<div class="grid" role="grid" aria-label="Sample data" aria-rowcount="3" aria-colcount="3" aria-multiselectable="true" aria-activedescendant="[^"]+" tabindex="0">/,
    );
  });

  it('has a header row of column headers, then rows of a row header and grid cells', () => {
    expect(count(html, 'role="rowgroup"')).toBe(2);
    expect(rowIndexes(html)).toEqual([1, 2, 3]);
    expect(html).toContain(
      `<div role="columnheader" aria-colindex="1" class="grid__corner" style="width:${String(ROW_HEADER_WIDTH)}px"><span class="visually-hidden">${translate('en', 'grid.rowNumber')}</span></div>`,
    );
    expect(html).toMatch(
      /role="columnheader" aria-colindex="2" [^>]*><span class="grid__text">Name<\/span>/,
    );
    expect(html).toMatch(
      /role="columnheader" aria-colindex="3" [^>]*><span class="grid__text">Amount<\/span>/,
    );
    expect(count(html, 'role="rowheader"')).toBe(2);
    expect(html).toMatch(
      /role="rowheader" aria-colindex="1" [^>]*><span class="grid__text">2<\/span>/,
    );
    expect(count(html, 'role="gridcell"')).toBe(4);
  });

  it('starts with the first cell active and selected, named by aria-activedescendant', () => {
    const active = /aria-activedescendant="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(html).toContain(
      `id="${active}" role="gridcell" aria-colindex="2" aria-selected="true" data-row="0" data-col="0" class="grid__cell grid__cell--active"`,
    );
    expect(count(html, 'aria-selected="true"')).toBe(1);
    expect(count(html, 'aria-selected="false"')).toBe(3);
  });

  it('aligns numbers to the right', () => {
    expect(html).toMatch(/class="grid__cell grid__cell--number"[^>]*><span class="grid__text">-3</);
  });

  it('uses the row height it is given, for the header too', () => {
    expect(html).toContain(`height:${String(DEFAULT_ROW_HEIGHT)}px`);
    const tall = render({ rowHeight: 36 });
    expect(tall).toContain('class="grid__row grid__row--head" style="width:');
    expect(tall).toMatch(/grid__row--head" style="[^"]*height:36px/);
    expect(tall).toMatch(/role="row" aria-rowindex="2" class="grid__row" style="[^"]*height:36px/);
  });

  it('places the first row under the sticky header and the first column after the row numbers', () => {
    expect(html).toMatch(
      /role="row" aria-rowindex="2" class="grid__row" style="transform:translateY\(0px\)/,
    );
    expect(html).toMatch(
      /role="row" aria-rowindex="3" class="grid__row" style="transform:translateY\(28px\)/,
    );
    expect(html).toMatch(
      new RegExp(`data-row="0" data-col="0" [^>]*style="left:${String(ROW_HEADER_WIDTH)}px`),
    );
    expect(html).toMatch(
      new RegExp(`data-row="0" data-col="1" [^>]*style="left:${String(ROW_HEADER_WIDTH + 160)}px`),
    );
  });

  it('renders an empty grid without cells or an active cell', () => {
    const empty = render({ rows: [] });
    expect(empty).toContain('aria-rowcount="1"');
    expect(empty).not.toContain('role="gridcell"');
    expect(empty).not.toContain('aria-activedescendant');
    expect(render({ columns: [] })).not.toContain('role="gridcell"');
  });

  it('has an empty status line for paste messages', () => {
    expect(html).toContain('<p class="grid-view__status" role="status"></p>');
  });
});

describe('Grid cell content', () => {
  const only = (value: CellValue) =>
    render({
      rows: [{ id: 'r' }],
      columns: [{ id: 'c', name: 'C', type: 'text', width: 400 }],
      valueAt: () => value,
    });

  it('shows markup as plain text, never as HTML', () => {
    const html = only({ type: 'text', value: '<img src=x onerror="alert(1)"><b>bold</b>' });
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;b&gt;bold&lt;/b&gt;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
  });

  it('turns http(s) addresses into buttons that ask first: no href in the grid', () => {
    const html = only({ type: 'text', value: 'See https://example.com/x now' });
    expect(html).toContain(
      '<span class="grid__text">See <button type="button" tabindex="-1" class="grid__link">https://example.com/x</button> now</span>',
    );
    expect(html).not.toContain('href=');
  });

  it('keeps addresses plain text with plainLinks (public view pages)', () => {
    const html = render({
      columns: [{ id: 'note', name: 'Note', type: 'text', width: 200 }],
      rows: [{ id: 'r1' }],
      valueAt: () => ({ type: 'text', value: 'See https://example.com/x now' }),
      plainLinks: true,
    });
    expect(html).toContain('<span class="grid__text">See https://example.com/x now</span>');
    expect(html).not.toContain('grid__link');
    expect(html).not.toContain('<button');
  });

  it('never makes other schemes clickable', () => {
    const html = only({ type: 'text', value: 'javascript:alert(1)' });
    expect(html).not.toContain('<button');
    expect(html).toContain('>javascript:alert(1)<');
  });

  it('shows true and false in the active language', () => {
    expect(only({ type: 'boolean', value: true })).toContain('>TRUE<');
    const russian = renderToStaticMarkup(
      <I18nProvider locale="ru">
        <Grid
          label="x"
          columns={[{ id: 'b', name: 'B', type: 'boolean', width: 80 }]}
          rows={[{ id: 'r' }]}
          valueAt={() => ({ type: 'boolean', value: false })}
          onEdit={() => undefined}
        />
      </I18nProvider>,
    );
    expect(russian).toContain('>ЛОЖЬ<');
  });
});

describe('Grid views: freeze, merges, styles, row names, resize and locale', () => {
  const THREE_COLUMNS: GridColumn[] = [
    { id: 'a', name: 'A', type: 'text', width: 100 },
    { id: 'b', name: 'B', type: 'number', width: 100 },
    { id: 'c', name: 'C', type: 'text', width: 100 },
  ];
  const THREE_ROWS: GridRow[] = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }];
  const renderThree = (props: Partial<GridProps> = {}, locale: Locale = 'en') =>
    render(
      {
        columns: THREE_COLUMNS,
        rows: THREE_ROWS,
        valueAt: (rowId, columnId): CellValue =>
          columnId === 'b'
            ? { type: 'number', value: '1234.5' }
            : { type: 'text', value: `${rowId}${columnId}` },
        ...props,
      },
      locale,
    );

  it('keeps frozen rows in the sticky header and frozen columns in a sticky strip', () => {
    const html = renderThree({ frozenRows: 1, frozenColumns: 1 });
    expect(html).toContain(
      '<div role="rowgroup" class="grid__head" style="width:356px;height:56px">',
    );
    expect(html).toMatch(
      /role="row" aria-rowindex="2" class="grid__row grid__row--frozen" style="width:356px;height:28px"/,
    );
    expect(html).toContain(
      `<div role="presentation" class="grid__frozen" style="left:${String(ROW_HEADER_WIDTH)}px;width:100px">`,
    );
    // The header row, the frozen row and both scrolling rows each have the strip.
    expect(count(html, 'class="grid__frozen"')).toBe(4);
    expect(html).toMatch(/data-row="1" data-col="0" class="grid__cell" style="left:0;width:100px"/);
    expect(html).toMatch(
      new RegExp(
        `data-row="1" data-col="1" class="grid__cell grid__cell--number" style="left:${String(ROW_HEADER_WIDTH + 100)}px`,
      ),
    );
    expect(html).toMatch(
      /role="row" aria-rowindex="3" class="grid__row" style="transform:translateY\(0px\)/,
    );
    expect(html).toContain(
      '<div role="rowgroup" class="grid__body" style="width:356px;height:56px">',
    );
    expect(count(html, 'role="gridcell"')).toBe(9);
  });

  it('has no frozen parts by default, and never freezes more than there is', () => {
    expect(renderThree()).not.toContain('grid__frozen');
    expect(renderThree()).not.toContain('grid__row--frozen');
    const all = renderThree({ frozenRows: 9, frozenColumns: 9 });
    expect(count(all, 'grid__row--frozen')).toBe(3);
    expect(count(all, 'role="gridcell"')).toBe(9);
  });

  it('draws a merge once, from its anchor, spanning its rows and columns', () => {
    const html = renderThree({ merges: [{ top: 1, left: 1, bottom: 2, right: 2 }] });
    expect(html).toMatch(
      /role="gridcell" aria-colindex="3" aria-rowspan="2" aria-colspan="2" aria-selected="false" data-row="1" data-col="1" class="grid__cell grid__cell--number grid__cell--merged" style="left:156px;width:200px;height:56px"/,
    );
    expect(count(html, 'role="gridcell"')).toBe(6);
    expect(html).not.toContain('data-row="2" data-col="2"');
    expect(html).not.toContain('data-row="1" data-col="2"');
    expect(html).toContain('data-row="2" data-col="0"');
  });

  it('starts the selection on the anchor when the first cell is in a merge', () => {
    const html = renderThree({ merges: [{ top: 0, left: 0, bottom: 1, right: 1 }] });
    const active = /aria-activedescendant="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(active).toMatch(/cell-0-0$/);
    expect(html).toMatch(
      /aria-rowspan="2" aria-colspan="2" aria-selected="true" data-row="0" data-col="0"/,
    );
    expect(count(html, 'aria-selected="true"')).toBe(1);
  });

  it('applies cell styles as classes and safe inline colours', () => {
    const html = renderThree({
      styleAt: (rowId, columnId) =>
        rowId === 'r3' && columnId === 'c'
          ? {
              backgroundColor: '#FFF3BF',
              bold: true,
              border: 'thick',
              radius: 'small',
              font: 'serif',
            }
          : undefined,
    });
    expect(html).toMatch(
      /data-row="2" data-col="2" class="grid__cell grid__cell--border-thick grid__cell--radius-small grid__cell--font-serif" style="background-color:#FFF3BF;font-weight:700;left:256px;width:100px"/,
    );
    expect(count(html, 'grid__cell--border')).toBe(1);
  });

  it('gives a row its own height, moving the rows below it', () => {
    const html = renderThree({ rows: [{ id: 'r1', height: 50 }, { id: 'r2' }] });
    expect(html).toMatch(
      /role="row" aria-rowindex="2" class="grid__row" style="transform:translateY\(0px\);width:356px;height:50px"/,
    );
    expect(html).toMatch(
      /role="row" aria-rowindex="3" class="grid__row" style="transform:translateY\(50px\);width:356px;height:28px"/,
    );
    const frozen = renderThree({ rows: [{ id: 'r1', height: 50 }, { id: 'r2' }], frozenRows: 1 });
    expect(frozen).toContain(
      '<div role="rowgroup" class="grid__head" style="width:356px;height:78px">',
    );
  });

  it('shows row names in a wider row header', () => {
    const html = renderThree({ rows: [{ id: 'r1', name: 'Total' }, { id: 'r2' }] });
    expect(html).toContain(
      `<div role="columnheader" aria-colindex="1" class="grid__corner" style="width:${String(NAMED_ROW_HEADER_WIDTH)}px">`,
    );
    expect(html).toMatch(
      /role="rowheader" aria-colindex="1" [^>]*><span class="grid__text">Total<\/span>/,
    );
    expect(html).toMatch(
      /role="rowheader" aria-colindex="1" [^>]*><span class="grid__text">2<\/span>/,
    );
    expect(renderThree()).not.toContain(`width:${String(NAMED_ROW_HEADER_WIDTH)}px`);
  });

  it('offers resize handles, hidden from assistive technology, only with a resize callback', () => {
    expect(renderThree()).not.toContain('grid__resize');
    const columnsOnly = renderThree({ onResizeColumn: () => undefined });
    expect(
      count(columnsOnly, '<div aria-hidden="true" class="grid__resize grid__resize--column">'),
    ).toBe(3);
    expect(columnsOnly).not.toContain('grid__resize--row');
    const rowsOnly = renderThree({ onResizeRow: () => undefined });
    expect(count(rowsOnly, '<div aria-hidden="true" class="grid__resize grid__resize--row">')).toBe(
      3,
    );
    expect(rowsOnly).not.toContain('grid__resize--column');
  });

  it('formats numbers by the active language', () => {
    expect(renderThree()).toContain('<span class="grid__text">1,234.5</span>');
    expect(renderThree({}, 'ru')).toMatch(/<span class="grid__text">1\s234,5<\/span>/u);
    expect(renderThree({}, 'es')).toMatch(/<span class="grid__text">1\.?234,5<\/span>/);
  });

  it('shows a column format: currency and fixed decimals', () => {
    const html = renderThree({
      columns: [
        { id: 'a', name: 'A', type: 'currency', width: 120 },
        { id: 'b', name: 'B', type: 'number', width: 100, format: '0.00' },
      ],
      valueAt: (_rowId, columnId): CellValue =>
        columnId === 'a'
          ? { type: 'currency', amount: '1234.5', currency: 'USD' }
          : { type: 'number', value: '2' },
    });
    expect(html).toContain('<span class="grid__text">$1,234.50</span>');
    expect(html).toContain('<span class="grid__text">2.00</span>');
  });
});

describe('Grid cell marks (docs/cell-states.md)', () => {
  const cellOf = (html: string, row: number, col: number): string =>
    new RegExp(`<div[^>]*data-row="${String(row)}" data-col="${String(col)}"[\\s\\S]*?</div>`).exec(
      html,
    )?.[0] ?? '';
  const marked = (mark: CellMark) =>
    render({ markAt: (rowId) => (rowId === 'r1' ? mark : undefined) });

  it('gives a live cell its background class, an icon and its name in words', () => {
    const cell = cellOf(marked({ state: 'live', local: false, server: false }), 0, 1);
    expect(cell).toContain('grid__cell--state-live grid__cell--marked');
    expect(cell).toContain(`title="${translate('en', 'cellState.live')}"`);
    expect(cell).toMatch(
      /<span class="grid__marks" aria-hidden="true"><svg [^>]*class="grid__state-icon"/,
    );
    expect(cell).toContain(
      `<span class="visually-hidden">${translate('en', 'cellState.live')}</span>`,
    );
  });

  it('marks an error with its state class and name, never by color alone', () => {
    const cell = cellOf(marked({ state: 'error', local: true, server: false }), 0, 0);
    expect(cell).toContain('grid__cell--state-error');
    expect(cell).toContain('grid__cell--local');
    expect(cell).toContain(
      `${translate('en', 'cellState.error')}. ${translate('en', 'cellState.local')}`,
    );
  });

  it('shows a server badge for a cell whose value comes from the server', () => {
    const cell = cellOf(marked({ state: 'live', local: false, server: true }), 0, 1);
    expect(cell).toContain('grid__cell--server');
    expect(cell).toContain(
      `<span class="grid__badge">${translate('en', 'cellState.server')}</span>`,
    );
    expect(cell).toContain(translate('en', 'cellState.serverNote'));
  });

  it('draws the recompute flash, keyed so that a new recompute plays it again', () => {
    const cell = cellOf(marked({ state: undefined, local: false, server: false, flash: 3 }), 0, 0);
    expect(cell).toContain('<span class="grid__flash" aria-hidden="true"></span>');
    expect(cell).not.toContain('grid__marks');
    expect(cell).not.toContain('title=');
  });

  it('leaves unmarked cells as they were', () => {
    const html = marked({ state: 'live', local: false, server: false });
    expect(cellOf(html, 1, 0)).not.toContain('grid__cell--');
    expect(render()).not.toContain('grid__marks');
  });

  it('says since when the source of a cell is unavailable, in the cell and in words', () => {
    const since = '2026-12-25T09:05:00.000Z';
    const cell = cellOf(
      marked({ state: 'error', local: false, server: true, unavailableSince: since }),
      0,
      1,
    );
    const text = translate('en', 'cellState.unavailableSince', { time: clockTimeOf(since) });
    expect(cell).toContain(`<span class="grid__note">${text}</span>`);
    expect(cell).toContain(`${translate('en', 'cellState.error')}. ${text}`);
  });

  it('names the states in the chosen language', () => {
    const html = render({ markAt: () => ({ state: 'stale', local: false, server: false }) }, 'ru');
    expect(html).toContain(
      `<span class="visually-hidden">${translate('ru', 'cellState.stale')}</span>`,
    );
  });
});

describe('withAnchors', () => {
  const span = { startIndex: 10, endIndex: 12, overscan: 1, count: 100 };

  it('adds the anchor of a merge that reaches into the span, once', () => {
    expect(withAnchors([], 0, 'rows')(span)).toEqual([9, 10, 11, 12, 13]);
    expect(withAnchors([{ top: 3, left: 0, bottom: 11, right: 0 }], 0, 'rows')(span)).toEqual([
      3, 9, 10, 11, 12, 13,
    ]);
    expect(withAnchors([{ top: 0, left: 4, bottom: 0, right: 10 }], 0, 'cols')(span)).toEqual([
      4, 9, 10, 11, 12, 13,
    ]);
    expect(withAnchors([{ top: 10, left: 0, bottom: 11, right: 0 }], 0, 'rows')(span)).toEqual([
      9, 10, 11, 12, 13,
    ]);
  });

  it('skips merges outside the span and merges in the frozen part, counting after it', () => {
    expect(withAnchors([{ top: 0, left: 0, bottom: 8, right: 0 }], 0, 'rows')(span)).toEqual([
      9, 10, 11, 12, 13,
    ]);
    expect(withAnchors([{ top: 20, left: 0, bottom: 30, right: 0 }], 0, 'rows')(span)).toEqual([
      9, 10, 11, 12, 13,
    ]);
    expect(withAnchors([{ top: 1, left: 0, bottom: 12, right: 0 }], 2, 'rows')(span)).toEqual([
      9, 10, 11, 12, 13,
    ]);
    expect(withAnchors([{ top: 5, left: 0, bottom: 12, right: 0 }], 2, 'rows')(span)).toEqual([
      3, 9, 10, 11, 12, 13,
    ]);
  });
});

describe('Grid virtualization with the 100,000-cell sample', () => {
  const renderSample = (viewport?: { width: number; height: number }) => {
    const valueAt = vi.fn(sampleValueAt);
    const started = performance.now();
    const html = render({
      columns: SAMPLE_COLUMNS,
      rows: SAMPLE_ROWS,
      valueAt,
      ...(viewport === undefined ? {} : { viewport }),
    });
    return { html, valueAt, millis: performance.now() - started };
  };

  it('holds 100,000 cells', () => {
    expect(SAMPLE_ROWS.length * SAMPLE_COLUMNS.length).toBe(100_000);
  });

  it('renders only the rows and columns in view (plus a few), and reads only their values', () => {
    const { html, valueAt } = renderSample();
    const cells = count(html, 'role="gridcell"');
    expect(cells).toBeGreaterThan(50);
    expect(cells).toBeLessThan(300);
    expect(valueAt).toHaveBeenCalledTimes(cells);
    expect(html).toContain('aria-rowcount="10001" aria-colcount="11"');
    const rendered = rowIndexes(html);
    expect(Math.max(...rendered)).toBeLessThan(30);
    expect(html).not.toContain('aria-colindex="11"');
  });

  it('renders more for a bigger view, still a small part of the sample', () => {
    const small = count(renderSample().html, 'role="gridcell"');
    const large = count(renderSample({ width: 2400, height: 1200 }).html, 'role="gridcell"');
    expect(large).toBeGreaterThan(small);
    expect(large).toBeLessThan(600);
  });

  it('renders quickly', () => {
    renderSample();
    expect(renderSample().millis).toBeLessThan(500);
  });
});

describe('ExternalLink and LinkConfirmDialog', () => {
  it('opens links in a new tab with rel="noopener noreferrer"', () => {
    expect(
      renderToStaticMarkup(<ExternalLink href="https://example.com/">Open</ExternalLink>),
    ).toBe('<a href="https://example.com/" target="_blank" rel="noopener noreferrer">Open</a>');
  });

  it('renders nothing while closed', () => {
    expect(
      renderToStaticMarkup(
        <I18nProvider locale="en">
          <LinkConfirmDialog href={undefined} onClose={() => undefined} />
        </I18nProvider>,
      ),
    ).toBe('');
  });
});
