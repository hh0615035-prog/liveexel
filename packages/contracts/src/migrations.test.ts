import { describe, expect, it } from 'vitest';
import {
  applyMigrations,
  workbookMigrations,
  type Migration,
  type VersionedData,
} from './migrations.js';
import { WORKBOOK_SCHEMA_VERSION } from './workbook.js';

/** Freezes a value and everything inside it, so any mutation throws in strict mode. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

/** Sample migrations: v1 renames `title` to `name`; v2 wraps `tags` in an object. */
const renameTitle: Migration = {
  from: 1,
  migrate: ({ title, ...rest }) => ({ ...rest, name: title }),
};
const wrapTags: Migration = {
  from: 2,
  migrate: ({ tags, ...rest }) => ({ ...rest, meta: { tags } }),
};

describe('workbookMigrations', () => {
  it('starts as an empty registry', () => {
    expect(workbookMigrations).toEqual([]);
  });

  it('leaves current-version data unchanged', () => {
    const data = deepFreeze({ schemaVersion: WORKBOOK_SCHEMA_VERSION, name: 'x' });
    expect(applyMigrations(data)).toEqual(data);
  });
});

describe('applyMigrations', () => {
  const v1: VersionedData = deepFreeze({ schemaVersion: 1, title: 'Budget', tags: ['a'] });

  it('applies migrations in version order, whatever the registry order', () => {
    const result = applyMigrations(v1, [wrapTags, renameTitle], 3);
    expect(result).toEqual({ schemaVersion: 3, name: 'Budget', meta: { tags: ['a'] } });
  });

  it('stops at the target version', () => {
    expect(applyMigrations(v1, [renameTitle, wrapTags], 2)).toEqual({
      schemaVersion: 2,
      name: 'Budget',
      tags: ['a'],
    });
  });

  it('does not mutate its input', () => {
    const snapshot = JSON.stringify(v1);
    applyMigrations(v1, [renameTitle, wrapTags], 3);
    expect(JSON.stringify(v1)).toBe(snapshot);
  });

  it('sets schemaVersion itself, even if a migration forgets or lies', () => {
    const sloppy: Migration = { from: 1, migrate: (d) => ({ ...d, schemaVersion: 42 }) };
    expect(applyMigrations(v1, [sloppy], 2).schemaVersion).toBe(2);
  });

  it('fails when a step is missing', () => {
    expect(() => applyMigrations(v1, [wrapTags], 3)).toThrow('No migration from version 1');
  });

  it('fails on data newer than the target version', () => {
    expect(() => applyMigrations({ schemaVersion: 4 }, [], 3)).toThrow('newer than supported');
  });
});
