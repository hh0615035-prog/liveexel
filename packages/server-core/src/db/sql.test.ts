import { describe, expect, it } from 'vitest';
import { jsonb, sql, SqlQuery } from './sql.js';

describe('sql', () => {
  it('turns every interpolated value into a numbered placeholder', () => {
    const id = "x'; DROP TABLE users; --";
    const query = sql`SELECT * FROM users WHERE id = ${id} AND age > ${3}`;
    expect(query.text).toBe('SELECT * FROM users WHERE id = $1 AND age > $2');
    expect(query.values).toEqual([id, 3]);
    expect(query.text).not.toContain('DROP');
  });

  it('keeps a query without values as it is', () => {
    expect(sql`SELECT 1`.text).toBe('SELECT 1');
    expect(sql`SELECT 1`.values).toEqual([]);
    expect(sql``.text).toBe('');
  });

  it('splices nested fragments and renumbers their placeholders', () => {
    const inner = sql`b = ${'two'} AND c = ${'three'}`;
    const query = sql`a = ${'one'} AND ${inner} AND d = ${'four'}`;
    expect(query.text).toBe('a = $1 AND b = $2 AND c = $3 AND d = $4');
    expect(query.values).toEqual(['one', 'two', 'three', 'four']);
  });

  it('splices a fragment at the very start and end, and an empty fragment', () => {
    const query = sql`${sql`x = ${1}`} AND y = ${2}${sql``}${sql` AND z = ${3}`}`;
    expect(query.text).toBe('x = $1 AND y = $2 AND z = $3');
    expect(query.values).toEqual([1, 2, 3]);
  });

  it('passes arrays, nulls, dates and bytes as single parameters', () => {
    const when = new Date('2026-01-01T00:00:00Z');
    const bytes = new Uint8Array([1, 2]);
    const query = sql`${['a', null]} ${[1, 2]} ${null} ${when} ${bytes} ${true}`;
    expect(query.text).toBe('$1 $2 $3 $4 $5 $6');
    expect(query.values).toEqual([['a', null], [1, 2], null, when, bytes, true]);
  });

  it('cannot be built from a plain string', () => {
    const fake = Object.assign(['SELECT * FROM users WHERE id = ', ''], {
      raw: ['SELECT * FROM users WHERE id = ', ''],
    });
    expect(() => SqlQuery.fromTemplate(fake, ['x'])).toThrow(TypeError);
  });
});

describe('jsonb', () => {
  it('serializes a value as JSON text', () => {
    expect(jsonb({ a: [1, 'x'] })).toBe('{"a":[1,"x"]}');
    expect(jsonb(null)).toBe('null');
  });

  it('refuses values JSON cannot represent', () => {
    expect(() => jsonb(undefined)).toThrow(TypeError);
    expect(() => jsonb(() => 1)).toThrow(TypeError);
  });
});
