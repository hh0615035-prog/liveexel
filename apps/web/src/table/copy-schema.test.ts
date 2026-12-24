import { CellSchema, Workbook, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { createInternalClipboard } from '../clipboard/internal-clipboard.js';
import { SCHEMA_CLIP_FORMAT, copyWithSchema, type SchemaClip } from './copy-schema.js';
import { tableModelOf } from './table-model.js';

const num = (value: string): CellValue => ({ type: 'number', value });
const node = (id: string, kind: string, config: object) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config,
});
const body = (nodes: object[]) => ({ schemaVersion: 1, nodes, edges: [] });
const block = (id: string, uses?: string) => ({
  id,
  name: `Block ${id}`,
  versions: [
    {
      version: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'any', source: { nodeId: 'k', port: 'value' } }],
      body: body([
        node('k', 'constant', { value: num('1') }),
        ...(uses === undefined ? [] : [node('inner', 'customBlock', { blockId: uses })]),
      ]),
    },
  ],
});
const API = { urlTemplate: 'https://example.com/rate', cacheTtlSeconds: 60 };

// Row r1: a1 calls an API with a secret, inside a repeat too; b1 uses block outer (which uses
// inner). Row r2: a2 is a plain value; b2 is empty. Block unused is in the library but not used.
const workbook = Workbook.parse({
  id: 'wb',
  workspaceId: 'ws',
  name: 'Book',
  schemaVersion: 1,
  revision: 3,
  customBlocks: [block('unused'), block('inner'), block('outer', 'inner')],
  tables: [
    {
      id: 't',
      name: 'Rates',
      position: { x: 0, y: 0 },
      size: { width: 300, height: 200 },
      columns: [
        { id: 'a', name: 'A', type: 'number', width: 80 },
        { id: 'b', name: 'B', type: 'number', width: 80 },
      ],
      rows: [{ id: 'r1' }, { id: 'r2' }],
      cells: [
        {
          id: 'a1',
          rowId: 'r1',
          columnId: 'a',
          value: num('3'),
          schema: body([
            node('rate', 'httpGet', { ...API, secretRef: 'vault-key-1' }),
            node('loop', 'repeat', {
              iterations: 1,
              body: body([node('deep', 'httpGet', { ...API, secretRef: 'vault-key-2' })]),
            }),
            node('open', 'httpGet', API),
          ]),
        },
        {
          id: 'b1',
          rowId: 'r1',
          columnId: 'b',
          value: num('1'),
          schema: body([node('use', 'customBlock', { blockId: 'outer' })]),
        },
        { id: 'a2', rowId: 'r2', columnId: 'a', value: num('7') },
      ],
    },
  ],
});
const table = workbook.tables[0];
if (table === undefined) throw new Error('no table');
const model = tableModelOf(table);
const ALL = { top: 0, left: 0, bottom: 1, right: 1 };

describe('copyWithSchema', () => {
  const copy = copyWithSchema(workbook, model, ALL);

  it('copies the stored cells of the range with their IDs, values and schemas', () => {
    expect(copy.clip).toMatchObject({ format: SCHEMA_CLIP_FORMAT, version: 1, tableId: 't' });
    expect(copy.clip.cells.map((cell) => [cell.cellId, cell.rowId, cell.columnId])).toEqual([
      ['a1', 'r1', 'a'],
      ['b1', 'r1', 'b'],
      ['a2', 'r2', 'a'],
    ]);
    expect(copy.clip.cells[1]?.schema).toEqual(table.cells[1]?.schema);
    expect(copy.clip.cells[2]).toEqual({
      cellId: 'a2',
      rowId: 'r2',
      columnId: 'a',
      value: num('7'),
    });
  });

  it('takes every secretRef out, marks the blocks that need a secret, and counts them', () => {
    expect(copy.text).not.toContain('vault-key');
    expect(copy.needsSecret).toBe(2);
    expect(copy.clip.cells[0]?.needsSecret).toEqual(['rate', 'deep']);
    const schema = CellSchema.parse(copy.clip.cells[0]?.schema);
    expect(schema.nodes.map((inner) => inner.id)).toEqual(['rate', 'loop', 'open']);
    expect(schema.nodes[0]).toMatchObject({ config: { needsSecret: true } });
    expect(schema.nodes[2]?.config).toEqual(API);
    // The workbook keeps its secrets.
    expect(JSON.stringify(workbook)).toContain('vault-key-1');
  });

  it('brings the custom blocks the schemas use, through other blocks, and no others', () => {
    expect(copy.clip.blocks.map((entry) => entry.id)).toEqual(['inner', 'outer']);
  });

  it('is JSON that reads back as the clip', () => {
    expect(JSON.parse(copy.text) as SchemaClip).toEqual(copy.clip);
  });

  it('copies only the range, and nothing from empty positions', () => {
    const one = copyWithSchema(workbook, model, { top: 1, left: 1, bottom: 1, right: 1 });
    expect(one.clip.cells).toEqual([]);
    expect(one.clip.blocks).toEqual([]);
    expect(one.needsSecret).toBe(0);
  });
});

describe('the internal clipboard', () => {
  it('keeps the text written last, in memory', () => {
    const clipboard = createInternalClipboard();
    expect(clipboard.read()).toBeUndefined();
    clipboard.write('first');
    clipboard.write('second');
    expect(clipboard.read()).toBe('second');
    expect(createInternalClipboard().read()).toBeUndefined();
  });
});
