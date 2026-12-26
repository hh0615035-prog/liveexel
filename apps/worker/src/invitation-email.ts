// Invitation emails (P39), sent like notification emails through the email provider, from the
// worker only. Fixed templates in EN, RU and ES; the only user text is the workspace's name and
// the inviting admin's name, left out when either could become a link to anywhere but the app.
// The link carries a new random token per attempt (the database keeps its SHA-256), in the
// fragment of an app URL, so it never reaches a server log. No List-Unsubscribe header: an
// invitation is a one-off email, not a list.
import { randomBytes } from 'node:crypto';
import {
  foreignLinksIn,
  invitationLink,
  type EmailLocale,
  type InvitationId,
  type Role,
  type WorkspaceId,
} from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import type { InvitationEmailToSend } from '@livetables/server-core';
import { sha256Hex, type EmailProvider, type SentEmails } from './email.js';

interface InvitationTemplate {
  readonly subject: string;
  /** With the inviting admin's and the workspace's names. */
  readonly invited: (inviter: string, workspace: string, role: string) => string;
  /** Without user text. */
  readonly invitedPlain: (role: string) => string;
  readonly accept: string;
  readonly expires: (date: string) => string;
  readonly footer: string;
  readonly roles: Readonly<Record<Role, string>>;
}

/** The fixed templates. */
export const INVITATION_TEMPLATES: Readonly<Record<EmailLocale, InvitationTemplate>> = {
  en: {
    subject: 'You are invited to a Live Tables workspace',
    invited: (inviter, workspace, role) =>
      `${inviter} invited you to the workspace "${workspace}" in Live Tables as ${role}.`,
    invitedPlain: (role) => `You are invited to a workspace in Live Tables as ${role}.`,
    accept: 'To accept, open this link and sign in with this email address:',
    expires: (date) => `The link works until ${date} (UTC).`,
    footer:
      'If you did not expect this invitation, ignore this email: nothing happens unless you open the link.',
    roles: { admin: 'an admin', member: 'a member', viewer: 'a viewer' },
  },
  ru: {
    subject: 'Приглашение в рабочее пространство Live Tables',
    invited: (inviter, workspace, role) =>
      `${inviter} приглашает Вас в рабочее пространство «${workspace}» в Live Tables с ролью «${role}».`,
    invitedPlain: (role) => `Вас приглашают в рабочее пространство Live Tables с ролью «${role}».`,
    accept:
      'Чтобы принять приглашение, откройте ссылку и войдите с этим адресом электронной почты:',
    expires: (date) => `Ссылка действует до ${date} (UTC).`,
    footer:
      'Если Вы не ждали этого приглашения, просто проигнорируйте это письмо: пока ссылка не открыта, ничего не произойдёт.',
    roles: { admin: 'Администратор', member: 'Участник', viewer: 'Читатель' },
  },
  es: {
    subject: 'Te invitan a un espacio de trabajo de Live Tables',
    invited: (inviter, workspace, role) =>
      `${inviter} te invita al espacio de trabajo «${workspace}» de Live Tables como ${role}.`,
    invitedPlain: (role) => `Te invitan a un espacio de trabajo de Live Tables como ${role}.`,
    accept: 'Para aceptar, abre este enlace e inicia sesión con esta dirección de correo:',
    expires: (date) => `El enlace funciona hasta el ${date} (UTC).`,
    footer:
      'Si no esperabas esta invitación, ignora este correo: no pasa nada mientras no abras el enlace.',
    roles: { admin: 'administrador', member: 'miembro', viewer: 'lector' },
  },
};

/** "2026-12-29 10:00": the same in every language. */
const utcMinute = (date: Date): string => date.toISOString().slice(0, 16).replace('T', ' ');

/** Whether user text may go into the email: one line, nothing an email program makes a link. */
const safeText = (text: string | null, appUrl: string): text is string =>
  text !== null &&
  text.trim() !== '' &&
  ![...text].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  }) &&
  foreignLinksIn(text, appUrl).length === 0;

/** The subject and text of an invitation email with the link for `token`. */
export const renderInvitationEmail = (
  email: Pick<
    InvitationEmailToSend,
    'locale' | 'role' | 'workspaceName' | 'inviterName' | 'expiresAt'
  >,
  appUrl: string,
  token: string,
): { readonly subject: string; readonly text: string } => {
  const template = INVITATION_TEMPLATES[email.locale];
  const role = template.roles[email.role];
  const inviter = email.inviterName;
  const opening =
    safeText(inviter, appUrl) && safeText(email.workspaceName, appUrl)
      ? template.invited(inviter, email.workspaceName, role)
      : template.invitedPlain(role);
  const link = invitationLink(appUrl, token);
  return {
    subject: template.subject,
    text:
      `${opening}\n\n${template.accept}\n${link}\n\n${template.expires(utcMinute(email.expiresAt))}` +
      `\n\n-- \n${template.footer}\n`,
  };
};

/** A new invitation token (32 random bytes, base64url: 43 characters). */
export const newInvitationToken = (): string => randomBytes(32).toString('base64url');

export interface InvitationSenderDeps {
  claimNextInvitationEmail(at: Date, tokenHash: string): Promise<InvitationEmailToSend | null>;
  markInvitationEmailSent(
    workspaceId: WorkspaceId,
    id: InvitationId,
    providerMessageId: string,
    at: Date,
  ): Promise<void>;
  markInvitationEmailFailed(
    workspaceId: WorkspaceId,
    id: InvitationId,
    errorCode: string,
    retry: boolean,
  ): Promise<'retry' | 'failed'>;
  readonly provider: EmailProvider;
  /** PUBLIC_APP_URL: the link in the email. */
  readonly appUrl: string;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly newToken?: () => string;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

/**
 * Sends every invitation email that is due, one at a time, like sendPendingEmails. Addresses,
 * names and tokens are never logged.
 */
export const sendPendingInvitationEmails = async (
  deps: InvitationSenderDeps,
): Promise<SentEmails> => {
  const newToken = deps.newToken ?? newInvitationToken;
  let sent = 0;
  let failed = 0;
  for (;;) {
    const token = newToken();
    const email = await deps.claimNextInvitationEmail(new Date(deps.now()), sha256Hex(token));
    if (email === null) break;
    const { subject, text } = renderInvitationEmail(email, deps.appUrl, token);
    const result = await deps.provider.send({ to: email.address, subject, text });
    if (result.ok) {
      await deps.markInvitationEmailSent(
        email.workspaceId,
        email.id,
        result.providerMessageId,
        new Date(deps.now()),
      );
      sent += 1;
      continue;
    }
    const outcome = await deps.markInvitationEmailFailed(
      email.workspaceId,
      email.id,
      result.code,
      result.retry,
    );
    deps.logger.warn(
      { workspaceId: email.workspaceId, invitationId: email.id, code: result.code, outcome },
      'invitation email not sent',
    );
    if (outcome === 'failed') failed += 1;
  }
  if (sent + failed > 0) deps.logger.info({ sent, failed }, 'invitation emails sent');
  return { sent, failed };
};
