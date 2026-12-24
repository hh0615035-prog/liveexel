import {
  CellSchema,
  CustomBlock,
  CustomBlockId,
  CustomBlockVersion,
  SchemaNode,
  type CellValue,
} from '@livetables/contracts';
import {
  applyOperation,
  defaultEvaluationLimits,
  evaluateSchema,
  schemaOutline,
  schemaPortTypes,
} from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { counterIdentity } from '../workbook/test-kit.js';
import {
  blockNode,
  blockOfNode,
  describeExtractProblem,
  extractBlock,
  latestVersion,
  saveBlockOperation,
  unpackNode,
  upgradeNode,
  type ExtractProblem,
  type Extraction,
} from './custom-blocks.js';
import { withPorts } from './graph.js';

const t: Translate = (key, params) => translate('en', key, params);
const num = (value: string): CellValue => ({ type: 'number', value });

const node = (id: string, kind: string, config: object) =>
  withPorts(
    SchemaNode.parse({ id, kind, kindVersion: 1, inputs: [], outputs: [], config }),
    'number',
  );
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
const schemaOf = (nodes: SchemaNode[], edges: ReturnType<typeof edge>[]) =>
  CellSchema.parse({ schemaVersion: 1, nodes, edges });

// price × 2 + price: price reads cell p1 (a number); `add` gives the cell its value.
const PRICE = node('price', 'cellRef', { ref: { kind: 'cell', id: 'p1', label: 'P1' } });
const SCHEMA = schemaOf(
  [
    PRICE,
    node('two', 'constant', { value: num('2') }),
    node('double', 'math', { op: 'multiply' }),
    node('add', 'math', { op: 'add' }),
  ],
  [
    edge('price', 'value', 'double', 'left'),
    edge('two', 'value', 'double', 'right'),
    edge('double', 'value', 'add', 'left'),
    edge('price', 'value', 'add', 'right'),
  ],
);

const typesOf = (schema: CellSchema, blocks: readonly CustomBlock[] = []) =>
  schemaPortTypes(schema, (id) => (id === 'p1' ? ['number'] : 'any'), blocks);
const run = (schema: CellSchema, blocks: readonly CustomBlock[] = []) =>
  evaluateSchema(
    schema,
    { cells: { p1: num('5') }, now: '2026-12-24T10:00:00Z', blocks },
    {},
    defaultEvaluationLimits(() => 0),
  );
const newBlock = (name = 'Twice plus') => ({
  kind: 'new' as const,
  blockId: CustomBlockId.parse('b1'),
  name,
});
const saved = (extraction: Extraction) => {
  if (!extraction.ok) throw new Error(JSON.stringify(extraction.problem));
  return extraction;
};
const problemOf = (extraction: Extraction): ExtractProblem | undefined =>
  extraction.ok ? undefined : extraction.problem;

const SELECTION = new Set(['two', 'double', 'add']);
const first = saved(extractBlock(SCHEMA, SELECTION, [], typesOf(SCHEMA), newBlock()));

describe('saving selected nodes as a block', () => {
  it('makes typed inputs and outputs from the edges that cross the selection', () => {
    expect(first.from).toBeNull();
    expect(first.to).toMatchObject({ id: 'b1', name: 'Twice plus' });
    const [version] = first.to.versions;
    // One input per outside source, feeding every port it fed; `value` for the cell's value.
    expect(version?.inputs).toEqual([
      {
        key: 'in1',
        type: 'number',
        targets: [
          { nodeId: 'double', port: 'left' },
          { nodeId: 'add', port: 'right' },
        ],
      },
    ]);
    expect(version?.outputs.map((output) => [output.key, output.source])).toEqual([
      ['value', { nodeId: 'add', port: 'value' }],
    ]);
    // Node IDs stay as they were inside the block.
    expect(version?.body.nodes.map((inner) => inner.id)).toEqual(['two', 'double', 'add']);
    expect(version?.body.edges).toHaveLength(2);
  });

  it('puts one node in their place, wired the same, and the cell’s value does not change', () => {
    expect(first.nodeId).toBe('customBlock-1');
    expect(first.schema.nodes.map((inner) => inner.id)).toEqual(['price', 'customBlock-1']);
    expect(first.schema.nodes[1]).toMatchObject({
      kind: 'customBlock',
      config: { blockId: 'b1', version: 1 },
      inputs: [{ key: 'in1', type: 'number' }],
    });
    expect(first.schema.edges).toEqual([edge('price', 'value', 'customBlock-1', 'in1')]);
    expect(run(SCHEMA).value).toEqual(num('15'));
    expect(run(first.schema, [first.to]).value).toEqual(num('15'));
    expect(schemaOutline(first.schema, [first.to]).valueNode).toBe('customBlock-1');
  });

  it('names further outputs out2, out3… after `value`, by the selected port they come from', () => {
    const part = saved(
      extractBlock(SCHEMA, new Set(['two', 'double']), [], typesOf(SCHEMA), newBlock()),
    );
    const [version] = part.to.versions;
    // `add` (outside) still gives the value: the block only feeds it.
    expect(version?.outputs.map((output) => output.key)).toEqual(['out1']);
    expect(part.schema.edges).toContainEqual(edge('customBlock-1', 'out1', 'add', 'left'));
    expect(run(part.schema, [part.to]).value).toEqual(num('15'));
  });

  it('types an input any when a port it feeds does not take what its source makes', () => {
    const texty = schemaOf(
      [
        node('word', 'constant', { value: { type: 'text', value: 'x' } }),
        node('sum', 'math', { op: 'add' }),
      ],
      [edge('word', 'value', 'sum', 'left')],
    );
    const part = saved(extractBlock(texty, new Set(['sum']), [], typesOf(texty), newBlock()));
    expect(part.to.versions[0]?.inputs.map((input) => input.type)).toEqual(['any']);
  });

  it('adds a new version to a block, leaving the saved ones as they are', () => {
    const again = saved(
      extractBlock(SCHEMA, SELECTION, [first.to], typesOf(SCHEMA), {
        kind: 'version',
        blockId: first.to.id,
      }),
    );
    expect(again.from).toBe(first.to);
    expect(again.to.versions).toHaveLength(2);
    expect(again.to.versions[0]).toEqual(first.to.versions[0]);
    expect(again.to.name).toBe('Twice plus');
    expect(again.schema.nodes[1]).toMatchObject({ config: { blockId: 'b1', version: 2 } });
  });

  it('refuses what a block cannot hold or do', () => {
    const types = typesOf(SCHEMA);
    expect(problemOf(extractBlock(SCHEMA, new Set(), [], types, newBlock()))).toEqual({
      code: 'empty',
    });
    expect(
      problemOf(extractBlock(SCHEMA, new Set(['price', 'two']), [], types, newBlock())),
    ).toEqual({ code: 'notAllowed', nodeId: 'price', kind: 'cellRef' });
    const noted = schemaOf(
      [...SCHEMA.nodes, node('note', 'comment', { text: 'why' })],
      [...SCHEMA.edges],
    );
    expect(problemOf(extractBlock(noted, new Set(['note']), [], types, newBlock()))).toEqual({
      code: 'noOutput',
    });
  });

  it('refuses a selection a path leaves and comes back into', () => {
    const chain = schemaOf(
      [
        node('k', 'constant', { value: num('1') }),
        node('a', 'ifEmpty', {}),
        node('b', 'ifEmpty', {}),
        node('c', 'ifEmpty', {}),
      ],
      [
        edge('k', 'value', 'a', 'value'),
        edge('a', 'value', 'b', 'value'),
        edge('b', 'value', 'c', 'value'),
      ],
    );
    expect(
      problemOf(extractBlock(chain, new Set(['a', 'c']), [], typesOf(chain), newBlock())),
    ).toEqual({ code: 'loop' });
  });

  it('refuses a selection that would change which node gives the cell its value', () => {
    // `double` gives the value; `aside` is another sink, fed from the selection.
    const forked = schemaOf(
      [
        ...SCHEMA.nodes.filter((inner) => inner.id !== 'add'),
        node('aside', 'convert', { to: 'text' }),
      ],
      [...SCHEMA.edges.slice(0, 2), edge('two', 'value', 'aside', 'value')],
    );
    expect(schemaOutline(forked).valueNode).toBe('double');
    expect(
      problemOf(extractBlock(forked, new Set(['two', 'double']), [], typesOf(forked), newBlock())),
    ).toEqual({ code: 'changesValue' });
  });

  it('refuses a new version that uses its own block', () => {
    const using = first.schema;
    const problem = problemOf(
      extractBlock(using, new Set([first.nodeId]), [first.to], typesOf(using, [first.to]), {
        kind: 'version',
        blockId: first.to.id,
      }),
    );
    expect(problem).toEqual({
      code: 'invalid',
      problem: { code: 'BlockCycle', cycle: ['b1', 'b1'] },
    });
  });

  it('says every problem in words', () => {
    const problems: ExtractProblem[] = [
      { code: 'empty' },
      { code: 'notAllowed', nodeId: 'price', kind: 'cellRef' },
      { code: 'noOutput' },
      { code: 'tooManyPorts', max: 20 },
      { code: 'loop' },
      { code: 'changesValue' },
      { code: 'invalid', problem: { code: 'VersionsChanged' } },
    ];
    const texts = problems.map((problem) => describeExtractProblem(problem, sampleWorkbook, t));
    expect(new Set(texts).size).toBe(problems.length);
    expect(texts[1]).toBe(
      t('schema.saveBlock.notAllowed', { node: 'price', kind: t('schema.kind.cellRef') }),
    );
    expect(texts.every((text) => !text.includes('{'))).toBe(true);
  });

  it('saves the block with one operation the engine applies', () => {
    const maker = { identity: counterIdentity(), newId: () => 'unused' };
    const operation = saveBlockOperation(maker, null, first.to);
    expect(operation).toMatchObject({
      id: 'op-1',
      kind: 'setCustomBlock',
      blockId: 'b1',
      from: null,
    });
    const result = applyOperation(sampleWorkbook, operation);
    expect(result.ok && result.workbook.customBlocks).toEqual([first.to]);
  });
});

describe('using, upgrading and unpacking blocks', () => {
  const version2 = CustomBlockVersion.parse({
    ...first.to.versions[0],
    version: 2,
    outputs: [{ key: 'result', type: 'any', source: { nodeId: 'add', port: 'value' } }],
  });
  const twoVersions = CustomBlock.parse({
    ...first.to,
    versions: [...first.to.versions, version2],
  });

  it('adds a node for a block’s latest version, with its ports', () => {
    expect(latestVersion(twoVersions)).toBe(2);
    expect(blockNode(SCHEMA, twoVersions)).toMatchObject({
      id: 'customBlock-1',
      config: { blockId: 'b1', version: 2 },
      inputs: [{ key: 'in1', type: 'number' }],
      outputs: [{ key: 'result', type: 'any' }],
    });
  });

  it('finds a node’s block and version', () => {
    const blockUse = first.schema.nodes[1];
    if (blockUse === undefined) throw new Error('no node');
    expect(blockOfNode(blockUse, [twoVersions])?.version?.version).toBe(1);
    expect(blockOfNode(blockUse, [])).toBeUndefined();
    expect(blockOfNode(PRICE, [twoVersions])).toBeUndefined();
  });

  it('upgrades a node to the latest version, dropping edges to ports that are gone', () => {
    const fed = schemaOf(
      [...first.schema.nodes, node('after', 'ifEmpty', {})],
      [...first.schema.edges, edge(first.nodeId, 'value', 'after', 'value')],
    );
    const upgraded = upgradeNode(fed, first.nodeId, [twoVersions]);
    expect(upgraded?.dropped).toBe(1);
    expect(upgraded?.schema.nodes[1]).toMatchObject({
      config: { version: 2 },
      outputs: [{ key: 'result', type: 'any' }],
    });
    expect(upgraded?.schema.edges).toEqual([edge('price', 'value', first.nodeId, 'in1')]);
    expect(upgradeNode(fed, 'price', [twoVersions])).toBeUndefined();
  });

  it('unpacks a node into its block’s nodes, wired as before, with the same value', () => {
    const unpacked = unpackNode(first.schema, first.nodeId, [first.to]);
    if (!unpacked.ok) throw new Error(unpacked.reason);
    expect(unpacked.nodeIds).toEqual(['two', 'double', 'add']);
    expect(unpacked.schema.nodes.map((inner) => inner.id)).toEqual([
      'price',
      'two',
      'double',
      'add',
    ]);
    expect(unpacked.schema.edges).toEqual(expect.arrayContaining(SCHEMA.edges));
    expect(unpacked.schema.edges).toHaveLength(SCHEMA.edges.length);
    expect(run(unpacked.schema).value).toEqual(num('15'));
  });

  it('gives unpacked nodes new IDs where the schema already has theirs', () => {
    const crowded = schemaOf(
      [...first.schema.nodes, node('two', 'constant', { value: num('7') })],
      first.schema.edges,
    );
    const unpacked = unpackNode(crowded, first.nodeId, [first.to]);
    if (!unpacked.ok) throw new Error(unpacked.reason);
    expect(unpacked.nodeIds).toEqual(['two-2', 'double', 'add']);
    expect(unpacked.schema.edges).toContainEqual(edge('two-2', 'value', 'double', 'right'));
    expect(run(unpacked.schema).value).toEqual(num('15'));
  });

  it('feeds what a block output fed from that output’s source when unpacking', () => {
    const part = saved(
      extractBlock(SCHEMA, new Set(['two', 'double']), [], typesOf(SCHEMA), newBlock()),
    );
    const unpacked = unpackNode(part.schema, part.nodeId, [part.to]);
    if (!unpacked.ok) throw new Error(unpacked.reason);
    expect(unpacked.schema.edges).toEqual(expect.arrayContaining(SCHEMA.edges));
    expect(unpacked.schema.edges).toHaveLength(SCHEMA.edges.length);
    expect(run(unpacked.schema).value).toEqual(num('15'));
  });

  it('never gives two unpacked nodes the same new ID', () => {
    const block = CustomBlock.parse({
      id: 'pair',
      name: 'Pair',
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'two-2', port: 'value' } }],
          body: {
            schemaVersion: 1,
            nodes: [node('two', 'constant', { value: num('1') }), node('two-2', 'ifEmpty', {})],
            edges: [edge('two', 'value', 'two-2', 'value')],
          },
        },
      ],
    });
    const using = schemaOf(
      [
        node('two', 'constant', { value: num('7') }),
        SchemaNode.parse({
          id: 'uses',
          kind: 'customBlock',
          kindVersion: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any' }],
          config: { blockId: 'pair' },
        }),
      ],
      [],
    );
    const unpacked = unpackNode(using, 'uses', [block]);
    if (!unpacked.ok) throw new Error(unpacked.reason);
    expect(unpacked.nodeIds).toEqual(['two-2', 'two-2-2']);
    expect(unpacked.schema.edges).toEqual([edge('two-2', 'value', 'two-2-2', 'value')]);
  });

  it('cannot unpack a block the workbook does not have', () => {
    expect(unpackNode(first.schema, first.nodeId, [])).toEqual({ ok: false, reason: 'unknown' });
  });
});
