// When a live cell is due to run: at once when a run was requested (a new or changed httpGet
// cell), else by its schedule. Times are compared at minute precision (the worker's clock).
import type { Schedule } from '@livetables/contracts';
import type { RunnableCell } from '@livetables/server-core';
import { atClockPrecision } from './clock.js';

type DailySchedule = Extract<Schedule, { type: 'daily' }>;
type IntervalSchedule = Extract<Schedule, { type: 'interval' }>;

const MINUTE_MILLIS = 60_000;
const DAY_MILLIS = 24 * 60 * MINUTE_MILLIS;

/** The wall-clock fields of an instant in an IANA time zone. */
const wallClock = (at: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const field = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  return {
    year: field('year'),
    month: field('month'),
    day: field('day'),
    hour: field('hour'),
    minute: field('minute'),
    second: field('second'),
  };
};

/** How far the zone's wall clock is ahead of UTC at `at`, in milliseconds. */
const zoneOffset = (at: number, timeZone: string): number => {
  const wall = wallClock(at, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(at / 1000) * 1000;
};

/**
 * The instant at which the wall clock of `timeZone` shows `hour:minute` on the given local date.
 * A time skipped by a daylight saving change resolves to the instant just after the gap.
 */
const zonedInstant = (
  date: { readonly year: number; readonly month: number; readonly day: number },
  hour: number,
  minute: number,
  timeZone: string,
): number => {
  const guess = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  const first = guess - zoneOffset(guess, timeZone);
  return guess - zoneOffset(first, timeZone);
};

/** The latest occurrence of a daily schedule at or before `now`. */
export const lastDailyOccurrence = (schedule: DailySchedule, now: number): number => {
  const [hour = 0, minute = 0] = schedule.time.split(':').map(Number);
  const today = wallClock(now, schedule.timeZone);
  const occurrence = zonedInstant(today, hour, minute, schedule.timeZone);
  if (occurrence <= now) return occurrence;
  const yesterday = wallClock(now - DAY_MILLIS, schedule.timeZone);
  return zonedInstant(yesterday, hour, minute, schedule.timeZone);
};

const intervalDue = (schedule: IntervalSchedule, lastRun: Date | null, now: number): boolean => {
  if (lastRun === null) return true;
  const elapsed = atClockPrecision(now).getTime() - atClockPrecision(lastRun.getTime()).getTime();
  return elapsed >= schedule.seconds * 1000;
};

const dailyDue = (schedule: DailySchedule, lastRun: Date | null, now: number): boolean => {
  if (lastRun === null) return true;
  return lastRun.getTime() < lastDailyOccurrence(schedule, now);
};

/** Whether the worker should run the cell now (epoch milliseconds). */
export const isDue = (cell: RunnableCell, now: number): boolean => {
  if (cell.settings?.paused === true) return false;
  if (cell.runRequestedAt !== null) return true;
  const schedule = cell.settings?.schedule;
  if (schedule === undefined) return false;
  return schedule.type === 'interval'
    ? intervalDue(schedule, cell.lastRunAt, now)
    : dailyDue(schedule, cell.lastRunAt, now);
};
