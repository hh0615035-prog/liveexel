// The operator's degradation banner (P48): asked from the API when a page opens and every
// statusPollSeconds, so it shows and goes away without reloading.
import { statusPollSeconds, type ServiceStatus } from '@livetables/contracts';
import { useEffect, useState } from 'react';
import type { ApiResult } from '../api/client.js';

export interface ServiceStatusSource {
  status(): Promise<ApiResult<ServiceStatus>>;
}

/** The banner after an answer: the new one, or the one shown before when there was no answer. */
export const bannerAfter = (
  previous: string | null,
  result: ApiResult<ServiceStatus>,
): string | null => (result.ok ? result.data.banner : previous);

export interface StatusTimers {
  setInterval(callback: () => void, millis: number): unknown;
  clearInterval(handle: unknown): void;
}

const browserStatusTimers: StatusTimers = {
  setInterval: (callback, millis) => setInterval(callback, millis),
  clearInterval: (handle) => {
    if (typeof handle === 'number') clearInterval(handle);
  },
};

/** Asks now and every `intervalMillis`; returns a function that stops asking. */
export const startStatusPolling = (
  source: ServiceStatusSource,
  onBanner: (update: (previous: string | null) => string | null) => void,
  intervalMillis: number = statusPollSeconds * 1000,
  timers: StatusTimers = browserStatusTimers,
): (() => void) => {
  let active = true;
  const ask = async () => {
    const result = await source.status();
    if (active) {
      onBanner((previous) => bannerAfter(previous, result));
    }
  };
  void ask();
  const handle = timers.setInterval(() => {
    void ask();
  }, intervalMillis);
  return () => {
    active = false;
    timers.clearInterval(handle);
  };
};

/** The banner to show (null: none), kept current while the page is open. */
export const useServiceBanner = (source: ServiceStatusSource | undefined): string | null => {
  const [banner, setBanner] = useState<string | null>(null);
  useEffect(
    () => (source === undefined ? undefined : startStatusPolling(source, setBanner)),
    [source],
  );
  return banner;
};
