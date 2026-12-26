import {
  CellId,
  EMAIL_LOCALES,
  UnsubscribeToken,
  WorkbookId,
  WorkspaceId,
  foreignLinksIn,
} from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import type { BounceReport, EmailToSend } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import {
  EMAIL_TEMPLATES,
  createPostmarkProvider,
  newUnsubscribeToken,
  pollEmailBounces,
  renderEmail,
  sendPendingEmails,
  sha256Hex,
  type EmailProvider,
  type OutgoingEmail,
  type SendResult,
} from './email.js';

const silent = () => createLogger({ name: 'worker-test', level: 'silent' });
const APP = 'https://app.example.com';
const API = 'https://api.example.com/';

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** A fetch that answers each call with the next response (or throws it). */
const fakeFetch = (answers: readonly (Response | Error)[]) => {
  const calls: Call[] = [];
  let next = 0;
  const doFetch: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    calls.push({ url, init });
    const answer = answers[next];
    next += 1;
    if (answer === undefined) return Promise.reject(new Error('no more answers'));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { fetch: doFetch, calls };
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const outgoing: OutgoingEmail = {
  to: 'ann@example.com',
  subject: 'Subject',
  text: 'Text',
  unsubscribeUrl: 'https://api.example.com/email/unsubscribe/token',
};

const postmark = (answers: readonly (Response | Error)[]) => {
  const fake = fakeFetch(answers);
  const provider = createPostmarkProvider({
    apiKey: 'server-token', // secret-scan:allow test value, not a real token
    from: 'Live Tables <notify@example.com>',
    fetch: fake.fetch,
  });
  return { provider, calls: fake.calls };
};

describe('the Postmark provider', () => {
  it('sends a text email with the token header and one-click unsubscribe headers', async () => {
    const { provider, calls } = postmark([json({ ErrorCode: 0, MessageID: 'msg-1' })]);
    expect(await provider.send(outgoing)).toEqual({ ok: true, providerMessageId: 'msg-1' });
    const [call] = calls;
    expect(call?.url).toBe('https://api.postmarkapp.com/email');
    expect(call?.init?.method).toBe('POST');
    expect(call?.init?.redirect).toBe('error');
    expect(call?.init?.headers).toMatchObject({ 'X-Postmark-Server-Token': 'server-token' }); // secret-scan:allow test value, not a real token
    expect(JSON.parse(typeof call?.init?.body === 'string' ? call.init.body : 'null')).toEqual({
      From: 'Live Tables <notify@example.com>',
      To: 'ann@example.com',
      Subject: 'Subject',
      TextBody: 'Text',
      MessageStream: 'outbound',
      TrackOpens: false,
      TrackLinks: 'None',
      Headers: [
        { Name: 'List-Unsubscribe', Value: '<https://api.example.com/email/unsubscribe/token>' },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
      ],
    });
  });

  it.each<[string, Response | Error, SendResult]>([
    [
      'an inactive recipient',
      json({ ErrorCode: 406 }, 422),
      { ok: false, code: 'postmark_406', retry: false },
    ],
    [
      'a bad token',
      json({ ErrorCode: 10 }, 401),
      { ok: false, code: 'unauthorized', retry: false },
    ],
    ['a rate limit', json({}, 429), { ok: false, code: 'http_429', retry: true }],
    [
      'a server error',
      new Response('oops', { status: 503 }),
      { ok: false, code: 'http_503', retry: true },
    ],
    [
      'a timeout',
      Object.assign(new Error('t'), { name: 'TimeoutError' }),
      { ok: false, code: 'timeout', retry: true },
    ],
    ['a network error', new TypeError('fetch failed'), { ok: false, code: 'network', retry: true }],
    [
      'a success without an ID',
      json({ ErrorCode: 0 }),
      { ok: false, code: 'noMessageId', retry: false },
    ],
    [
      'an unknown status',
      new Response('', { status: 404 }),
      { ok: false, code: 'http_404', retry: false },
    ],
  ])('reports %s', async (_name, answer, expected) => {
    const { provider } = postmark([answer]);
    expect(await provider.send(outgoing)).toEqual(expected);
  });

  it('reads bounces and complaints page by page and ignores other report types', async () => {
    const bounce = (id: number, type: string, messageId: string | null) => ({
      ID: id,
      Type: type,
      MessageID: messageId,
      Email: 'someone@example.com',
      BouncedAt: '2026-12-25T10:00:00Z',
    });
    const { provider, calls } = postmark([
      json({
        TotalCount: 503,
        Bounces: [
          bounce(1, 'HardBounce', 'm-1'),
          bounce(2, 'SoftBounce', 'm-2'),
          bounce(3, 'SpamComplaint', 'm-3'),
          bounce(4, 'HardBounce', null),
        ],
      }),
      json({ TotalCount: 503, Bounces: [bounce(5, 'Blocked', 'm-5')] }),
    ]);
    const at = new Date('2026-12-25T10:00:00Z');
    expect(await provider.bounces(new Date('2026-12-24T08:00:00Z'))).toEqual<BounceReport[]>([
      { providerBounceId: '1', providerMessageId: 'm-1', kind: 'bounce', at },
      { providerBounceId: '3', providerMessageId: 'm-3', kind: 'complaint', at },
      { providerBounceId: '5', providerMessageId: 'm-5', kind: 'bounce', at },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.postmarkapp.com/bounces?count=500&offset=0&fromdate=2026-12-24',
      'https://api.postmarkapp.com/bounces?count=500&offset=500&fromdate=2026-12-24',
    ]);
  });

  it('gives null when the bounces cannot be read', async () => {
    expect(await postmark([json({}, 500)]).provider.bounces(new Date())).toBeNull();
    expect(await postmark([json({ nope: true })]).provider.bounces(new Date())).toBeNull();
    expect(await postmark([new TypeError('down')]).provider.bounces(new Date())).toBeNull();
  });
});

describe('the email templates', () => {
  const email = { message: 'Stock is low', workbookId: WorkbookId.parse('wb-1') };

  it.each(EMAIL_LOCALES)('has a %s template with the message and an app link only', (locale) => {
    const { subject, text } = renderEmail({ ...email, locale }, `${APP}/`);
    expect(subject).toBe(EMAIL_TEMPLATES[locale].subject);
    expect(text).toContain('Stock is low');
    expect(text).toContain(`${APP}/workbooks/wb-1`);
    expect(text).toContain(EMAIL_TEMPLATES[locale].footer);
    expect(foreignLinksIn(text, APP)).toEqual([]);
  });

  it('translates every template', () => {
    expect(EMAIL_TEMPLATES.ru.subject).not.toBe(EMAIL_TEMPLATES.en.subject);
    expect(EMAIL_TEMPLATES.es.footer).not.toBe(EMAIL_TEMPLATES.en.footer);
  });

  it('makes unsubscribe tokens of 32 random bytes', () => {
    const token = newUnsubscribeToken();
    expect(UnsubscribeToken.safeParse(token).success).toBe(true);
    expect(newUnsubscribeToken()).not.toBe(token);
    expect(sha256Hex(token)).toMatch(/^[0-9a-f]{64}$/);
  });
});

const pending = (id: string): EmailToSend => ({
  workspaceId: WorkspaceId.parse('ws'),
  id,
  address: `${id}@example.com`,
  locale: 'es',
  message: 'Hola',
  workbookId: WorkbookId.parse('wb'),
  cellId: CellId.parse('c'),
  attempts: 1,
});

describe('sending pending emails', () => {
  it('sends each claimed email with its own unsubscribe token and records the outcome', async () => {
    const queue = [pending('e1'), pending('e2'), pending('e3')];
    const claimedWith: string[] = [];
    const sentTo: OutgoingEmail[] = [];
    const marks: string[] = [];
    const answers: SendResult[] = [
      { ok: true, providerMessageId: 'p1' },
      { ok: false, code: 'timeout', retry: true },
      { ok: false, code: 'postmark_406', retry: false },
    ];
    const provider: EmailProvider = {
      send: (email) => {
        sentTo.push(email);
        return Promise.resolve(
          answers[sentTo.length - 1] ?? { ok: false, code: 'x', retry: false },
        );
      },
      bounces: () => Promise.resolve([]),
    };
    let tokens = 0;
    const result = await sendPendingEmails({
      claimNextEmail: (_at, tokenHash) => {
        claimedWith.push(tokenHash);
        return Promise.resolve(queue.shift() ?? null);
      },
      markEmailSent: (_ws, id, providerId) => {
        marks.push(`sent ${id} ${providerId}`);
        return Promise.resolve();
      },
      markEmailFailed: (_ws, id, code, retry) => {
        marks.push(`failed ${id} ${code} ${String(retry)}`);
        return Promise.resolve(retry ? 'retry' : 'failed');
      },
      provider,
      appUrl: APP,
      apiUrl: API,
      now: () => 0,
      newToken: () => `token-${String((tokens += 1))}`,
      logger: silent(),
    });
    expect(result).toEqual({ sent: 1, failed: 1 });
    expect(marks).toEqual(['sent e1 p1', 'failed e2 timeout true', 'failed e3 postmark_406 false']);
    expect(claimedWith).toEqual(['token-1', 'token-2', 'token-3', 'token-4'].map(sha256Hex));
    expect(sentTo[0]).toMatchObject({
      to: 'e1@example.com',
      subject: EMAIL_TEMPLATES.es.subject,
      unsubscribeUrl: 'https://api.example.com/email/unsubscribe/token-1',
    });
  });
});

describe('the bounce poll', () => {
  it('records new reports since two days ago and pauses workspaces with bad rates', async () => {
    const asked: Date[] = [];
    const reports: BounceReport[] = [
      { providerBounceId: '1', providerMessageId: 'm', kind: 'complaint', at: new Date(0) },
    ];
    const recorded: (readonly BounceReport[])[] = [];
    const paused = await pollEmailBounces({
      provider: {
        send: () => Promise.resolve({ ok: true, providerMessageId: 'x' }),
        bounces: (since) => {
          asked.push(since);
          return Promise.resolve(reports);
        },
      },
      recordBounces: (list) => {
        recorded.push(list);
        return Promise.resolve(list.length);
      },
      pauseWorkspacesWithBadReputation: () => Promise.resolve([WorkspaceId.parse('ws')]),
      now: () => Date.UTC(2026, 11, 26),
      logger: silent(),
    });
    expect(paused).toEqual(['ws']);
    expect(recorded).toEqual([reports]);
    expect(asked).toEqual([new Date(Date.UTC(2026, 11, 24))]);
  });

  it('still checks the rates when the provider cannot be read', async () => {
    let checked = false;
    await pollEmailBounces({
      provider: {
        send: () => Promise.resolve({ ok: true, providerMessageId: 'x' }),
        bounces: () => Promise.resolve(null),
      },
      recordBounces: () => Promise.reject(new Error('not called')),
      pauseWorkspacesWithBadReputation: () => {
        checked = true;
        return Promise.resolve([]);
      },
      now: () => 0,
      logger: silent(),
    });
    expect(checked).toBe(true);
  });
});
