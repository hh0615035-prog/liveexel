import { pollIntervalSeconds, type CellSettings } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CELL_SETTINGS,
  formOfSettings,
  minIntervalIn,
  settingsOfForm,
  type CellSettingsForm,
} from './cell-settings.js';

const form = (patch: Partial<CellSettingsForm> = {}): CellSettingsForm => ({
  ...formOfSettings(undefined, 'Europe/Berlin'),
  ...patch,
});

describe('formOfSettings', () => {
  it('starts a cell without settings with no schedule, following its dependencies', () => {
    expect(formOfSettings(undefined, 'Asia/Yerevan')).toEqual({
      scheduleKind: 'none',
      intervalAmount: String(minIntervalIn('minutes')),
      intervalUnit: 'minutes',
      time: '09:00',
      timeZone: 'Asia/Yerevan',
      paused: false,
      triggerOnDependencyChange: true,
      webhookTrigger: false,
      threshold: '',
    });
  });

  it('shows whole minutes in minutes and other intervals in seconds', () => {
    const every = (seconds: number): CellSettings => ({
      ...DEFAULT_CELL_SETTINGS,
      schedule: { type: 'interval', seconds },
    });
    expect(formOfSettings(every(300), 'UTC')).toMatchObject({
      scheduleKind: 'interval',
      intervalAmount: '5',
      intervalUnit: 'minutes',
    });
    expect(formOfSettings(every(90), 'UTC')).toMatchObject({
      intervalAmount: '90',
      intervalUnit: 'seconds',
    });
  });

  it('shows a daily schedule, pause and threshold as stored', () => {
    const settings: CellSettings = {
      ...DEFAULT_CELL_SETTINGS,
      schedule: { type: 'daily', time: '07:45', timeZone: 'America/New_York' },
      paused: true,
      triggerOnDependencyChange: false,
      changeThresholdPercent: 2.5,
    };
    expect(formOfSettings(settings, 'UTC')).toMatchObject({
      scheduleKind: 'daily',
      time: '07:45',
      timeZone: 'America/New_York',
      paused: true,
      triggerOnDependencyChange: false,
      threshold: '2.5',
    });
  });
});

describe('settingsOfForm', () => {
  it('stores the defaults without a schedule or threshold', () => {
    expect(settingsOfForm(form(), undefined)).toEqual({
      ok: true,
      settings: DEFAULT_CELL_SETTINGS,
    });
  });

  it.each<[string, Partial<CellSettingsForm>, CellSettings['schedule']]>([
    [
      'every 5 minutes',
      { scheduleKind: 'interval', intervalAmount: '5' },
      { type: 'interval', seconds: 300 },
    ],
    [
      'every 90 seconds',
      { scheduleKind: 'interval', intervalAmount: ' 90 ', intervalUnit: 'seconds' },
      { type: 'interval', seconds: 90 },
    ],
    [
      'daily at 06:30 in Tokyo',
      { scheduleKind: 'daily', time: '06:30', timeZone: ' Asia/Tokyo ' },
      { type: 'daily', time: '06:30', timeZone: 'Asia/Tokyo' },
    ],
  ])('stores %s', (_name, patch, schedule) => {
    const result = settingsOfForm(form(patch), undefined);
    expect(result).toEqual({ ok: true, settings: { ...DEFAULT_CELL_SETTINGS, schedule } });
  });

  it('stores pause, the dependency trigger and the threshold (a comma works as a point)', () => {
    const result = settingsOfForm(
      form({ paused: true, triggerOnDependencyChange: false, threshold: '0,5' }),
      undefined,
    );
    expect(result).toEqual({
      ok: true,
      settings: {
        ...DEFAULT_CELL_SETTINGS,
        paused: true,
        triggerOnDependencyChange: false,
        changeThresholdPercent: 0.5,
      },
    });
    expect(settingsOfForm(form({ threshold: '0' }), undefined)).toMatchObject({
      ok: true,
      settings: { changeThresholdPercent: 0 },
    });
  });

  it('stores whether webhook runs are allowed, and shows it as stored', () => {
    const allowed = settingsOfForm(form({ webhookTrigger: true }), undefined);
    expect(allowed).toEqual({
      ok: true,
      settings: { ...DEFAULT_CELL_SETTINGS, webhookTrigger: true },
    });
    if (!allowed.ok) throw new Error('expected settings');
    expect(formOfSettings(allowed.settings, 'UTC').webhookTrigger).toBe(true);
    const current: CellSettings = { ...DEFAULT_CELL_SETTINGS, webhookTrigger: true };
    expect(settingsOfForm(form({ webhookTrigger: false }), current)).toMatchObject({
      ok: true,
      settings: { webhookTrigger: false },
    });
  });

  it('keeps the settings the form does not show, and drops a cleared schedule', () => {
    const current: CellSettings = {
      ...DEFAULT_CELL_SETTINGS,
      webhookTrigger: true,
      historyEnabled: true,
      schedule: { type: 'interval', seconds: 600 },
      changeThresholdPercent: 1,
    };
    const result = settingsOfForm(
      { ...formOfSettings(current, 'UTC'), scheduleKind: 'none', threshold: '' },
      current,
    );
    expect(result).toEqual({
      ok: true,
      settings: { ...DEFAULT_CELL_SETTINGS, webhookTrigger: true, historyEnabled: true },
    });
  });

  it.each<[string, Partial<CellSettingsForm>, string[]]>([
    [
      'an interval shorter than the shortest one',
      {
        scheduleKind: 'interval',
        intervalAmount: String(pollIntervalSeconds - 1),
        intervalUnit: 'seconds',
      },
      ['interval'],
    ],
    [
      'an interval that is not a whole number',
      { scheduleKind: 'interval', intervalAmount: '1.5' },
      ['interval'],
    ],
    ['an empty interval', { scheduleKind: 'interval', intervalAmount: '' }, ['interval']],
    ['a time that is not HH:MM', { scheduleKind: 'daily', time: '9:30' }, ['time']],
    ['an hour past 23', { scheduleKind: 'daily', time: '24:00' }, ['time']],
    ['an unknown time zone', { scheduleKind: 'daily', timeZone: 'Mars/Olympus' }, ['timeZone']],
    ['a negative threshold', { threshold: '-1' }, ['threshold']],
    ['a threshold that is not a number', { threshold: 'abc' }, ['threshold']],
    [
      'several problems at once',
      { scheduleKind: 'daily', time: 'x', timeZone: '', threshold: '1e3' },
      ['time', 'timeZone', 'threshold'],
    ],
  ])('refuses %s', (_name, patch, problems) => {
    expect(settingsOfForm(form(patch), undefined)).toEqual({ ok: false, problems });
  });

  it('ignores invalid fields of a schedule kind that is not chosen', () => {
    const result = settingsOfForm(
      form({ scheduleKind: 'none', time: 'x', intervalAmount: '' }),
      undefined,
    );
    expect(result.ok).toBe(true);
  });
});
