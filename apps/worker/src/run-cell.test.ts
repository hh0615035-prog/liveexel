import {
  CellId,
  maxMillis,
  type CellSettings,
  type CellValue,
  type Workbook,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { FetchOutcome, HttpGetRequest } from './request-pool.js';
import { runCell, type RunCellDeps } from './run-cell.js';
import { RATE_URL, SETTINGS, alertSchema, testWorkbook, valueOf } from './testing/workbook.js';

const NOW = new Date('2026-12-25T10:07:31.500Z').getTime();

const json = (value: unknown): CellValue => ({ type: 'json', value }) as CellValue;
const num = (value: string): CellValue => ({ type: 'number', value });

/** The test workbook with rate-1 and its copy at `value`, and rate-1's settings changed. */
const withRate = (value: CellValue, settings: Partial<CellSettings> = {}): Workbook => {
  const workbook = testWorkbook();
  return {
    ...workbook,
    tables: workbook.tables.map((table) => ({
      ...table,
      cells: table.cells.map((cell) => {
        if (cell.id === 'copy-1') return { ...cell, value };
        if (cell.id !== 'rate-1') return cell;
        return { ...cell, value, settings: { ...SETTINGS, ...settings } };
      }),
    })),
  };
};

/** Answers by URL; records every request. */
const fetcher = (answers: Readonly<Record<string, FetchOutcome>>) => {
  const requests: HttpGetRequest[] = [];
  const fetch = (request: HttpGetRequest): Promise<FetchOutcome> => {
    requests.push(request);
    return Promise.resolve(answers[request.url] ?? { ok: false, code: 'CONNECTION_FAILED' });
  };
  return { fetch, requests };
};

let ids = 0;
const deps = (fetch: RunCellDeps['fetch'], now: () => number = () => NOW): RunCellDeps => ({
  fetch,
  now,
  generateId: () => `op-${String((ids += 1))}`,
});

/** The test workbook where copy-1 (a dependent of rate-1) asks for a notification. */
const withAlert = (rate: CellValue = json(1)): Workbook => {
  const workbook = withRate(rate);
  return {
    ...workbook,
    tables: workbook.tables.map((table) => ({
      ...table,
      cells: table.cells.map((cell) =>
        cell.id === 'copy-1'
          ? { ...cell, schema: alertSchema('rate-1', 'Rate is now {value}') }
          : cell,
      ),
    })),
  };
};

describe('runCell', () => {
  it('fetches, evaluates, recomputes dependents and stores values with operations', async () => {
    const { fetch, requests } = fetcher({ [RATE_URL]: { ok: true, value: json(2) } });
    const workbook = testWorkbook();
    const run = await runCell(workbook, CellId.parse('rate-1'), deps(fetch));
    if (run.status !== 'ran') throw new Error('expected a run');
    expect(requests.map((request) => request.url)).toEqual([RATE_URL]);
    expect(valueOf(run.workbook, 'rate-1')).toEqual(json(2));
    expect(valueOf(run.workbook, 'copy-1')).toEqual(json(2));
    expect(valueOf(run.workbook, 'rate-2')).toEqual(json(1));
    expect(run.workbook.revision).toBe(0);
    expect(run.errors).toEqual([]);
    expect(run.sourceFailed).toBe(false);
    expect(run.updates).toEqual([
      {
        tableId: 'rates',
        cellId: 'rate-1',
        errors: [],
        run: { at: new Date(NOW), sourceFailed: false },
      },
      { tableId: 'rates', cellId: 'copy-1', errors: [] },
    ]);
    // The input workbook is never changed.
    expect(valueOf(workbook, 'rate-1')).toEqual(json(1));
  });

  it('keeps the last good value on an upstream failure, as a source failure', async () => {
    const { fetch } = fetcher({ [RATE_URL]: { ok: false, code: 'UPSTREAM_STATUS' } });
    const workbook = testWorkbook();
    const run = await runCell(workbook, CellId.parse('rate-1'), deps(fetch));
    expect(run).toEqual({
      status: 'ran',
      workbook,
      updates: [
        {
          tableId: 'rates',
          cellId: 'rate-1',
          errors: ['UPSTREAM_STATUS'],
          run: { at: new Date(NOW), sourceFailed: true },
        },
      ],
      errors: ['UPSTREAM_STATUS'],
      sourceFailed: true,
      notifications: [],
    });
  });

  it('keeps the last good value when the run hits a limit', async () => {
    const { fetch } = fetcher({ [RATE_URL]: { ok: true, value: json(5) } });
    let clock = NOW;
    // Every reading of the clock is past the time budget.
    const slow = () => (clock += maxMillis + 1);
    const run = await runCell(testWorkbook(), CellId.parse('rate-1'), deps(fetch, slow));
    if (run.status !== 'ran') throw new Error('expected a run');
    expect(run.errors).toEqual(['BUDGET_EXCEEDED']);
    expect(run.sourceFailed).toBe(false);
    expect(valueOf(run.workbook, 'rate-1')).toEqual(json(1));
  });

  it('repeats until no new request appears (a URL built from an earlier result)', async () => {
    const { fetch, requests } = fetcher({
      'https://a.example.com/id': { ok: true, value: { type: 'text', value: '42' } },
      'https://b.example.com/items/42': { ok: true, value: json({ name: 'Answer' }) },
    });
    const run = await runCell(testWorkbook(), CellId.parse('chain-1'), deps(fetch));
    if (run.status !== 'ran') throw new Error('expected a run');
    expect(requests.map((request) => request.url)).toEqual([
      'https://a.example.com/id',
      'https://b.example.com/items/42',
    ]);
    expect(valueOf(run.workbook, 'chain-1')).toEqual(json({ name: 'Answer' }));
  });

  it('fills request URLs from the cells the schema reads', async () => {
    const { fetch, requests } = fetcher({
      'https://api.example.com/items/7': { ok: true, value: json(7) },
    });
    const run = await runCell(testWorkbook(), CellId.parse('fetch-1'), deps(fetch));
    expect(requests.map((request) => request.url)).toEqual(['https://api.example.com/items/7']);
    expect(run.status === 'ran' && valueOf(run.workbook, 'fetch-1')).toEqual(json(7));
  });

  describe('notify requests', () => {
    it('returns the notify requests of recomputed cells that computed', async () => {
      const { fetch } = fetcher({ [RATE_URL]: { ok: true, value: num('7') } });
      const run = await runCell(withAlert(num('5')), CellId.parse('rate-1'), deps(fetch));
      if (run.status !== 'ran') throw new Error('expected a run');
      expect(run.notifications).toEqual([
        { cellId: 'copy-1', channel: 'email', message: 'Rate is now 7', recipients: ['user-1'] },
      ]);
    });

    it('asks for none when the run fails or the change is below the threshold', async () => {
      const failed = fetcher({ [RATE_URL]: { ok: false, code: 'UPSTREAM_STATUS' } });
      const run = await runCell(withAlert(), CellId.parse('rate-1'), deps(failed.fetch));
      expect(run.status === 'ran' && run.notifications).toEqual([]);
      const small = fetcher({ [RATE_URL]: { ok: true, value: num('100.05') } });
      const quiet = await runCell(withAlert(num('100')), CellId.parse('rate-1'), deps(small.fetch));
      expect(quiet.status === 'ran' && quiet.notifications).toEqual([]);
    });
  });

  describe('the change threshold', () => {
    const answer = (value: CellValue) => fetcher({ [RATE_URL]: { ok: true, value } }).fetch;

    it('does not publish a change below the default 0.1 %, nor recompute dependents', async () => {
      const workbook = withRate(num('100'));
      const run = await runCell(workbook, CellId.parse('rate-1'), deps(answer(num('100.05'))));
      expect(run).toEqual({
        status: 'ran',
        workbook,
        updates: [
          {
            tableId: 'rates',
            cellId: 'rate-1',
            errors: [],
            run: { at: new Date(NOW), sourceFailed: false },
          },
        ],
        errors: [],
        sourceFailed: false,
        notifications: [],
      });
    });

    it('publishes a change of at least the threshold and recomputes dependents', async () => {
      const run = await runCell(
        withRate(num('100')),
        CellId.parse('rate-1'),
        deps(answer(num('100.1'))),
      );
      if (run.status !== 'ran') throw new Error('expected a run');
      expect(valueOf(run.workbook, 'rate-1')).toEqual(num('100.1'));
      expect(valueOf(run.workbook, 'copy-1')).toEqual(num('100.1'));
    });

    it.each<[string, Partial<CellSettings>, string, boolean]>([
      ['a 5 % threshold keeps a 4 % change', { changeThresholdPercent: 5 }, '104', false],
      ['a 5 % threshold publishes a 6 % change', { changeThresholdPercent: 5 }, '94', true],
      ['a threshold of 0 publishes any change', { changeThresholdPercent: 0 }, '100.0001', true],
    ])('%s', async (_name, settings, next, published) => {
      const run = await runCell(
        withRate(num('100'), settings),
        CellId.parse('rate-1'),
        deps(answer(num(next))),
      );
      if (run.status !== 'ran') throw new Error('expected a run');
      expect(valueOf(run.workbook, 'rate-1')).toEqual(num(published ? next : '100'));
    });

    it('always publishes a change of another kind of value', async () => {
      const run = await runCell(
        withRate(json({ rate: 1 })),
        CellId.parse('rate-1'),
        deps(answer(json({ rate: 1.0001 }))),
      );
      expect(run.status === 'ran' && valueOf(run.workbook, 'rate-1')).toEqual(
        json({ rate: 1.0001 }),
      );
    });
  });

  it('does not run a paused cell', async () => {
    const { fetch, requests } = fetcher({ [RATE_URL]: { ok: true, value: json(2) } });
    const paused = withRate(json(1), { paused: true });
    expect(await runCell(paused, CellId.parse('rate-1'), deps(fetch))).toEqual({
      status: 'paused',
    });
    expect(requests).toEqual([]);
  });

  it('runs nothing for a cell that is gone or has no schema', async () => {
    const { fetch, requests } = fetcher({});
    expect(await runCell(testWorkbook(), CellId.parse('nope'), deps(fetch))).toEqual({
      status: 'gone',
    });
    expect(await runCell(testWorkbook(), CellId.parse('id-1'), deps(fetch))).toEqual({
      status: 'gone',
    });
    expect(requests).toEqual([]);
  });
});
