// Notification emails (P38). Only the worker sends them, through the transactional provider
// Postmark (its HTTP API, with the built-in fetch). Emails go only to the addresses the database
// hands out (confirmed addresses of members, see notification-delivery.ts in server-core), with a
// fixed template per language: the member's message (at most 200 characters, linking only to the
// app) is the only text a user wrote. Every email carries a one-click List-Unsubscribe header
// with a new random token, stored as its SHA-256 only. Bounces and spam complaints are polled
// from Postmark, so no endpoint receives them; too many pause a workspace's emails.
import { createHash, randomBytes } from 'node:crypto';
import {
  emailProviderTimeoutMillis,
  emailUnsubscribePath,
  type EmailLocale,
  type WorkspaceId,
} from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import type { BounceReport, EmailToSend } from '@livetables/server-core';
import { z } from 'zod';

/** One email ready for the provider. */
export interface OutgoingEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  /**
   * The one-click unsubscribe URL (List-Unsubscribe) of a notification email. Absent for a one-off
   * email such as an invitation (P39), which belongs to no list.
   */
  readonly unsubscribeUrl?: string;
}

export type SendResult =
  | { readonly ok: true; readonly providerMessageId: string }
  /** `code` is stored with the email; `retry`: the same email may succeed later. */
  | { readonly ok: false; readonly code: string; readonly retry: boolean };

export interface EmailProvider {
  send(email: OutgoingEmail): Promise<SendResult>;
  /** Bounce and complaint reports since `since`, or null when the provider could not be read. */
  bounces(since: Date): Promise<BounceReport[] | null>;
}

const POSTMARK_API = 'https://api.postmarkapp.com';
/** Postmark's page size and the furthest it pages (offset + count). */
const BOUNCE_PAGE = 500;
const BOUNCE_PAGES_END = 10_000;

/** Postmark bounce types that count as a bounce: the address cannot receive email. */
const BOUNCE_TYPES: ReadonlySet<string> = new Set([
  'HardBounce',
  'BadEmailAddress',
  'Blocked',
  'DMARCPolicy',
]);
const COMPLAINT_TYPES: ReadonlySet<string> = new Set(['SpamComplaint']);

const SendResponse = z.object({
  ErrorCode: z.number().int(),
  MessageID: z.string().min(1).max(200).optional(),
});
const BounceResponse = z.object({
  TotalCount: z.number().int().min(0),
  Bounces: z.array(
    z.object({
      ID: z.union([z.number().int(), z.string().min(1).max(100)]),
      Type: z.string(),
      MessageID: z.string().min(1).max(200).nullable().optional(),
      BouncedAt: z.string(),
    }),
  ),
});

export interface PostmarkOptions {
  /** EMAIL_API_KEY: the Postmark server token. */
  readonly apiKey: string;
  /** EMAIL_FROM: a sender signature or an address of a verified domain. */
  readonly from: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMillis?: number;
}

const failure = (code: string, retry: boolean): SendResult => ({ ok: false, code, retry });

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** Postmark through its HTTP API. The token goes in a header and never into a log line. */
export const createPostmarkProvider = (options: PostmarkOptions): EmailProvider => {
  const doFetch = options.fetch ?? fetch;
  const timeout = options.timeoutMillis ?? emailProviderTimeoutMillis;
  const headers = {
    Accept: 'application/json',
    'X-Postmark-Server-Token': options.apiKey,
  };
  return {
    send: async (email) => {
      let response: Response;
      try {
        response = await doFetch(`${POSTMARK_API}/email`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            From: options.from,
            To: email.to,
            Subject: email.subject,
            TextBody: email.text,
            MessageStream: 'outbound',
            TrackOpens: false,
            TrackLinks: 'None',
            Headers:
              email.unsubscribeUrl === undefined
                ? []
                : [
                    { Name: 'List-Unsubscribe', Value: `<${email.unsubscribeUrl}>` },
                    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
                  ],
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(timeout),
        });
      } catch (error: unknown) {
        return failure(isTimeout(error) ? 'timeout' : 'network', true);
      }
      const body = SendResponse.safeParse(await response.json().catch(() => null));
      if (response.status === 200 && body.success && body.data.ErrorCode === 0) {
        const id = body.data.MessageID;
        return id === undefined
          ? failure('noMessageId', false)
          : { ok: true, providerMessageId: id };
      }
      if (response.status === 429 || response.status >= 500) {
        return failure(`http_${String(response.status)}`, true);
      }
      if (response.status === 401 || response.status === 403) return failure('unauthorized', false);
      // 422: Postmark refused this email (e.g. 406, an inactive recipient); sending it again
      // would be refused again.
      if (body.success) return failure(`postmark_${String(body.data.ErrorCode)}`, false);
      return failure(`http_${String(response.status)}`, false);
    },

    bounces: async (since) => {
      const reports: BounceReport[] = [];
      // Postmark filters by day (in its own time zone): the caller asks with a margin.
      const fromdate = since.toISOString().slice(0, 10);
      for (let offset = 0; offset + BOUNCE_PAGE <= BOUNCE_PAGES_END; offset += BOUNCE_PAGE) {
        const query = `count=${String(BOUNCE_PAGE)}&offset=${String(offset)}&fromdate=${fromdate}`;
        let page: z.infer<typeof BounceResponse>;
        try {
          const response = await doFetch(`${POSTMARK_API}/bounces?${query}`, {
            method: 'GET',
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(timeout),
          });
          if (response.status !== 200) return null;
          const parsed = BounceResponse.safeParse(await response.json());
          if (!parsed.success) return null;
          page = parsed.data;
        } catch {
          return null;
        }
        for (const bounce of page.Bounces) {
          const kind = BOUNCE_TYPES.has(bounce.Type)
            ? 'bounce'
            : COMPLAINT_TYPES.has(bounce.Type)
              ? 'complaint'
              : null;
          const at = new Date(bounce.BouncedAt);
          if (kind === null || bounce.MessageID == null || Number.isNaN(at.getTime())) continue;
          reports.push({
            providerBounceId: String(bounce.ID),
            providerMessageId: bounce.MessageID,
            kind,
            at,
          });
        }
        if (offset + BOUNCE_PAGE >= page.TotalCount) break;
      }
      return reports;
    },
  };
};

interface Template {
  readonly subject: string;
  readonly open: string;
  readonly footer: string;
}

/** The fixed templates. Only the member's message and the app link are filled in. */
export const EMAIL_TEMPLATES: Readonly<Record<EmailLocale, Template>> = {
  en: {
    subject: 'New notification in Live Tables',
    open: 'Open the workbook:',
    footer:
      'You get this email because a cell of a Live Tables workspace you are a member of notifies you. ' +
      'To stop these emails, unsubscribe in your mail program or turn emails off in the notifications menu of the app.',
  },
  ru: {
    subject: 'Новое уведомление в Live Tables',
    open: 'Открыть книгу:',
    footer:
      'Вы получили это письмо, потому что ячейка рабочего пространства Live Tables, в котором вы состоите, отправляет вам уведомления. ' +
      'Чтобы больше не получать такие письма, отпишитесь в почтовой программе или отключите письма в меню уведомлений приложения.',
  },
  es: {
    subject: 'Nueva notificación en Live Tables',
    open: 'Abrir el libro:',
    footer:
      'Recibe este correo porque una celda de un espacio de trabajo de Live Tables del que es miembro le envía notificaciones. ' +
      'Para dejar de recibirlos, cancele la suscripción en su programa de correo o desactive los correos en el menú de notificaciones de la aplicación.',
  },
};

export const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/, '');

/** The subject and text of a notification email. */
export const renderEmail = (
  email: Pick<EmailToSend, 'locale' | 'message' | 'workbookId'>,
  appUrl: string,
): { readonly subject: string; readonly text: string } => {
  const template = EMAIL_TEMPLATES[email.locale];
  const link = `${withoutTrailingSlash(appUrl)}/workbooks/${encodeURIComponent(email.workbookId)}`;
  return {
    subject: template.subject,
    text: `${email.message}\n\n${template.open} ${link}\n\n-- \n${template.footer}\n`,
  };
};

/** A new one-click unsubscribe token (32 random bytes, base64url: 43 characters). */
export const newUnsubscribeToken = (): string => randomBytes(32).toString('base64url');

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface EmailSenderDeps {
  claimNextEmail(at: Date, tokenHash: string): Promise<EmailToSend | null>;
  markEmailSent(
    workspaceId: WorkspaceId,
    id: string,
    providerMessageId: string,
    at: Date,
  ): Promise<void>;
  markEmailFailed(
    workspaceId: WorkspaceId,
    id: string,
    errorCode: string,
    retry: boolean,
  ): Promise<'retry' | 'failed'>;
  readonly provider: EmailProvider;
  /** PUBLIC_APP_URL: the link in the email. */
  readonly appUrl: string;
  /** PUBLIC_API_URL: where the unsubscribe link points. */
  readonly apiUrl: string;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly newToken?: () => string;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

export interface SentEmails {
  readonly sent: number;
  readonly failed: number;
}

/**
 * Sends every pending email that is due, one at a time. A failure worth retrying leaves the email
 * pending for a later round (after emailRetryMillis). Addresses and messages are never logged.
 */
export const sendPendingEmails = async (deps: EmailSenderDeps): Promise<SentEmails> => {
  const newToken = deps.newToken ?? newUnsubscribeToken;
  let sent = 0;
  let failed = 0;
  for (;;) {
    const token = newToken();
    const email = await deps.claimNextEmail(new Date(deps.now()), sha256Hex(token));
    if (email === null) break;
    const { subject, text } = renderEmail(email, deps.appUrl);
    const result = await deps.provider.send({
      to: email.address,
      subject,
      text,
      unsubscribeUrl: `${withoutTrailingSlash(deps.apiUrl)}${emailUnsubscribePath(token)}`,
    });
    if (result.ok) {
      await deps.markEmailSent(
        email.workspaceId,
        email.id,
        result.providerMessageId,
        new Date(deps.now()),
      );
      sent += 1;
      continue;
    }
    const outcome = await deps.markEmailFailed(
      email.workspaceId,
      email.id,
      result.code,
      result.retry,
    );
    deps.logger.warn(
      { workspaceId: email.workspaceId, emailId: email.id, code: result.code, outcome },
      'notification email not sent',
    );
    if (outcome === 'failed') failed += 1;
  }
  if (sent + failed > 0) deps.logger.info({ sent, failed }, 'notification emails sent');
  return { sent, failed };
};

export interface BouncePollDeps {
  readonly provider: EmailProvider;
  recordBounces(reports: readonly BounceReport[]): Promise<number>;
  pauseWorkspacesWithBadReputation(at: Date): Promise<WorkspaceId[]>;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

/** How far back bounces are asked for: Postmark filters by day in its own time zone. */
export const BOUNCE_LOOKBACK_MILLIS = 2 * 86_400_000;

/**
 * Reads new bounces and complaints and pauses the emails of workspaces whose rates are too high
 * (see limits.ts). Returns the workspaces paused now.
 */
export const pollEmailBounces = async (deps: BouncePollDeps): Promise<WorkspaceId[]> => {
  const at = new Date(deps.now());
  const reports = await deps.provider.bounces(new Date(at.getTime() - BOUNCE_LOOKBACK_MILLIS));
  if (reports === null) deps.logger.warn('email bounces could not be read');
  else {
    const added = await deps.recordBounces(reports);
    if (added > 0) deps.logger.info({ added }, 'email bounces recorded');
  }
  const paused = await deps.pauseWorkspacesWithBadReputation(at);
  if (paused.length > 0) {
    deps.logger.warn(
      { workspaceIds: paused },
      'emails paused: too many bounces or complaints (docs/runbook.md)',
    );
  }
  return paused;
};
