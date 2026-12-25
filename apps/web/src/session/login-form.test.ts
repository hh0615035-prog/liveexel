import { maxNameLength } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { userLabel, ROLE_LABELS } from './account.js';
import { devLoginInput } from './login-form.js';
import { CURRENT } from './testing.js';

describe('devLoginInput', () => {
  it('sends the trimmed email address, and the name only when there is one', () => {
    expect(devLoginInput('  ada@example.com ', '')).toEqual({
      ok: true,
      request: { email: 'ada@example.com' },
    });
    expect(devLoginInput('ada@example.com', '  Ada  ')).toEqual({
      ok: true,
      request: { email: 'ada@example.com', displayName: 'Ada' },
    });
  });

  it.each(['', '   ', 'ada', 'ada@', '@example.com', 'ada@example'])(
    'asks for a valid email address instead of %j',
    (email) => {
      expect(devLoginInput(email, 'Ada')).toEqual({
        ok: false,
        field: 'email',
        message: 'login.dev.emailInvalid',
      });
    },
  );

  it('limits the display name', () => {
    expect(devLoginInput('ada@example.com', 'x'.repeat(maxNameLength)).ok).toBe(true);
    expect(devLoginInput('ada@example.com', 'x'.repeat(maxNameLength + 1))).toEqual({
      ok: false,
      field: 'displayName',
      message: 'login.dev.nameTooLong',
      params: { max: maxNameLength },
    });
  });
});

describe('account', () => {
  it('shows the display name, or the email address without one', () => {
    expect(userLabel(CURRENT)).toBe('Ada Lovelace');
    expect(userLabel({ ...CURRENT, user: { ...CURRENT.user, displayName: '  ' } })).toBe(
      'ada@example.com',
    );
  });

  it('names every role', () => {
    expect(ROLE_LABELS).toEqual({
      admin: 'role.admin',
      member: 'role.member',
      viewer: 'role.viewer',
    });
  });
});
