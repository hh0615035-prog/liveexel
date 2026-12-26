import { describe, expect, it } from 'vitest';
import {
  AcceptInvitationRequest,
  CreateInvitationRequest,
  INVITATION_PATH,
  InvitationList,
  InvitationSummary,
  InvitationToken,
  invitationLink,
  invitationTokenOf,
} from './invitations.js';

const TOKEN = 'a'.repeat(43);

describe('invitation tokens and links', () => {
  it.each([
    ['43 base64url characters', TOKEN, true],
    ['with - and _', `${'A1-_'.repeat(10)}xyz`, true],
    ['too short', 'a'.repeat(42), false],
    ['too long', 'a'.repeat(44), false],
    ['padding', `${'a'.repeat(42)}=`, false],
    ['slash', `${'a'.repeat(42)}/`, false],
    ['empty', '', false],
  ])('InvitationToken: %s', (_case, value, valid) => {
    expect(InvitationToken.safeParse(value).success).toBe(valid);
  });

  it('puts the token in the fragment of the app link', () => {
    expect(invitationLink('https://app.example.com', TOKEN)).toBe(
      `https://app.example.com${INVITATION_PATH}#${TOKEN}`,
    );
    expect(invitationLink('https://app.example.com//', TOKEN)).toBe(
      `https://app.example.com/invitation#${TOKEN}`,
    );
  });

  it.each([
    [`#${TOKEN}`, TOKEN],
    [TOKEN, TOKEN],
    ['', null],
    ['#', null],
    [`#${TOKEN}x`, null],
    [`#token=${TOKEN}`, null],
  ])('reads the token from the fragment %j', (fragment, expected) => {
    expect(invitationTokenOf(fragment)).toBe(expected);
  });
});

describe('invitation requests and responses', () => {
  it('accepts a create request with an address, a role and a language', () => {
    expect(
      CreateInvitationRequest.safeParse({ email: 'ben@example.com', role: 'member', locale: 'ru' })
        .success,
    ).toBe(true);
  });

  it.each([
    ['no address', { role: 'member', locale: 'en' }],
    ['not an address', { email: 'ben', role: 'member', locale: 'en' }],
    ['unknown role', { email: 'ben@example.com', role: 'owner', locale: 'en' }],
    ['unknown language', { email: 'ben@example.com', role: 'viewer', locale: 'de' }],
    ['extra field', { email: 'ben@example.com', role: 'viewer', locale: 'en', name: 'Ben' }],
  ])('refuses a create request with %s', (_case, body) => {
    expect(CreateInvitationRequest.safeParse(body).success).toBe(false);
  });

  it('accepts only a well-formed token to accept', () => {
    expect(AcceptInvitationRequest.safeParse({ token: TOKEN }).success).toBe(true);
    expect(AcceptInvitationRequest.safeParse({ token: 'short' }).success).toBe(false);
    expect(AcceptInvitationRequest.safeParse({ token: TOKEN, role: 'admin' }).success).toBe(false);
  });

  it('describes an open invitation without its token', () => {
    const summary = {
      id: 'inv_1',
      email: 'ben@example.com',
      role: 'viewer',
      status: 'pending',
      emailStatus: 'sent',
      createdAt: '2026-12-01T10:00:00.000Z',
      expiresAt: '2026-12-04T10:00:00.000Z',
    };
    expect(InvitationList.safeParse({ invitations: [summary] }).success).toBe(true);
    expect(InvitationSummary.safeParse({ ...summary, token: TOKEN }).success).toBe(false);
    expect(InvitationSummary.safeParse({ ...summary, status: 'accepted' }).success).toBe(false);
  });
});
