import { ClientErrorReport, maxClientErrorReportsPerPage } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  clientErrorReportOf,
  createErrorReporter,
  installErrorHandlers,
  reportPathOf,
} from './error-reporter.js';

const AT = new Date('2026-12-28T10:00:00.000Z');

const collecting = (fail = false) => {
  const sent: ClientErrorReport[] = [];
  const reporter = createErrorReporter({
    send: (report) => {
      sent.push(report);
      return fail ? Promise.reject(new Error('offline')) : Promise.resolve();
    },
    pathname: () => '/workbooks/wb_1',
    now: () => AT,
  });
  return { sent, reporter };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('clientErrorReportOf', () => {
  it('describes an error as a valid, scrubbed report', () => {
    const error = new TypeError('cannot read jane@example.com of 198.51.100.7');
    error.stack = 'TypeError: Bearer abcdefghijklmnopqrstuvwxyz0123456789\n    at f (app.js:1:2)';
    const report = clientErrorReportOf(error, 'error', '/workbooks/wb_1', AT);
    expect(ClientErrorReport.safeParse(report).success).toBe(true);
    expect(report).toMatchObject({
      kind: 'error',
      name: 'TypeError',
      path: '/workbooks/wb_1',
      occurredAt: '2026-12-28T10:00:00.000Z',
    });
    const text = JSON.stringify(report);
    for (const leaked of ['jane@example.com', '198.51.100.7', 'abcdefghijklmnopqrstuvwxyz']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('never sends the content of a value that is not an error', () => {
    expect(
      clientErrorReportOf({ password: 'hunter2' }, 'unhandledRejection', '/', AT),
    ).toMatchObject({ name: 'NonError', message: 'object' });
    expect(clientErrorReportOf('plain text', 'unhandledRejection', '/', AT)?.message).toBe(
      'plain text',
    );
  });

  it('cuts long messages and stacks to the report limits', () => {
    const error = new Error('x'.repeat(5_000));
    error.stack = 'y'.repeat(20_000);
    const report = clientErrorReportOf(error, 'render', '/', AT);
    expect(report?.message.length).toBeLessThanOrEqual(1_000);
    expect(report?.stack?.length).toBeLessThanOrEqual(8_000);
  });
});

describe('reportPathOf', () => {
  it('keeps the path only: no query, fragment or whitespace', () => {
    expect(reportPathOf('/workbooks/wb_1')).toBe('/workbooks/wb_1');
    expect(reportPathOf('/view?token=abc#secret')).toBe('/view');
    expect(reportPathOf('/a b')).toBe('/ab');
    expect(reportPathOf('')).toBe('/');
  });
});

describe('createErrorReporter', () => {
  it('sends each distinct error once', async () => {
    const { sent, reporter } = collecting();
    reporter.report(new Error('first'), 'error');
    reporter.report(new Error('first'), 'unhandledRejection');
    reporter.report(new Error('second'), 'render');
    await flush();
    expect(sent.map((r) => [r.kind, r.message])).toEqual([
      ['error', 'first'],
      ['render', 'second'],
    ]);
  });

  it(`sends at most ${String(maxClientErrorReportsPerPage)} reports per page`, () => {
    const { sent, reporter } = collecting();
    for (let i = 0; i < maxClientErrorReportsPerPage + 5; i += 1) {
      reporter.report(new Error(`error ${String(i)}`), 'error');
    }
    expect(sent).toHaveLength(maxClientErrorReportsPerPage);
  });

  it('ignores a failed send', async () => {
    const { sent, reporter } = collecting(true);
    reporter.report(new Error('offline'), 'error');
    await flush();
    expect(sent).toHaveLength(1);
  });
});

describe('installErrorHandlers', () => {
  it('reports uncaught errors and unhandled rejections until removed', async () => {
    const { sent, reporter } = collecting();
    const target = new EventTarget();
    const remove = installErrorHandlers(target, reporter);
    target.dispatchEvent(Object.assign(new Event('error'), { error: new RangeError('bad') }));
    target.dispatchEvent(Object.assign(new Event('error'), { message: 'Script error.' }));
    target.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: new Error('lost') }),
    );
    remove();
    target.dispatchEvent(Object.assign(new Event('error'), { error: new Error('after') }));
    await flush();
    expect(sent.map((r) => [r.kind, r.name, r.message])).toEqual([
      ['error', 'RangeError', 'bad'],
      ['error', 'NonError', 'Script error.'],
      ['unhandledRejection', 'Error', 'lost'],
    ]);
  });
});
