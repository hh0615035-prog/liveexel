import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type Translate } from '../i18n/translate.js';
import { EMPTY_SCHEMA, newNode } from '../schema-editor/graph.js';
import { createSchemaDrafts, draftKey } from '../schema-editor/drafts.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { CANVAS_TAB, MainTabs, closeTab, openTab, tabLabel, type SchemaTab } from './MainTabs.js';

const t: Translate = (key, params) => translate('en', key, params);
const at = (rowId: string) => ({ tableId: 'order', rowId, columnId: 'order-total' });
const A = at('order-r1');
const B = at('order-r2');
const C = at('order-r3');

describe('openTab', () => {
  it('adds a cell’s tab at the end, once', () => {
    const one = openTab([], A);
    expect(one).toEqual([{ key: draftKey(A), position: A, split: false }]);
    const two = openTab(one, B);
    expect(two.map((tab) => tab.key)).toEqual([draftKey(A), draftKey(B)]);
    expect(openTab(two, A)).toEqual(two);
  });

  it('never clashes with the canvas tab', () => {
    expect(draftKey(A)).not.toBe(CANVAS_TAB);
  });
});

describe('closeTab', () => {
  const tabs: SchemaTab[] = openTab(openTab(openTab([], A), B), C);

  it('shows the tab before the closed one when it was shown', () => {
    expect(closeTab(tabs, draftKey(B), draftKey(B))).toEqual({
      tabs: [tabs[0], tabs[2]],
      active: draftKey(A),
    });
    expect(closeTab(tabs, draftKey(A), draftKey(A)).active).toBe(CANVAS_TAB);
  });

  it('keeps the shown tab when another one closes', () => {
    expect(closeTab(tabs, draftKey(C), CANVAS_TAB)).toEqual({
      tabs: [tabs[0], tabs[1]],
      active: CANVAS_TAB,
    });
    expect(closeTab(tabs, draftKey(A), draftKey(C)).active).toBe(draftKey(C));
  });
});

describe('tabLabel', () => {
  it('names the cell, marks unsaved changes and names a deleted cell', () => {
    expect(tabLabel('Order.Line total, row 1', false, t)).toBe(
      t('mainTabs.schema', { cell: 'Order.Line total, row 1' }),
    );
    expect(tabLabel('X', true, t)).toBe(
      t('mainTabs.unsaved', { tab: t('mainTabs.schema', { cell: 'X' }) }),
    );
    expect(tabLabel(undefined, false, t)).toBe(
      t('mainTabs.schema', { cell: t('flow.deletedCell') }),
    );
  });
});

describe('MainTabs', () => {
  const drafts = createSchemaDrafts();
  const comment = newNode(EMPTY_SCHEMA, 'comment');
  if (comment === undefined) throw new Error('no comment block');
  drafts.edit(draftKey(B), null, { ...EMPTY_SCHEMA, nodes: [comment] });
  const tabs = openTab(openTab([], A), B);
  const html = renderToStaticMarkup(
    <I18nProvider locale="en">
      <TooltipProvider>
        <WorkbookProvider store={createWorkbookStore(sampleWorkbook, counterIdentity())}>
          <MainTabs
            tabs={tabs}
            active={draftKey(A)}
            drafts={drafts}
            onSelect={() => undefined}
            onClose={() => undefined}
          />
        </WorkbookProvider>
      </TooltipProvider>
    </I18nProvider>,
  );

  it('is a labelled navigation list with the canvas first', () => {
    expect(html).toMatch(
      new RegExp(`^<nav class="main-tabs" aria-label="${t('mainTabs.label')}"><ul`),
    );
    expect(html.indexOf(t('mainTabs.canvas'))).toBeLessThan(html.indexOf('row 1'));
  });

  it('marks the shown tab, and only that one', () => {
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain(
      `aria-current="page">${t('mainTabs.schema', { cell: 'Order.Line total, row 1' })}</button>`,
    );
  });

  it('marks a tab with unsaved changes in words, and gives schema tabs a close button', () => {
    const unsaved = tabLabel('Order.Line total, row 2', true, t);
    expect(html).toContain(`>${unsaved}</button>`);
    expect(html).toContain(`aria-label="${t('mainTabs.close', { tab: unsaved })}"`);
    expect(html.match(/main-tabs__close/g)).toHaveLength(2);
  });
});
