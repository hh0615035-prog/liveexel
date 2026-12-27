import { describe, expect, it } from 'vitest';
import { maxDegradationBannerChars, maxErrorMessageChars } from './limits.js';
import {
  ClientErrorReport,
  HealthReport,
  PRODUCT_EVENTS,
  ProductEvent,
  ServiceStatus,
} from './observability.js';

const report = {
  kind: 'error',
  name: 'TypeError',
  message: 'x is undefined',
  stack: 'TypeError: x is undefined\n    at f (app.js:1:2)',
  path: '/workbooks/wb_1',
  occurredAt: '2026-01-01T00:00:00.000Z',
};

describe('ClientErrorReport', () => {
  it('accepts a scrubbed report', () => {
    expect(ClientErrorReport.parse(report)).toEqual(report);
    expect(ClientErrorReport.parse({ ...report, kind: 'render', stack: undefined })).toMatchObject({
      kind: 'render',
    });
  });

  it.each([
    ['a path with a query', { path: '/view?token=x' }],
    ['a path with a fragment', { path: '/view#token' }],
    ['a relative path', { path: 'workbooks' }],
    ['a name that is not an identifier', { name: '<img src=x>' }],
    ['a long message', { message: 'x'.repeat(maxErrorMessageChars + 1) }],
    ['an unknown kind', { kind: 'warning' }],
    ['an extra field', { email: 'a@example.com' }],
  ])('rejects %s', (_case, change) => {
    expect(ClientErrorReport.safeParse({ ...report, ...change }).success).toBe(false);
  });
});

describe('ServiceStatus', () => {
  it('carries a banner or null', () => {
    expect(ServiceStatus.parse({ banner: null })).toEqual({ banner: null });
    expect(ServiceStatus.parse({ banner: 'Slow saves' })).toEqual({ banner: 'Slow saves' });
    expect(ServiceStatus.safeParse({ banner: '' }).success).toBe(false);
    expect(
      ServiceStatus.safeParse({ banner: 'x'.repeat(maxDegradationBannerChars + 1) }).success,
    ).toBe(false);
  });
});

describe('HealthReport', () => {
  it('describes the checks without personal data', () => {
    const health = {
      status: 'degraded',
      checks: { database: { status: 'degraded', latencyMillis: 1500 } },
      uptimeSeconds: 12,
      features: { ai: false, webhooks: true, metrics: false },
      degradationBanner: true,
    };
    expect(HealthReport.parse(health)).toEqual(health);
    expect(HealthReport.safeParse({ ...health, users: 3 }).success).toBe(false);
  });
});

describe('ProductEvent', () => {
  it('has exactly the five product events', () => {
    expect(PRODUCT_EVENTS).toEqual([
      'signup',
      'workbook_created',
      'first_schema_saved',
      'first_live_cell',
      'first_public_link',
    ]);
    expect(ProductEvent.safeParse('page_view').success).toBe(false);
  });
});
