import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  ErrorCode,
  ErrorEnvelope,
  MessageKey,
  REQUEST_ID_HEADER,
  httpStatusByErrorCode,
  makeError,
  makeSuccess,
  parseEnvelope,
  type Envelope,
} from './envelope.js';
import { RequestId } from './ids.js';
import { maxMessageKeyLength } from './limits.js';

const requestId = RequestId.parse('req_1');
const Item = z.object({ id: z.string(), count: z.int() }).strict();

describe('REQUEST_ID_HEADER', () => {
  it('names the response header that carries the request ID', () => {
    expect(REQUEST_ID_HEADER).toBe('X-Request-Id');
  });
});

describe('ErrorCode', () => {
  it('is the closed set from the spec', () => {
    expect(ErrorCode.options).toEqual([
      'VALIDATION',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'CONFLICT',
      'RATE_LIMITED',
      'BUDGET_EXCEEDED',
      'UPSTREAM_FAILED',
      'INTERNAL',
    ]);
  });

  it.each(['TEAPOT', 'validation', '', 'NOT FOUND'])('rejects %s', (code) => {
    expect(ErrorCode.safeParse(code).success).toBe(false);
  });
});

describe('httpStatusByErrorCode', () => {
  it.each([
    ['VALIDATION', 400],
    ['UNAUTHENTICATED', 401],
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
    ['CONFLICT', 409],
    ['RATE_LIMITED', 429],
    ['BUDGET_EXCEEDED', 422],
    ['UPSTREAM_FAILED', 502],
    ['INTERNAL', 500],
  ] as const)('maps %s to %i', (code, status) => {
    expect(httpStatusByErrorCode[code]).toBe(status);
  });

  it('covers every code with an HTTP error status, and nothing else', () => {
    expect(Object.keys(httpStatusByErrorCode).sort()).toEqual([...ErrorCode.options].sort());
    for (const status of Object.values(httpStatusByErrorCode)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
  });

  it('cannot be changed at runtime', () => {
    expect(Object.isFrozen(httpStatusByErrorCode)).toBe(true);
  });
});

describe('MessageKey', () => {
  it.each(['errors.notFound', 'errors.workbook.revisionConflict', 'a.b', 'errors.http502'])(
    'accepts the i18n key %s',
    (key) => {
      expect(MessageKey.safeParse(key).success).toBe(true);
    },
  );

  it.each([
    ['raw English', 'Workbook not found'],
    ['English sentence with a period', 'Not found.'],
    ['single segment', 'notFound'],
    ['capitalized segment', 'Errors.notFound'],
    ['empty segment', 'errors..notFound'],
    ['trailing dot', 'errors.notFound.'],
    ['snake case', 'errors.not_found'],
    ['too long', `errors.${'x'.repeat(maxMessageKeyLength)}`],
    ['empty', ''],
  ])('rejects %s', (_case, key) => {
    expect(MessageKey.safeParse(key).success).toBe(false);
  });
});

describe('makeError', () => {
  it('builds { error: { code, message, details?, requestId } }', () => {
    expect(
      makeError({ code: 'NOT_FOUND', message: 'errors.workbook.notFound', requestId }),
    ).toEqual({
      error: { code: 'NOT_FOUND', message: 'errors.workbook.notFound', requestId: 'req_1' },
    });
  });

  it('keeps JSON details', () => {
    const details = { field: 'tables.0.name', max: 200, path: ['a', 1], hint: null };
    const result = makeError({
      code: 'VALIDATION',
      message: 'errors.validation',
      details,
      requestId,
    });
    expect(result.error.details).toEqual(details);
  });

  it('omits details when not given', () => {
    const result = makeError({ code: 'INTERNAL', message: 'errors.internal', requestId });
    expect('details' in result.error).toBe(false);
  });

  it('refuses raw English as the message', () => {
    expect(() =>
      makeError({ code: 'INTERNAL', message: 'Something went wrong', requestId }),
    ).toThrow();
  });

  it('refuses an unknown code or a missing requestId', () => {
    const bad: unknown[] = [
      { code: 'OOPS', message: 'errors.internal', requestId },
      { code: 'INTERNAL', message: 'errors.internal' },
      { code: 'INTERNAL', message: 'errors.internal', requestId: '' },
    ];
    for (const input of bad) {
      expect(() => makeError(input as Parameters<typeof makeError>[0])).toThrow();
    }
  });
});

describe('ErrorEnvelope', () => {
  const valid = { error: { code: 'FORBIDDEN', message: 'errors.forbidden', requestId: 'r1' } };

  it.each([
    ['a stack trace field', { error: { ...valid.error, stack: 'Error: at x.ts:1' } }],
    ['a raw cause field', { error: { ...valid.error, cause: 'db down' } }],
    ['a top-level extra field', { ...valid, data: null }],
    ['non-JSON details', { error: { ...valid.error, details: { when: new Date(0) } } }],
    ['details that are not an object', { error: { ...valid.error, details: ['x'] } }],
    ['a flat shape', valid.error],
  ])('rejects %s', (_case, body) => {
    expect(ErrorEnvelope.safeParse(body).success).toBe(false);
  });
});

describe('makeSuccess', () => {
  it('builds { data, requestId }', () => {
    expect(makeSuccess({ id: 'a', count: 2 }, requestId)).toEqual({
      data: { id: 'a', count: 2 },
      requestId: 'req_1',
    });
  });

  it('allows null and array data', () => {
    expect(makeSuccess(null, requestId).data).toBeNull();
    expect(makeSuccess([1, 2], requestId).data).toEqual([1, 2]);
  });
});

describe('parseEnvelope', () => {
  it('round-trips a success envelope', () => {
    const body: unknown = JSON.parse(JSON.stringify(makeSuccess({ id: 'a', count: 2 }, requestId)));
    const result = parseEnvelope(Item, body);
    expect('error' in result).toBe(false);
    if (!('error' in result)) expect(result.data).toEqual({ id: 'a', count: 2 });
  });

  it('round-trips an error envelope', () => {
    const sent = makeError({
      code: 'CONFLICT',
      message: 'errors.workbook.revisionConflict',
      requestId,
    });
    const result = parseEnvelope(Item, JSON.parse(JSON.stringify(sent)));
    expect('error' in result && result.error.code).toBe('CONFLICT');
  });

  it.each([
    ['data that does not match the schema', { data: { id: 'a', count: 'two' }, requestId: 'r1' }],
    ['a missing requestId', { data: { id: 'a', count: 1 } }],
    ['a missing data field', { requestId: 'r1' }],
    [
      'both data and error',
      {
        data: { id: 'a', count: 1 },
        error: { code: 'INTERNAL', message: 'errors.internal', requestId: 'r1' },
        requestId: 'r1',
      },
    ],
    [
      'an error with raw English',
      { error: { code: 'INTERNAL', message: 'Oops', requestId: 'r1' } },
    ],
    ['a bare value', { id: 'a', count: 1 }],
    ['null', null],
    ['a string', 'Internal Server Error'],
  ])('throws on %s', (_case, body) => {
    expect(() => parseEnvelope(Item, body)).toThrow();
  });

  it('narrows to the data type', () => {
    const result = parseEnvelope(Item, { data: { id: 'a', count: 1 }, requestId: 'r1' });
    expectTypeOf(result).toEqualTypeOf<Envelope<z.output<typeof Item>>>();
    if (!('error' in result)) expectTypeOf(result.data.count).toEqualTypeOf<number>();
  });
});
