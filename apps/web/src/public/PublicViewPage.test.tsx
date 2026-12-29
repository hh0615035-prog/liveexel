import { PublicView } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { PublicCanvas } from './PublicCanvas.js';
import {
  PublicViewScreen,
  type PublicPageState,
  type PublicViewScreenProps,
} from './PublicViewPage.js';

const en = translatorFor('en');
const SIZE = { width: 1200, height: 800 };

const VIEW = PublicView.parse({
  name: 'Shop <prices>',
  tables: [
    {
      id: 't_1',
      name: 'Prices',
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      columns: [
        { id: 'item', name: 'Item', type: 'text', width: 200 },
        { id: 'price', name: 'Price', type: 'number', width: 100 },
      ],
      rows: [{ id: 'r1' }],
      cells: [
        {
          id: 'c1',
          rowId: 'r1',
          columnId: 'item',
          value: { type: 'text', value: 'Tea, see https://example.com/tea' },
        },
        {
          id: 'c2',
          rowId: 'r1',
          columnId: 'price',
          value: { type: 'number', value: '42' },
          style: { bold: true },
        },
      ],
    },
  ],
});

const READY: PublicPageState = { status: 'ready', data: VIEW };

const render = (props: Partial<PublicViewScreenProps> = {}, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <TooltipProvider>
        <PublicViewScreen
          state={READY}
          report={{ status: 'idle' }}
          locale={locale}
          onLocaleChange={vi.fn()}
          onRetry={vi.fn()}
          onReport={vi.fn()}
          initialSize={SIZE}
          {...props}
        />
      </TooltipProvider>
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('PublicViewScreen', () => {
  it('says that a user made it and that it is not financial advice', () => {
    const html = render();
    expect(html).toContain(`<p class="public-view__note" role="note">${en('publicView.note')}</p>`);
    expect(html).toContain(en('publicView.readOnly'));
  });

  it('shows the workbook name as text and a Report button', () => {
    const html = render();
    expect(html).toContain('Shop &lt;prices&gt;');
    expect(html).toContain(`>${en('publicView.report')}</button>`);
  });

  it('shows the tables in a read-only grid with plain links', () => {
    const html = render();
    expect(html).toContain('class="canvas canvas--public"');
    expect(html).toContain('table-frame--public');
    expect(html).toContain('aria-readonly="true"');
    expect(html).toContain('Tea, see https://example.com/tea');
    expect(html).not.toContain('grid__link');
    // The only link is the skip link to the tables.
    expect(html.replace('href="#main"', '')).not.toContain('href=');
    expect(html).toContain('>42<');
  });

  it('lets keyboard users skip the header to the tables', () => {
    const html = render();
    expect(html).toContain(`<a class="skip-link" href="#main">${en('app.skipToMain')}</a>`);
    expect(html).toContain('<main class="public-view__body" id="main" tabindex="-1">');
  });

  it('has a language choice', () => {
    const html = render();
    expect(html).toContain(en('publicView.language'));
    expect(html).toContain('<option value="ru">');
    expect(html).toContain('<option value="es">');
  });

  it('has loading, invalid, error and empty states without a Report button', () => {
    const loading = render({ state: { status: 'loading' } });
    expect(loading).toContain(en('publicView.loading'));
    expect(loading).not.toContain(`>${en('publicView.report')}<`);
    expect(render({ state: { status: 'invalid' } })).toContain(en('publicView.invalid'));
    const gone = render({
      state: { status: 'error', error: apiError('NOT_FOUND', 'errors.publicLink.notFound') },
    });
    expect(gone).toContain(en('errors.publicLink.notFound'));
    expect(gone).toContain(en('publicView.note'));
    expect(render({ state: { status: 'ready', data: { name: 'Empty', tables: [] } } })).toContain(
      en('publicView.empty'),
    );
  });

  it('thanks the visitor after a report, and the button stays off', () => {
    const html = render({ report: { status: 'sent' } });
    expect(html).toContain(`role="status">${en('publicView.reported')}`);
    expect(html).toContain(`disabled="">${en('publicView.report')}`);
    const failed = render({ report: { status: 'failed', error: { kind: 'network' } } });
    expect(failed).toContain('role="alert"');
  });

  it('is translated', () => {
    for (const locale of ['ru', 'es'] as const) {
      const html = render({}, locale);
      expect(leakedKeys(html)).toEqual([]);
      expect(html).toContain(translatorFor(locale)('publicView.note'));
    }
  });
});

describe('PublicCanvas', () => {
  it('has zoom and fit controls and shows only tables in view', () => {
    const far = {
      ...VIEW.tables[0]!,
      id: VIEW.tables[0]!.id,
      position: { x: 90_000, y: 90_000 },
    };
    const html = renderToStaticMarkup(
      <I18nProvider locale="en">
        <TooltipProvider>
          <PublicCanvas view={{ name: 'x', tables: [far] }} initialSize={SIZE} />
        </TooltipProvider>
      </I18nProvider>,
    );
    expect(html).toContain(en('canvas.zoomIn'));
    expect(html).toContain(en('canvas.fit'));
    expect(html).not.toContain('table-frame--public');
  });
});
