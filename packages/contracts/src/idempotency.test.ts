import { describe, expect, it } from 'vitest';
import { IDEMPOTENCY_KEY_HEADER, IdempotencyKey } from './idempotency.js';
import { maxIdempotencyKeyLength, minIdempotencyKeyLength } from './limits.js';

describe('Idempotency-Key header contract', () => {
  it('names the header', () => {
    expect(IDEMPOTENCY_KEY_HEADER).toBe('Idempotency-Key');
  });

  it.each([
    ['UUID', '3f2b8c1e-9a4d-4c2b-8f1e-2d3c4b5a6978'],
    ['nanoid', 'V1StGXR8_Z5jdHi6B-myT'],
    ['minimum length', 'a'.repeat(minIdempotencyKeyLength)],
    ['maximum length', 'a'.repeat(maxIdempotencyKeyLength)],
  ])('accepts a %s', (_case, key) => {
    expect(IdempotencyKey.safeParse(key).success).toBe(true);
  });

  it.each([
    ['empty value', ''],
    ['too short', 'a'.repeat(minIdempotencyKeyLength - 1)],
    ['too long', 'a'.repeat(maxIdempotencyKeyLength + 1)],
    ['spaces', 'abc def ghi jkl mno'],
    ['header injection', 'abcdefghijklmnop\r\nX-Admin: 1'],
    ['quotes', '"abcdefghijklmnop"'],
    ['non-ASCII', 'ключ-идемпотентности'],
    ['number', 1234567890123456],
  ])('rejects %s', (_case, key) => {
    expect(IdempotencyKey.safeParse(key).success).toBe(false);
  });
});
