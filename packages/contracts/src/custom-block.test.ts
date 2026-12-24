import { describe, expect, it } from 'vitest';
import { CELL_SCHEMA_VERSION, SchemaNode } from './cell-schema.js';
import {
  CustomBlock,
  CustomBlockVersion,
  findBlockVersion,
  versionOfNode,
} from './custom-block.js';
import {
  maxCustomBlockPorts,
  maxCustomBlockVersions,
  maxCustomBlocksPerWorkbook,
} from './limits.js';
import { Operation } from './operation.js';
import { Workbook } from './workbook.js';

const body = {
  schemaVersion: CELL_SCHEMA_VERSION,
  nodes: [
    {
      id: 'double',
      kind: 'math',
      kindVersion: 1,
      inputs: [],
      outputs: [],
      config: { op: 'multiply' },
    },
  ],
  edges: [],
};

const version = (number: number, extra: Record<string, unknown> = {}) => ({
  version: number,
  inputs: [{ key: 'x', type: 'number', targets: [{ nodeId: 'double', port: 'left' }] }],
  outputs: [{ key: 'value', type: 'number', source: { nodeId: 'double', port: 'value' } }],
  body,
  ...extra,
});

const block = (versions: unknown[] = [version(1)]) => ({
  id: 'blk_double',
  name: 'Double',
  versions,
});

describe('CustomBlock', () => {
  it('accepts a block with typed inputs and outputs', () => {
    expect(CustomBlock.safeParse(block()).success).toBe(true);
    expect(CustomBlock.safeParse(block([version(1), version(2)])).success).toBe(true);
  });

  it.each([
    ['no versions', block([])],
    ['versions not numbered from 1', block([version(2)])],
    ['versions out of order', block([version(1), version(3)])],
    ['an empty name', { ...block(), name: '' }],
    ['an unknown field', { ...block(), owner: 'me' }],
    [
      'too many versions',
      block(Array.from({ length: maxCustomBlockVersions + 1 }, (_, i) => version(i + 1))),
    ],
  ])('rejects %s', (_name, value) => {
    expect(CustomBlock.safeParse(value).success).toBe(false);
  });

  it.each([
    ['no outputs', version(1, { outputs: [] })],
    [
      'a repeated input key',
      version(1, {
        inputs: [
          { key: 'x', type: 'number', targets: [{ nodeId: 'double', port: 'left' }] },
          { key: 'x', type: 'number', targets: [{ nodeId: 'double', port: 'right' }] },
        ],
      }),
    ],
    [
      'a repeated output key',
      version(1, {
        outputs: [
          { key: 'value', type: 'number', source: { nodeId: 'double', port: 'value' } },
          { key: 'value', type: 'any', source: { nodeId: 'double', port: 'value' } },
        ],
      }),
    ],
    [
      'an input feeding nothing',
      version(1, { inputs: [{ key: 'x', type: 'number', targets: [] }] }),
    ],
    [
      'a bad port type',
      version(1, {
        inputs: [{ key: 'x', type: 'date', targets: [{ nodeId: 'double', port: 'left' }] }],
      }),
    ],
    [
      'too many inputs',
      version(1, {
        inputs: Array.from({ length: maxCustomBlockPorts + 1 }, (_, i) => ({
          key: `in${i}`,
          type: 'any',
          targets: [{ nodeId: 'double', port: 'left' }],
        })),
      }),
    ],
  ])('rejects a version with %s', (_name, value) => {
    expect(CustomBlockVersion.safeParse(value).success).toBe(false);
  });

  it('finds a version, and reads a node without one as version 1', () => {
    const library = [CustomBlock.parse(block([version(1), version(2)]))];
    expect(findBlockVersion(library, 'blk_double', 2)?.version).toBe(2);
    expect(findBlockVersion(library, 'blk_double', 3)).toBeUndefined();
    expect(findBlockVersion(library, 'blk_other', 1)).toBeUndefined();
    expect(versionOfNode({})).toBe(1);
    expect(versionOfNode({ version: 4 })).toBe(4);
  });
});

describe('custom block nodes', () => {
  const node = (config: unknown) => ({
    id: 'use',
    kind: 'customBlock',
    kindVersion: 1,
    inputs: [],
    outputs: [],
    config,
  });

  it('pins the version it uses, and still opens nodes saved without one', () => {
    expect(SchemaNode.safeParse(node({ blockId: 'blk_double', version: 2 })).success).toBe(true);
    expect(SchemaNode.safeParse(node({ blockId: 'blk_double' })).success).toBe(true);
    expect(SchemaNode.safeParse(node({ blockId: 'blk_double', version: 0 })).success).toBe(false);
    expect(SchemaNode.safeParse(node({ blockId: 'blk_double', version: 1.5 })).success).toBe(false);
  });
});

describe('the workbook’s blocks', () => {
  const workbook = {
    id: 'wb',
    workspaceId: 'ws',
    name: 'Book',
    schemaVersion: 1,
    revision: 0,
    tables: [],
  };

  it('keeps blocks, and opens workbooks saved before blocks existed', () => {
    expect(Workbook.safeParse(workbook).success).toBe(true);
    expect(Workbook.safeParse({ ...workbook, customBlocks: [block()] }).success).toBe(true);
    expect(
      Workbook.safeParse({
        ...workbook,
        customBlocks: Array.from({ length: maxCustomBlocksPerWorkbook + 1 }, () => block()),
      }).success,
    ).toBe(false);
  });

  it('is changed by a setCustomBlock operation', () => {
    const base = { id: 'op1', at: '2026-01-01T00:00:00.000Z', kind: 'setCustomBlock' };
    expect(
      Operation.safeParse({ ...base, blockId: 'blk_double', from: null, to: block() }).success,
    ).toBe(true);
    expect(
      Operation.safeParse({ ...base, blockId: 'blk_double', from: block(), to: null }).success,
    ).toBe(true);
    expect(Operation.safeParse({ ...base, blockId: 'blk_double', from: null }).success).toBe(false);
  });
});
