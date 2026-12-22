import { describe, expect, it } from 'vitest';
import { jsonSchemas } from './json-schema.js';

describe('jsonSchemas', () => {
  it.each(Object.entries(jsonSchemas))('%s is a draft 2020-12 JSON Schema', (_name, schema) => {
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
  });

  it('describes the Workbook with schemaVersion and revision as separate required fields', () => {
    const { properties, required } = jsonSchemas.Workbook;
    expect(Object.keys(properties ?? {})).toEqual(
      expect.arrayContaining(['schemaVersion', 'revision', 'tables']),
    );
    expect(required).toEqual(expect.arrayContaining(['schemaVersion', 'revision']));
  });

  it('keeps the recursive body of repeat and map as references, not infinite nesting', () => {
    expect(JSON.stringify(jsonSchemas.CellSchema)).toContain('"$ref"');
  });

  it('matches the committed golden file', async () => {
    await expect(`${JSON.stringify(jsonSchemas, null, 2)}\n`).toMatchFileSnapshot(
      './__golden__/json-schemas.json',
    );
  });
});
