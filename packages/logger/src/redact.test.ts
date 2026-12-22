import { maxLogRedactionDepth, maxLogStringLength } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  REDACTED,
  REDACTED_EMAIL,
  STRING_CUT_MARKER,
  TRUNCATED,
  UNPARSABLE_LINE_MESSAGE,
  isRemovedKey,
  isSecretKey,
  redactLine,
  redactString,
  redactValue,
} from './redact.js';

// Assembled from pieces so the repository secret scan does not flag this file.
const piece = (...parts: string[]): string => parts.join('');
const LETTERS = 'abcdefghijABCDEFGHIJklmnopqrstKLMNOPQRST';

describe('redactString', () => {
  it.each([
    ['AWS access key id', piece('AKIA', 'IOSFODNN7', 'EXAMPLE')],
    ['GitHub token', piece('ghp_', LETTERS)],
    ['GitHub fine-grained token', piece('github_pat_', LETTERS, LETTERS)],
    ['GitLab token', piece('glpat-', LETTERS.slice(0, 20))],
    ['Slack token', piece('xoxb-', '1234567890-abcdef')],
    ['Slack webhook', piece('https://hooks.slack.com', '/services/T000/B000/XXXX')],
    ['Stripe key', piece('sk_', 'live_', LETTERS.slice(0, 24))],
    ['Google API key', piece('AIza', LETTERS.slice(0, 35))],
    ['Anthropic key', piece('sk-', 'ant-', 'api03-', LETTERS)],
    ['OpenAI key', piece('sk-', 'proj-', LETTERS)],
    ['npm token', piece('npm_', LETTERS.slice(0, 36))],
    ['SendGrid key', piece('SG.', LETTERS.slice(0, 22), '.', LETTERS, 'abc')],
    ['JWT', piece('eyJ', 'hbGciOiJIUzI1NiJ9', '.eyJ', 'zdWIiOiIxMjM0In0', '.', 'c2lnbmF0dXJl')],
  ])('masks a %s inside text', (_name, secret) => {
    const result = redactString(`before ${secret} after`);
    expect(result).toBe(`before ${REDACTED} after`);
  });

  it('masks a private key block', () => {
    const block = piece(
      '-----BEGIN ',
      'RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
    );
    expect(redactString(`key: ${block} done`)).not.toContain('MIIabc');
  });

  it('masks bearer and basic credentials but keeps the scheme', () => {
    expect(redactString('sent Bearer abc.def-ghi_jkl upstream')).toBe(
      `sent Bearer ${REDACTED} upstream`,
    );
    expect(redactString('bearer xyz==')).toBe(`bearer ${REDACTED}`);
    expect(redactString('sent bearer Bearer zzz9 ok')).toBe(`sent bearer ${REDACTED} ok`);
    expect(redactString('Basic dXNlcjpwYXNzd29yZA==')).toBe(`Basic ${REDACTED}`);
  });

  it('masks the whole value of Authorization and Cookie header text', () => {
    expect(redactString('Authorization: Bearer abc.def')).toBe(`Authorization: ${REDACTED}`);
    expect(redactString('GET /\r\nCookie: sid=abc; theme=dark\r\nAccept: */*')).toBe(
      `GET /\r\nCookie: ${REDACTED}\r\nAccept: */*`,
    );
    expect(redactString('{"set-cookie":"sid=abc; HttpOnly","ok":1}')).toBe(
      `{"set-cookie":"${REDACTED}","ok":1}`,
    );
    expect(redactString('proxy-authorization=Digest xyz')).toBe(`proxy-authorization=${REDACTED}`);
  });

  it('masks secret assignments in free text, JSON text and query strings', () => {
    expect(redactString('password=hunter2 next')).toBe(`password=${REDACTED} next`);
    expect(redactString('GET /cb?code=1&access_token=abc&x=2')).toBe(
      `GET /cb?code=1&access_token=${REDACTED}&x=2`,
    );
    expect(redactString('{"client_secret":"s3cr3t"}')).toBe(`{"client_secret":"${REDACTED}"}`);
    expect(redactString('apiKey: k1')).toBe(`apiKey: ${REDACTED}`);
  });

  it('masks credentials in URLs', () => {
    expect(redactString('postgres://admin:pa55@db.internal:5432/app')).toBe(
      `postgres://${REDACTED}@db.internal:5432/app`,
    );
  });

  it('masks emails', () => {
    expect(redactString('to a.b+c@sub.example.co.uk, cc x@y.io')).toBe(
      `to ${REDACTED_EMAIL}, cc ${REDACTED_EMAIL}`,
    );
  });

  it('leaves ordinary text alone', () => {
    const text = 'Request req_123 took 12 ms; 3 rows at 2026-12-22T10:00:00Z (status=ok)';
    expect(redactString(text)).toBe(text);
  });

  it('is idempotent', () => {
    const once = redactString(
      `Bearer abc password=x ${piece('AKIA', 'IOSFODNN7', 'EXAMPLE')} a@b.io`,
    );
    expect(redactString(once)).toBe(once);
  });

  it('cuts long strings and drops the partial word at the cut', () => {
    const secretAtCut = piece('AKIA', 'IOSFODNN7', 'EXAMPLE');
    const prefix = 'a '.repeat((maxLogStringLength - 10) / 2);
    const result = redactString(`${prefix}${secretAtCut} tail`);
    expect(result.endsWith(STRING_CUT_MARKER)).toBe(true);
    expect(result.length).toBeLessThanOrEqual(maxLogStringLength + STRING_CUT_MARKER.length);
    expect(result).not.toContain('AKIA');
  });

  it('stays fast on hostile input', () => {
    // Long inputs are cut first; the rest are just under the cut, shaped to make regexes backtrack.
    const near = maxLogStringLength - 16;
    const hostile = [
      'a'.repeat(100_000),
      `${'a'.repeat(near)} @`,
      `${'a.'.repeat(near / 2)} @`,
      `a@${'b.'.repeat(near / 2)}1`,
      `a@${'b-'.repeat(near / 2)}`,
      'a-'.repeat(near / 2),
      `${'token'.repeat(near / 5)}`,
      `${'password '.repeat(near / 9)}`,
      `x://${'a:'.repeat(near / 2)}`,
      `x://${'a'.repeat(near)}:`,
      `Bearer ${'a'.repeat(near)}!`,
      'bearer '.repeat(near / 7),
      'cookie:'.repeat(near / 7),
      `${piece('-----BEGIN ', 'PRIVATE KEY-----')}${'a'.repeat(near)}`,
    ];
    const start = performance.now();
    for (const text of hostile) redactString(text);
    // About 20 ms in total when every regex is linear; quadratic versions took over 250 ms.
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('key rules', () => {
  it.each(['authorization', 'Authorization', 'COOKIE', 'set-cookie', 'Proxy-Authorization'])(
    'removes %s',
    (key) => {
      expect(isRemovedKey(key)).toBe(true);
    },
  );

  it.each([
    'password',
    'passwd',
    'secret',
    'clientSecret',
    'token',
    'refresh_token',
    'apiKey',
    'API_KEY',
    'x-api-key',
    'privateKey',
    'accessKey',
    'credentials',
    'sessionId',
    'auth',
  ])('masks %s', (key) => {
    expect(isSecretKey(key)).toBe(true);
  });

  it.each(['requestId', 'author', 'name', 'level', 'msg', 'status'])('keeps %s', (key) => {
    expect(isRemovedKey(key)).toBe(false);
    expect(isSecretKey(key)).toBe(false);
  });
});

describe('redactValue', () => {
  it('walks objects and arrays and never mutates the input', () => {
    const input = {
      headers: { authorization: 'Bearer x', Cookie: 'c' },
      list: [{ password: 'p' }, 'mail me@example.com', 3, true, null],
    };
    const snapshot = structuredClone(input);

    expect(redactValue(input)).toEqual({
      headers: {},
      list: [{ password: REDACTED }, `mail ${REDACTED_EMAIL}`, 3, true, null],
    });
    expect(input).toEqual(snapshot);
  });

  it('masks a secret-named field whatever its type', () => {
    expect(redactValue({ token: { nested: 'x' }, secret: 42 })).toEqual({
      token: REDACTED,
      secret: REDACTED,
    });
  });

  it(`replaces values nested deeper than ${String(maxLogRedactionDepth)} levels`, () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < maxLogRedactionDepth + 5; i += 1) deep = { d: deep };
    const text = JSON.stringify(redactValue(deep));
    expect(text).toContain(TRUNCATED);
    expect(text).not.toContain('leaf');
  });
});

describe('redactLine', () => {
  it('returns one redacted JSON line', () => {
    expect(redactLine('{"level":30,"msg":"hi a@b.io","cookie":"c"}\n')).toBe(
      `{"level":30,"msg":"hi ${REDACTED_EMAIL}"}\n`,
    );
  });

  it('never passes through a line that is not JSON', () => {
    const line = redactLine('not json password=hunter2');
    expect(line).not.toContain('hunter2');
    expect(JSON.parse(line)).toEqual({ level: 50, msg: UNPARSABLE_LINE_MESSAGE });
  });
});
