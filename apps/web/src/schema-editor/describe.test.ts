import { CellId, CustomBlock, SchemaNode } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import {
  KIND_LABELS,
  MAX_SUMMARY_LENGTH,
  cellChoices,
  defaultChoice,
  describeNode,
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

  it('shows a comment’s whole text, since the node shows it as a note', () => {
    const long = `${'n'.repeat(MAX_SUMMARY_LENGTH + 10)}\nsecond line`;
    expect(described({ id: 'n', kind: 'comment', config: { text: long } })).toEqual({
      label: t('schema.kind.comment'),
      summary: long,
    });
  });

  it('shortens a long constant and long settings', () => {
    const text = 'v'.repeat(MAX_SUMMARY_LENGTH + 5);
    expect(
      described({ id: 'c', kind: 'constant', config: { value: { type: 'text', value: text } } })
        .summary,
    ).toHaveLength(MAX_SUMMARY_LENGTH);
  });

  it('names a custom block and the version a node uses, or says it is missing', () => {
    const library = [
      CustomBlock.parse({
        id: 'tax',
        name: 'Sales tax',
        versions: [1, 2].map((version) => ({
          version,
          inputs: [],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'k', port: 'value' } }],
          body: { schemaVersion: 1, nodes: [], edges: [] },
        })),
      }),
    ];
    const uses = node({ id: 'u', kind: 'customBlock', config: { blockId: 'tax' } });
    expect(describeNode(uses, t, cellLabel, show, library)).toEqual({
      label: 'Sales tax',
      summary: t('schema.summary.blockVersion', { version: 1, latest: 2 }),
    });
    expect(describeNode(uses, t, cellLabel, show)).toEqual({
      label: t('schema.kind.customBlock'),
      summary: t('schema.summary.missingBlock', { block: 'tax', version: 1 }),
    });
  });

  it('says when an API call needs its secret chosen again', () => {
    const config = { urlTemplate: 'https://example.com/rate', cacheTtlSeconds: 5 };
    expect(
      described({ id: 'h', kind: 'httpGet', config: { ...config, needsSecret: true } }).summary,
    ).toBe(t('schema.summary.needsSecret', { url: 'https://example.com/rate' }));
    expect(described({ id: 'h', kind: 'httpGet', config }).summary).toBe(
      'https://example.com/rate',
    );
  });

  const body = { schemaVersion: 1, nodes: [], edges: [] };
  it.each([
    ['math', { op: 'multiply' }, 'Multiply'],
    ['math', { op: 'round', decimals: 2 }, 'Round, Decimal places: 2'],
    ['logic', { op: 'gte' }, 'Greater than or equal'],
    ['aggregate', { op: 'average' }, 'Average'],
    ['convert', { to: 'text' }, 'To Text'],
    ['convert', { to: 'currency', currency: 'EUR' }, 'To Currency (EUR)'],
    ['switch', { cases: [{ type: 'empty' }] }, 'shown {"type":"empty"}'],
    ['ifEmpty', {}, 'Uses a fallback when a value is empty.'],
    ['clock', {}, 'The current date and time.'],
    ['repeat', { iterations: 3, body }, 'Times: 3'],
    ['map', { body }, 'Runs its blocks on each item of a list'],
    ['bodyInput', { source: 'previous' }, 'Previous result'],
    ['notify', { channel: 'inApp', message: 'Low stock', recipients: ['u-1'] }, 'Low stock'],
  ] as const)('says what a %s block does in words, not as JSON (%j)', (kind, config, summary) => {
    expect(described({ id: 'n', kind, config })).toEqual({
      label: t(`schema.kind.${kind}`),
      summary,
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
        label: t('flow.reference', { table: 'Prices', field: 'Item', row: 1 }),
      },
      type: 'text',
    });
    expect(choices[0]?.ref.label).toBe('Prices.Item, row 1');
    expect(choices.find((choice) => choice.ref.id === 'order-total-2')?.type).toBe('currency');
  });

  it('skips a stored cell whose row or column is gone', () => {
    const [first, ...rest] = sampleWorkbook.tables;
    if (first === undefined) throw new Error('sample has no table');
    const fewer = {
      ...sampleWorkbook,
      tables: [{ ...first, rows: first.rows.slice(1) }, ...rest],
    };
    const ids = cellChoices(fewer, t).map((choice) => choice.ref.id);
    const gone = first.cells.filter((cell) => cell.rowId === first.rows[0]?.id);
    expect(gone.length).toBeGreaterThan(0);
    for (const cell of gone) expect(ids).not.toContain(cell.id);
    expect(ids).toHaveLength(cellChoices(sampleWorkbook, t).length - gone.length);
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
