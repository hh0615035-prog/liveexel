import { describe, expect, it } from 'vitest';
import { Effect } from './effect.js';
import { Role } from './role.js';

describe('Effect', () => {
  it.each([
    [
      'setStyle',
      { kind: 'setStyle', target: 'c1', priority: 0, sourceNodeId: 'n1', style: { italic: true } },
    ],
    [
      'sendToCell',
      {
        kind: 'sendToCell',
        target: 'c2',
        priority: -5,
        sourceNodeId: 'n2',
        value: { type: 'text', value: 'hi' },
      },
    ],
  ])('accepts %s', (_case, value) => {
    expect(Effect.safeParse(value).success).toBe(true);
  });

  it.each([
    ['missing target', { kind: 'setStyle', priority: 0, sourceNodeId: 'n1', style: {} }],
    [
      'fractional priority',
      { kind: 'setStyle', target: 'c1', priority: 0.5, sourceNodeId: 'n1', style: {} },
    ],
    ['missing priority', { kind: 'setStyle', target: 'c1', sourceNodeId: 'n1', style: {} }],
    [
      'style effect carrying a value',
      {
        kind: 'setStyle',
        target: 'c1',
        priority: 0,
        sourceNodeId: 'n1',
        style: {},
        value: { type: 'empty' },
      },
    ],
    ['unknown kind', { kind: 'delete', target: 'c1', priority: 0, sourceNodeId: 'n1' }],
  ])('rejects %s', (_case, value) => {
    expect(Effect.safeParse(value).success).toBe(false);
  });
});

describe('Role', () => {
  it('has exactly admin, member and viewer', () => {
    expect(Role.options).toEqual(['admin', 'member', 'viewer']);
  });

  it.each(['owner', 'Admin', '', null])('rejects %s', (value) => {
    expect(Role.safeParse(value).success).toBe(false);
  });
});
