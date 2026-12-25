import { CellId, TableId, WorkbookId, WorkspaceId, type CellSettings } from '@livetables/contracts';
import type { RunnableCell } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { atClockPrecision } from './clock.js';
import { isDue, lastDailyOccurrence } from './schedule.js';

const base: CellSettings = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: false,
};

const cell = (
  settings: CellSettings | null,
  lastRunAt: string | null = null,
  runRequestedAt: string | null = null,
): RunnableCell => ({
  workspaceId: WorkspaceId.parse('ws'),
  workbookId: WorkbookId.parse('wb'),
  tableId: TableId.parse('t'),
  cellId: CellId.parse('c'),
  settings,
  lastRunAt: lastRunAt === null ? null : new Date(lastRunAt),
  runRequestedAt: runRequestedAt === null ? null : new Date(runRequestedAt),
  revision: 0,
});

const at = (iso: string): number => new Date(iso).getTime();
const everyMinute: CellSettings = { ...base, schedule: { type: 'interval', seconds: 60 } };

describe('the clock', () => {
  it('is minute-precise', () => {
    expect(atClockPrecision(at('2026-12-25T10:07:59.999Z')).toISOString()).toBe(
      '2026-12-25T10:07:00.000Z',
    );
  });
});

describe('isDue', () => {
  it('runs a requested cell at once, unless it is paused', () => {
    const requested = '2026-12-25T10:00:00Z';
    expect(isDue(cell(null, null, requested), at('2026-12-25T10:00:01Z'))).toBe(true);
    expect(isDue(cell({ ...base, paused: true }, null, requested), at(requested))).toBe(false);
  });

  it('never runs a cell without a schedule or a request', () => {
    expect(isDue(cell(null), at('2026-12-25T10:00:00Z'))).toBe(false);
    expect(isDue(cell(base, '2020-01-01T00:00:00Z'), at('2026-12-25T10:00:00Z'))).toBe(false);
  });

  it('runs an interval schedule once the interval passed, at minute precision', () => {
    expect(isDue(cell(everyMinute), at('2026-12-25T10:00:00Z'))).toBe(true);
    const last = '2026-12-25T10:00:40Z';
    expect(isDue(cell(everyMinute, last), at('2026-12-25T10:00:59Z'))).toBe(false);
    // 20 seconds later on the clock, but the next minute: one poll late would be a whole minute.
    expect(isDue(cell(everyMinute, last), at('2026-12-25T10:01:00Z'))).toBe(true);
    const hourly: CellSettings = { ...base, schedule: { type: 'interval', seconds: 3600 } };
    expect(isDue(cell(hourly, last), at('2026-12-25T10:59:00Z'))).toBe(false);
    expect(isDue(cell(hourly, last), at('2026-12-25T11:00:00Z'))).toBe(true);
  });

  it('runs a daily schedule once after its local time', () => {
    const daily: CellSettings = {
      ...base,
      schedule: { type: 'daily', time: '09:30', timeZone: 'Europe/Berlin' },
    };
    // 09:30 in Berlin in winter is 08:30 UTC.
    expect(isDue(cell(daily, '2026-12-24T08:30:05Z'), at('2026-12-25T08:29:00Z'))).toBe(false);
    expect(isDue(cell(daily, '2026-12-24T08:30:05Z'), at('2026-12-25T08:30:00Z'))).toBe(true);
    expect(isDue(cell(daily, '2026-12-25T08:30:05Z'), at('2026-12-25T20:00:00Z'))).toBe(false);
    expect(isDue(cell(daily), at('2026-12-25T00:00:00Z'))).toBe(true);
  });
});

describe('lastDailyOccurrence', () => {
  it('handles time zones and daylight saving time', () => {
    const summer = lastDailyOccurrence(
      { type: 'daily', time: '09:30', timeZone: 'Europe/Berlin' },
      at('2026-07-01T12:00:00Z'),
    );
    expect(new Date(summer).toISOString()).toBe('2026-07-01T07:30:00.000Z');
    const before = lastDailyOccurrence(
      { type: 'daily', time: '23:00', timeZone: 'America/New_York' },
      at('2026-12-25T12:00:00Z'),
    );
    // 23:00 in New York on Dec 24 is 04:00 UTC on Dec 25.
    expect(new Date(before).toISOString()).toBe('2026-12-25T04:00:00.000Z');
    const utc = lastDailyOccurrence(
      { type: 'daily', time: '00:00', timeZone: 'UTC' },
      at('2026-12-25T00:00:00Z'),
    );
    expect(new Date(utc).toISOString()).toBe('2026-12-25T00:00:00.000Z');
  });
});
