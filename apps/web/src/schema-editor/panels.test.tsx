import { CellId, CustomBlock, NodeId, SchemaNode } from '@livetables/contracts';
import { ReactFlowProvider } from '@xyflow/react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { paletteEntries } from './catalog.js';
import { ConfigEditor, isShownField } from './ConfigEditor.js';
import { withPorts, REFERENCE_KINDS } from './graph.js';
import { Palette } from './Palette.js';
import { RunResult } from './RunResult.js';
import type { RunOutcome } from './run.js';
import { SchemaNodeView } from './SchemaNodeView.js';
import { SHORTCUT_ORDER, ShortcutList } from './ShortcutsDialog.js';
import type { SchemaNodeData } from './flow-model.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const render = (node: ReactNode, locale: 'en' | 'ru' = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <TooltipProvider>{node}</TooltipProvider>
    </I18nProvider>,
  );
const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

const node = (kind: string, config: object) =>
  withPorts(SchemaNode.parse({ id: 'n', kind, kindVersion: 1, inputs: [], outputs: [], config }));

describe('Palette', () => {
  const html = render(<Palette canReference onAdd={() => undefined} />);

  it('is a labelled section with a search box that Ctrl+K reaches', () => {
    expect(html).toMatch(/<section class="schema-palette" aria-labelledby="([^"]+)"><h3 id="\1"/);
    expect(html).toContain(`>${t('schema.palette.search')}</label>`);
    expect(html).toMatch(/<input [^>]*type="search"[^>]*aria-keyshortcuts="Control\+K Meta\+K"/);
    expect(html).toContain(t('schema.palette.searchHint'));
  });

  it('lists every kind under its group heading, with what it does', () => {
    for (const group of ['inputs', 'calculate', 'decide', 'effects', 'notes'] as const) {
      expect(html).toContain(`>${t(`schema.group.${group}`)}</h4>`);
    }
    for (const entry of paletteEntries(t)) {
      expect(html).toContain(
        `<span class="schema-palette__name">${entry.label}</span><span class="schema-palette__description">${escaped(entry.description)}</span>`,
      );
    }
    expect(html).not.toContain('disabled');
    expect(html).not.toContain(t('schema.palette.needsCell'));
  });

  it('turns off blocks that need a cell when there is none, and says why', () => {
    const none = render(<Palette canReference={false} onAdd={() => undefined} />);
    expect(none.match(/disabled=""/g)).toHaveLength(REFERENCE_KINDS.size);
    expect(none).toContain(t('schema.palette.needsCell'));
  });

  it('lists the workbook’s custom blocks in their own group, by name and latest version', () => {
    const block = CustomBlock.parse({
      id: 'tax',
      name: 'Sales tax',
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'k', port: 'value' } }],
          body: { schemaVersion: 1, nodes: [], edges: [] },
        },
      ],
    });
    const withBlocks = render(
      <Palette
        canReference
        onAdd={() => undefined}
        blocks={[block]}
        onAddBlock={() => undefined}
      />,
    );
    expect(withBlocks).toContain(`>${t('schema.group.custom')}</h4>`);
    expect(withBlocks).toContain(
      `<span class="schema-palette__name">Sales tax</span><span class="schema-palette__description">${t('schema.blockInfo.custom', { version: 1 })}</span>`,
    );
    expect(html).not.toContain(t('schema.group.custom'));
  });

  it('speaks the language shown', () => {
    expect(render(<Palette canReference onAdd={() => undefined} />, 'ru')).toContain(
      translate('ru', 'schema.group.calculate'),
    );
  });
});

describe('ConfigEditor', () => {
  const show = (shown: ReturnType<typeof node>) =>
    render(<ConfigEditor node={shown} onNode={() => undefined} />);

  it('shows a constant as a type and a value in the editing form of the language', () => {
    const constant = node('constant', { value: { type: 'number', value: '1234.5' } });
    const html = show(constant);
    expect(html).toContain(`>${t('schema.form.type')}</label>`);
    expect(html).toMatch(/<option value="number" selected="">/);
    expect(html).toContain('value="1234.5"');
    expect(render(<ConfigEditor node={constant} onNode={() => undefined} />, 'ru')).toContain(
      'value="1234,5"',
    );
  });

  it('shows rounding options for round only', () => {
    const round = show(node('math', { op: 'round', decimals: 2 }));
    expect(round).toContain(t('schema.form.decimalsLabel'));
    expect(round).toContain(t('schema.form.rounding'));
    expect(round).toMatch(/<option value="round" selected="">/);
    const add = show(node('math', { op: 'add' }));
    expect(add).not.toContain(t('schema.form.decimalsLabel'));
    expect(add).toContain(t('schema.op.math.multiply'));
  });

  it('shows switch cases with remove buttons, the only case’s turned off', () => {
    const html = show(node('switch', { cases: [{ type: 'number', value: '1' }] }));
    expect(html).toContain(`>${t('schema.form.case', { number: 1 })}</legend>`);
    expect(html).toMatch(
      new RegExp(`disabled=""[^>]*>${t('schema.form.removeCase', { number: 1 })}</button>`),
    );
    expect(html).toContain(`>${t('schema.form.addCase')}</button>`);
  });

  it('asks for a currency code only for a currency target', () => {
    expect(show(node('convert', { to: 'number' }))).not.toContain(t('schema.form.currencyCode'));
    expect(show(node('convert', { to: 'currency', currency: 'EUR' }))).toContain('value="EUR"');
  });

  it('shows a style with its switches and an "unchanged" choice', () => {
    const target = { kind: 'cell', id: 'order-item-1', label: 'Order.Item, row 1' };
    const html = show(node('setStyle', { target, style: { bold: true } }));
    expect(html).toContain(`>${t('schema.form.style')}</legend>`);
    expect(html).toContain(t('schema.form.bold'));
    expect(html).toContain(`>${t('schema.form.unchanged')}</option>`);
    expect(html).toContain(t('schema.form.priorityLabel'));
  });

  it('edits a comment as text, and kinds without a form as JSON', () => {
    const comment = show(node('comment', { text: 'Why this total' }));
    expect(comment).toContain(t('schema.form.comment'));
    expect(comment).toContain('Why this total</textarea>');
    expect(comment).toContain('spellCheck="true"');
    const json = show(
      node('httpGet', { urlTemplate: 'https://example.com/a', cacheTtlSeconds: 5 }),
    );
    expect(json).toContain(t('schema.inspector.config'));
    expect(json).toContain('&quot;urlTemplate&quot;');
  });

  it('knows which problems show beside a field, so the others show below the form', () => {
    for (const field of ['value', 'decimals', 'currency', 'priority', 'cases', 'cases.3', 'json']) {
      expect(isShownField(field)).toBe(true);
    }
    for (const field of ['style.textColor', 'target', 'config', 'cases.x', 'xcases.1']) {
      expect(isShownField(field)).toBe(false);
    }
  });

  it('says when a block has no settings, but not for a reference', () => {
    expect(show(node('clock', {}))).toContain(t('schema.form.none'));
    const reference = node('cellRef', { ref: { kind: 'cell', id: 'c', label: 'c' } });
    expect(show(reference)).toBe('');
  });
});

describe('RunResult', () => {
  const result = (outcome: RunOutcome) =>
    render(
      <RunResult
        outcome={outcome}
        workbook={sampleWorkbook}
        cell="Order.Line total, row 1"
        show={(value, cellId) => `${JSON.stringify(value)} at ${cellId ?? 'edited'}`}
      />,
    );

  it('shows the edited cell’s value as a preview', () => {
    const html = result({
      kind: 'result',
      value: { type: 'number', value: '5' },
      errors: [],
      pending: false,
      others: [],
    });
    expect(html).toMatch(/<section class="schema-run" aria-labelledby="([^"]+)"><h3 id="\1"/);
    expect(html).toContain(t('schema.run.preview'));
    expect(html).toContain(
      escaped(
        t('schema.run.value', {
          cell: 'Order.Line total, row 1',
          value: '{"type":"number","value":"5"} at edited',
        }),
      ),
    );
    expect(html).not.toContain(t('schema.run.failed'));
    expect(html).not.toContain(t('schema.run.others'));
  });

  it('shows errors in words, waiting requests, and the other cells it changes', () => {
    const html = result({
      kind: 'result',
      value: { type: 'empty' },
      errors: [
        {
          code: 'TypeMismatch',
          nodeId: NodeId.parse('line'),
          port: 'left',
          expected: ['number'],
          actual: 'text',
          scope: [],
        },
        {
          code: 'BUDGET_EXCEEDED',
          limit: 'steps',
          max: 10,
          used: 11,
          scope: [],
        },
      ],
      pending: true,
      others: [{ cellId: CellId.parse('order-total-4'), value: { type: 'number', value: '9' } }],
    });
    expect(html).toContain(
      t('schema.run.value', { cell: 'Order.Line total, row 1', value: t('schema.run.emptyValue') }),
    );
    expect(html).toContain(`<strong>${t('diagnostic.severity.error')}</strong>`);
    expect(html).toContain(
      `<li>${t('cellError.TypeMismatch')} ${t('schema.debug.atBlock', { node: 'line' })}</li>`,
    );
    expect(html).toContain(`<li>${t('schema.debug.limit.steps', { max: 10, used: 11 })}</li>`);
    expect(html).toContain(t('schema.run.pending'));
    expect(html).toContain(t('schema.run.others'));
    expect(html).toContain(
      escaped(
        t('schema.run.other', {
          cell: t('describe.cell', { table: 'Order', column: 'Line total', row: 4 }),
          value: '{"type":"number","value":"9"} at order-total-4',
        }),
      ),
    );
  });

  it('says why nothing ran', () => {
    expect(result({ kind: 'nothing' })).toContain(t('schema.run.nothing'));
    expect(result({ kind: 'gone' })).toContain(t('schema.gone'));
    expect(result({ kind: 'cycle' })).toContain(t('schema.run.cycle'));
    expect(result({ kind: 'rejected' })).toContain(t('schema.run.rejected'));
  });
});

describe('ShortcutList', () => {
  it('lists each shortcut’s keys and what it does', () => {
    const html = render(<ShortcutList />);
    expect(html).toMatch(/^<dl class="shortcut-list">/);
    expect(html).toContain('<kbd>Ctrl</kbd></span><span>+<kbd>K</kbd>');
    expect(html).toContain('<kbd>Ctrl</kbd></span><span>+<kbd>Enter</kbd>');
    expect(html).toContain('<kbd>?</kbd>');
    for (const name of SHORTCUT_ORDER)
      expect(html).toContain(`<dd>${t(`schema.shortcuts.${name}`)}</dd>`);
  });
});

describe('SchemaNodeView', () => {
  const view = (data: SchemaNodeData) =>
    render(
      <ReactFlowProvider>
        <SchemaNodeView
          id={data.nodeId}
          data={data}
          type="schema"
          selected={false}
          dragging={false}
          draggable
          selectable
          deletable
          isConnectable
          zIndex={0}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
        />
      </ReactFlowProvider>,
    );
  const base: SchemaNodeData = {
    nodeId: 'n',
    label: 'Comment',
    summary: 'Line one\nline two',
    comment: true,
    current: undefined,
    inputs: [],
    outputs: [],
  };

  it('marks the node of the current debug step in words, not by color alone', () => {
    const html = view({ ...base, current: 'Step 3' });
    expect(html).toContain('class="schema-node schema-node--comment schema-node--current"');
    expect(html).toContain('<p class="schema-node__step">Step 3</p>');
    expect(view(base)).not.toContain('schema-node__step');
  });

  it('shows a comment as a note with its whole text and no ports', () => {
    const html = view(base);
    expect(html).toContain('class="schema-node schema-node--comment"');
    expect(html).toContain('<p class="schema-node__note">Line one\nline two</p>');
    expect(html).not.toContain('schema-node__ports');
    expect(view({ ...base, summary: '' })).toContain(`>${t('schema.comment.empty')}</p>`);
  });

  it('labels each port of a block with its types', () => {
    const html = view({
      ...base,
      comment: false,
      label: 'Math',
      summary: 'add',
      inputs: [{ key: 'left', types: ['number', 'currency'] }],
      outputs: [{ key: 'value', types: 'any' }],
    });
    expect(html).not.toContain('schema-node--comment');
    expect(html).toContain(`>${t('columnType.number')} or ${t('columnType.currency')}</span>`);
    expect(html).toContain(`>${t('schema.type.any')}</span>`);
  });
});
