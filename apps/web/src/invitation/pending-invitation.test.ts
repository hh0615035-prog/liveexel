import { describe, expect, it, vi } from 'vitest';
import {
  PENDING_INVITATION_KEY,
  forgetPendingInvitation,
  pathWithInvitation,
  takePendingInvitation,
  type InvitationStorage,
} from './pending-invitation.js';

const TOKEN = 'A'.repeat(43);
const OTHER = 'B'.repeat(43);

const memoryStorage = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  const storage: InvitationStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
  return { storage, items };
};

describe('takePendingInvitation', () => {
  it('keeps the token of an invitation link and clears it from the address bar', () => {
    const { storage, items } = memoryStorage();
    const clear = vi.fn();
    expect(
      takePendingInvitation({ pathname: '/invitation', hash: `#${TOKEN}` }, storage, clear),
    ).toBe(TOKEN);
    expect(clear).toHaveBeenCalledOnce();
    expect(items.get(PENDING_INVITATION_KEY)).toBe(TOKEN);
  });

  it('finds the kept token again after signing in, on any page', () => {
    const { storage } = memoryStorage({ [PENDING_INVITATION_KEY]: TOKEN });
    const clear = vi.fn();
    expect(takePendingInvitation({ pathname: '/', hash: '' }, storage, clear)).toBe(TOKEN);
    expect(clear).not.toHaveBeenCalled();
  });

  it('lets a new link replace a kept token', () => {
    const { storage, items } = memoryStorage({ [PENDING_INVITATION_KEY]: TOKEN });
    expect(
      takePendingInvitation({ pathname: '/invitation/', hash: `#${OTHER}` }, storage, vi.fn()),
    ).toBe(OTHER);
    expect(items.get(PENDING_INVITATION_KEY)).toBe(OTHER);
  });

  it.each([
    ['a malformed fragment', { pathname: '/invitation', hash: '#nope' }],
    ['a fragment on another page', { pathname: '/members', hash: `#${TOKEN}` }],
    ['no fragment', { pathname: '/invitation', hash: '' }],
  ])('keeps nothing for %s', (_case, location) => {
    const { storage, items } = memoryStorage();
    expect(takePendingInvitation(location, storage, vi.fn())).toBeUndefined();
    expect(items.size).toBe(0);
  });

  it('ignores a stored value that is not a token', () => {
    const { storage } = memoryStorage({ [PENDING_INVITATION_KEY]: '<script>' });
    expect(takePendingInvitation({ pathname: '/', hash: '' }, storage, vi.fn())).toBeUndefined();
  });

  it('forgets the token', () => {
    const { storage, items } = memoryStorage({ [PENDING_INVITATION_KEY]: TOKEN });
    forgetPendingInvitation(storage);
    expect(items.size).toBe(0);
  });
});

describe('pathWithInvitation', () => {
  it.each([
    ['/', TOKEN, '/invitation'],
    ['', TOKEN, '/invitation'],
    ['/', undefined, '/'],
    ['/secrets', TOKEN, '/secrets'],
    ['/invitation', TOKEN, '/invitation'],
  ])('%j with %j → %j', (path, token, expected) => {
    expect(pathWithInvitation(path, token)).toBe(expected);
  });
});
