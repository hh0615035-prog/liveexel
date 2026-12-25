import { z } from 'zod';
import { pollIntervalSeconds } from './limits.js';

/** Whether the runtime knows the IANA time zone name ("Europe/Paris", "UTC"). */
const isKnownTimeZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
};

/** IANA time zone name, e.g. "Asia/Yerevan" or "UTC". */
export const IanaTimeZone = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/)
  .refine(isKnownTimeZone, { message: 'Unknown IANA time zone' });

/** 24-hour local time "HH:MM". */
export const LocalTime = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

/**
 * Run every N seconds, never more often than `pollIntervalSeconds`. Runs are counted from UTC
 * (the Unix epoch): every 300 seconds means at :00, :05, :10 … of every hour, whatever the time zone.
 */
export const IntervalSchedule = z
  .object({ type: z.literal('interval'), seconds: z.int().min(pollIntervalSeconds) })
  .strict();

/**
 * Run once a day at a local time in the given time zone. A time skipped by a daylight saving
 * change runs at the first valid moment after it; a time that occurs twice runs once.
 */
export const DailySchedule = z
  .object({ type: z.literal('daily'), time: LocalTime, timeZone: IanaTimeZone })
  .strict();

export const Schedule = z.discriminatedUnion('type', [IntervalSchedule, DailySchedule]);
export type Schedule = z.infer<typeof Schedule>;

export const CellSettings = z
  .object({
    /** Absent: the cell does not run on a schedule. */
    schedule: Schedule.optional(),
    /** Paused cells keep their last good value and do not run. */
    paused: z.boolean(),
    /** Recompute when a cell this one depends on changes. */
    triggerOnDependencyChange: z.boolean(),
    /** Allow runs started by an incoming webhook. */
    webhookTrigger: z.boolean(),
    /**
     * Only publish a new value from an external API when it differs from the last one by at least
     * this percent; absent: `defaultChangeThresholdPercent`. A smaller change recomputes no
     * dependents and sends no notification.
     */
    changeThresholdPercent: z.number().min(0).optional(),
    /** Keep a history of past values. */
    historyEnabled: z.boolean(),
  })
  .strict();
export type CellSettings = z.infer<typeof CellSettings>;
