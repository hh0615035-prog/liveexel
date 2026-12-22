import { describe, expect, it } from 'vitest';
import { pollIntervalSeconds } from './limits.js';
import { CellSettings } from './settings.js';

const base = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: false,
};

describe('CellSettings', () => {
  it.each([
    ['no schedule', base],
    [
      'interval at the minimum',
      { ...base, schedule: { type: 'interval', seconds: pollIntervalSeconds } },
    ],
    ['daily in UTC', { ...base, schedule: { type: 'daily', time: '00:00', timeZone: 'UTC' } }],
    [
      'daily in a region zone',
      { ...base, schedule: { type: 'daily', time: '23:59', timeZone: 'Asia/Yerevan' } },
    ],
    [
      'three-part zone name',
      {
        ...base,
        schedule: { type: 'daily', time: '09:30', timeZone: 'America/Argentina/Buenos_Aires' },
      },
    ],
    ['change threshold', { ...base, changeThresholdPercent: 5.5 }],
    ['zero threshold', { ...base, changeThresholdPercent: 0 }],
    [
      'all flags on',
      { paused: true, triggerOnDependencyChange: true, webhookTrigger: true, historyEnabled: true },
    ],
  ])('accepts %s', (_case, value) => {
    expect(CellSettings.safeParse(value).success).toBe(true);
  });

  it.each([
    [
      'interval below the minimum',
      { ...base, schedule: { type: 'interval', seconds: pollIntervalSeconds - 1 } },
    ],
    ['fractional interval', { ...base, schedule: { type: 'interval', seconds: 90.5 } }],
    ['hour 24', { ...base, schedule: { type: 'daily', time: '24:00', timeZone: 'UTC' } }],
    ['single-digit hour', { ...base, schedule: { type: 'daily', time: '9:30', timeZone: 'UTC' } }],
    [
      'seconds in time',
      { ...base, schedule: { type: 'daily', time: '09:30:00', timeZone: 'UTC' } },
    ],
    [
      'unknown zone',
      { ...base, schedule: { type: 'daily', time: '09:30', timeZone: 'Mars/Olympus' } },
    ],
    [
      'offset instead of zone',
      { ...base, schedule: { type: 'daily', time: '09:30', timeZone: '+04:00' } },
    ],
    ['daily without zone', { ...base, schedule: { type: 'daily', time: '09:30' } }],
    ['negative threshold', { ...base, changeThresholdPercent: -1 }],
    [
      'missing paused flag',
      { triggerOnDependencyChange: true, webhookTrigger: false, historyEnabled: false },
    ],
    ['unknown field', { ...base, cron: '* * * * *' }],
  ])('rejects %s', (_case, value) => {
    expect(CellSettings.safeParse(value).success).toBe(false);
  });
});
