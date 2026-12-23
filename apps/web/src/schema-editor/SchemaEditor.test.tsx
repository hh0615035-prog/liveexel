import { Edge } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CellPosition } from '../canvas/flow.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { storedSchemaAt } from './apply.js';
import { SchemaDraftsProvider } from './context.js';
import { createSchemaDrafts, draftKey, type SchemaDrafts } from './drafts.js';
import { EMPTY_SCHEMA } from './graph.js';
import { SchemaEditor, refusalText } from './SchemaEditor.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const LINE: CellPosition = { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' };
const ITEM: CellPosition = { tableId: 'order', rowId: 'order-r4', columnId: 'order-quantity' };

const render = (
  position: CellPosition,
  split = false,
  drafts: SchemaDrafts = createSchemaDrafts(),
) =>
  renderToStaticMarkup(
    <I18nProvider locale="en">
      <TooltipProvider>
        <WorkbookProvider store={createWorkbookStore(sampleWorkbook, counterIdentity())}>
          <SchemaDraftsProvider drafts={drafts}>
            <SchemaEditor
              position={position}
              split={split}
              onSplitChange={() => undefined}
              density="comfortable"
              onDensityChange={() => undefined}
              maker={{ identity: counterIdentity(), newId: () => 'new-cell' }}
            />
          </SchemaDraftsProvider>
        </WorkbookProvider>
      </TooltipProvider>
    </I18nProvider>,
  );

describe('SchemaEditor', () => {
  const html = render(LINE);

  it('is a labelled section headed by the cell’s name', () => {
    expect(html).toMatch(/^<section class="schema-editor" aria-labelledby="([^"]+)">/);
    expect(html).toContain(
      `>${t('schema.title', { cell: t('flow.reference', { table: 'Order', field: 'Line total', row: 1 }) })}</h2>`,
    );
  });

  it('says it only edits, and that nothing is unsaved yet', () => {
    expect(html).toContain(t('schema.notEvaluated'));
    expect(html).toContain(`role="status">${t('schema.status.clean')}</p>`);
  });

  it('offers split view as a toggle, and turns off Apply and Discard with nothing to apply', () => {
    expect(html).toMatch(new RegExp(`aria-pressed="false"[^>]*>${t('schema.split')}</button>`));
    expect(html).toMatch(new RegExp(`disabled=""[^>]*>${t('schema.apply')}</button>`));
    expect(html).toMatch(new RegExp(`disabled=""[^>]*>${t('schema.discard')}</button>`));
  });

  it('offers Run and the shortcut list, with their keys announced', () => {
    expect(html).toContain(
      `<button type="button" class="button" aria-keyshortcuts="Control+Enter Meta+Enter">${t('schema.run')}</button>`,
    );
    expect(html).toMatch(
      new RegExp(`aria-keyshortcuts="\\?"[^>]*>${t('schema.shortcuts')}</button>`),
    );
    expect(html).toContain('<div class="schema-editor__message" role="alert"></div>');
    expect(html).not.toContain(t('schema.run.title'));
  });

  it('shows the graph in a labelled group, with the palette and inspector beside it', () => {
    expect(html).toContain(`role="group" aria-label="${t('schema.graph')}"`);
    expect(html).toContain('class="schema-palette"');
    expect(html).toContain(t('schema.inspector.none'));
    expect(html).not.toContain(t('schema.empty'));
    expect(html).not.toContain(t('schema.tablePane'));
  });

  it('marks a draft as unsaved and enables Discard', () => {
    const drafts = createSchemaDrafts();
    const stored = storedSchemaAt(sampleWorkbook, LINE);
    if (stored === null) throw new Error('sample schema missing');
    drafts.edit(draftKey(LINE), stored, { ...stored, edges: [] });
    const dirty = render(LINE, false, drafts);
    expect(dirty).toContain(`role="status">${t('schema.status.dirty')}</p>`);
    expect(dirty).not.toMatch(new RegExp(`disabled=""[^>]*>${t('schema.discard')}</button>`));
  });

  it('says a draft would remove the stored schema', () => {
    const drafts = createSchemaDrafts();
    const stored = storedSchemaAt(sampleWorkbook, LINE);
    drafts.edit(draftKey(LINE), stored, EMPTY_SCHEMA);
    const removing = render(LINE, false, drafts);
    expect(removing).toContain(t('schema.removes'));
    expect(removing).toContain(t('schema.empty'));
  });

  it('shows an empty graph for a cell with no schema', () => {
    expect(render(ITEM)).toContain(t('schema.empty'));
  });

  it('shows the table beside the schema in split view', () => {
    const split = render(LINE, true);
    expect(split).toMatch(new RegExp(`aria-pressed="true"[^>]*>${t('schema.split')}</button>`));
    expect(split).toContain('schema-editor__body--split');
    expect(split).toContain(`aria-label="${t('schema.tablePane')}"`);
    expect(split).toContain(t('schema.tablePicker'));
  });
});

describe('refusal text', () => {
  const edge = Edge.parse({
    from: { nodeId: 'words', port: 'value' },
    to: { nodeId: 'all', port: 'right' },
  });

  it('says what goes out, what comes in, and the convert block that fixes it', () => {
    const text = refusalText(
      {
        edge,
        conflict: {
          produced: ['text'],
          accepted: ['number', 'currency'],
          suggestion: { insert: 'convert', to: 'number' },
        },
      },
      t,
      'en',
    );
    expect(text).toBe(
      `${t('schema.connect.type', {
        from: t('schema.inspector.source', { node: 'words', port: 'value' }),
        to: t('schema.connect.input', { node: 'all', port: 'right' }),
        produced: t('columnType.text'),
        accepted: `${t('columnType.number')} or ${t('columnType.currency')}`,
      })} ${t('schema.connect.suggest', { type: t('columnType.number') })}`,
    );
  });

  it('says when no convert block can fix it', () => {
    const text = refusalText(
      { edge, conflict: { produced: ['array'], accepted: ['boolean'] } },
      t,
      'en',
    );
    expect(text.endsWith(t('schema.connect.noFix'))).toBe(true);
  });
});
