import { CellId, maxMillis, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { FetchOutcome, HttpGetRequest } from './request-pool.js';
import { runCell, type RunCellDeps } from './run-cell.js';
import { RATE_URL, testWorkbook, valueOf } from './testing/workbook.js';

const NOW = new Date('2026-12-25T10:07:31.500Z').getTime();

const json = (value: unknown): CellValue => ({ type: 'json', value }) as CellValue;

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
