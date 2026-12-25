import {
  CellId,
  TableId,
  WorkbookId,
  WorkspaceId,
  failureBackoffBaseMillis,
  failureBackoffMaxMillis,
  minCellRunIntervalMillis,
  minSettleMillis,
  type CellSettings,
} from '@livetables/contracts';
import type { RunnableCell } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { atClockPrecision } from './clock.js';
import {
  backoffMillis,
  dailyOccurrenceOn,
  jitterOf,
  lastDailyOccurrence,
  nextDailyOccurrence,
  nextIntervalBoundary,
  nextRunAt,
  retryAt,
} from './schedule.js';

const base: CellSettings = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: false,
};

interface CellSpec {
  readonly settings?: CellSettings | null;
  readonly lastRunAt?: string | null;
  readonly runRequestedAt?: string | null;
  readonly failureCount?: number;
}

const cell = (spec: CellSpec = {}): RunnableCell => ({
  workspaceId: WorkspaceId.parse('ws'),
  workbookId: WorkbookId.parse('wb'),
  tableId: TableId.parse('t'),
  cellId: CellId.parse('c'),
  settings: spec.settings ?? null,
  lastRunAt: spec.lastRunAt == null ? null : new Date(spec.lastRunAt),
  runRequestedAt: spec.runRequestedAt == null ? null : new Date(spec.runRequestedAt),
  failureCount: spec.failureCount ?? 0,
  revision: 0,
});

const at = (iso: string): number => new Date(iso).getTime();
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

const every = (seconds: number): CellSettings => ({
  ...base,
  schedule: { type: 'interval', seconds },
});
const daily = (time: string, timeZone: string): CellSettings => ({
  ...base,
  schedule: { type: 'daily', time, timeZone },
});
const dailySchedule = (time: string, timeZone: string) =>
  ({ type: 'daily', time, timeZone }) as const;

describe('the clock', () => {
  it('is minute-precise', () => {
    expect(atClockPrecision(at('2026-12-25T10:07:59.999Z')).toISOString()).toBe(
      '2026-12-25T10:07:00.000Z',
    );
  });
});

describe('interval schedules', () => {
  it.each([
    [60, '2026-12-25T10:00:40Z', '2026-12-25T10:01:00.000Z'],
    [60, '2026-12-25T10:01:00Z', '2026-12-25T10:02:00.000Z'],
    [300, '2026-12-25T10:03:10Z', '2026-12-25T10:05:00.000Z'],
    [90, '2026-12-25T10:00:00Z', '2026-12-25T10:01:30.000Z'],
    [3600, '2026-12-25T10:59:59Z', '2026-12-25T11:00:00.000Z'],
    [86_400, '2026-12-25T10:00:00Z', '2026-12-26T00:00:00.000Z'],
  ])('every %i s after a run at %s: next at %s (counted from UTC)', (seconds, last, next) => {
    expect(iso(nextIntervalBoundary({ type: 'interval', seconds }, at(last)))).toBe(next);
  });

  it('runs a cell that never ran at once, then on the boundaries', () => {
    const now = at('2026-12-25T10:03:10Z');
    expect(nextRunAt(cell({ settings: every(300) }), now)).toBe(now);
    expect(
      iso(nextRunAt(cell({ settings: every(300), lastRunAt: '2026-12-25T10:03:10Z' }), now)),
    ).toBe('2026-12-25T10:05:00.000Z');
  });

  it('catches up once after a long pause, not once per missed boundary', () => {
    const next = nextRunAt(
      cell({ settings: every(60), lastRunAt: '2026-12-20T10:00:00Z' }),
      at('2026-12-25T10:00:00Z'),
    );
    expect(iso(next)).toBe('2026-12-20T10:01:00.000Z'); // in the past: due now, one run
  });
});

describe('daily schedules', () => {
  it('finds the occurrence in the zone, summer and winter', () => {
    expect(
      iso(lastDailyOccurrence(dailySchedule('09:30', 'Europe/Berlin'), at('2026-07-01T12:00:00Z'))),
    ).toBe('2026-07-01T07:30:00.000Z');
    // 23:00 in New York on Dec 24 is 04:00 UTC on Dec 25.
    expect(
      iso(
        lastDailyOccurrence(dailySchedule('23:00', 'America/New_York'), at('2026-12-25T12:00:00Z')),
      ),
    ).toBe('2026-12-25T04:00:00.000Z');
    expect(
      iso(lastDailyOccurrence(dailySchedule('00:00', 'UTC'), at('2026-12-25T00:00:00Z'))),
    ).toBe('2026-12-25T00:00:00.000Z');
    expect(
      iso(nextDailyOccurrence(dailySchedule('00:00', 'UTC'), at('2026-12-25T00:00:00Z'))),
    ).toBe('2026-12-26T00:00:00.000Z');
    // A zone with a half-hour offset.
    expect(
      iso(nextDailyOccurrence(dailySchedule('08:00', 'Asia/Kolkata'), at('2026-12-25T00:00:00Z'))),
    ).toBe('2026-12-25T02:30:00.000Z');
  });

  it('runs a time skipped by spring-forward at the first valid moment', () => {
    // Berlin, 29 March 2026: 02:00 CET jumps to 03:00 CEST (01:00 UTC); 02:30 never happens.
    const skipped = dailyOccurrenceOn({ year: 2026, month: 3, day: 29 }, '02:30', 'Europe/Berlin');
    expect(iso(skipped)).toBe('2026-03-29T01:00:00.000Z'); // 03:00 CEST
    // New York, 8 March 2026: 02:00 EST jumps to 03:00 EDT (07:00 UTC).
    const newYork = dailyOccurrenceOn(
      { year: 2026, month: 3, day: 8 },
      '02:15',
      'America/New_York',
    );
    expect(iso(newYork)).toBe('2026-03-08T07:00:00.000Z');
    // The day after is normal again.
    const next = dailyOccurrenceOn({ year: 2026, month: 3, day: 30 }, '02:30', 'Europe/Berlin');
    expect(iso(next)).toBe('2026-03-30T00:30:00.000Z');
  });

  it('runs a time repeated by fall-back once, at its first occurrence', () => {
    // Berlin, 25 October 2026: 03:00 CEST goes back to 02:00 CET; 02:30 happens twice.
    const repeated = dailyOccurrenceOn(
      { year: 2026, month: 10, day: 25 },
      '02:30',
      'Europe/Berlin',
    );
    expect(iso(repeated)).toBe('2026-10-25T00:30:00.000Z'); // the first, in CEST
    const schedule = daily('02:30', 'Europe/Berlin');
    const afterFirst = cell({ settings: schedule, lastRunAt: '2026-10-25T00:30:02Z' });
    // At the second 02:30 (01:30 UTC) the cell is not due again: next is the 26th.
    expect(iso(nextRunAt(afterFirst, at('2026-10-25T01:30:00Z')))).toBe('2026-10-26T01:30:00.000Z');
  });

  it('runs once after its local time, and at once when it never ran', () => {
    const schedule = daily('09:30', 'Europe/Berlin');
    const ranYesterday = cell({ settings: schedule, lastRunAt: '2026-12-24T08:30:05Z' });
    expect(iso(nextRunAt(ranYesterday, at('2026-12-25T08:29:00Z')))).toBe(
      '2026-12-25T08:30:00.000Z',
    );
    expect(iso(nextRunAt(ranYesterday, at('2026-12-25T09:00:00Z')))).toBe(
      '2026-12-25T08:30:00.000Z', // missed while the worker was down: due now
    );
    const ranToday = cell({ settings: schedule, lastRunAt: '2026-12-25T08:30:05Z' });
    expect(iso(nextRunAt(ranToday, at('2026-12-25T20:00:00Z')))).toBe('2026-12-26T08:30:00.000Z');
    const now = at('2026-12-25T00:00:00Z');
    expect(nextRunAt(cell({ settings: schedule }), now)).toBe(now);
  });
});

describe('requested runs, pause and the run rate', () => {
  it('waits the settle time after the latest request', () => {
    const requested = '2026-12-25T10:00:00Z';
    expect(nextRunAt(cell({ runRequestedAt: requested }), at(requested))).toBe(
      at(requested) + minSettleMillis,
    );
  });

  it('never runs a paused cell, whatever asks for it', () => {
    const paused: CellSettings = { ...every(60), paused: true };
    const spec = { settings: paused, runRequestedAt: '2026-12-25T10:00:00Z', failureCount: 2 };
    expect(
      nextRunAt(cell({ ...spec, lastRunAt: '2026-12-25T09:00:00Z' }), at('2026-12-25T11:00:00Z')),
    ).toBeNull();
  });

  it('never runs a cell with nothing asking for a run', () => {
    expect(nextRunAt(cell(), at('2026-12-25T10:00:00Z'))).toBeNull();
    expect(nextRunAt(cell({ settings: base, lastRunAt: '2020-01-01T00:00:00Z' }), 0)).toBeNull();
  });

  it('runs a cell at most once per minCellRunIntervalMillis', () => {
    const lastRun = '2026-12-25T10:00:00.000Z';
    const again = cell({ lastRunAt: lastRun, runRequestedAt: lastRun });
    expect(nextRunAt(again, at(lastRun))).toBe(at(lastRun) + minCellRunIntervalMillis);
  });

  it('takes the earliest reason: a request before the next boundary', () => {
    const spec = {
      settings: every(3600),
      lastRunAt: '2026-12-25T10:00:00Z',
      runRequestedAt: '2026-12-25T10:20:00Z',
    };
    expect(nextRunAt(cell(spec), at('2026-12-25T10:20:00Z'))).toBe(
      at('2026-12-25T10:20:00Z') + minSettleMillis,
    );
  });
});

describe('backoff after failures', () => {
  it('doubles per failure up to the maximum, between half and all of it', () => {
    expect(backoffMillis(1, 0)).toBe(failureBackoffBaseMillis / 2);
    expect(backoffMillis(1, 0.999_999)).toBeCloseTo(failureBackoffBaseMillis, -1);
    expect(backoffMillis(2, 0)).toBe(failureBackoffBaseMillis);
    expect(backoffMillis(3, 0)).toBe(failureBackoffBaseMillis * 2);
    expect(backoffMillis(1000, 0.5)).toBe(failureBackoffMaxMillis * 0.75);
    for (let failures = 1; failures < 80; failures += 1) {
      const wait = backoffMillis(failures, 0.999);
      expect(wait).toBeLessThanOrEqual(failureBackoffMaxMillis);
      expect(Number.isFinite(wait)).toBe(true);
    }
  });

  it('spreads cells that failed together with a stable jitter', () => {
    const seeds = Array.from({ length: 50 }, (_, i) => jitterOf(`wb/cell-${String(i)}#1`));
    for (const jitter of seeds) {
      expect(jitter).toBeGreaterThanOrEqual(0);
      expect(jitter).toBeLessThan(1);
    }
    expect(new Set(seeds).size).toBeGreaterThan(40);
    expect(jitterOf('wb/c#1')).toBe(jitterOf('wb/c#1'));
  });

  it('retries a failing source without a schedule, after the backoff', () => {
    const lastRun = '2026-12-25T10:00:00Z';
    const failing = cell({ lastRunAt: lastRun, failureCount: 1 });
    const retry = retryAt(failing) ?? 0;
    expect(retry - at(lastRun)).toBeGreaterThanOrEqual(failureBackoffBaseMillis / 2);
    expect(retry - at(lastRun)).toBeLessThanOrEqual(failureBackoffBaseMillis);
    expect(nextRunAt(failing, at(lastRun))).toBe(retry);
    expect(retryAt(cell({ lastRunAt: lastRun }))).toBeNull();
  });

  it('holds the schedule back while the source keeps failing', () => {
    const lastRun = '2026-12-25T10:00:00Z';
    const failing = cell({ settings: every(60), lastRunAt: lastRun, failureCount: 6 });
    const next = nextRunAt(failing, at(lastRun)) ?? 0;
    // Six failures: 16 to 32 minutes, not the next minute.
    expect(next - at(lastRun)).toBeGreaterThanOrEqual(16 * 60_000);
    expect(next - at(lastRun)).toBeLessThanOrEqual(32 * 60_000);
  });

  it('lets a requested run through the backoff', () => {
    const failing = cell({
      lastRunAt: '2026-12-25T10:00:00Z',
      runRequestedAt: '2026-12-25T10:00:05Z',
      failureCount: 6,
    });
    expect(nextRunAt(failing, at('2026-12-25T10:00:05Z'))).toBe(
      at('2026-12-25T10:00:05Z') + minSettleMillis,
    );
  });
});
