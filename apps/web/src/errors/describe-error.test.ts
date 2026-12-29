import { ErrorCode, ProxyErrorCode, proxyErrorMessageKey } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { LOCALES, MESSAGES, isMessageKey, translate } from '../i18n/translate.js';
import { copyText, type TextClipboard } from './clipboard.js';
import { DISPLAY_ERROR_CODES, ERROR_TEXT, describeError } from './describe-error.js';

const apiError = (code: string, extra: Record<string, unknown> = {}) => ({
  code,
  message: 'errors.something.happened',
  requestId: 'req_123',
  ...extra,
});

describe('describeError', () => {
  it.each(ErrorCode.options)('describes %s from an ApiError and from an envelope', (code) => {
    const expected = {
      code,
      message: ERROR_TEXT[code].message,
      action: ERROR_TEXT[code].action,
      params: {},
      requestId: 'req_123',
    };
    expect(describeError(apiError(code))).toEqual(expected);
    expect(describeError({ error: apiError(code) })).toEqual(expected);
  });

  it('uses the server message key when the app knows it', () => {
    expect(describeError(apiError('CONFLICT', { message: 'error.conflict.action' }))).toMatchObject(
      {
        message: 'error.conflict.action',
        action: 'error.conflict.action',
      },
    );
    // An unknown key falls back to the code's message, never to the key itself.
    expect(describeError(apiError('CONFLICT')).message).toBe('error.conflict.message');
  });

  it.each([
    ['UNAUTHENTICATED', 'errors.auth.required', 'error.unauthenticated.action'],
    ['FORBIDDEN', 'errors.auth.blocked', 'error.forbidden.action'],
    ['FORBIDDEN', 'errors.auth.forbidden', 'error.forbidden.action'],
    ['FORBIDDEN', 'errors.csrf.invalid', 'error.csrf.action'],
    ['CONFLICT', 'errors.auth.emailTaken', 'error.emailTaken.action'],
  ])('describes the sign-in error %s %s with its own text', (code, message, action) => {
    expect(describeError({ error: apiError(code, { message }) })).toMatchObject({
      code,
      message,
      action,
    });
  });

  it.each([
    ['VALIDATION', 'errors.workbook.invalid', 'error.validation.action'],
    ['VALIDATION', 'errors.workbook.cycle', 'error.validation.action'],
    ['CONFLICT', 'errors.workbook.operationRejected', 'error.conflict.action'],
    ['VALIDATION', 'errors.workbook.limitExceeded', 'error.validation.action'],
    ['VALIDATION', 'errors.workbook.tooLarge', 'error.validation.action'],
    ['NOT_FOUND', 'errors.workbook.notFound', 'error.notFound.action'],
    ['CONFLICT', 'errors.workbook.revisionConflict', 'error.conflict.action'],
    ['CONFLICT', 'errors.workbook.busy', 'error.rateLimited.action'],
    ['VALIDATION', 'errors.idempotencyKey.required', 'error.validation.action'],
    ['CONFLICT', 'errors.idempotencyKey.reused', 'error.conflict.action'],
    ['CONFLICT', 'errors.idempotencyKey.inProgress', 'error.conflict.action'],
    ['VALIDATION', 'errors.workbook.unknownSecretRef', 'error.validation.action'],
    ['VALIDATION', 'errors.secret.invalid', 'error.validation.action'],
    ['VALIDATION', 'errors.secret.tooLarge', 'error.validation.action'],
    ['CONFLICT', 'errors.secret.nameTaken', 'error.conflict.action'],
    ['NOT_FOUND', 'errors.secret.notFound', 'error.notFound.action'],
    ['VALIDATION', 'errors.proxy.invalid', 'error.validation.action'],
    ['VALIDATION', 'errors.proxy.blockedAddress', 'error.validation.action'],
    ['UPSTREAM_FAILED', 'errors.proxy.timeout', 'error.upstreamFailed.action'],
    ['NOT_FOUND', 'errors.proxy.secretNotFound', 'error.notFound.action'],
    ['RATE_LIMITED', 'errors.proxy.rateLimited', 'error.rateLimited.action'],
    ['NOT_FOUND', 'errors.webhook.disabled', 'error.notFound.action'],
    ['NOT_FOUND', 'errors.webhook.notFound', 'error.notFound.action'],
    ['NOT_FOUND', 'errors.webhook.cellNotFound', 'error.notFound.action'],
    ['CONFLICT', 'errors.webhook.tooMany', 'error.conflict.action'],
    ['CONFLICT', 'errors.webhook.shownOnce', 'error.conflict.action'],
    ['NOT_FOUND', 'errors.notification.notFound', 'error.notFound.action'],
    ['NOT_FOUND', 'errors.email.unsubscribeNotFound', 'error.notFound.action'],
    ['NOT_FOUND', 'errors.members.notFound', 'error.notFound.action'],
    ['CONFLICT', 'errors.members.lastAdmin', 'error.conflict.action'],
    ['CONFLICT', 'errors.members.cannotBlockSelf', 'error.conflict.action'],
    ['VALIDATION', 'errors.invitations.invalid', 'error.validation.action'],
    ['CONFLICT', 'errors.invitations.alreadyMember', 'error.conflict.action'],
    ['CONFLICT', 'errors.invitations.alreadyInvited', 'error.conflict.action'],
    ['RATE_LIMITED', 'errors.invitations.dailyCap', 'error.rateLimited.action'],
    ['NOT_FOUND', 'errors.invitations.notFound', 'error.notFound.action'],
    ['CONFLICT', 'errors.invitations.alreadyAccepted', 'error.conflict.action'],
    ['NOT_FOUND', 'errors.invitations.invalidLink', 'error.invitationExpired.action'],
    ['NOT_FOUND', 'errors.invitations.expired', 'error.invitationExpired.action'],
    ['FORBIDDEN', 'errors.invitations.wrongAccount', 'error.invitationWrongAccount.action'],
    ['FORBIDDEN', 'errors.invitations.blocked', 'error.forbidden.action'],
    ['NOT_FOUND', 'errors.draft.notFound', 'error.notFound.action'],
    ['CONFLICT', 'errors.draft.alreadySubmitted', 'error.conflict.action'],
    ['CONFLICT', 'errors.draft.notSubmitted', 'error.conflict.action'],
    ['VALIDATION', 'errors.draft.tooOld', 'error.validation.action'],
    ['CONFLICT', 'errors.draft.conflicts', 'error.conflict.action'],
    ['VALIDATION', 'errors.draft.resolutionInvalid', 'error.validation.action'],
    ['VALIDATION', 'errors.draft.brokenLinks', 'error.validation.action'],
    ['VALIDATION', 'errors.draft.nothingToApply', 'error.validation.action'],
    ['CONFLICT', 'errors.snapshot.nameTaken', 'error.conflict.action'],
    ['NOT_FOUND', 'errors.snapshot.notFound', 'error.notFound.action'],
    ['VALIDATION', 'errors.rollback.nothingToUndo', 'error.validation.action'],
    ['VALIDATION', 'errors.rollback.historyIncomplete', 'error.validation.action'],
    ['VALIDATION', 'errors.rollback.tooFar', 'error.validation.action'],
    ['CONFLICT', 'errors.rollback.notApplicable', 'error.conflict.action'],
  ])('describes the workbook error %s %s with its own text', (code, message, action) => {
    expect(describeError({ error: apiError(code, { message }) })).toMatchObject({
      code,
      message,
      action,
    });
  });

  it('describes a request that got no answer', () => {
    expect(describeError({ kind: 'network' })).toEqual({
      code: 'NETWORK',
      message: 'error.network.message',
      action: 'error.network.action',
      params: {},
    });
  });

  it('describes an answer without an envelope, keeping only the request ID', () => {
    expect(describeError({ kind: 'badResponse', status: 502, requestId: 'req_9' })).toEqual({
      code: 'BAD_RESPONSE',
      message: 'error.badResponse.message',
      action: 'error.badResponse.action',
      params: {},
      requestId: 'req_9',
    });
    expect(describeError({ kind: 'badResponse', status: 200 })).not.toHaveProperty('requestId');
  });

  it('keeps only scalar details, as placeholder values', () => {
    const described = describeError(
      apiError('VALIDATION', {
        details: {
          field: 'name',
          max: 3,
          nested: { secret: 'x' },
          list: [1],
          flag: true,
          none: null,
        },
      }),
    );
    expect(described.params).toEqual({ field: 'name', max: 3 });
  });

  it.each([
    ['raw JSON text', '{"error":{"code":"INTERNAL"}}'],
    ['an HTML error page', '<html><body>502 Bad Gateway</body></html>'],
    ['a thrown error', new Error('fetch failed')],
    ['null', null],
    ['undefined', undefined],
    ['an array', [apiError('INTERNAL')]],
    ['an unknown code', apiError('TEAPOT')],
    ['a missing request ID', { code: 'INTERNAL', message: 'errors.x' }],
    ['an invalid request ID', apiError('INTERNAL', { requestId: 'has spaces' })],
    ['a raw-text message', apiError('INTERNAL', { message: 'Database exploded at row 12' })],
    ['extra fields', apiError('INTERNAL', { stack: 'at db.ts:1' })],
    ['a success envelope', { data: { ok: true }, requestId: 'req_1' }],
    ['a network failure with extra fields', { kind: 'network', detail: 'ECONNREFUSED' }],
    ['a bad response without a status', { kind: 'badResponse' }],
    ['a bad response with a fractional status', { kind: 'badResponse', status: 1.5 }],
    [
      'a bad response with a bad request ID',
      { kind: 'badResponse', status: 502, requestId: '<b>' },
    ],
    ['a bad response with its body', { kind: 'badResponse', status: 502, body: '<html>' }],
    ['an unknown failure kind', { kind: 'timeout' }],
  ])('describes %s as UNKNOWN, with nothing from it', (_name, failure) => {
    expect(describeError(failure)).toEqual({
      code: 'UNKNOWN',
      message: 'error.unknown.message',
      action: 'error.unknown.action',
      params: {},
    });
  });
});

describe('error texts', () => {
  it('cover every contract error code, the client failures, plus UNKNOWN', () => {
    expect(Object.keys(ERROR_TEXT).sort()).toEqual([...DISPLAY_ERROR_CODES].sort());
    expect(DISPLAY_ERROR_CODES).toEqual([
      ...ErrorCode.options,
      'NETWORK',
      'BAD_RESPONSE',
      'UNKNOWN',
    ]);
  });

  it('give each code its own message and action', () => {
    const keys = DISPLAY_ERROR_CODES.flatMap((code) => [
      ERROR_TEXT[code].message,
      ERROR_TEXT[code].action,
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(LOCALES.filter((locale) => locale !== 'en'))('are translated into %s', (locale) => {
    for (const code of DISPLAY_ERROR_CODES) {
      for (const key of [ERROR_TEXT[code].message, ERROR_TEXT[code].action]) {
        expect(MESSAGES[locale][key]).not.toBe(MESSAGES.en[key]);
      }
    }
  });

  it('point to support with the request ID for internal errors and bad answers', () => {
    expect(translate('en', ERROR_TEXT.INTERNAL.action)).toContain('request ID');
    expect(translate('en', ERROR_TEXT.BAD_RESPONSE.action)).toContain('request ID');
  });
});

describe('copyText', () => {
  it('copies through the clipboard', async () => {
    const written: string[] = [];
    const clipboard: TextClipboard = {
      writeText: (text) => {
        written.push(text);
        return Promise.resolve();
      },
    };
    expect(await copyText('req_123', clipboard)).toBe('copied');
    expect(written).toEqual(['req_123']);
  });

  it('reports a refusal instead of throwing', async () => {
    const clipboard: TextClipboard = {
      writeText: () => Promise.reject(new Error('NotAllowedError')),
    };
    expect(await copyText('req_123', clipboard)).toBe('failed');
  });

  it('fails without a clipboard', async () => {
    expect(await copyText('req_123', undefined)).toBe('failed');
  });
});

describe('proxy errors', () => {
  it('has a message for every error code the proxy reports', () => {
    for (const code of ProxyErrorCode.options) {
      expect(isMessageKey(proxyErrorMessageKey(code))).toBe(true);
    }
  });
});
