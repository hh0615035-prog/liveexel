import { InvitationId, UserId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed } from '../session/testing.js';
import { answered, counterKeys } from '../workbook/server-testing.js';
import { createMemberListStore } from './member-list.js';
import { ADA, IVY_INVITATION, MIA, VIC, fakeMembersApi } from './members-testing.js';

const MIA_ID = UserId.parse('u_mia');
const lists = {
  list: () => answered({ members: [ADA, MIA, VIC] }),
  invitations: () => answered({ invitations: [IVY_INVITATION] }),
};
const setup = (server: ReturnType<typeof fakeMembersApi>, admin = true) =>
  createMemberListStore({ api: server.api, admin, newKey: counterKeys() });
const INVITE = { email: 'ola@example.com', role: 'member', locale: 'ru' } as const;

describe('member list store', () => {
  it('loads the members and, for admins, the invitations', async () => {
    const server = fakeMembersApi(lists);
    const store = setup(server);
    expect(store.getState()).toMatchObject({
      members: { status: 'loading' },
      invitations: { status: 'loading' },
    });
    await store.refresh();
    expect(store.getState()).toMatchObject({
      members: { status: 'ready', data: [ADA, MIA, VIC] },
      invitations: { status: 'ready', data: [IVY_INVITATION] },
    });
    expect(server.calls).toEqual([{ method: 'list' }, { method: 'invitations' }]);
  });

  it('never asks for invitations for members and viewers', async () => {
    const server = fakeMembersApi(lists);
    const store = setup(server, false);
    await store.refresh();
    expect(store.getState().invitations).toEqual({ status: 'hidden' });
    expect(server.calls).toEqual([{ method: 'list' }]);
  });

  it('holds each list’s own error', async () => {
    const server = fakeMembersApi({
      list: () => Promise.resolve(failed({ kind: 'network' }, 0)),
      invitations: lists.invitations,
    });
    const store = setup(server);
    await store.refresh();
    expect(store.getState().members).toEqual({ status: 'error', error: { kind: 'network' } });
    expect(store.getState().invitations).toMatchObject({ status: 'ready' });
  });

  it('changes a role, blocks and unblocks, reloading after each', async () => {
    const server = fakeMembersApi({
      ...lists,
      changeRole: () => answered({ userId: MIA_ID, role: 'viewer' }),
      setBlocked: (userId, blocked) => answered({ userId, blocked }),
    });
    const store = setup(server, true);
    const pending = store.changeRole(MIA_ID, 'viewer');
    expect(store.getState().busy).toBe(true);
    expect(await pending).toBe(true);
    expect(await store.setBlocked(MIA_ID, true)).toBe(true);
    expect(await store.setBlocked(MIA_ID, false)).toBe(true);
    expect(server.calls.filter((c) => c.method !== 'list' && c.method !== 'invitations')).toEqual([
      { method: 'changeRole', userId: 'u_mia', role: 'viewer' },
      { method: 'setBlocked', userId: 'u_mia', blocked: true },
      { method: 'setBlocked', userId: 'u_mia', blocked: false },
    ]);
    expect(server.calls.filter((c) => c.method === 'list')).toHaveLength(3);
    expect(store.getState().busy).toBe(false);
  });

  it('keeps the server’s refusal and does not reload', async () => {
    const lastAdmin = apiError('CONFLICT', 'errors.members.lastAdmin');
    const server = fakeMembersApi({
      ...lists,
      changeRole: () => Promise.resolve(failed(lastAdmin, 409)),
    });
    const store = setup(server);
    expect(await store.changeRole(UserId.parse('u_ada'), 'member')).toBe(false);
    expect(store.getState()).toMatchObject({ busy: false, error: lastAdmin });
    expect(server.calls.some((c) => c.method === 'list')).toBe(false);
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });

  it('reuses the Idempotency-Key of an unanswered invitation for the same request only', async () => {
    let answer = 0;
    const server = fakeMembersApi({
      ...lists,
      invite: () => {
        answer += 1;
        return answer === 1
          ? Promise.resolve(failed({ kind: 'network' }, 0))
          : answered(IVY_INVITATION);
      },
    });
    const store = setup(server);
    expect(await store.invite(INVITE)).toBe(false);
    expect(await store.invite(INVITE)).toBe(true);
    expect(await store.invite({ ...INVITE, role: 'viewer' })).toBe(true);
    expect(
      server.calls.flatMap((c) => (c.method === 'invite' ? [[c.request.role, c.key]] : [])),
    ).toEqual([
      ['member', 'idempotency-key-0001'],
      ['member', 'idempotency-key-0001'],
      ['viewer', 'idempotency-key-0002'],
    ]);
  });

  it('revokes an invitation, and ignores a second change while one is on its way', async () => {
    const server = fakeMembersApi({ ...lists, revoke: (id) => answered({ id, revoked: true }) });
    const store = setup(server);
    const first = store.revoke(InvitationId.parse('inv_ivy'));
    expect(await store.revoke(InvitationId.parse('inv_ivy'))).toBe(false);
    expect(await first).toBe(true);
    expect(server.calls.filter((c) => c.method === 'revoke')).toEqual([
      { method: 'revoke', id: 'inv_ivy' },
    ]);
  });
});
