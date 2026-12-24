import {
  CellSchema,
  CustomBlock,
  Edge,
  PortRef,
  SchemaNode,
  maxNodesPerSchema,
  type CellSchema as Schema,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { storedSchemaAt } from './apply.js';
import { sourceOf, withPorts } from './graph.js';
import { UNTYPED } from './flow-model.js';
import {
  connectionRefusal,
  insertConvert,
  portTypesIn,
  portTypesLabel,
  typesMeet,
} from './typing.js';

const t: Translate = (key, params) => translate('en', key, params);
const ru: Translate = (key, params) => translate('ru', key, params);

const TOTAL: Schema = (() => {
  const schema = storedSchemaAt(sampleWorkbook, {
    tableId: 'order',
    rowId: 'order-r4',
    columnId: 'order-total',
  });
  if (schema === null) throw new Error('sample schema missing');
  return schema;
})();

const constant = (id: string, value: object) =>
  withPorts(
    SchemaNode.parse({
      id,
      kind: 'constant',
      kindVersion: 1,
      inputs: [],
      outputs: [],
      config: { value },
    }),
  );

const WITH_TEXT: Schema = CellSchema.parse({
  ...TOTAL,
  nodes: [...TOTAL.nodes, constant('words', { type: 'text', value: 'many' })],
});

const edge = (from: string, to: string, input: string) =>
  Edge.parse({ from: { nodeId: from, port: 'value' }, to: { nodeId: to, port: input } });
const port = (nodeId: string, key: string) => PortRef.parse({ nodeId, port: key });

describe('port types in words', () => {
  it('reads any (or no type at all) as any', () => {
    expect(portTypesLabel('any', t, 'en')).toBe(t('schema.type.any'));
    expect(portTypesLabel([], t, 'en')).toBe(t('schema.type.any'));
  });

  it('names one type, or lists several as alternatives in the language shown', () => {
    expect(portTypesLabel(['currency'], t, 'en')).toBe(t('columnType.currency'));
    expect(portTypesLabel(['number', 'currency'], t, 'en')).toBe(
      `${t('columnType.number')} or ${t('columnType.currency')}`,
    );
    expect(portTypesLabel(['number', 'currency'], ru, 'ru')).toBe(
      `${ru('columnType.number')} или ${ru('columnType.currency')}`,
    );
  });
});

describe('port types in a workbook', () => {
  const types = portTypesIn(WITH_TEXT, sampleWorkbook);

  it('types a reference by its cell’s column and a constant by its value', () => {
    expect(types.output(port('line1', 'value'))).toEqual(['currency']);
    expect(types.output(port('words', 'value'))).toEqual(['text']);
  });

  it('reads unknown nodes and ports as any', () => {
    expect(types.output(port('nobody', 'value'))).toBe('any');
    expect(types.input(port('all', 'nothing'))).toBe('any');
  });

  it('types a custom block node by the version the workbook’s library has', () => {
    const block = CustomBlock.parse({
      id: 'tax',
      name: 'Tax',
      versions: [
        {
          version: 1,
          inputs: [{ key: 'x', type: 'currency', targets: [{ nodeId: 'k', port: 'value' }] }],
          outputs: [{ key: 'value', type: 'currency', source: { nodeId: 'k', port: 'value' } }],
          body: {
            schemaVersion: 1,
            nodes: [
              { id: 'k', kind: 'ifEmpty', kindVersion: 1, inputs: [], outputs: [], config: {} },
            ],
            edges: [],
          },
        },
      ],
    });
    const using = CellSchema.parse({
      schemaVersion: 1,
      nodes: [
        {
          id: 'u',
          kind: 'customBlock',
          kindVersion: 1,
          inputs: [],
          outputs: [],
          config: { blockId: 'tax' },
        },
      ],
      edges: [],
    });
    const typed = portTypesIn(using, { ...sampleWorkbook, customBlocks: [block] });
    expect(typed.input(port('u', 'x'))).toEqual(['currency']);
    expect(typed.output(port('u', 'value'))).toEqual(['currency']);
    expect(portTypesIn(using, sampleWorkbook).output(port('u', 'value'))).toBe('any');
  });
});

describe('refusing a connection', () => {
  const types = portTypesIn(WITH_TEXT, sampleWorkbook);

  it('lets a fitting connection through', () => {
    expect(connectionRefusal(WITH_TEXT, edge('line1', 'all', 'right'), types)).toBeUndefined();
    expect(typesMeet(WITH_TEXT, edge('line1', 'all', 'right'), types)).toBe(true);
  });

  it('refuses a broken connection for its structure, before its types', () => {
    expect(connectionRefusal(WITH_TEXT, edge('all', 'all', 'left'), types)).toEqual({
      kind: 'structure',
      problem: 'sameNode',
    });
    // A structure problem is not a type problem: the types still "meet".
    expect(typesMeet(WITH_TEXT, edge('all', 'all', 'left'), types)).toBe(true);
  });

  it('refuses types that cannot meet, with what goes out, what comes in and the fix', () => {
    const refused = connectionRefusal(WITH_TEXT, edge('words', 'all', 'right'), types);
    if (refused?.kind !== 'type') throw new Error('expected a type refusal');
    expect(refused.edge).toEqual(edge('words', 'all', 'right'));
    expect(refused.conflict.produced).toEqual(['text']);
    expect(refused.conflict.accepted).not.toContain('text');
    const fix = refused.conflict.suggestion;
    expect(fix).toBeDefined();
    expect(refused.conflict.accepted).toContain(fix?.to);
    expect(typesMeet(WITH_TEXT, edge('words', 'all', 'right'), types)).toBe(false);
  });

  it('refuses nothing on types when they are unknown', () => {
    expect(connectionRefusal(WITH_TEXT, edge('words', 'all', 'right'), UNTYPED)).toBeUndefined();
  });
});

describe('inserting a convert block', () => {
  it('puts a convert block between the output and the input, replacing what fed it', () => {
    const inserted = insertConvert(WITH_TEXT, edge('words', 'all', 'right'), 'number');
    if (inserted === undefined) throw new Error('expected an inserted block');
    const { schema, nodeId } = inserted;
    expect(nodeId).toBe('convert-1');
    const block = schema.nodes.find((node) => node.id === nodeId);
    expect(block).toMatchObject({ kind: 'convert', config: { to: 'number' } });
    expect(sourceOf(schema, port(nodeId, 'value'))).toEqual({ nodeId: 'words', port: 'value' });
    expect(sourceOf(schema, port('all', 'right'))).toEqual({ nodeId, port: 'value' });
    expect(
      schema.edges.filter((one) => one.to.nodeId === 'all' && one.to.port === 'right'),
    ).toHaveLength(1);
    // The fixed graph now meets on both sides.
    const types = portTypesIn(schema, sampleWorkbook);
    expect(connectionRefusal(schema, edge('words', nodeId, 'value'), types)).toBeUndefined();
    expect(typesMeet(schema, edge(nodeId, 'all', 'right'), types)).toBe(true);
  });

  it('leaves a currency target without a code, for its form to ask', () => {
    const inserted = insertConvert(WITH_TEXT, edge('words', 'all', 'right'), 'currency');
    const block = inserted?.schema.nodes.find((node) => node.id === inserted.nodeId);
    expect(block?.config).toEqual({ to: 'currency' });
    expect(block?.outputs).toEqual([{ key: 'value', type: 'currency' }]);
    expect(inserted?.schema.edges).toHaveLength(WITH_TEXT.edges.length + 1);
  });

  it('picks a free ID next to existing convert blocks', () => {
    const first = insertConvert(WITH_TEXT, edge('words', 'all', 'right'), 'number');
    if (first === undefined) throw new Error('expected an inserted block');
    expect(insertConvert(first.schema, edge('words', 'all', 'left'), 'number')?.nodeId).toBe(
      'convert-2',
    );
  });

  it('inserts nothing into a full schema or across a broken connection', () => {
    const filler = Array.from({ length: maxNodesPerSchema - WITH_TEXT.nodes.length }, (_, index) =>
      constant(`pad${String(index)}`, { type: 'number', value: '1' }),
    );
    const full = CellSchema.parse({ ...WITH_TEXT, nodes: [...WITH_TEXT.nodes, ...filler] });
    expect(insertConvert(full, edge('words', 'all', 'right'), 'number')).toBeUndefined();
    expect(insertConvert(WITH_TEXT, edge('all', 'all', 'left'), 'number')).toBeUndefined();
    expect(insertConvert(WITH_TEXT, edge('ghost', 'all', 'left'), 'number')).toBeUndefined();
  });
});
