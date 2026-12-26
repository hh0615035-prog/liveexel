import {
  createAuthRepository,
  createInvitationRepository,
  createSecurityLogRepository,
  createWorkspaceRepository,
  type AuthRepository,
  type InvitationRepository,
  type Database,
  type SecurityLogRepository,
  type WorkspaceRepository,
} from '@livetables/server-core';

/**
 * Everything sign-in, sessions, member management and invitations (P39) need from the database. In production it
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
  Pick<
    InvitationRepository,
    'createInvitation' | 'listInvitations' | 'revokeInvitation' | 'acceptInvitation'
  > &
  Pick<SecurityLogRepository, 'logSecurityEvent'>;

export const createPostgresAuthStore = (db: Database): AuthStore => {
  const auth = createAuthRepository(db);
  const workspaces = createWorkspaceRepository(db);
  const securityLog = createSecurityLogRepository(db);
  const invitations = createInvitationRepository(db);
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
    createInvitation: invitations.createInvitation,
    listInvitations: invitations.listInvitations,
    revokeInvitation: invitations.revokeInvitation,
    acceptInvitation: invitations.acceptInvitation,
    logSecurityEvent: securityLog.logSecurityEvent,
  };
};
