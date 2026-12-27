import { RequestId, type ServiceStatus } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import { bannerAfter, startStatusPolling, type StatusTimers } from './service-status.js';

const requestId = RequestId.parse('req_1');
const answer = (banner: string | null): ApiResult<ServiceStatus> => ({
  ok: true,
  data: { banner },
  requestId,
});
const unanswered: ApiResult<ServiceStatus> = {
  ok: false,
  status: 0,
  error: { kind: 'network' },
};

const fakeTimers = () => {
  const callbacks = new Map<number, () => void>();
  let next = 0;
  const intervals: number[] = [];
  const timers: StatusTimers = {
    setInterval: (callback, millis) => {
      next += 1;
      callbacks.set(next, callback);
      intervals.push(millis);
      return next;
    },
    clearInterval: (handle) => {
      if (typeof handle === 'number') callbacks.delete(handle);
    },
  };
  const tick = () => {
    for (const callback of callbacks.values()) callback();
  };
  return { timers, tick, callbacks, intervals };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('bannerAfter', () => {
  it('takes the new banner, and keeps the old one when there was no answer', () => {
    expect(bannerAfter(null, answer('Slow'))).toBe('Slow');
    expect(bannerAfter('Slow', answer(null))).toBeNull();
    expect(bannerAfter('Slow', unanswered)).toBe('Slow');
  });
});

describe('startStatusPolling', () => {
  it('asks at once and every minute, and the banner follows the answers', async () => {
    const answers = [answer('Slow'), unanswered, answer(null)];
    const asked: number[] = [];
    let banner: string | null = null;
    const { timers, tick, intervals } = fakeTimers();
    const stop = startStatusPolling(
      {
        status: () => {
          asked.push(asked.length);
          return Promise.resolve(answers.shift() ?? answer(null));
        },
      },
      (update) => {
        banner = update(banner);
      },
      undefined,
      timers,
    );
    expect(intervals).toEqual([60_000]);
    await flush();
    expect(banner).toBe('Slow');
    tick();
    await flush();
    expect(banner).toBe('Slow');
    tick();
    await flush();
    expect(banner).toBeNull();
    expect(asked).toHaveLength(3);
    stop();
  });

  it('stops asking, and ignores an answer that arrives after stopping', async () => {
    let resolve: (result: ApiResult<ServiceStatus>) => void = () => undefined;
    let updates = 0;
    const { timers, callbacks } = fakeTimers();
    const stop = startStatusPolling(
      {
        status: () =>
          new Promise((done) => {
            resolve = done;
          }),
      },
      () => {
        updates += 1;
      },
      1_000,
      timers,
    );
    stop();
    expect(callbacks.size).toBe(0);
    resolve(answer('Late'));
    await flush();
    expect(updates).toBe(0);
  });
});
