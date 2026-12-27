import { CellSchema, Workbook, maxDepth } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { staticCheckPassed, staticSchemaCheck } from './static-check.js';

// One table: Name (text) and Price (number), row r1; name1 = "Tea", price1 = 2.
const BOOK = Workbook.parse({
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: 1,
  revision: 1,
  tables: [
    {
      id: 't1',
      name: 'Items',
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      columns: [
        { id: 'name', name: 'Name', type: 'text', width: 100 },
        { id: 'price', name: 'Price', type: 'number', width: 100 },
      ],
      rows: [{ id: 'r1' }],
      cells: [
        { id: 'name1', rowId: 'r1', columnId: 'name', value: { type: 'text', value: 'Tea' } },
        { id: 'price1', rowId: 'r1', columnId: 'price', value: { type: 'number', value: '2' } },
      ],
    },
  ],
});

const node = (id: string, kind: string, config: unknown) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config,
});
const ref = (id: string, cellId: string) =>
  node(id, 'cellRef', { ref: { kind: 'cell', id: cellId, label: cellId } });
const one = (id: string) => node(id, 'constant', { value: { type: 'number', value: '1' } });
const math = (id: string) => node(id, 'math', { op: 'add' });
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
const schemaOf = (nodes: unknown[], edges: unknown[] = []): CellSchema =>
  CellSchema.parse({ schemaVersion: 1, nodes, edges });

describe('staticSchemaCheck', () => {
  it('passes a schema whose types match', () => {
    const check = staticSchemaCheck(
      BOOK,
      schemaOf(
        [ref('p', 'price1'), one('o'), math('m')],
        [edge('p', 'value', 'm', 'left'), edge('o', 'value', 'm', 'right')],
      ),
    );
    expect(check).toMatchObject({ cycles: [], mismatches: [], errors: [], depth: 0 });
    expect(staticCheckPassed(check)).toBe(true);
  });

  it('reports a text column feeding a math input, with the types', () => {
    const check = staticSchemaCheck(
      BOOK,
      schemaOf(
        [ref('n', 'name1'), one('o'), math('m')],
        [edge('n', 'value', 'm', 'left'), edge('o', 'value', 'm', 'right')],
      ),
    );
    expect(check.mismatches).toHaveLength(1);
    expect(check.mismatches[0]).toMatchObject({
      path: [],
      from: { nodeId: 'n', port: 'value' },
      to: { nodeId: 'm', port: 'left' },
      produced: ['text'],
    });
    expect(staticCheckPassed(check)).toBe(false);
  });

  it('reports a node cycle', () => {
    const check = staticSchemaCheck(
      BOOK,
      schemaOf(
        [math('a'), math('b')],
        [edge('a', 'value', 'b', 'left'), edge('b', 'value', 'a', 'left')],
      ),
    );
    expect(check.cycles).toHaveLength(1);
    expect(check.cycles[0]?.path).toEqual([]);
    expect(staticCheckPassed(check)).toBe(false);
  });

  it('reports edges to unknown nodes and ports as structural errors', () => {
    const check = staticSchemaCheck(
      BOOK,
      schemaOf(
        [one('o'), math('m')],
        [edge('ghost', 'value', 'm', 'left'), edge('o', 'nope', 'm', 'right')],
      ),
    );
    expect(check.errors.map(({ error }) => error.code)).toEqual(['InvalidSchema', 'InvalidSchema']);
    expect(
      check.errors.map(({ error }) => (error.code === 'InvalidSchema' ? error.reason : null)),
    ).toEqual(['unknownNode', 'unknownPort']);
    expect(staticCheckPassed(check)).toBe(false);
  });

  it('reports structural errors inside repeat bodies with their path', () => {
    const body = {
      schemaVersion: 1,
      nodes: [math('inner')],
      edges: [edge('ghost', 'value', 'inner', 'left')],
    };
    const check = staticSchemaCheck(
      BOOK,
      schemaOf([node('loop', 'repeat', { iterations: 2, body })]),
    );
    expect(check.depth).toBe(1);
    expect(check.errors).toEqual([expect.objectContaining({ path: ['loop'] }) as unknown]);
  });

  it('flags bodies nested deeper than maxDepth', () => {
    let body: unknown = { schemaVersion: 1, nodes: [one('leaf')], edges: [] };
    for (let level = 0; level <= maxDepth; level += 1) {
      body = {
        schemaVersion: 1,
        nodes: [node(`l${String(level)}`, 'repeat', { iterations: 1, body })],
        edges: [],
      };
    }
    const check = staticSchemaCheck(BOOK, CellSchema.parse(body));
    expect(check.depth).toBe(maxDepth + 1);
    expect(check.tooDeep).toBe(true);
    expect(staticCheckPassed(check)).toBe(false);
  });
});
