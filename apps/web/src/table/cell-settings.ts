// The cell settings dialog's form (P36): when the server runs a live cell (a schedule, on a
// changed dependency, by webhook (P37)), whether it is paused, and the change threshold of its
// values from an external API. Pure: it turns CellSettings into what the fields show and the fields back into
// CellSettings, checked by the contracts. The dialog stores them with a setCellSettings operation.
import {
  CellSettings,
  IanaTimeZone,
  LocalTime,
  pollIntervalSeconds,
  type Schedule,
} from '@livetables/contracts';

export const SCHEDULE_KINDS = ['none', 'interval', 'daily'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export const INTERVAL_UNITS = ['seconds', 'minutes'] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

const SECONDS_PER: Readonly<Record<IntervalUnit, number>> = { seconds: 1, minutes: 60 };

/** The settings of a cell that has none: no schedule, runs on changed dependencies. */
export const DEFAULT_CELL_SETTINGS: CellSettings = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: false,
};

/** What the dialog's fields hold (as typed). */
export interface CellSettingsForm {
  readonly scheduleKind: ScheduleKind;
  readonly intervalAmount: string;
  readonly intervalUnit: IntervalUnit;
  /** "HH:MM". */
  readonly time: string;
  readonly timeZone: string;
  readonly paused: boolean;
  readonly triggerOnDependencyChange: boolean;
  /** Runs asked for through the cell's webhook URLs are allowed. */
  readonly webhookTrigger: boolean;
  /** Percent; empty: the default threshold. */
  readonly threshold: string;
}

/** A field whose input cannot be stored. */
export type CellSettingsProblem = 'interval' | 'time' | 'timeZone' | 'threshold';

/** The shortest interval the form offers in each unit, as a whole number. */
export const minIntervalIn = (unit: IntervalUnit): number =>
  Math.ceil(pollIntervalSeconds / SECONDS_PER[unit]);

const DEFAULT_TIME = '09:00';

/** The fields for a cell's settings; a new daily schedule starts in `timeZone` (the browser's). */
export const formOfSettings = (
  settings: CellSettings | undefined,
  timeZone: string,
): CellSettingsForm => {
  const current = settings ?? DEFAULT_CELL_SETTINGS;
  const schedule = current.schedule;
  const inMinutes = schedule?.type !== 'interval' || schedule.seconds % 60 === 0;
  return {
    scheduleKind: schedule?.type ?? 'none',
    intervalAmount:
      schedule?.type === 'interval'
        ? String(inMinutes ? schedule.seconds / 60 : schedule.seconds)
        : String(minIntervalIn('minutes')),
    intervalUnit: inMinutes ? 'minutes' : 'seconds',
    time: schedule?.type === 'daily' ? schedule.time : DEFAULT_TIME,
    timeZone: schedule?.type === 'daily' ? schedule.timeZone : timeZone,
    paused: current.paused,
    triggerOnDependencyChange: current.triggerOnDependencyChange,
    webhookTrigger: current.webhookTrigger,
    threshold:
      current.changeThresholdPercent === undefined ? '' : String(current.changeThresholdPercent),
  };
};

const WHOLE = /^[0-9]{1,9}$/;
const DECIMAL = /^[0-9]{1,9}(?:[.,][0-9]{1,6})?$/;

const scheduleOf = (
  form: CellSettingsForm,
  problems: CellSettingsProblem[],
): Schedule | undefined => {
  switch (form.scheduleKind) {
    case 'none':
      return undefined;
    case 'interval': {
      const amount = form.intervalAmount.trim();
      const seconds = WHOLE.test(amount) ? Number(amount) * SECONDS_PER[form.intervalUnit] : 0;
      if (seconds < pollIntervalSeconds) problems.push('interval');
      return { type: 'interval', seconds };
    }
    case 'daily': {
      const time = form.time.trim();
      const timeZone = form.timeZone.trim();
      if (!LocalTime.safeParse(time).success) problems.push('time');
      if (!IanaTimeZone.safeParse(timeZone).success) problems.push('timeZone');
      return { type: 'daily', time, timeZone };
    }
  }
};

/**
 * The settings the fields describe, keeping what the form does not show (history) from
 * `current`; or the fields that cannot be stored.
 */
export const settingsOfForm = (
  form: CellSettingsForm,
  current: CellSettings | undefined,
):
  | { readonly ok: true; readonly settings: CellSettings }
  | { readonly ok: false; readonly problems: readonly CellSettingsProblem[] } => {
  const problems: CellSettingsProblem[] = [];
  const schedule = scheduleOf(form, problems);
  const threshold = form.threshold.trim();
  if (threshold !== '' && !DECIMAL.test(threshold)) problems.push('threshold');
  if (problems.length > 0) return { ok: false, problems };
  const base = current ?? DEFAULT_CELL_SETTINGS;
  const parsed = CellSettings.safeParse({
    ...(schedule === undefined ? {} : { schedule }),
    paused: form.paused,
    triggerOnDependencyChange: form.triggerOnDependencyChange,
    webhookTrigger: form.webhookTrigger,
    ...(threshold === '' ? {} : { changeThresholdPercent: Number(threshold.replace(',', '.')) }),
    historyEnabled: base.historyEnabled,
  });
  return parsed.success
    ? { ok: true, settings: parsed.data }
    : { ok: false, problems: [form.scheduleKind === 'daily' ? 'timeZone' : 'interval'] };
};
