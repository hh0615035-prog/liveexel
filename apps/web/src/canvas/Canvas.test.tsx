import type { Workbook } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translate, type Locale } from '../i18n/translate.js';
import type { Density } from '../preferences.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { emptyWorkbook } from '../workbook/empty-workbook.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { Canvas, PAN_STEP, applyViewKey, viewKeyAction, wheelZooms } from './Canvas.js';
import { MOVE_STEP, MOVE_STEP_LARGE, arrowMove, draggedTo } from './TableFrame.js';
import { HOME, ZOOM_STEP, type Size, type Viewport } from './viewport.js';

interface Options {
  readonly workbook?: Workbook;
  readonly view?: Viewport;
  readonly size?: Size;
  readonly locale?: Locale;
  readonly density?: Density;
}

const WIDE: Size = { width: 1200, height: 800 };

const render = ({
  workbook = sampleWorkbook,
  view = HOME,
  size,
  locale = 'en',
  density = 'comfortable',
}: Options = {}) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <TooltipProvider>
        <WorkbookProvider store={createWorkbookStore(workbook, counterIdentity())}>
          <Canvas
            density={density}
            onDensityChange={() => undefined}
            maker={{ identity: counterIdentity(), newId: () => 'id' }}
            initialView={view}
            {...(size === undefined ? {} : { initialSize: size })}
          />
        </WorkbookProvider>
      </TooltipProvider>
    </I18nProvider>,
  );

const en = (key: keyof typeof MESSAGES.en, params?: Record<string, string | number>) =>
  translate('en', key, params);
const count = (html: string, part: string) => html.split(part).length - 1;
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('Canvas', () => {
  it('has a labelled toolbar and a focusable, labelled viewport', () => {
    const html = render({ size: WIDE });
    expect(html).toContain(
      `<div class="canvas__toolbar" role="toolbar" aria-label="${en('canvas.toolbar')}">`,
    );
    expect(html).toContain(`>${en('canvas.addTable')}</button>`);
    expect(html).toContain(`aria-label="${en('canvas.zoomIn')}"`);
    expect(html).toContain(`aria-label="${en('canvas.zoomOut')}"`);
    expect(html).toContain(`>${en('canvas.zoomReset')}</button>`);
    expect(html).toContain(`>${en('canvas.fit')}</button>`);
    expect(html).toContain(
      `<span class="canvas__zoom">${en('canvas.zoomLevel', { percent: 100 })}</span>`,
    );
    expect(html).toContain(
      `<div class="canvas__viewport" tabindex="0" aria-label="${en('canvas.viewport')}">`,
    );
    expect(leakedKeys(html)).toEqual([]);
  });

  it('places every table it shows at its position and size from the Table contract', () => {
    const html = render({ size: WIDE });
    expect(count(html, 'class="table-frame"')).toBe(2);
    expect(html).toContain(
      '<div class="table-frame" data-table-id="prices" style="left:40px;top:40px;width:480px;height:320px">',
    );
    expect(html).toContain(
      '<div class="table-frame" data-table-id="order" style="left:560px;top:40px;width:560px;height:320px">',
    );
    expect(html).toContain('<h2 id="table-prices-title" class="table-view__title">Prices</h2>');
    expect(html).toMatch(/<div class="grid" role="grid" aria-label="Prices" aria-rowcount="4"/);
    expect(html).toContain('<span class="grid__text">Coffee</span>');
    expect(html).toContain('<span class="grid__text">$3.50</span>');
    expect(html).toContain('<p class="canvas__status" role="status"></p>');
  });

  it('draws the layer through the view: pan, then zoom', () => {
    const html = render({ size: WIDE, view: { x: -20, y: 15, zoom: 0.5 } });
    expect(html).toContain(
      '<div class="canvas__layer" style="transform:translate(-20px, 15px) scale(0.5)">',
    );
    expect(html).toContain(en('canvas.zoomLevel', { percent: 50 }));
  });

  it('does not render tables outside the view, and says how many there are', () => {
    // 500 px wide at 100%: the Order table (x 560 and right of it) is outside.
    const html = render({ size: { width: 500, height: 800 } });
    expect(html).toContain('data-table-id="prices"');
    expect(html).not.toContain('data-table-id="order"');
    expect(html).not.toContain('aria-label="Order"');
    expect(html).toContain(
      `<p class="canvas__status" role="status">${en('canvas.offscreen', { count: 1 })}</p>`,
    );
    // Panned far away: none is rendered.
    const away = render({ size: WIDE, view: { x: -5000, y: 0, zoom: 1 } });
    expect(count(away, 'class="table-frame"')).toBe(0);
    expect(away).toContain(en('canvas.offscreen', { count: 2 }));
  });

  it('renders no table before the viewport has a size', () => {
    const html = render();
    expect(count(html, 'class="table-frame"')).toBe(0);
    expect(html).toContain('<p class="canvas__status" role="status"></p>');
  });

  it('gives each table a move handle with a hint and the table menu in its header', () => {
    const html = render({ size: WIDE });
    const handle =
      /<button type="button" class="table-frame__move" data-move-handle="" aria-label="([^"]+)" aria-describedby="([^"]+)"><svg/.exec(
        html,
      );
    expect(handle?.[1]).toBe(en('canvas.table.move', { table: 'Prices' }));
    expect(html).toContain(
      `<span id="${handle?.[2] ?? ''}" class="visually-hidden">${en('canvas.table.moveHint')}</span>`,
    );
    expect(html).toMatch(
      new RegExp(`aria-haspopup="menu"[^>]*>${en('canvas.table.menu')}</button>`),
    );
  });

  it('shows the empty state for a workbook without tables', () => {
    const html = render({ workbook: emptyWorkbook('Empty', () => 'wb'), size: WIDE });
    expect(html).toContain(
      `<div class="state state--empty"><p class="state__title">${en('main.canvas.empty')}</p></div>`,
    );
    expect(html).toContain(`>${en('canvas.addTable')}</button>`);
    expect(count(html, 'class="table-frame"')).toBe(0);
  });

  it('sizes the grid rows by the density preset', () => {
    expect(render({ size: WIDE })).toMatch(
      /aria-rowindex="2" class="grid__row" style="[^"]*height:28px/,
    );
    expect(render({ size: WIDE, density: 'compact' })).toMatch(
      /aria-rowindex="2" class="grid__row" style="[^"]*height:24px/,
    );
  });

  it('shows the tables in the chosen language with its number formats', () => {
    const russian = render({ size: WIDE, locale: 'ru' });
    expect(russian).toMatch(/<span class="grid__text">3,50\s\$<\/span>/u);
    expect(russian).toContain(`>${translate('ru', 'table.menu.rows')}</button>`);
    expect(russian).toContain(`>${translate('ru', 'canvas.addTable')}</button>`);
    expect(leakedKeys(russian)).toEqual([]);
  });
});

describe('canvas keys and wheel', () => {
  const size = { width: 800, height: 600 };

  it('pans with the arrow keys: the view moves toward the arrow', () => {
    expect(viewKeyAction('ArrowLeft')).toEqual({ kind: 'pan', dx: PAN_STEP, dy: 0 });
    expect(viewKeyAction('ArrowRight')).toEqual({ kind: 'pan', dx: -PAN_STEP, dy: 0 });
    expect(viewKeyAction('ArrowUp')).toEqual({ kind: 'pan', dx: 0, dy: PAN_STEP });
    expect(viewKeyAction('ArrowDown')).toEqual({ kind: 'pan', dx: 0, dy: -PAN_STEP });
    expect(applyViewKey(HOME, { kind: 'pan', dx: PAN_STEP, dy: 0 }, size)).toEqual({
      x: PAN_STEP,
      y: 0,
      zoom: 1,
    });
  });

  it('zooms with plus and minus around the centre, and 0 goes back to 100%', () => {
    expect(viewKeyAction('+')).toEqual({ kind: 'zoom', factor: ZOOM_STEP });
    expect(viewKeyAction('=')).toEqual({ kind: 'zoom', factor: ZOOM_STEP });
    expect(viewKeyAction('-')).toEqual({ kind: 'zoom', factor: 1 / ZOOM_STEP });
    expect(viewKeyAction('_')).toEqual({ kind: 'zoom', factor: 1 / ZOOM_STEP });
    expect(viewKeyAction('0')).toEqual({ kind: 'reset' });
    expect(viewKeyAction('a')).toBeUndefined();
    expect(viewKeyAction('Enter')).toBeUndefined();

    const zoomed = applyViewKey(HOME, { kind: 'zoom', factor: 2 }, size);
    // The centre (400, 300) stays where it is.
    expect(zoomed).toEqual({ x: -400, y: -300, zoom: 2 });
    const back = applyViewKey(zoomed, { kind: 'reset' }, size);
    expect(back.zoom).toBe(1);
    expect(back.x).toBeCloseTo(0, 9);
    expect(back.y).toBeCloseTo(0, 9);
  });

  it('zooms with the wheel except over a grid, where Ctrl (or a trackpad pinch) is needed', () => {
    expect(wheelZooms(false, false)).toBe(true);
    expect(wheelZooms(false, true)).toBe(true);
    expect(wheelZooms(true, false)).toBe(false);
    expect(wheelZooms(true, true)).toBe(true);
  });
});

describe('moving a table', () => {
  it('moves by a step per arrow key, a larger one with Shift', () => {
    const at = { x: 100, y: 200 };
    expect(arrowMove(at, 'ArrowLeft', false)).toEqual({ x: 100 - MOVE_STEP, y: 200 });
    expect(arrowMove(at, 'ArrowRight', false)).toEqual({ x: 100 + MOVE_STEP, y: 200 });
    expect(arrowMove(at, 'ArrowUp', false)).toEqual({ x: 100, y: 200 - MOVE_STEP });
    expect(arrowMove(at, 'ArrowDown', true)).toEqual({ x: 100, y: 200 + MOVE_STEP_LARGE });
    expect(arrowMove(at, 'Enter', false)).toBeUndefined();
    expect(MOVE_STEP_LARGE).toBeGreaterThan(MOVE_STEP);
  });

  it('follows the pointer in canvas units, whole numbers only', () => {
    const start = { x: 40, y: 40 };
    const origin = { x: 300, y: 300 };
    expect(draggedTo(start, origin, { x: 350, y: 280 }, 1)).toEqual({ x: 90, y: 20 });
    // At 50% the table moves twice as far as the pointer.
    expect(draggedTo(start, origin, { x: 350, y: 280 }, 0.5)).toEqual({ x: 140, y: 0 });
    expect(draggedTo(start, origin, { x: 301, y: 300 }, 3)).toEqual({ x: 40, y: 40 });
    expect(draggedTo(start, origin, origin, 2)).toEqual(start);
  });
});
