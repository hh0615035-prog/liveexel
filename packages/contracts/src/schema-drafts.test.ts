import { describe, expect, it } from 'vitest';
import { CELL_SCHEMA_VERSION } from './cell-schema.js';
import { SCHEMA_DRAFTS_VERSION, SchemaDraftEntry, StoredSchemaDrafts } from './schema-drafts.js';

const schema = {
  schemaVersion: CELL_SCHEMA_VERSION,
  nodes: [
    {
      id: 'note',
      kind: 'comment',
      kindVersion: 1,
      config: { text: 'hello' },
      inputs: [],
      outputs: [],
    },
  ],
  edges: [],
};

/** A record as version 1 stores it in the browser. */
const STORED_V1 = {
  schemaVersion: 1,
  workbookId: 'wb-1',
  entries: {
    'order:order-r1:order-total': {
      draft: { base: null, schema },
      positions: { note: { x: 10, y: -20.5 } },
    },
    'order:order-r2:order-total': { positions: {} },
  },
};

describe('StoredSchemaDrafts', () => {
  it('reads a version 1 record', () => {
    expect(SCHEMA_DRAFTS_VERSION).toBe(1);
    expect(StoredSchemaDrafts.parse(STORED_V1)).toEqual(STORED_V1);
  });

  it('refuses another version, a missing workbook ID and unknown fields', () => {
    expect(StoredSchemaDrafts.safeParse({ ...STORED_V1, schemaVersion: 2 }).success).toBe(false);
    expect(
      StoredSchemaDrafts.safeParse({ schemaVersion: 1, entries: STORED_V1.entries }).success,
    ).toBe(false);
    expect(StoredSchemaDrafts.safeParse({ ...STORED_V1, extra: true }).success).toBe(false);
  });

  it('refuses a broken draft schema or a position that is not a finite point', () => {
    const entry = (value: unknown) => SchemaDraftEntry.safeParse(value).success;
    expect(entry({ positions: {} })).toBe(true);
    expect(entry({ draft: { base: null, schema: { ...schema, nodes: 'x' } }, positions: {} })).toBe(
      false,
    );
    expect(entry({ draft: { schema }, positions: {} })).toBe(false);
    expect(entry({ positions: { note: { x: 1 } } })).toBe(false);
    expect(entry({ positions: { note: { x: Number.NaN, y: 0 } } })).toBe(false);
    expect(entry({ positions: { note: { x: Number.POSITIVE_INFINITY, y: 0 } } })).toBe(false);
    expect(entry({ positions: { note: { x: 1, y: 2, z: 3 } } })).toBe(false);
  });
});
