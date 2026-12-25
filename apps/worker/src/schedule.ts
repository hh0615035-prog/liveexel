// When the worker runs a live cell (P36). A cell has up to three reasons to run:
// - a requested run (a new or changed httpGet cell, or a changed dependency when the cell follows
//   its dependencies): it starts minSettleMillis after the latest request (debounce);
// - its schedule: an interval counted from UTC (every 300 seconds: at :00, :05, … of every hour),
//   or a daily local time in an IANA time zone (luxon); a time skipped by a daylight saving change
//   runs at the first valid moment after it, and a time that occurs twice runs once;
// - a retry after its external source failed: exponential backoff with jitter. The backoff also
//   holds back the schedule, so a failing source is not called more often than the backoff says.
// A paused cell never runs, and no cell runs twice within minCellRunIntervalMillis.
// Pure: the caller passes the time.
import {
  failureBackoffBaseMillis,
  failureBackoffMaxMillis,
  minCellRunIntervalMillis,
  minSettleMillis,
  type Schedule,
} from '@livetables/contracts';
import type { RunnableCell } from '@livetables/server-core';
import { DateTime } from 'luxon';

type DailySchedule = Extract<Schedule, { type: 'daily' }>;
type IntervalSchedule = Extract<Schedule, { type: 'interval' }>;

const MINUTE_MILLIS = 60_000;
const DAY_MILLIS = 24 * 60 * MINUTE_MILLIS;
/** 2^30 times the base is far past any maximum; more doublings could overflow. */
const MAX_DOUBLINGS = 30;

interface LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** The first interval boundary (a multiple of the interval since the Unix epoch) after `at`. */
export const nextIntervalBoundary = (schedule: IntervalSchedule, at: number): number => {
  const step = schedule.seconds * 1000;
  return (Math.floor(at / step) + 1) * step;
};

/** The wall clock of `timeZone` at `at`, read as if it were UTC, in epoch milliseconds. */
const wallClockAt = (at: number, timeZone: string): number => {
  const local = DateTime.fromMillis(at, { zone: timeZone });
  return Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
    local.millisecond,
  );
};

/** The zone's offset from UTC at `at`, in milliseconds. */
const offsetAt = (at: number, timeZone: string): number =>
  DateTime.fromMillis(at, { zone: timeZone }).offset * MINUTE_MILLIS;

/**
 * The instant at which the wall clock of `timeZone` shows `time` ("HH:MM") on `date`: the first
 * one when the time occurs twice (fall-back), and the first valid moment after the gap when it is
 * skipped (spring-forward), so each local date has exactly one occurrence.
 */
export const dailyOccurrenceOn = (date: LocalDate, time: string, timeZone: string): number => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const wanted = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  // The offsets in force around that wall time: before and after any change on that day.
  const offsets = [-DAY_MILLIS, 0, DAY_MILLIS].map((shift) => offsetAt(wanted + shift, timeZone));
  const occurrences = offsets
    .map((offset) => wanted - offset)
    .filter((instant) => wallClockAt(instant, timeZone) === wanted);
  if (occurrences.length > 0) return Math.min(...occurrences);
  // Skipped: the wall clock jumps over `wanted` between these two instants; find the jump.
  let before = wanted - Math.max(...offsets);
  let after = wanted - Math.min(...offsets);
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (wallClockAt(middle, timeZone) >= wanted) after = middle;
    else before = middle;
  }
  return after;
};

/** The local date of `at` in `timeZone`, moved by `days`. */
const localDate = (at: number, timeZone: string, days = 0): LocalDate => {
  const local = DateTime.fromMillis(at, { zone: timeZone });
  const date = DateTime.utc(local.year, local.month, local.day).plus({ days });
  return { year: date.year, month: date.month, day: date.day };
};

const occurrence = (schedule: DailySchedule, at: number, days: number): number =>
  dailyOccurrenceOn(localDate(at, schedule.timeZone, days), schedule.time, schedule.timeZone);

/** The latest occurrence of a daily schedule at or before `now`. */
export const lastDailyOccurrence = (schedule: DailySchedule, now: number): number => {
  const today = occurrence(schedule, now, 0);
  return today <= now ? today : occurrence(schedule, now, -1);
};

/** The first occurrence of a daily schedule after `now`. */
export const nextDailyOccurrence = (schedule: DailySchedule, now: number): number => {
  const today = occurrence(schedule, now, 0);
  return today > now ? today : occurrence(schedule, now, 1);
};

/** When the schedule next wants a run: at once (`now`) for a cell that never ran. */
export const scheduledRunAt = (schedule: Schedule, lastRunAt: Date | null, now: number): number => {
  if (lastRunAt === null) return now;
  const lastRun = lastRunAt.getTime();
  if (schedule.type === 'interval') return nextIntervalBoundary(schedule, lastRun);
  const latest = lastDailyOccurrence(schedule, now);
  return lastRun < latest ? latest : nextDailyOccurrence(schedule, now);
};

/** A number in [0, 1) derived from `seed` (FNV-1a): the same seed always gives the same jitter. */
export const jitterOf = (seed: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x1_0000_0000;
};

/**
 * The wait after `failures` consecutive source failures: failureBackoffBaseMillis doubled per
 * failure after the first, at most failureBackoffMaxMillis, with "equal jitter" (between half
 * and all of it), so cells that failed together do not retry together. `jitter` is in [0, 1).
 */
export const backoffMillis = (failures: number, jitter: number): number => {
  const doublings = Math.min(Math.max(failures - 1, 0), MAX_DOUBLINGS);
  const ceiling = Math.min(failureBackoffMaxMillis, failureBackoffBaseMillis * 2 ** doublings);
  return Math.round(ceiling / 2 + (ceiling / 2) * jitter);
};

/**
 * When a failing source is tried again, or null when the cell is not failing. The jitter comes
 * from the cell and its failure count, so every poll computes the same time.
 */
export const retryAt = (cell: RunnableCell): number | null => {
  if (cell.failureCount <= 0 || cell.lastRunAt === null) return null;
  const seed = `${cell.workbookId}/${cell.cellId}#${String(cell.failureCount)}`;
  return cell.lastRunAt.getTime() + backoffMillis(cell.failureCount, jitterOf(seed));
};

/**
 * When the worker should start the cell's next run (epoch milliseconds; at or before `now` means
 * at once), or null when nothing asks for one or the cell is paused. A requested run is not held
 * back by the backoff: it comes from a change by a member, not from the worker's own retries.
 */
export const nextRunAt = (cell: RunnableCell, now: number): number | null => {
  if (cell.settings?.paused === true) return null;
  const requested =
    cell.runRequestedAt === null ? null : cell.runRequestedAt.getTime() + minSettleMillis;
  const schedule = cell.settings?.schedule;
  const timed = schedule === undefined ? null : scheduledRunAt(schedule, cell.lastRunAt, now);
  const retry = retryAt(cell);
  const automatic = retry === null ? timed : Math.max(timed ?? retry, retry);
  const candidates = [requested, automatic].filter((at): at is number => at !== null);
  if (candidates.length === 0) return null;
  const start = Math.min(...candidates);
  return cell.lastRunAt === null
    ? start
    : Math.max(start, cell.lastRunAt.getTime() + minCellRunIntervalMillis);
};
