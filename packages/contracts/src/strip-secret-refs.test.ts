import { describe, expect, it } from 'vitest';
import { CELL_SCHEMA_VERSION, CellSchema } from './cell-schema.js';
import {
  secretRefsOfWorkbook,
  stripSecretRefs,
  stripWorkbookSecretRefs,
} from './strip-secret-refs.js';
import { WORKBOOK_SCHEMA_VERSION, Workbook } from './workbook.js';

const httpGet = (id: string, secretRef?: string) => ({
  id,
  kind: 'httpGet',
  kindVersion: 1,
  inputs: [],
  outputs: [{ key: 'value', type: 'any' }],
  config: {
    urlTemplate: 'https://api.example.com/rate',
    cacheTtlSeconds: 60,
    ...(secretRef === undefined ? {} : { secretRef }),
  },
});

const schemaOf = (nodes: unknown[]) =>
  CellSchema.parse({ schemaVersion: CELL_SCHEMA_VERSION, nodes, edges: [] });

describe('stripSecretRefs', () => {
  const schema = schemaOf([
    httpGet('withSecret', 'sec_weather'),
    httpGet('open'),
    {
      id: 'loop',
      kind: 'repeat',
      kindVersion: 1,
      inputs: [],
      outputs: [],
      config: {
        iterations: 2,
        body: {
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [
            {
              id: 'inner',
              kind: 'map',
              kindVersion: 1,
              inputs: [],
              outputs: [],
              config: {
                body: {
                  schemaVersion: CELL_SCHEMA_VERSION,
                  nodes: [httpGet('deep', 'sec_deep')],
                  edges: [],
                },
              },
            },
          ],
          edges: [],
        },
      },
    },
  ]);
  const stripped = stripSecretRefs(schema);

  it('removes every secretRef, bodies included', () => {
    expect(JSON.stringify(stripped.schema)).not.toContain('secretRef');
    expect(JSON.stringify(stripped.schema)).not.toContain('sec_');
  });

  it('marks each block that lost one as needing a secret, and lists it', () => {
    expect(stripped.needsSecret).toEqual(['withSecret', 'deep']);
    const [first, second] = stripped.schema.nodes;
    expect(first?.kind === 'httpGet' && first.config.needsSecret).toBe(true);
    expect(second?.kind === 'httpGet' && second.config.needsSecret).toBeUndefined();
  });

  it('keeps IDs and the rest as they are, gives a valid schema, and leaves the input alone', () => {
    expect(CellSchema.safeParse(stripped.schema).success).toBe(true);
    expect(stripped.schema.nodes.map((node) => node.id)).toEqual(['withSecret', 'open', 'loop']);
    expect(stripped.schema.nodes[1]).toBe(schema.nodes[1]);
    expect(JSON.stringify(schema)).toContain('sec_weather');
    const first = stripped.schema.nodes[0];
    expect(first?.kind === 'httpGet' ? first.config : undefined).toEqual({
      urlTemplate: 'https://api.example.com/rate',
      cacheTtlSeconds: 60,
      needsSecret: true,
    });
  });

  it('gives back a schema with no secrets unchanged', () => {
    const plain = schemaOf([httpGet('open')]);
    expect(stripSecretRefs(plain)).toEqual({ schema: plain, needsSecret: [] });
  });
});

describe('secretRefsOfWorkbook and stripWorkbookSecretRefs', () => {
  const nested = schemaOf([
    {
      id: 'loop',
      kind: 'repeat',
      kindVersion: 1,
      inputs: [],
      outputs: [],
      config: {
        iterations: 2,
        body: {
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [httpGet('deep', 'sec_deep')],
          edges: [],
        },
      },
    },
  ]);
  const cellWith = (id: string, schema: CellSchema) => ({
    id,
    rowId: 'r1',
    columnId: 'col1',
    value: { type: 'empty' },
    schema,
  });
  const workbook = Workbook.parse({
    id: 'wb1',
    workspaceId: 'ws1',
    name: 'Rates',
    schemaVersion: WORKBOOK_SCHEMA_VERSION,
    revision: 0,
    tables: [
      {
        id: 't1',
        name: 'Rates',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 100 },
        columns: [{ id: 'col1', name: 'Rate', type: 'json', width: 100 }],
        rows: [{ id: 'r1' }, { id: 'r2' }],
        cells: [
          cellWith('c1', nested),
          { ...cellWith('c2', schemaOf([httpGet('again', 'sec_weather')])), rowId: 'r2' },
        ],
      },
    ],
    customBlocks: [
      {
        id: 'blk_rate',
        name: 'Rate',
        versions: [
          {
            version: 1,
            inputs: [],
            outputs: [{ key: 'out', type: 'any', source: { nodeId: 'fetch', port: 'value' } }],
            body: schemaOf([httpGet('fetch', 'sec_block')]),
          },
        ],
      },
    ],
  });

  it('collects every secretRef once, sorted: cells, bodies and custom blocks', () => {
    expect(secretRefsOfWorkbook(workbook)).toEqual(['sec_block', 'sec_deep', 'sec_weather']);
  });

  it('takes every secretRef out and leaves a valid workbook', () => {
    const stripped = stripWorkbookSecretRefs(workbook);
    expect(secretRefsOfWorkbook(stripped)).toEqual([]);
    expect(JSON.stringify(stripped)).not.toContain('secretRef');
    expect(Workbook.safeParse(stripped).success).toBe(true);
    expect(JSON.stringify(workbook)).toContain('sec_weather');
  });

  it('keeps a workbook without schemas or blocks as it is', () => {
    const plain = Workbook.parse({ ...workbook, tables: [], customBlocks: undefined });
    expect(stripWorkbookSecretRefs(plain)).toEqual(plain);
    expect(secretRefsOfWorkbook(plain)).toEqual([]);
  });
});
