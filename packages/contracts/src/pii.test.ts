import { describe, expect, it } from 'vitest';
import { SCRUBBED, scrubAndCut, scrubPath, scrubText, scrubValue } from './pii.js';

describe('scrubText', () => {
  it.each([
    ['an email address', 'No member alice.smith+work@example.co.uk here', 'alice.smith'],
    ['an IPv4 address', 'connect ECONNREFUSED 203.0.113.7:5432', '203.0.113.7'],
    ['an IPv6 address', 'from 2001:db8:85a3:0:0:8a2e:370:7334', '2001:db8'],
    ['a URL query', 'GET https://api.example.com/v1?key=abc123&city=Lisbon failed', 'abc123'],
    ['a URL fragment', 'open https://app.example.com/view#tok_abcdefgh', 'tok_abcdefgh'],
    ['a bearer token', 'Authorization: Bearer abcdefghijklmnop', 'abcdefghijklmnop'],
    ['a JWT', 'jwt eyJhbGciOiJI.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl', 'eyJzdWIi'],
    ['a secret assignment', 'password=hunter2 retry', 'hunter2'],
    ['a JSON secret', '{"api_key": "sk-live-1"}', 'sk-live-1'],
    ['a long token', `token ${'A1b2'.repeat(10)} expired`, 'A1b2A1b2'],
    ['a phone number', 'call +1 (555) 010-9999 now', '010-9999'],
    ['a card number', 'card 4111 1111 1111 1111 declined', '4111 1111'],
  ])('masks %s', (_case, text, hidden) => {
    const scrubbed = scrubText(text);
    expect(scrubbed).not.toContain(hidden);
  });

  it('keeps what helps find a bug: names, line numbers, short IDs', () => {
    const stack =
      'TypeError: Cannot read properties of undefined (reading "x")\n    at render (https://app.example.com/assets/index-3f2a.js:12:345)';
    expect(scrubText(stack)).toBe(stack);
    expect(scrubText('workbook wb_1 not found (revision 42)')).toBe(
      'workbook wb_1 not found (revision 42)',
    );
  });

  it('uses fixed placeholders', () => {
    expect(scrubText('mail bob@example.com')).toBe(`mail ${SCRUBBED.email}`);
    expect(scrubText('https://x.example/a?b=1')).toBe(`https://x.example/a?${SCRUBBED.query}`);
  });

  it('cuts after scrubbing', () => {
    expect(scrubAndCut('a'.repeat(20), 10)).toBe(`${'a'.repeat(9)}…`);
    expect(scrubAndCut('bob@example.com', 100)).toBe(SCRUBBED.email);
  });
});

describe('scrubPath', () => {
  it('drops the query string and the fragment, where tokens live', () => {
    expect(scrubPath('/view#token-value')).toBe('/view');
    expect(scrubPath('/invitation?token=x#y')).toBe('/invitation');
    expect(scrubPath('/workbooks/wb_1')).toBe('/workbooks/wb_1');
  });
});

describe('scrubValue', () => {
  it('replaces sensitive fields and scrubs every other string, nested', () => {
    expect(
      scrubValue({
        route: '/workbooks/:id',
        status: 500,
        email: 'a@example.com',
        displayName: 'Alice',
        session_token: 'x',
        nested: [{ value: { type: 'text', value: 'Coffee' }, note: 'from 10.0.0.1' }],
        tooltip: 'kept',
      }),
    ).toEqual({
      route: '/workbooks/:id',
      status: 500,
      email: SCRUBBED.redacted,
      displayName: SCRUBBED.redacted,
      session_token: SCRUBBED.redacted,
      nested: [{ value: SCRUBBED.redacted, note: `from ${SCRUBBED.ip}` }],
      tooltip: 'kept',
    });
  });

  it('stops at the redaction depth', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < 30; i += 1) deep = { child: deep };
    expect(JSON.stringify(scrubValue(deep))).toContain(SCRUBBED.redacted);
  });
});
