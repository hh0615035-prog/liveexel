import { describe, expect, it } from 'vitest';
import {
  REDACTED,
  REDACTED_EMAIL,
  createLogger,
  createRedactingDestination,
  type CreateLoggerOptions,
} from './index.js';

// Fake credentials are assembled from pieces so the repository secret scan does not flag this
// file; at runtime they have the exact shape of real ones.
const FAKE_AWS_KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
const FAKE_OPENAI_KEY = ['sk-', 'proj-', 'abcdefghij', 'KLMNOPQRST', 'uvwxyz0123', '456789'].join(
  '',
);
const FAKE_BEARER_TOKEN = [
  'eyJhbGciOiJIUzI1NiJ9',
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
  'c2lnbmF0dXJlLXZhbHVl',
].join('.');
const FAKE_OPAQUE_TOKEN = ['opaque', 'Token', '9f8e7d6c5b4a'].join('-');

type Line = Record<string, unknown>;

/** A logger that writes into an array; returns the raw text and the parsed lines. */
const captureLogger = (options: Partial<CreateLoggerOptions> = {}) => {
  const raw: string[] = [];
  const logger = createLogger({
    name: 'test',
    destination: { write: (line: string) => raw.push(line) },
    ...options,
  });
  const lines = (): Line[] => raw.map((text) => JSON.parse(text) as Line);
  const text = (): string => raw.join('');
  return { logger, lines, text };
};

describe('createLogger', () => {
  it('masks a fake API key and a bearer token', () => {
    const { logger, lines, text } = captureLogger();

    logger.info(
      { upstream: { key: FAKE_AWS_KEY, header: `Bearer ${FAKE_BEARER_TOKEN}` } },
      `calling provider with ${FAKE_OPENAI_KEY} and Bearer ${FAKE_OPAQUE_TOKEN}`,
    );

    const output = text();
    expect(output).not.toContain(FAKE_AWS_KEY);
    expect(output).not.toContain(FAKE_OPENAI_KEY);
    expect(output).not.toContain(FAKE_BEARER_TOKEN);
    expect(output).not.toContain(FAKE_OPAQUE_TOKEN);
    const [line] = lines();
    expect(line?.['upstream']).toEqual({ key: REDACTED, header: `Bearer ${REDACTED}` });
    expect(line?.['msg']).toBe(`calling provider with ${REDACTED} and Bearer ${REDACTED}`);
  });

  it('removes Authorization and Cookie headers, in any case', () => {
    const { logger, lines, text } = captureLogger();

    logger.info({
      req: {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${FAKE_OPAQUE_TOKEN}`,
          cookie: 'sid=abc123',
          'Set-Cookie': 'sid=abc123; HttpOnly',
          'proxy-authorization': 'Basic dXNlcjpwYXNz',
          accept: 'application/json',
        },
      },
    });

    expect(lines()[0]?.['req']).toEqual({ method: 'GET', headers: { accept: 'application/json' } });
    expect(text()).not.toContain('abc123');
    expect(text()).not.toContain(FAKE_OPAQUE_TOKEN);
  });

  it('masks password, secret, token and api key fields', () => {
    const { logger, lines } = captureLogger();

    logger.info({
      password: 'hunter2',
      user: { newPassword: 'x', apiKey: 'k', api_key: 'k', clientSecret: 's', refreshToken: 't' },
      count: 3,
    });

    const [line] = lines();
    expect(line?.['password']).toBe(REDACTED);
    expect(line?.['user']).toEqual({
      newPassword: REDACTED,
      apiKey: REDACTED,
      api_key: REDACTED,
      clientSecret: REDACTED,
      refreshToken: REDACTED,
    });
    expect(line?.['count']).toBe(3);
  });

  it('masks emails everywhere', () => {
    const { logger, lines, text } = captureLogger();

    logger.info({ owner: 'alice@example.com' }, 'invited bob.smith+test@mail.example.org');

    const [line] = lines();
    expect(line?.['owner']).toBe(REDACTED_EMAIL);
    expect(line?.['msg']).toBe(`invited ${REDACTED_EMAIL}`);
    expect(text()).not.toContain('example.com');
  });

  it('redacts child bindings, format arguments and nested children', () => {
    const { logger, lines, text } = captureLogger();

    const child = logger.child({ apiKey: 'k', contact: 'ops@example.com', scope: 'job' });
    const grandchild = child.child({ auth: `Bearer ${FAKE_OPAQUE_TOKEN}` });
    grandchild.info('key %s for %s', FAKE_AWS_KEY, 'carol@example.com');

    expect(text()).not.toContain(FAKE_AWS_KEY);
    expect(text()).not.toContain(FAKE_OPAQUE_TOKEN);
    expect(text()).not.toContain('example.com');
    const [line] = lines();
    expect(line).toMatchObject({
      apiKey: REDACTED,
      contact: REDACTED_EMAIL,
      scope: 'job',
      auth: REDACTED,
      msg: `key ${REDACTED} for ${REDACTED_EMAIL}`,
    });
  });

  it('redacts errors: message, stack and extra fields', () => {
    const { logger, lines, text } = captureLogger();
    const error = Object.assign(new Error(`upstream rejected ${FAKE_AWS_KEY}`), {
      token: FAKE_OPAQUE_TOKEN,
      owner: 'dave@example.com',
    });

    logger.error(error);
    logger.error({ err: error, requestId: 'req_1' }, 'request failed');

    expect(text()).not.toContain(FAKE_AWS_KEY);
    expect(text()).not.toContain(FAKE_OPAQUE_TOKEN);
    expect(text()).not.toContain('dave@example.com');
    const [first, second] = lines();
    expect(first?.['msg']).toBe(`upstream rejected ${REDACTED}`);
    expect(first?.['err']).toMatchObject({
      type: 'Error',
      message: `upstream rejected ${REDACTED}`,
      token: REDACTED,
      owner: REDACTED_EMAIL,
    });
    expect(second).toMatchObject({ requestId: 'req_1', msg: 'request failed' });
  });

  it('handles circular objects without leaking', () => {
    const { logger, lines } = captureLogger();
    const loop: Record<string, unknown> = { password: 'p' };
    loop['self'] = loop;

    logger.info({ loop });

    expect(lines()[0]?.['loop']).toEqual({ password: REDACTED, self: '[Circular]' });
  });

  it('writes JSON lines with level, time and name, and respects the level', () => {
    const { logger, lines } = captureLogger({ name: 'api', level: 'warn' });

    logger.info('hidden');
    logger.warn('shown');

    const all = lines();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ level: 40, name: 'api', msg: 'shown' });
    expect(typeof all[0]?.['time']).toBe('string');
  });
});

describe('createRedactingDestination', () => {
  it('redacts each line of a chunk separately', () => {
    const written: string[] = [];
    const destination = createRedactingDestination({ write: (line: string) => written.push(line) });

    destination.write(`{"msg":"a ${FAKE_AWS_KEY}"}\n{"password":"p"}\n`);

    expect(written).toEqual([`{"msg":"a ${REDACTED}"}\n`, `{"password":"${REDACTED}"}\n`]);
  });
});
