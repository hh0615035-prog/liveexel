// The static web hosting sends the same security headers as the API (P49): the same names, the
// same values, and a Content-Security-Policy that keeps the API's restrictions (no framing, no
// <base>, no form posts, no plugins) while allowing the app's own scripts, styles and API calls.
import { describe, expect, it } from 'vitest';
import { SECURITY_HEADERS } from '../apps/api/src/middleware/security-headers.js';
import { webSecurityHeaders } from '../apps/web/src/site/headers.js';

const directives = (csp: string): Map<string, string> =>
  new Map(
    csp.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values.join(' ')];
    }),
  );

describe('web hosting headers', () => {
  const web = webSecurityHeaders('https://api.example.com');

  it('has every header of the API, with the same value except the policy', () => {
    expect(Object.keys(web).sort()).toEqual(Object.keys(SECURITY_HEADERS).sort());
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (name !== 'Content-Security-Policy') expect(web[name]).toBe(value);
    }
  });

  it('keeps the restrictions of the API policy', () => {
    const api = directives(SECURITY_HEADERS['Content-Security-Policy'] ?? '');
    const policy = directives(web['Content-Security-Policy'] ?? '');
    for (const name of ['frame-ancestors', 'base-uri', 'form-action']) {
      expect(policy.get(name)).toBe(api.get(name));
    }
    expect(policy.get('object-src')).toBe("'none'");
    expect(policy.get('script-src')).toBe("'self'");
  });
});
