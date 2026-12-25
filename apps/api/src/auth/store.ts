import {
  createAuthRepository,
  createSecurityLogRepository,
  createWorkspaceRepository,
  type AuthRepository,
  type Database,
  type SecurityLogRepository,
  type WorkspaceRepository,
} from '@livetables/server-core';

/**
 * Everything sign-in, sessions and member management need from the database. In production it
 * is backed by the server-core repositories (`createPostgresAuthStore`); tests use an in-memory
 * stand-in with the same rules.
 */
export type AuthStore = Pick<
  AuthRepository,
  'signIn' | 'createSession' | 'findSession' | 'deleteSession'
> &
  Pick<
    WorkspaceRepository,
    'getCurrentUser' | 'getWorkspace' | 'listMembers' | 'changeMemberRole' | 'setMemberBlocked'
  > &
  Pick<SecurityLogRepository, 'logSecurityEvent'>;

export const createPostgresAuthStore = (db: Database): AuthStore => {
  const auth = createAuthRepository(db);
  const workspaces = createWorkspaceRepository(db);
  const securityLog = createSecurityLogRepository(db);
  return {
    signIn: auth.signIn,
    createSession: auth.createSession,
    findSession: auth.findSession,
    deleteSession: auth.deleteSession,
    getCurrentUser: workspaces.getCurrentUser,
    getWorkspace: workspaces.getWorkspace,
    listMembers: workspaces.listMembers,
    changeMemberRole: workspaces.changeMemberRole,
    setMemberBlocked: workspaces.setMemberBlocked,
    logSecurityEvent: securityLog.logSecurityEvent,
  };
};
