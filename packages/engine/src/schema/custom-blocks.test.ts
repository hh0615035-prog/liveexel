import {
  CELL_SCHEMA_VERSION,
  CellSchema,
  CustomBlock,
  Workbook,
  type CellValue,
  type CustomBlockVersion,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  blockCycle,
  blockUserOf,
  blockUsesOf,
  blocksUsedBy,
  customBlockProblem,
} from './custom-blocks.js';
import { schemaOutline } from './compile.js';
import { defaultEvaluationLimits, evaluateSchema } from './evaluate.js';
import type { EvaluationLimits, EvaluationResult } from './types.js';

// ---- fixtures ----------------------------------------------------------------------------

const NOW = '2026-12-22T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });

const node = (id: string, kind: string, config: unknown) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config,
});
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
const schemaOf = (nodes: unknown[], edges: unknown[] = []): CellSchema =>
  CellSchema.parse({ schemaVersion: CELL_SCHEMA_VERSION, nodes, edges });
const use = (id: string, blockId: string, version?: number) =>
  node(id, 'customBlock', version === undefined ? { blockId } : { blockId, version });

/** x × factor: version 1 doubles, version 2 triples. */
const scale = (version: number, factor: string) => ({
  version,
  inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'times', port: 'left' }] }],
  outputs: [{ key: 'value', type: 'number', source: { nodeId: 'times', port: 'value' } }],
  body: {
    schemaVersion: CELL_SCHEMA_VERSION,
    nodes: [
      node('factor', 'constant', { value: num(factor) }),
      node('times', 'math', { op: 'multiply' }),
    ],
    edges: [edge('factor', 'value', 'times', 'right')],
  },
});
const SCALE = CustomBlock.parse({
  id: 'scale',
  name: 'Scale',
  versions: [scale(1, '2'), scale(2, '3')],
});

/** Uses `scale` twice: (x × 2) × 2, with a second output passing x on. */
const QUAD = CustomBlock.parse({
  id: 'quad',
  name: 'Quadruple',
  versions: [
    {
      version: 1,
      inputs: [
        {
          key: 'x',
          type: 'any',
          targets: [
            { nodeId: 'first', port: 'x' },
            { nodeId: 'same', port: 'value' },
          ],
        },
      ],
      outputs: [
        { key: 'value', type: 'number', source: { nodeId: 'second', port: 'value' } },
        { key: 'input', type: 'any', source: { nodeId: 'same', port: 'value' } },
      ],
      body: {
        schemaVersion: CELL_SCHEMA_VERSION,
        nodes: [use('first', 'scale', 1), use('second', 'scale', 1), node('same', 'ifEmpty', {})],
        edges: [edge('first', 'value', 'second', 'x')],
      },
    },
  ],
});

const LIBRARY = [SCALE, QUAD];

const limits = (overrides: Partial<EvaluationLimits> = {}): EvaluationLimits => ({
  ...defaultEvaluationLimits(() => 0),
  ...overrides,
});

const run = (
  schema: CellSchema,
  blocks: readonly CustomBlock[] = LIBRARY,
  overrides: Partial<EvaluationLimits> = {},
): EvaluationResult =>
  evaluateSchema(schema, { cells: {}, now: NOW, blocks }, {}, limits(overrides));

/** constant x, fed to a node `uses` of block `blockId` (declaring the ports editors give it). */
const using = (x: CellValue, blockId: string, version?: number) =>
  schemaOf(
    [
      node('x', 'constant', { value: x }),
      {
        ...use('uses', blockId, version),
        inputs: [{ key: 'x', type: 'any' }],
        outputs: [{ key: 'value', type: 'any' }],
      },
    ],
    [edge('x', 'value', 'uses', 'x')],
  );

// ---- evaluation -----------------------------------------------------------------------------

describe('expanding custom blocks', () => {
  it('runs the version a node uses, with its inputs fed in', () => {
    expect(run(using(num('5'), 'scale', 1)).value).toEqual(num('10'));
    expect(run(using(num('5'), 'scale', 2)).value).toEqual(num('15'));
    expect(run(using(num('5'), 'scale')).value).toEqual(num('10'));
  });

  it('expands blocks inside blocks, and gives every output', () => {
    const result = run(using(num('5'), 'quad'));
    expect(result.value).toEqual(num('20'));
    const last = result.trace.at(-1);
    expect(last).toMatchObject({ nodeId: 'uses', kind: 'customBlock', scope: [] });
    expect(last?.outputs).toEqual({ value: num('20'), input: num('5') });
  });

  it('traces body nodes inside their block, and counts them as steps and depth', () => {
    const result = run(using(num('5'), 'quad'));
    // x, uses; inside quad: first (factor, times), second (factor, times), same.
    expect(result.budgetUsed.steps).toBe(2 + 3 + 2 * 2);
    expect(result.budgetUsed.depth).toBe(2);
    const times = result.trace.find(
      (entry) => entry.nodeId === 'times' && entry.scope.at(-1)?.nodeId === 'first',
    );
    expect(times?.scope).toEqual([
      { nodeId: 'uses', iteration: 0 },
      { nodeId: 'first', iteration: 0 },
    ]);
  });

  it('stops on the step budget inside a block', () => {
    const result = run(using(num('5'), 'quad'), LIBRARY, { maxSteps: 4 });
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'BUDGET_EXCEEDED', limit: 'steps', max: 4, used: 5 }),
    ]);
    expect(result.value).toEqual({ type: 'empty' });
  });

  it('stops on the depth budget for blocks nested too deep', () => {
    const result = run(using(num('5'), 'quad'), LIBRARY, { maxDepth: 1 });
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'BUDGET_EXCEEDED', limit: 'depth', max: 1, used: 2 }),
    ]);
  });

  it('refuses an input of another type, and lets Empty through', () => {
    const wrong = run(using(text('five'), 'scale', 1));
    expect(wrong.errors).toEqual([
      {
        code: 'TypeMismatch',
        nodeId: 'uses',
        port: 'x',
        expected: ['number'],
        actual: 'text',
        scope: [],
      },
    ]);
    expect(run(using({ type: 'empty' }, 'scale', 1)).value).toEqual({ type: 'empty' });
  });

  it('reports a block or version the workbook does not have', () => {
    expect(run(using(num('1'), 'scale', 3)).errors).toEqual([
      { code: 'UnknownBlock', nodeId: 'uses', blockId: 'scale', version: 3, scope: [] },
    ]);
    // Inside quad both uses of scale miss it, and so does the port the edge between them reads.
    const inner = run(using(num('1'), 'quad'), [QUAD]).errors.map((error) => [
      error.code,
      'nodeId' in error ? error.nodeId : undefined,
    ]);
    expect(inner).toEqual([
      ['UnknownBlock', 'first'],
      ['UnknownBlock', 'second'],
      ['InvalidSchema', 'first'],
    ]);
  });

  it('stops a block that uses itself (from a library not saved through the rules)', () => {
    const loop = CustomBlock.parse({
      id: 'loop',
      name: 'Loop',
      versions: [
        {
          version: 1,
          inputs: [{ key: 'x', type: 'any', targets: [{ nodeId: 'again', port: 'x' }] }],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'again', port: 'value' } }],
          body: {
            schemaVersion: CELL_SCHEMA_VERSION,
            nodes: [use('again', 'loop', 1)],
            edges: [],
          },
        },
      ],
    });
    const result = run(using(num('1'), 'loop'), [loop]);
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'RecursiveBlock', nodeId: 'again', cycle: ['loop', 'loop'] }),
    ]);
  });

  it('refuses cell reads inside a block', () => {
    const reader = CustomBlock.parse({
      id: 'reader',
      name: 'Reader',
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'read', port: 'value' } }],
          body: {
            schemaVersion: CELL_SCHEMA_VERSION,
            nodes: [node('read', 'cellRef', { ref: { kind: 'cell', id: 'A1', label: 'A1' } })],
            edges: [],
          },
        },
      ],
    });
    const result = run(schemaOf([use('uses', 'reader')]), [reader]);
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'InvalidSchema', reason: 'cellRefInBlock', nodeId: 'read' }),
    ]);
  });
});

// ---- references and rules -------------------------------------------------------------------

describe('what a schema uses', () => {
  it('lists customBlock nodes, loop bodies included', () => {
    const schema = schemaOf([
      use('a', 'scale', 2),
      node('loop', 'repeat', {
        iterations: 2,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [use('b', 'quad')], edges: [] },
      }),
    ]);
    expect(blockUsesOf(schema)).toEqual([
      { nodeId: 'a', blockId: 'scale', version: 2 },
      { nodeId: 'b', blockId: 'quad', version: 1 },
    ]);
  });

  it('gives the blocks a schema needs, through the blocks it uses', () => {
    expect(blocksUsedBy(LIBRARY, using(num('1'), 'quad')).map((block) => block.id)).toEqual([
      'scale',
      'quad',
    ]);
    expect(blocksUsedBy(LIBRARY, using(num('1'), 'scale')).map((block) => block.id)).toEqual([
      'scale',
    ]);
    expect(blocksUsedBy([QUAD], using(num('1'), 'quad')).map((block) => block.id)).toEqual([
      'quad',
    ]);
  });
});

const withVersion = (block: CustomBlock, version: unknown): CustomBlock =>
  CustomBlock.parse({ ...block, versions: [...block.versions, version] });

describe('saving a block', () => {
  it('accepts a new block and new versions after the saved ones', () => {
    expect(customBlockProblem([], null, SCALE)).toBeUndefined();
    expect(customBlockProblem([SCALE], SCALE, withVersion(SCALE, scale(3, '4')))).toBeUndefined();
    expect(customBlockProblem([SCALE], null, QUAD)).toBeUndefined();
  });

  it('refuses changing a saved version, and lets the last ones go (whether unused is apart)', () => {
    const changed = CustomBlock.parse({ ...SCALE, versions: [scale(1, '9'), scale(2, '3')] });
    expect(customBlockProblem([SCALE], SCALE, changed)).toEqual({ code: 'VersionsChanged' });
    const dropped = CustomBlock.parse({ ...SCALE, versions: [scale(1, '2')] });
    expect(customBlockProblem([SCALE], SCALE, dropped)).toBeUndefined();
    const replaced = CustomBlock.parse({ ...SCALE, versions: [scale(1, '7')] });
    expect(customBlockProblem([SCALE], SCALE, replaced)).toEqual({ code: 'VersionsChanged' });
  });

  it('refuses a block that uses itself, directly or through another block', () => {
    const direct = withVersion(SCALE, {
      ...scale(3, '2'),
      body: {
        schemaVersion: CELL_SCHEMA_VERSION,
        nodes: [use('times', 'scale', 1)],
        edges: [],
      },
      inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'times', port: 'x' }] }],
    });
    expect(customBlockProblem(LIBRARY, SCALE, direct)).toEqual({
      code: 'BlockCycle',
      cycle: ['scale', 'scale'],
    });
    // scale v3 uses quad, which uses scale.
    const indirect = withVersion(SCALE, {
      ...scale(3, '2'),
      body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [use('times', 'quad')], edges: [] },
      inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'times', port: 'x' }] }],
    });
    expect(customBlockProblem(LIBRARY, SCALE, indirect)).toEqual({
      code: 'BlockCycle',
      cycle: ['scale', 'quad', 'scale'],
    });
    expect(blockCycle(LIBRARY, QUAD)).toBeUndefined();
  });

  it('refuses a body a block may not hold', () => {
    const body = (nodes: unknown[]) => ({
      version: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'any', source: { nodeId: 'n', port: 'value' } }],
      body: { schemaVersion: CELL_SCHEMA_VERSION, nodes, edges: [] },
    });
    const blockWith = (nodes: unknown[]) =>
      CustomBlock.parse({ id: 'bad', name: 'Bad', versions: [body(nodes)] });
    const reason = (nodes: unknown[]) => {
      const problem = customBlockProblem(LIBRARY, null, blockWith(nodes));
      return problem?.code === 'InvalidBody' && problem.error.code === 'InvalidSchema'
        ? problem.error.reason
        : problem?.code;
    };
    expect(reason([node('n', 'cellRef', { ref: { kind: 'cell', id: 'A1', label: 'A1' } })])).toBe(
      'cellRefInBlock',
    );
    expect(reason([node('n', 'bodyInput', { source: 'index' })])).toBe('bodyInputOutsideBody');
    expect(
      reason([node('n', 'httpGet', { urlTemplate: 'https://example.com', cacheTtlSeconds: 1 })]),
    ).toBe('externalInBody');
    expect(
      reason([
        node('n', 'repeat', {
          iterations: 1,
          body: {
            schemaVersion: CELL_SCHEMA_VERSION,
            nodes: [node('deep', 'cellRef', { ref: { kind: 'cell', id: 'A1', label: 'A1' } })],
            edges: [],
          },
        }),
      ]),
    ).toBe('cellRefInBlock');
    const unknown = customBlockProblem(LIBRARY, null, blockWith([use('n', 'nowhere')]));
    expect(unknown).toMatchObject({ code: 'InvalidBody', error: { code: 'UnknownBlock' } });
    expect(reason([node('n', 'constant', { value: num('1') })])).toBeUndefined();
  });

  it('refuses inputs and outputs that do not meet the body’s ports', () => {
    const version = (extra: Partial<CustomBlockVersion> | Record<string, unknown>) => ({
      ...scale(1, '2'),
      ...extra,
    });
    const problem = (extra: Record<string, unknown>) =>
      customBlockProblem(
        [],
        null,
        CustomBlock.parse({ id: 'b', name: 'B', versions: [version(extra)] }),
      );
    expect(
      problem({
        inputs: [{ key: 'x', type: 'any', targets: [{ nodeId: 'times', port: 'nope' }] }],
      }),
    ).toEqual({ code: 'InvalidPort', version: 1, port: 'x', reason: 'unknownTarget' });
    expect(
      problem({ inputs: [{ key: 'x', type: 'any', targets: [{ nodeId: 'gone', port: 'left' }] }] }),
    ).toEqual({ code: 'InvalidPort', version: 1, port: 'x', reason: 'unknownTarget' });
    expect(
      problem({
        inputs: [{ key: 'x', type: 'any', targets: [{ nodeId: 'times', port: 'right' }] }],
      }),
    ).toEqual({ code: 'InvalidPort', version: 1, port: 'x', reason: 'targetFed' });
    expect(
      problem({
        inputs: [
          { key: 'x', type: 'any', targets: [{ nodeId: 'times', port: 'left' }] },
          { key: 'y', type: 'any', targets: [{ nodeId: 'times', port: 'left' }] },
        ],
      }),
    ).toEqual({ code: 'InvalidPort', version: 1, port: 'y', reason: 'targetFed' });
    expect(
      problem({
        outputs: [{ key: 'value', type: 'any', source: { nodeId: 'times', port: 'left' } }],
      }),
    ).toEqual({ code: 'InvalidPort', version: 1, port: 'value', reason: 'unknownSource' });
  });
});

describe('schemaOutline', () => {
  it('gives the value node, which a custom block node can be, and whether there is a loop', () => {
    expect(schemaOutline(using(num('1'), 'scale'), LIBRARY)).toEqual({
      valueNode: 'uses',
      loop: false,
    });
    // Without the library the block node has only its declared ports.
    expect(schemaOutline(schemaOf([use('uses', 'scale')]))).toEqual({
      valueNode: undefined,
      loop: false,
    });
    const loop = schemaOf(
      [node('a', 'ifEmpty', {}), node('b', 'ifEmpty', {})],
      [edge('a', 'value', 'b', 'value'), edge('b', 'value', 'a', 'value')],
    );
    expect(schemaOutline(loop)).toEqual({ valueNode: undefined, loop: true });
  });
});

describe('what uses a block', () => {
  const bookWith = (schema: CellSchema | undefined, blocks: readonly CustomBlock[]) =>
    Workbook.parse({
      id: 'wb',
      workspaceId: 'ws',
      name: 'Book',
      schemaVersion: 1,
      revision: 1,
      customBlocks: blocks,
      tables: [
        {
          id: 't',
          name: 'T',
          position: { x: 0, y: 0 },
          size: { width: 100, height: 100 },
          columns: [{ id: 'c', name: 'C', type: 'number', width: 80 }],
          rows: [{ id: 'r' }],
          cells: [
            { id: 'cell', rowId: 'r', columnId: 'c', value: num('1'), ...(schema && { schema }) },
          ],
        },
      ],
    });

  it('finds the cell or block using it, from a version on', () => {
    expect(blockUserOf(bookWith(using(num('1'), 'scale', 2), [SCALE]), SCALE.id)).toEqual({
      kind: 'cell',
      cellId: 'cell',
    });
    expect(
      blockUserOf(bookWith(using(num('1'), 'scale', 1), [SCALE]), SCALE.id, 2),
    ).toBeUndefined();
    expect(blockUserOf(bookWith(undefined, LIBRARY), SCALE.id)).toEqual({
      kind: 'block',
      blockId: 'quad',
    });
    expect(blockUserOf(bookWith(undefined, LIBRARY), SCALE.id, 2)).toBeUndefined();
    expect(blockUserOf(bookWith(undefined, LIBRARY), QUAD.id)).toBeUndefined();
  });
});
