import { describe, expect, it } from 'vitest';
import { maxNameLength, maxSecretValueLength } from './limits.js';
import {
  CreateSecretRequest,
  DeletedSecret,
  ReplaceSecretRequest,
  SecretList,
  SecretSummary,
} from './secrets.js';

const summary = {
  id: 'sec-1',
  name: 'Weather API',
  createdAt: '2026-12-25T10:00:00Z',
  updatedAt: '2026-12-25T11:00:00Z',
  lastUsedAt: null,
};

describe('secret requests', () => {
  it('takes a name and a value on create, trimming the name', () => {
    expect(CreateSecretRequest.parse({ name: '  Weather API ', value: 'k-123' })).toEqual({
      name: 'Weather API',
      value: 'k-123',
    });
  });

  it.each([
    ['an empty name', { name: '   ', value: 'v' }],
    ['a long name', { name: 'n'.repeat(maxNameLength + 1), value: 'v' }],
    ['an empty value', { name: 'n', value: '' }],
    ['a long value', { name: 'n', value: 'v'.repeat(maxSecretValueLength + 1) }],
    ['an extra field', { name: 'n', value: 'v', id: 'sec-1' }],
  ])('refuses %s', (_case, body) => {
    expect(CreateSecretRequest.safeParse(body).success).toBe(false);
  });

  it('replaces the value only', () => {
    expect(ReplaceSecretRequest.parse({ value: 'new' })).toEqual({ value: 'new' });
    expect(ReplaceSecretRequest.safeParse({ value: 'new', name: 'x' }).success).toBe(false);
  });
});

describe('secret responses', () => {
  it('carry metadata only: a value never fits the schema', () => {
    expect(SecretSummary.parse(summary)).toEqual(summary);
    expect(SecretSummary.safeParse({ ...summary, value: 'k-123' }).success).toBe(false);
    expect(SecretSummary.safeParse({ ...summary, ciphertext: 'AAAA' }).success).toBe(false);
    expect(SecretSummary.parse({ ...summary, lastUsedAt: '2026-12-25T12:00:00Z' }).lastUsedAt).toBe(
      '2026-12-25T12:00:00Z',
    );
  });

  it('lists summaries and confirms a delete', () => {
    expect(SecretList.parse({ secrets: [summary] }).secrets).toHaveLength(1);
    expect(DeletedSecret.parse({ id: 'sec-1', deleted: true })).toEqual({
      id: 'sec-1',
      deleted: true,
    });
  });
});
