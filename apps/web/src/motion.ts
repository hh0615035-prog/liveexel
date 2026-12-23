// Whether the app animates (the recompute flash). Animations turn off by the setting, and on
// their own for reduced motion, a device with few CPU cores, or a low frame rate
// (docs/cell-states.md). The app root carries the answer as `data-animations`.
import {
  frameRateSampleMillis,
  maxCpuCoresWithoutAnimations,
  minAnimationFramesPerSecond,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import type { MessageKey } from './i18n/translate.js';

/** The settings choice: animate when the device suits it, or never. */
export const ANIMATION_SETTINGS = ['auto', 'off'] as const;
export type AnimationSetting = (typeof ANIMATION_SETTINGS)[number];

export const ANIMATION_SETTING_LABELS: Readonly<Record<AnimationSetting, MessageKey>> = {
  auto: 'animations.auto',
  off: 'animations.off',
};

/** Why animations are off. */
export type MotionReason = 'setting' | 'reducedMotion' | 'fewCores' | 'lowFrameRate';

export const MOTION_REASON_LABELS: Readonly<Record<MotionReason, MessageKey>> = {
  setting: 'animations.reason.setting',
  reducedMotion: 'animations.reason.reducedMotion',
  fewCores: 'animations.reason.fewCores',
  lowFrameRate: 'animations.reason.lowFrameRate',
};

export type Motion =
  { readonly animate: true } | { readonly animate: false; readonly reason: MotionReason };

/** What decides whether to animate. Undefined: not known (yet). */
export interface MotionFacts {
  readonly setting: AnimationSetting;
  readonly reducedMotion: boolean;
  readonly cpuCores: number | undefined;
  readonly framesPerSecond: number | undefined;
}

export const motionOf = (facts: MotionFacts): Motion => {
  if (facts.setting === 'off') return { animate: false, reason: 'setting' };
  if (facts.reducedMotion) return { animate: false, reason: 'reducedMotion' };
  if (facts.cpuCores !== undefined && facts.cpuCores <= maxCpuCoresWithoutAnimations) {
    return { animate: false, reason: 'fewCores' };
  }
  if (facts.framesPerSecond !== undefined && facts.framesPerSecond < minAnimationFramesPerSecond) {
    return { animate: false, reason: 'lowFrameRate' };
  }
  return { animate: true };
};

const MILLIS_PER_SECOND = 1000;

/** Frames per second of `frames` frames drawn over `millis` milliseconds. */
export const framesPerSecond = (frames: number, millis: number): number =>
  millis <= 0 ? 0 : (frames * MILLIS_PER_SECOND) / millis;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Whether the system asks for reduced motion, following changes. */
const useReducedMotion = (): boolean => {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia(REDUCED_MOTION);
    const onChange = () => {
      setReduced(query.matches);
    };
    onChange();
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, []);
  return reduced;
};

/**
 * The frame rate measured for `frameRateSampleMillis` after the app opens. A pause longer than
 * the sample (a hidden tab draws no frames) starts the measurement again.
 */
const useFrameRate = (): number | undefined => {
  const [rate, setRate] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (typeof requestAnimationFrame !== 'function') return;
    let start: number | undefined;
    let last = 0;
    let frames = 0;
    let handle = 0;
    const tick = (time: number) => {
      if (start === undefined || time - last > frameRateSampleMillis) {
        start = time;
        frames = 0;
      } else {
        frames += 1;
      }
      last = time;
      if (time - start >= frameRateSampleMillis) {
        setRate(framesPerSecond(frames, time - start));
        return;
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(handle);
    };
  }, []);
  return rate;
};

/** The device's CPU core count, read once it is in a browser (unknown until then). */
const useCpuCores = (): number | undefined => {
  const [cores, setCores] = useState<number | undefined>(undefined);
  useEffect(() => {
    setCores(navigator.hardwareConcurrency);
  }, []);
  return cores;
};

/** Whether to animate now, and why not. */
export const useMotion = (setting: AnimationSetting): Motion => {
  const reducedMotion = useReducedMotion();
  const rate = useFrameRate();
  const cpuCores = useCpuCores();
  return motionOf({ setting, reducedMotion, cpuCores, framesPerSecond: rate });
};
