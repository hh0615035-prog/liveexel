import {
  EMAIL_LOCALES,
  INVITATION_PATH,
  InvitationId,
  InvitationToken,
  Role,
  WorkspaceId,
} from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import type { InvitationEmailToSend } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { createPostmarkProvider, sha256Hex, type OutgoingEmail, type SendResult } from './email.js';
import {
  INVITATION_TEMPLATES,
  newInvitationToken,
  renderInvitationEmail,
  sendPendingInvitationEmails,
} from './invitation-email.js';

const APP = 'https://app.example.com/';
const TOKEN = 'T'.repeat(43);

const invitation = (change: Partial<InvitationEmailToSend> = {}): InvitationEmailToSend => ({
  workspaceId: WorkspaceId.parse('ws'),
  id: InvitationId.parse('inv-1'),
  address: 'ivy@example.com',
  locale: 'en',
  role: 'member',
  workspaceName: 'Analytical Engines',
  inviterName: 'Ada Lovelace',
  expiresAt: new Date('2026-12-29T10:00:30.000Z'),
  attempts: 1,
  ...change,
});

describe('invitation emails', () => {
  it('names the inviter, the workspace and the role, with the link and its expiry', () => {
    expect(renderInvitationEmail(invitation(), APP, TOKEN)).toEqual({
      subject: 'You are invited to a Live Tables workspace',
      text:
        'Ada Lovelace invited you to the workspace "Analytical Engines" in Live Tables as a member.\n\n' +
        'To accept, open this link and sign in with this email address:\n' +
        `https://app.example.com${INVITATION_PATH}#${TOKEN}\n\n` +
        'The link works until 2026-12-29 10:00 (UTC).\n\n' +
        '-- \nIf you did not expect this invitation, ignore this email: nothing happens unless you open the link.\n',
    });
  });

  it.each(EMAIL_LOCALES)('has a template in %s for every role', (locale) => {
    for (const role of Role.options) {
      const { subject, text } = renderInvitationEmail(invitation({ locale, role }), APP, TOKEN);
      expect(subject).toBe(INVITATION_TEMPLATES[locale].subject);
      expect(text).toContain(INVITATION_TEMPLATES[locale].roles[role]);
      expect(text).toContain('Analytical Engines');
      expect(text).toContain(`#${TOKEN}`);
    }
  });

  it('is translated, not copied', () => {
    const texts = EMAIL_LOCALES.map((locale) =>
      renderInvitationEmail(invitation({ locale }), APP, TOKEN),
    );
    expect(new Set(texts.map((t) => t.subject)).size).toBe(EMAIL_LOCALES.length);
    expect(new Set(texts.map((t) => t.text)).size).toBe(EMAIL_LOCALES.length);
  });

  it.each([
    ['a link in the workspace name', { workspaceName: 'Win at evil.example.net' }],
    ['a URL in the inviter name', { inviterName: 'https://evil.example.net/login' }],
    ['a line break in a name', { inviterName: 'Ada\nClick below' }],
    ['no inviter any more', { inviterName: null }],
    ['an empty name', { workspaceName: '  ' }],
  ])('leaves the names out when there is %s', (_case, change) => {
    const { text } = renderInvitationEmail(invitation(change), APP, TOKEN);
    expect(text.startsWith('You are invited to a workspace in Live Tables as a member.')).toBe(
      true,
    );
    expect(text).not.toContain('evil.example.net');
    expect(text).not.toContain('Ada');
    expect(text).not.toContain('Analytical Engines');
  });

  it('keeps a name that links to the app itself', () => {
    const { text } = renderInvitationEmail(
      invitation({ workspaceName: 'See app.example.com' }),
      APP,
      TOKEN,
    );
    expect(text).toContain('"See app.example.com"');
  });

  it('makes tokens of 32 random bytes that the API accepts', () => {
    const one = newInvitationToken();
    expect(InvitationToken.safeParse(one).success).toBe(true);
    expect(newInvitationToken()).not.toBe(one);
  });
});

describe('the Postmark provider for an invitation', () => {
  it('sends no List-Unsubscribe header for an email without an unsubscribe URL', async () => {
    const bodies: unknown[] = [];
    const doFetch: typeof fetch = (_input, init) => {
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null'));
      return Promise.resolve(
        new Response(JSON.stringify({ ErrorCode: 0, MessageID: 'msg-1' }), { status: 200 }),
      );
    };
    const provider = createPostmarkProvider({
      apiKey: 'server-token', // secret-scan:allow test value, not a real token
      from: 'Live Tables <invite@example.com>',
      fetch: doFetch,
    });
    expect(await provider.send({ to: 'ivy@example.com', subject: 'S', text: 'T' })).toEqual({
      ok: true,
      providerMessageId: 'msg-1',
    });
    expect(bodies).toEqual([expect.objectContaining({ To: 'ivy@example.com', Headers: [] })]);
  });
});

describe('sending pending invitation emails', () => {
  const setup = (results: readonly SendResult[], claims: readonly InvitationEmailToSend[]) => {
    const lines: string[] = [];
    const sent: OutgoingEmail[] = [];
    const hashes: string[] = [];
    const marked: string[] = [];
    let claim = 0;
    let result = 0;
    let token = 0;
    const deps = {
      claimNextInvitationEmail: (_at: Date, tokenHash: string) => {
        hashes.push(tokenHash);
        const next = claims[claim];
        claim += 1;
        return Promise.resolve(next ?? null);
      },
      markInvitationEmailSent: (_ws: WorkspaceId, id: InvitationId, messageId: string) => {
        marked.push(`sent ${id} ${messageId}`);
        return Promise.resolve();
      },
      markInvitationEmailFailed: (
        _ws: WorkspaceId,
        id: InvitationId,
        code: string,
        retry: boolean,
      ) => {
        marked.push(`failed ${id} ${code} ${String(retry)}`);
        return Promise.resolve(retry ? ('retry' as const) : ('failed' as const));
      },
      provider: {
        send: (email: OutgoingEmail) => {
          sent.push(email);
          const answer = results[result];
          result += 1;
          return Promise.resolve(answer ?? { ok: false as const, code: 'none', retry: false });
        },
        bounces: () => Promise.resolve([]),
      },
      appUrl: APP,
      now: () => Date.UTC(2026, 11, 26),
      newToken: () => `${String((token += 1))}`.padStart(43, 'k'),
      logger: createLogger({
        name: 'worker-test',
        destination: { write: (line: string) => lines.push(line) },
      }),
    };
    return { deps, lines, sent, hashes, marked };
  };

  it('sends each claimed invitation with the link of the token whose hash was stored', async () => {
    const second = invitation({ id: InvitationId.parse('inv-2'), address: 'ola@example.com' });
    const ctx = setup(
      [
        { ok: true, providerMessageId: 'msg-1' },
        { ok: false, code: 'timeout', retry: true },
      ],
      [invitation(), second],
    );
    expect(await sendPendingInvitationEmails(ctx.deps)).toEqual({ sent: 1, failed: 0 });
    const first = `${'k'.repeat(42)}1`;
    expect(ctx.hashes[0]).toBe(sha256Hex(first));
    expect(ctx.sent.map((e) => [e.to, e.unsubscribeUrl])).toEqual([
      ['ivy@example.com', undefined],
      ['ola@example.com', undefined],
    ]);
    expect(ctx.sent[0]?.text).toContain(`https://app.example.com/invitation#${first}`);
    expect(ctx.sent[0]?.text).not.toContain(sha256Hex(first));
    expect(ctx.marked).toEqual(['sent inv-1 msg-1', 'failed inv-2 timeout true']);
    // Logs carry IDs and codes, never addresses, names or tokens.
    const log = ctx.lines.join('\n');
    expect(log).toContain('invitation email not sent');
    expect(log).not.toContain('@example.com');
    expect(log).not.toContain('Ada');
    expect(log).not.toContain(first);
  });

  it('does nothing when no invitation is due', async () => {
    const ctx = setup([], []);
    expect(await sendPendingInvitationEmails(ctx.deps)).toEqual({ sent: 0, failed: 0 });
    expect(ctx.sent).toEqual([]);
    expect(ctx.lines).toEqual([]);
  });
});
