import type { CellValue } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type Locale } from '../i18n/translate.js';
import { ExternalLink } from '../ui/ExternalLink.js';
import { DEFAULT_ROW_HEIGHT, Grid, ROW_HEADER_WIDTH, type GridProps } from './Grid.js';
import { LinkConfirmDialog } from './LinkConfirmDialog.js';
import { SAMPLE_COLUMNS, SAMPLE_ROWS, sampleValueAt } from './sample-grid.js';
import type { GridColumn, GridRow } from './types.js';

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
    expect(html).toMatch(/role="columnheader" aria-colindex="2" [^>]*>Name<\/div>/);
    expect(html).toMatch(/role="columnheader" aria-colindex="3" [^>]*>Amount<\/div>/);
    expect(count(html, 'role="rowheader"')).toBe(2);
    expect(html).toMatch(/role="rowheader" aria-colindex="1" [^>]*>2<\/div>/);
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
