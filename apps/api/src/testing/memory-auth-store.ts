// Test support only (excluded from the build): an in-memory AuthStore with the same rules as the
// server-core repositories, which db.integration.test.ts checks against PostgreSQL. It lets the
// API tests run without a database.
import { UserId, WorkspaceId, maxNameLength, type Role } from '@livetables/contracts';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  SessionHash,
  hasRole,
  type Actor,
  type BlockResult,
  type ChangeRoleResult,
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
    /** Adds an existing user to a workspace (there is no invitation flow yet). */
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
