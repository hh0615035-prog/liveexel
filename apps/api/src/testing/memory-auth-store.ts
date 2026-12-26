// Test support only (excluded from the build): an in-memory AuthStore with the same rules as the
// server-core repositories, which db.integration.test.ts checks against PostgreSQL. It lets the
// API tests run without a database.
import {
  UserId,
  WorkspaceId,
  invitationExpiryHours,
  invitationsPerWorkspacePerDay,
  maxInvitationsListed,
  maxNameLength,
  type EmailLocale,
  type InvitationEmailStatus,
  type InvitationId,
  type Role,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  SessionHash,
  hasRole,
  type Actor,
  type BlockResult,
  type ChangeRoleResult,
  type InvitationInfo,
  type SecurityDetail,
  type SessionLookup,
  type SignInResult,
  type VerifiedIdentity,
} from '@livetables/server-core';
import type { AuthStore } from '../auth/store.js';

interface MemberRow {
  workspaceId: WorkspaceId;
  userId: UserId;
  role: Role;
  blocked: boolean;
  order: number;
}

export interface InvitationRow {
  readonly workspaceId: WorkspaceId;
  readonly id: InvitationId;
  readonly email: string;
  readonly role: Role;
  readonly locale: EmailLocale;
  readonly invitedBy: UserId;
  createdAt: number;
  expiresAt: number;
  /** SHA-256 of the emailed token; the worker sets it when it sends the email. */
  tokenHash: string | null;
  emailStatus: InvitationEmailStatus;
  acceptedBy: UserId | null;
  revoked: boolean;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const HASH = /^[0-9a-f]{64}$/;

export interface RecordedEvent {
  readonly event: string;
  readonly userId: UserId;
  /** Null when the actor was not a member of their workspace (as security_log stores it). */
  readonly workspaceId: WorkspaceId | null;
  readonly detail: SecurityDetail;
}

export const createMemoryAuthStore = (now: () => number) => {
  const users = new Map<UserId, { email: string; displayName: string }>();
  const workspaces = new Map<WorkspaceId, { name: string }>();
  const members: MemberRow[] = [];
  const sessions = new Map<
    string,
    { userId: UserId; workspaceId: WorkspaceId; expiresAt: number }
  >();
  const events: RecordedEvent[] = [];
  const invitations: InvitationRow[] = [];
  /** Users whose address the identity provider confirmed (P38). */
  const confirmedEmails = new Set<UserId>();
  let order = 0;

  const memberOf = (workspaceId: WorkspaceId, userId: UserId) =>
    members.find((m) => m.workspaceId === workspaceId && m.userId === userId);
  const isMember = (actor: Actor, roles: readonly Role[]): boolean => {
    const m = memberOf(actor.workspaceId, actor.userId);
    return m !== undefined && !m.blocked && roles.includes(m.role);
  };
  const addMember = (workspaceId: WorkspaceId, userId: UserId, role: Role) => {
    members.push({ workspaceId, userId, role, blocked: false, order: (order += 1) });
  };

  const invitationInfo = (row: InvitationRow): InvitationInfo => ({
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.expiresAt > now() ? 'pending' : 'expired',
    emailStatus: row.emailStatus,
    createdAt: new Date(row.createdAt),
    expiresAt: new Date(row.expiresAt),
  });
  const isOpen = (row: InvitationRow) => row.acceptedBy === null && !row.revoked;

  const store: AuthStore = {
    signIn: (identity: VerifiedIdentity): Promise<SignInResult> => {
      const email = identity.email.toLowerCase();
      const name = (identity.displayName.trim() || email).slice(0, maxNameLength);
      const firstLogin = !users.has(identity.userId);
      if (identity.emailVerified === true) confirmedEmails.add(identity.userId);
      if (firstLogin) {
        if ([...users.values()].some((u) => u.email === email)) {
          return Promise.resolve({ status: 'email_taken' });
        }
        users.set(identity.userId, { email, displayName: name });
      }
      const personal = () => {
        workspaces.set(identity.personalWorkspaceId, { name });
        addMember(identity.personalWorkspaceId, identity.userId, 'admin');
      };
      if (firstLogin) personal();
      const mine = () =>
        members
          .filter((m) => m.userId === identity.userId)
          .sort((a, b) => Number(a.blocked) - Number(b.blocked) || a.order - b.order);
      if (mine().length === 0) personal();
      const [first] = mine();
      if (first === undefined) throw new Error('unreachable: a membership was just created');
      const actor = { userId: first.userId, workspaceId: first.workspaceId, role: first.role };
      return Promise.resolve(
        first.blocked ? { status: 'blocked', actor } : { status: 'signed_in', actor, firstLogin },
      );
    },

    createSession: (tokenHash, actor, lifetimeSeconds) => {
      const id = SessionHash.parse(tokenHash);
      const m = memberOf(actor.workspaceId, actor.userId);
      if (m === undefined || m.blocked) return Promise.resolve(false);
      sessions.set(id, {
        userId: actor.userId,
        workspaceId: actor.workspaceId,
        expiresAt: now() + lifetimeSeconds * 1000,
      });
      return Promise.resolve(true);
    },

    findSession: (tokenHash): Promise<SessionLookup | null> => {
      const session = sessions.get(tokenHash);
      if (session === undefined || session.expiresAt <= now()) return Promise.resolve(null);
      const m = memberOf(session.workspaceId, session.userId);
      if (m === undefined) return Promise.resolve(null);
      return Promise.resolve(
        m.blocked
          ? { status: 'blocked', userId: m.userId, workspaceId: m.workspaceId }
          : {
              status: 'active',
              actor: { userId: m.userId, workspaceId: m.workspaceId, role: m.role },
            },
      );
    },

    deleteSession: (tokenHash) => {
      sessions.delete(tokenHash);
      return Promise.resolve();
    },

    getCurrentUser: (actor) => {
      const user = users.get(actor.userId);
      return Promise.resolve(
        user === undefined || !isMember(actor, ANY_ROLE) ? null : { id: actor.userId, ...user },
      );
    },

    getWorkspace: (actor) => {
      const ws = workspaces.get(actor.workspaceId);
      return Promise.resolve(
        ws === undefined || !isMember(actor, ANY_ROLE) ? null : { id: actor.workspaceId, ...ws },
      );
    },

    listMembers: (actor) => {
      if (!isMember(actor, ANY_ROLE)) return Promise.resolve([]);
      return Promise.resolve(
        members
          .filter((m) => m.workspaceId === actor.workspaceId)
          .map((m) => ({
            userId: m.userId,
            displayName: users.get(m.userId)?.displayName ?? '',
            role: m.role,
            blocked: m.blocked,
          }))
          .sort((a, b) => a.displayName.localeCompare(b.displayName)),
      );
    },

    changeMemberRole: (actor, userId, role): Promise<ChangeRoleResult> => {
      if (!hasRole(actor, ADMIN_ROLES) || !isMember(actor, ADMIN_ROLES)) {
        return Promise.resolve({ status: 'forbidden' });
      }
      const target = memberOf(actor.workspaceId, userId);
      if (target === undefined) return Promise.resolve({ status: 'not_found' });
      if (target.role === role) return Promise.resolve({ status: 'unchanged' });
      const otherAdmins = members.filter(
        (m) =>
          m.workspaceId === actor.workspaceId &&
          m.userId !== userId &&
          m.role === 'admin' &&
          !m.blocked,
      );
      if (target.role === 'admin' && otherAdmins.length === 0) {
        return Promise.resolve({ status: 'last_admin' });
      }
      const previousRole = target.role;
      target.role = role;
      return Promise.resolve({ status: 'changed', previousRole, role });
    },

    setMemberBlocked: (actor, userId, blocked): Promise<BlockResult> => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (userId === actor.userId) return Promise.resolve({ status: 'self' });
      if (!isMember(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const target = memberOf(actor.workspaceId, userId);
      if (target === undefined) return Promise.resolve({ status: 'not_found' });
      if (target.blocked === blocked) return Promise.resolve({ status: 'unchanged' });
      target.blocked = blocked;
      if (blocked) {
        for (const [id, s] of sessions) {
          if (s.workspaceId === actor.workspaceId && s.userId === userId) sessions.delete(id);
        }
      }
      return Promise.resolve({ status: blocked ? 'blocked' : 'unblocked' });
    },

    createInvitation: (actor, input) => {
      if (!hasRole(actor, ADMIN_ROLES) || !isMember(actor, ADMIN_ROLES)) {
        return Promise.resolve({ status: 'forbidden' });
      }
      const email = input.email.trim().toLowerCase();
      const ws = actor.workspaceId;
      const member = members.some(
        (m) => m.workspaceId === ws && users.get(m.userId)?.email === email,
      );
      if (member) return Promise.resolve({ status: 'already_member' });
      const open = invitations.some(
        (i) => i.workspaceId === ws && i.email === email && isOpen(i) && i.expiresAt > now(),
      );
      if (open) return Promise.resolve({ status: 'already_invited' });
      const today = invitations.filter(
        (i) => i.workspaceId === ws && i.createdAt > now() - DAY_MS,
      ).length;
      if (today >= invitationsPerWorkspacePerDay) return Promise.resolve({ status: 'daily_cap' });
      const row: InvitationRow = {
        workspaceId: ws,
        id: input.id,
        email,
        role: input.role,
        locale: input.locale,
        invitedBy: actor.userId,
        createdAt: now(),
        expiresAt: now() + invitationExpiryHours * HOUR_MS,
        tokenHash: null,
        emailStatus: 'pending',
        acceptedBy: null,
        revoked: false,
      };
      invitations.push(row);
      return Promise.resolve({ status: 'created', invitation: invitationInfo(row) });
    },

    listInvitations: (actor) => {
      if (!hasRole(actor, ADMIN_ROLES) || !isMember(actor, ADMIN_ROLES)) return Promise.resolve([]);
      return Promise.resolve(
        invitations
          .filter((i) => i.workspaceId === actor.workspaceId && isOpen(i))
          .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
          .slice(0, maxInvitationsListed)
          .map(invitationInfo),
      );
    },

    revokeInvitation: (actor, id) => {
      if (!hasRole(actor, ADMIN_ROLES) || !isMember(actor, ADMIN_ROLES)) {
        return Promise.resolve({ status: 'forbidden' });
      }
      const row = invitations.find((i) => i.workspaceId === actor.workspaceId && i.id === id);
      if (row === undefined) return Promise.resolve({ status: 'not_found' });
      if (row.acceptedBy !== null) return Promise.resolve({ status: 'accepted' });
      if (row.revoked) return Promise.resolve({ status: 'unchanged' });
      row.revoked = true;
      row.tokenHash = null;
      return Promise.resolve({ status: 'revoked', email: row.email });
    },

    acceptInvitation: (actor, tokenHash) => {
      const row = HASH.test(tokenHash)
        ? invitations.find((i) => i.tokenHash === tokenHash)
        : undefined;
      const account = users.get(actor.userId);
      if (row === undefined || account === undefined || !isMember(actor, ANY_ROLE) || row.revoked) {
        return Promise.resolve({ status: 'not_found' });
      }
      const existing = memberOf(row.workspaceId, actor.userId);
      const accepted = (role: Role, again: boolean) =>
        Promise.resolve({
          status: 'accepted' as const,
          actor: { userId: actor.userId, workspaceId: row.workspaceId, role },
          invitationId: row.id,
          again,
        });
      if (row.acceptedBy !== null) {
        if (row.acceptedBy !== actor.userId || existing === undefined) {
          return Promise.resolve({ status: 'not_found' });
        }
        return existing.blocked
          ? Promise.resolve({ status: 'blocked' })
          : accepted(existing.role, true);
      }
      if (row.expiresAt <= now()) return Promise.resolve({ status: 'expired' });
      if (account.email !== row.email) return Promise.resolve({ status: 'wrong_account' });
      if (existing?.blocked === true) return Promise.resolve({ status: 'blocked' });
      if (existing === undefined) addMember(row.workspaceId, actor.userId, row.role);
      row.acceptedBy = actor.userId;
      return accepted(existing?.role ?? row.role, false);
    },

    logSecurityEvent: (actor, event, detail = {}) => {
      events.push({
        event,
        userId: actor.userId,
        workspaceId: isMember(actor, ANY_ROLE) ? actor.workspaceId : null,
        detail,
      });
      return Promise.resolve();
    },
  };

  return {
    store,
    events,
    sessions,
    confirmedEmails,
    invitations,
    /** As the worker does when it emails an invitation: stores the token's hash. */
    setInvitationSent: (id: string, tokenHash: string) => {
      const row = invitations.find((i) => i.id === id);
      if (row === undefined) throw new Error('no such invitation');
      row.tokenHash = tokenHash;
      row.emailStatus = 'sent';
    },
    /** Adds an existing user to a workspace directly (without an invitation). */
    addMember: (workspaceId: string, userId: string, role: Role) => {
      addMember(WorkspaceId.parse(workspaceId), UserId.parse(userId), role);
    },
    /** Sets a member's blocked flag directly, keeping their sessions (to test the per-request check). */
    setBlockedKeepingSessions: (workspaceId: string, userId: string, blocked: boolean) => {
      const m = memberOf(WorkspaceId.parse(workspaceId), UserId.parse(userId));
      if (m !== undefined) m.blocked = blocked;
    },
  };
};

export type MemoryAuthStore = ReturnType<typeof createMemoryAuthStore>;
