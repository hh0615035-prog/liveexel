// Invitations (P39). An admin invites someone by email address to their workspace with a role;
// the worker emails a link to the app that works for invitationExpiryHours. The link carries a
// random token in its fragment (never sent to a server by the browser, so it stays out of access
// logs and Referer headers); the database keeps only its SHA-256. Whoever signs in with the
// invited address and sends the token joins the workspace.
import { z } from 'zod';
import { EmailAddress } from './auth.js';
import { InvitationId } from './ids.js';
import { EmailLocale } from './notifications.js';
import { Role } from './role.js';
import { UtcDateTime } from './values.js';

/** An invitation token: 32 random bytes, base64url (43 characters). */
export const InvitationToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export type InvitationToken = z.infer<typeof InvitationToken>;

/** The web app's path of an invitation link; the token follows in the fragment. */
export const INVITATION_PATH = '/invitation';

/** The link an invitation email carries: `<app>/invitation#<token>`. */
export const invitationLink = (appUrl: string, token: InvitationToken): string =>
  `${appUrl.replace(/\/+$/, '')}${INVITATION_PATH}#${token}`;

/** The token in a link's fragment (`location.hash`, with or without "#"), or null. */
export const invitationTokenOf = (fragment: string): InvitationToken | null => {
  const parsed = InvitationToken.safeParse(fragment.startsWith('#') ? fragment.slice(1) : fragment);
  return parsed.success ? parsed.data : null;
};

/** Body of `POST /invitations` (admins only). `locale` is the language of the email. */
export const CreateInvitationRequest = z
  .object({ email: EmailAddress, role: Role, locale: EmailLocale })
  .strict();
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequest>;

/** An open invitation: waiting to be accepted, or its link expired. */
export const InvitationStatus = z.enum(['pending', 'expired']);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

/** Whether the invitation email went out: waiting for the worker, sent, or not sent. */
export const InvitationEmailStatus = z.enum(['pending', 'sent', 'failed']);
export type InvitationEmailStatus = z.infer<typeof InvitationEmailStatus>;

/** An open invitation as admins see it. Never the token. */
export const InvitationSummary = z
  .object({
    id: InvitationId,
    /** The invited address (lowercase). */
    email: z.string(),
    role: Role,
    status: InvitationStatus,
    emailStatus: InvitationEmailStatus,
    createdAt: UtcDateTime,
    expiresAt: UtcDateTime,
  })
  .strict();
export type InvitationSummary = z.infer<typeof InvitationSummary>;

/** Data of `GET /invitations` (admins only): open invitations, newest first. */
export const InvitationList = z.object({ invitations: z.array(InvitationSummary) }).strict();
export type InvitationList = z.infer<typeof InvitationList>;

/** Data of `POST /invitations/:id/revoke`. */
export const RevokedInvitation = z.object({ id: InvitationId, revoked: z.literal(true) }).strict();
export type RevokedInvitation = z.infer<typeof RevokedInvitation>;

/**
 * Body of `POST /invitations/accept` (signed in with the invited address). The answer is the
 * new session's SessionInfo: the session then works in the invitation's workspace.
 */
export const AcceptInvitationRequest = z.object({ token: InvitationToken }).strict();
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequest>;
