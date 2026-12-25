import { describe, expect, it } from 'vitest';
import { HttpHeader, HttpHeaderName, HttpHeaders, isAllowedHeaderName } from './http-headers.js';
import { maxProxyHeaderValueLength, maxProxyHeaders } from './limits.js';

describe('HttpHeaderName', () => {
  it.each(['Authorization', 'X-Api-Key', 'Accept', 'x_token', 'If-None-Match'])(
    'accepts %s',
    (name) => {
      expect(HttpHeaderName.safeParse(name).success).toBe(true);
    },
  );

  it.each([
    'Host',
    'cookie',
    'Set-Cookie',
    'Content-Length',
    'Transfer-Encoding',
    'Connection',
    'Accept-Encoding',
    'Proxy-Authorization',
    'Sec-Fetch-Site',
    'X-Forwarded-For',
    'Forwarded',
  ])('refuses %s, which the proxy owns', (name) => {
    expect(isAllowedHeaderName(name)).toBe(false);
    expect(HttpHeaderName.safeParse(name).success).toBe(false);
  });

  it.each(['', 'Bad Name', 'Name:', 'Ünïcode', 'a'.repeat(65), 'line\nbreak'])(
    'refuses the malformed name %j',
    (name) => {
      expect(HttpHeaderName.safeParse(name).success).toBe(false);
    },
  );
});

describe('HttpHeader values', () => {
  it('accepts visible text with the secret placeholder', () => {
    expect(HttpHeader.safeParse({ name: 'Authorization', value: 'Bearer {secret}' }).success).toBe(
      true,
    );
  });

  it.each([
    ['a line break (header injection)', 'x\r\nCookie: a=b'],
    ['a NUL byte', 'x\u0000y'],
    ['non-ASCII text', 'clé'],
    ['a value over the limit', 'x'.repeat(maxProxyHeaderValueLength + 1)],
  ])('refuses %s', (_label, value) => {
    expect(HttpHeader.safeParse({ name: 'X-Key', value }).success).toBe(false);
  });
});

describe('HttpHeaders', () => {
  it('allows each name once, ignoring case', () => {
    const twice = [
      { name: 'X-Key', value: '1' },
      { name: 'x-key', value: '2' },
    ];
    expect(HttpHeaders.safeParse(twice).success).toBe(false);
  });

  it('allows at most maxProxyHeaders headers', () => {
    const many = Array.from({ length: maxProxyHeaders + 1 }, (_, i) => ({
      name: `X-H${String(i)}`,
      value: 'v',
    }));
    expect(HttpHeaders.safeParse(many).success).toBe(false);
    expect(HttpHeaders.safeParse(many.slice(1)).success).toBe(true);
  });
});
