import { CellId, SchemaNode } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import {
  KIND_LABELS,
  MAX_SUMMARY_LENGTH,
  cellChoices,
  defaultChoice,
  describeNode,
  portTypeLabel,
  shorten,
} from './describe.js';

const t: Translate = (key, params) => translate('en', key, params);
const ru: Translate = (key, params) => translate('ru', key, params);
const cellLabel = (cellId: CellId) => `cell ${cellId}`;
const show = (value: unknown) => `shown ${JSON.stringify(value)}`;
const node = (value: object) =>
  SchemaNode.parse({ kindVersion: 1, inputs: [], outputs: [], ...value });
const ref = (id: string) => ({ kind: 'cell', id, label: id });

describe('kind labels', () => {
  it('names every node kind, in every language', () => {
    expect(Object.keys(KIND_LABELS)).toHaveLength(18);
    for (const key of Object.values(KIND_LABELS)) {
      expect(t(key)).not.toBe(key);
      expect(ru(key)).not.toBe(t(key));
    }
  });
});

describe('shorten', () => {
  it('keeps short text and ends long text with an ellipsis at the limit', () => {
    expect(shorten('abc', 3)).toBe('abc');
    expect(shorten('abcd', 3)).toBe('ab…');
    expect(shorten('x'.repeat(MAX_SUMMARY_LENGTH))).toHaveLength(MAX_SUMMARY_LENGTH);
    expect(shorten('x'.repeat(MAX_SUMMARY_LENGTH + 1))).toBe(
      `${'x'.repeat(MAX_SUMMARY_LENGTH - 1)}…`,
    );
  });
});

describe('port type labels', () => {
  it('reads a column type as the column type menu does, and any as its own word', () => {
    expect(portTypeLabel('currency', t)).toBe(t('columnType.currency'));
    expect(portTypeLabel('any', t)).toBe(t('schema.type.any'));
  });
});

describe('describeNode', () => {
  const described = (value: object) => describeNode(node(value), t, cellLabel, show);

  it('shows a constant’s value', () => {
    expect(
      described({ id: 'c', kind: 'constant', config: { value: { type: 'number', value: '5' } } }),
    ).toEqual({ label: t('schema.kind.constant'), summary: 'shown {"type":"number","value":"5"}' });
  });

  it('names the cell a reference reads, styles or sends to', () => {
    expect(described({ id: 'r', kind: 'cellRef', config: { ref: ref('a-1') } }).summary).toBe(
      t('schema.summary.reads', { cell: 'cell a-1' }),
    );
    expect(
      described({
        id: 's',
        kind: 'setStyle',
        config: { target: ref('b-1'), style: { bold: true } },
      }).summary,
    ).toBe(t('schema.summary.styles', { cell: 'cell b-1' }));
    expect(described({ id: 'o', kind: 'sendToCell', config: { target: ref('c-1') } }).summary).toBe(
      t('schema.summary.sends', { cell: 'cell c-1' }),
    );
  });

  it('shows a comment’s text, shortened', () => {
    const long = 'n'.repeat(MAX_SUMMARY_LENGTH + 10);
    expect(described({ id: 'n', kind: 'comment', config: { text: long } }).summary).toBe(
      shorten(long),
    );
  });

  it('shows other settings as JSON', () => {
    expect(described({ id: 'm', kind: 'math', config: { op: 'add' } })).toEqual({
      label: t('schema.kind.math'),
      summary: '{"op":"add"}',
    });
  });
});

describe('cell choices', () => {
  const choices = cellChoices(sampleWorkbook, t);

  it('lists every stored cell in table order, labelled and typed by its column', () => {
    expect(choices).toHaveLength(
      sampleWorkbook.tables.reduce((count, table) => count + table.cells.length, 0),
    );
    expect(choices[0]).toEqual({
      ref: {
        kind: 'cell',
        id: 'prices-item-1',
        label: t('describe.cell', { table: 'Prices', column: 'Item', row: 1 }),
      },
      type: 'text',
    });
    expect(choices.find((choice) => choice.ref.id === 'order-total-2')?.type).toBe('currency');
  });

  it('points a new reference at the preferred cell, else the first cell not being edited', () => {
    const first = CellId.parse('prices-item-1');
    const quantity = CellId.parse('order-quantity-1');
    expect(defaultChoice(choices, undefined, quantity)?.ref.id).toBe(quantity);
    expect(defaultChoice(choices, undefined, undefined)?.ref.id).toBe(first);
    expect(defaultChoice(choices, first, undefined)?.ref.id).toBe('prices-unit-1');
    expect(defaultChoice(choices, quantity, quantity)?.ref.id).toBe(first);
    expect(defaultChoice(choices, undefined, CellId.parse('gone'))?.ref.id).toBe(first);
    expect(defaultChoice([], undefined, undefined)).toBeUndefined();
  });
});
