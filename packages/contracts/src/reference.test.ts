import { describe, expect, it } from 'vitest';
import { CellReference, Reference } from './reference.js';

describe('Reference', () => {
  it.each(['workbook', 'table', 'column', 'row', 'cell'])('accepts a %s reference', (kind) => {
    expect(Reference.safeParse({ kind, id: 'abc123', label: 'Revenue' }).success).toBe(true);
  });

  it('resolves by ID; the label is separate display text and may be empty or stale', () => {
    const before = CellReference.parse({ kind: 'cell', id: 'c1', label: 'Old name' });
    const after = CellReference.parse({ kind: 'cell', id: 'c1', label: '' });
    expect(after.id).toBe(before.id);
  });

  it.each([
    ['missing label', { kind: 'cell', id: 'c1' }],
    ['missing id', { kind: 'cell', label: 'A1' }],
    ['name instead of id', { kind: 'cell', id: 'Sheet 1!A1', label: 'A1' }],
    ['unknown kind', { kind: 'node', id: 'n1', label: 'x' }],
    ['extra field', { kind: 'cell', id: 'c1', label: 'A1', name: 'A1' }],
  ])('rejects %s', (_case, value) => {
    expect(Reference.safeParse(value).success).toBe(false);
  });
});
