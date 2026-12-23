import { describe, expect, it } from 'vitest';
import { MESSAGES } from './i18n/translate.js';
import {
  ANIMATION_SETTINGS,
  ANIMATION_SETTING_LABELS,
  MOTION_REASON_LABELS,
  framesPerSecond,
  motionOf,
  type MotionFacts,
} from './motion.js';

const SMOOTH: MotionFacts = {
  setting: 'auto',
  reducedMotion: false,
  cpuCores: 8,
  framesPerSecond: 60,
};

describe('motion', () => {
  it.each([
    ['a capable device', SMOOTH, { animate: true }],
    [
      'before anything is measured',
      { ...SMOOTH, cpuCores: undefined, framesPerSecond: undefined },
      { animate: true },
    ],
    ['the setting', { ...SMOOTH, setting: 'off' }, { animate: false, reason: 'setting' }],
    [
      'reduced motion',
      { ...SMOOTH, reducedMotion: true },
      { animate: false, reason: 'reducedMotion' },
    ],
    ['4 cores', { ...SMOOTH, cpuCores: 4 }, { animate: false, reason: 'fewCores' }],
    ['2 cores', { ...SMOOTH, cpuCores: 2 }, { animate: false, reason: 'fewCores' }],
    ['5 cores', { ...SMOOTH, cpuCores: 5 }, { animate: true }],
    ['29 fps', { ...SMOOTH, framesPerSecond: 29 }, { animate: false, reason: 'lowFrameRate' }],
    ['30 fps', { ...SMOOTH, framesPerSecond: 30 }, { animate: true }],
    [
      'the setting first',
      { ...SMOOTH, setting: 'off', reducedMotion: true, cpuCores: 2 },
      { animate: false, reason: 'setting' },
    ],
  ] as const)('%s', (_name, facts, motion) => {
    expect(motionOf(facts)).toEqual(motion);
  });

  it('measures frames per second', () => {
    expect(framesPerSecond(60, 1000)).toBe(60);
    expect(framesPerSecond(15, 500)).toBe(30);
    expect(framesPerSecond(10, 0)).toBe(0);
  });

  it('names every setting and reason in every language', () => {
    const keys = [
      ...ANIMATION_SETTINGS.map((setting) => ANIMATION_SETTING_LABELS[setting]),
      ...Object.values(MOTION_REASON_LABELS),
    ];
    for (const key of keys) {
      for (const messages of Object.values(MESSAGES))
        expect(messages[key].length).toBeGreaterThan(0);
    }
  });
});
