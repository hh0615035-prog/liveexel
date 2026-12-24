import { CellId, CustomBlock, PortRef, SchemaNode, type CellSchema } from '@livetables/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { WorkbookProvider } from '../workbook/WorkbookProvider.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { storedSchemaAt } from './apply.js';
import { withPorts } from './graph.js';
import { Inspector, sourceOptions, sourceValue, type InspectorProps } from './Inspector.js';
import { portTypesIn, portTypesLabel } from './typing.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <I18nProvider locale="en">
      <TooltipProvider>
        <WorkbookProvider store={createWorkbookStore(sampleWorkbook, counterIdentity())}>
          {node}
        </WorkbookProvider>
      </TooltipProvider>
    </I18nProvider>,
  );

const TOTAL: CellSchema = (() => {
  const schema = storedSchemaAt(sampleWorkbook, {
    tableId: 'order',
    rowId: 'order-r4',
    columnId: 'order-total',
  });
  if (schema === null) throw new Error('sample schema missing');
  return schema;
})();

/** The sample total with a text constant added: its output does not fit a math input. */
const WITH_TEXT: CellSchema = {
  ...TOTAL,
  nodes: [
    ...TOTAL.nodes,
    withPorts(
      SchemaNode.parse({
        id: 'words',
        kind: 'constant',
        kindVersion: 1,
        inputs: [],
        outputs: [],
        config: { value: { type: 'text', value: 'many' } },
      }),
    ),
  ],
};

const port = (nodeId: string, key: string) => PortRef.parse({ nodeId, port: key });
/** Text as the server render writes it inside an element. */
const escapeQuotes = (text: string) => text.replaceAll('"', '&quot;');
const label = (nodeId: string, port: string, fits: boolean) =>
  `${nodeId}/${port}${fits ? '' : ' (no fit)'}`;

describe('sourceOptions', () => {
  it('offers nothing first, then every output that makes no loop', () => {
    const options = sourceOptions(TOTAL, port('all', 'right'), label, 'none');
    expect(options[0]).toEqual({ value: '', label: 'none' });
    expect(options.map((option) => option.value)).toEqual([
      '',
      'line1.value',
      'line2.value',
      'line3.value',
      'firstTwo.value',
    ]);
  });

  it('never offers an output that the input already feeds', () => {
    const values = sourceOptions(TOTAL, port('firstTwo', 'left'), label, 'none').map(
      (option) => option.value,
    );
    expect(values).toContain('line1.value');
    expect(values).not.toContain('all.value');
    expect(values).not.toContain('firstTwo.value');
  });

  it('marks an output whose type does not fit the input, and only that one', () => {
    const types = portTypesIn(WITH_TEXT, sampleWorkbook);
    const options = sourceOptions(WITH_TEXT, port('all', 'right'), label, 'none', types);
    expect(options).toContainEqual({ value: 'words.value', label: 'words/value (no fit)' });
    expect(options).toContainEqual({ value: 'line1.value', label: 'line1/value' });
    // Without types, everything fits.
    expect(sourceOptions(WITH_TEXT, port('all', 'right'), label, 'none')).toContainEqual({
      value: 'words.value',
      label: 'words/value',
    });
  });

  it('names an output by node and port', () => {
    expect(sourceValue(port('line1', 'value'))).toBe('line1.value');
  });
});

describe('Inspector', () => {
  const props = (selected: string[], schema: CellSchema = TOTAL): InspectorProps => ({
    schema,
    selected: new Set(selected),
    types: portTypesIn(schema, sampleWorkbook),
    edited: CellId.parse('order-total-4'),
    selectedCell: undefined,
    onTarget: () => undefined,
    onSource: () => undefined,
    onNode: () => undefined,
    onDelete: () => undefined,
  });

  it('shows a custom block node’s version, with an upgrade to the latest and an unpack', () => {
    const block = CustomBlock.parse({
      id: 'tax',
      name: 'Sales tax',
      versions: [1, 2].map((version) => ({
        version,
        inputs: [],
        outputs: [{ key: 'value', type: 'any', source: { nodeId: 'k', port: 'value' } }],
        body: {
          schemaVersion: 1,
          nodes: [
            {
              id: 'k',
              kind: 'constant',
              kindVersion: 1,
              inputs: [],
              outputs: [],
              config: { value: { type: 'number', value: '1' } },
            },
          ],
          edges: [],
        },
      })),
    });
    const usingVersion = (version: number): CellSchema => ({
      schemaVersion: 1,
      nodes: [
        SchemaNode.parse({
          id: 'uses',
          kind: 'customBlock',
          kindVersion: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any' }],
          config: { blockId: 'tax', version },
        }),
      ],
      edges: [],
    });
    const shown = (version: number, blocks: readonly CustomBlock[]) =>
      render(
        <Inspector
          {...props(['uses'], usingVersion(version))}
          blocks={blocks}
          onUpgrade={() => undefined}
          onUnpack={() => undefined}
        />,
      );
    const old = shown(1, [block]);
    expect(old).toContain(
      escapeQuotes(t('schema.block.info', { name: 'Sales tax', version: 1, latest: 2 })),
    );
    expect(old).toContain(`>${t('schema.block.upgrade', { version: 2 })}</button>`);
    expect(old).toContain(`>${t('schema.block.unpack')}</button>`);
    // No settings form: the version changes only by upgrading.
    expect(old).not.toContain(t('schema.inspector.config'));
    const latest = shown(2, [block]);
    expect(latest).not.toContain(t('schema.block.upgrade', { version: 2 }));
    expect(latest).toContain(`>${t('schema.block.unpack')}</button>`);
    const missing = shown(1, []);
    expect(missing).toContain(t('schema.block.missing', { block: 'tax', version: 1 }));
    expect(missing).not.toContain(t('schema.block.unpack'));
  });

  it('asks for a selection when nothing is selected, and counts several', () => {
    expect(render(<Inspector {...props([])} />)).toContain(t('schema.inspector.none'));
    expect(render(<Inspector {...props(['line1', 'all'])} />)).toContain(
      t('schema.inspector.many', { count: 2 }),
    );
  });

  it('shows a math block’s typed inputs as lists, and its settings as a form', () => {
    const html = render(<Inspector {...props(['all'])} />);
    const types = portTypesIn(TOTAL, sampleWorkbook);
    const left = portTypesLabel(types.input(port('all', 'left')), t, 'en');
    expect(html).toContain(t('schema.inspector.title', { kind: t('schema.kind.math'), id: 'all' }));
    expect(html).toContain(
      t('schema.inspector.input', { port: 'left', types: left }).replaceAll('"', '&quot;'),
    );
    expect(html).toMatch(/<option value="firstTwo.value" selected="">/);
    expect(html).not.toContain(t('schema.inspector.cell'));
    expect(html).toContain(t('schema.form.operation'));
    expect(html).toMatch(new RegExp(`<option value="add" selected="">${t('schema.op.math.add')}`));
    expect(html).not.toContain(t('schema.inspector.config'));
    expect(html).toContain(`>${t('schema.inspector.delete')}</button>`);
  });

  it('marks an output that needs a convert block', () => {
    const html = render(<Inspector {...props(['all'], WITH_TEXT)} />);
    expect(html).toContain(
      t('schema.inspector.needsConvert', {
        source: t('schema.inspector.source', { node: 'words', port: 'value' }),
      }),
    );
  });

  it('lets a reference block pick its cell by table, field and row', () => {
    const html = render(<Inspector {...props(['line2'])} />);
    expect(html).toContain(`>${t('schema.inspector.cell')}</legend>`);
    expect(html).toContain(
      t('schema.reference.current', {
        cell: t('flow.reference', { table: 'Order', field: 'Line total', row: 2 }),
      }),
    );
    expect(html).toMatch(/<option value="order" selected="">Order<\/option>/);
    expect(html).toMatch(/<option value="order-total" selected="">Line total<\/option>/);
    expect(html).toMatch(/<option value="order-r2" selected="">/);
    expect(html).not.toContain(t('schema.inspector.input', { port: 'left', types: '' }));
    expect(html).not.toContain(t('schema.form.none'));
  });
});
