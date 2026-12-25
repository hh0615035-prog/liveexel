import { describe, expect, it } from 'vitest';
import { maxProxyUrlLength } from './limits.js';
import {
  ProxyErrorCode,
  ProxyTestRequest,
  ProxyTestResult,
  proxyErrorMessageKey,
} from './proxy.js';

describe('ProxyTestRequest', () => {
  it('accepts an https URL, with a secret and headers', () => {
    expect(
      ProxyTestRequest.safeParse({
        url: 'https://api.example.com/rates?base=EUR',
        secretRef: 'sec_1',
        headers: [{ name: 'X-Api-Key', value: '{secret}' }],
      }).success,
    ).toBe(true);
    expect(ProxyTestRequest.safeParse({ url: 'https://api.example.com/' }).success).toBe(true);
  });

  it.each([
    ['http', { url: 'http://api.example.com/' }],
    ['a URL over the limit', { url: `https://a.example/${'x'.repeat(maxProxyUrlLength)}` }],
    [
      'headers without a secret',
      { url: 'https://a.example/', headers: [{ name: 'X', value: '1' }] },
    ],
    ['another field', { url: 'https://a.example/', method: 'POST' }],
  ])('refuses %s', (_label, body) => {
    expect(ProxyTestRequest.safeParse(body).success).toBe(false);
  });
});

describe('ProxyTestResult', () => {
  it('carries the status, the preview and a sample', () => {
    const result = {
      status: 200,
      contentType: 'json',
      preview: '{"rate":1.1}',
      truncated: false,
      sample: { type: 'json', value: { rate: 1.1 } },
    };
    expect(ProxyTestResult.parse(result)).toEqual(result);
    expect(ProxyTestResult.safeParse({ ...result, headers: {} }).success).toBe(false);
  });
});

describe('proxy error codes', () => {
  it('have camelCase i18n keys', () => {
    expect(proxyErrorMessageKey('BLOCKED_ADDRESS')).toBe('errors.proxy.blockedAddress');
    expect(proxyErrorMessageKey('TIMEOUT')).toBe('errors.proxy.timeout');
    for (const code of ProxyErrorCode.options) {
      expect(proxyErrorMessageKey(code)).toMatch(/^errors\.proxy\.[a-z][a-zA-Z]*$/);
    }
  });
});
