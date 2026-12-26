import { z } from 'zod';
import { UserId, WorkspaceId } from './ids.js';
import { maxEmailLength, maxNameLength } from './limits.js';
import { Role } from './role.js';

/**
 * Sign-in, session and member management shapes of the API (apps/api). The session itself lives
 * in an HttpOnly cookie; the browser never sees the session token.
 */

/**
 * Header that state-changing requests of a signed-in browser must carry, with the `csrfToken`
 * from `GET /auth/session`.
 */
export const CSRF_TOKEN_HEADER = 'X-CSRF-Token'; // secret-scan:allow a header name

/** An email address. */
export const EmailAddress = z.email().max(maxEmailLength);

/** Body of `POST /auth/dev-login` (exists only when the API runs with NODE_ENV=development). */
export const DevLoginRequest = z
  .object({
    email: EmailAddress,
    displayName: z.string().max(maxNameLength).optional(),
  })
  .strict();
export type DevLoginRequest = z.infer<typeof DevLoginRequest>;

/** Response data of `POST /auth/logout`. */
export const LogoutResult = z.object({ signedOut: z.literal(true) }).strict();
export type LogoutResult = z.infer<typeof LogoutResult>;

/** Response data of `GET /auth/session` and of a development login. */
export const SessionInfo = z
  .object({
    user: z.object({ id: UserId, email: z.string(), displayName: z.string() }).strict(),
    workspace: z.object({ id: WorkspaceId, name: z.string() }).strict(),
    role: Role,
    /** Send it in the X-CSRF-Token header of every state-changing request. */
    csrfToken: z.string(),
  })
  .strict();
export type SessionInfo = z.infer<typeof SessionInfo>;

/** A member of the signed-in workspace, as `GET /members` lists them. */
export const MemberInfo = z
  .object({ userId: UserId, displayName: z.string(), role: Role, blocked: z.boolean() })
  .strict();
export type MemberInfo = z.infer<typeof MemberInfo>;

/** Response data of `GET /members`. */
export const MemberList = z.object({ members: z.array(MemberInfo) }).strict();
export type MemberList = z.infer<typeof MemberList>;

/** Body of `PUT /members/:userId/role` (admins only). */
export const ChangeRoleRequest = z.object({ role: Role }).strict();
export type ChangeRoleRequest = z.infer<typeof ChangeRoleRequest>;

/** Response data of `PUT /members/:userId/role`. */
export const MemberRoleResult = z.object({ userId: UserId, role: Role }).strict();
export type MemberRoleResult = z.infer<typeof MemberRoleResult>;

/** Response data of `POST /members/:userId/block` and `POST /members/:userId/unblock`. */
export const MemberBlockResult = z.object({ userId: UserId, blocked: z.boolean() }).strict();
export type MemberBlockResult = z.infer<typeof MemberBlockResult>;
