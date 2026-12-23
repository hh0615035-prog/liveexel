import { PortRef, type CellSchema } from '@livetables/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type MessageKey } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { storedSchemaAt } from './apply.js';
import { KIND_LABELS, cellChoices } from './describe.js';
import { PALETTE_KINDS, REFERENCE_KINDS } from './graph.js';
import {
  Inspector,
  Palette,
  sourceOptions,
  sourceValue,
  type InspectorProps,
} from './Inspector.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const render = (node: ReactNode) =>
  renderToStaticMarkup(<I18nProvider locale="en">{node}</I18nProvider>);

const TOTAL: CellSchema = (() => {
  const schema = storedSchemaAt(sampleWorkbook, {
    tableId: 'order',
    rowId: 'order-r4',
    columnId: 'order-total',
  });
  if (schema === null) throw new Error('sample schema missing');
  return schema;
})();

const port = (nodeId: string, key: string) => PortRef.parse({ nodeId, port: key });
const label = (nodeId: string, port: string) => `${nodeId}/${port}`;

describe('Palette', () => {
  it('offers a button per block kind, under a heading', () => {
    const html = render(<Palette canReference onAdd={() => undefined} />);
    expect(html).toMatch(/<section class="schema-palette" aria-labelledby="([^"]+)"><h3 id="\1"/);
    for (const kind of PALETTE_KINDS) expect(html).toContain(`>${t(KIND_LABELS[kind])}</button>`);
    expect(html).not.toContain('disabled');
    expect(html).not.toContain(t('schema.palette.needsCell'));
  });

  it('turns off blocks that need a cell when there is none, and says why', () => {
    const html = render(<Palette canReference={false} onAdd={() => undefined} />);
    expect(html.match(/disabled=""/g)).toHaveLength(REFERENCE_KINDS.size);
    expect(REFERENCE_KINDS.size).toBeGreaterThan(0);
    expect(html).toContain(t('schema.palette.needsCell'));
  });
});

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

  it('names an output by node and port', () => {
    expect(sourceValue(port('line1', 'value'))).toBe('line1.value');
  });
});

describe('Inspector', () => {
  const props = (selected: string[]): InspectorProps => ({
    schema: TOTAL,
    selected: new Set(selected),
    choices: cellChoices(sampleWorkbook, t),
    onTarget: () => undefined,
    onSource: () => undefined,
    onConfig: () => ({ ok: false, problem: 'json' }),
    onDelete: () => undefined,
  });

  it('asks for a selection when nothing is selected, and counts several', () => {
    expect(render(<Inspector {...props([])} />)).toContain(t('schema.inspector.none'));
    expect(render(<Inspector {...props(['line1', 'all'])} />)).toContain(
      t('schema.inspector.many', { count: 2 }),
    );
  });

  it('shows a math block’s inputs as lists, with what feeds each one', () => {
    const html = render(<Inspector {...props(['all'])} />);
    expect(html).toContain(t('schema.inspector.title', { kind: t('schema.kind.math'), id: 'all' }));
    expect(html).toContain(t('schema.inspector.input', { port: 'left' }));
    expect(html).toContain(t('schema.inspector.input', { port: 'right' }));
    expect(html).toMatch(/<option value="firstTwo.value" selected="">/);
    expect(html).not.toContain(t('schema.inspector.cell'));
    expect(html).toContain(`>${t('schema.inspector.useConfig')}</button>`);
    expect(html).toContain('&quot;op&quot;: &quot;add&quot;');
    expect(html).toContain(`>${t('schema.inspector.delete')}</button>`);
  });

  it('lets a reference block pick its cell', () => {
    const html = render(<Inspector {...props(['line2'])} />);
    expect(html).toContain(t('schema.inspector.cell'));
    expect(html).toMatch(/<option value="order-total-2" selected="">/);
    expect(html).not.toContain(t('schema.inspector.input', { port: 'left' }));
  });
});
