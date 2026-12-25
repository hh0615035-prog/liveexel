// Test helpers for the Secrets screen: a fake SecretsApi whose answers the test scripts. It
// records every call, values included, so tests can check what was sent and what was kept.
import { SecretSummary, type IdempotencyKey } from '@livetables/contracts';
import type { SecretsApi } from '../api/secrets.js';
import { never } from '../workbook/server-testing.js';

export type SecretCall =
  | { readonly method: 'list' }
  | {
      readonly method: 'create';
      readonly name: string;
      readonly value: string;
      readonly key: IdempotencyKey;
    }
  | { readonly method: 'replace'; readonly id: string; readonly value: string }
  | { readonly method: 'remove'; readonly id: string };

type Handlers = { -readonly [K in keyof SecretsApi]?: SecretsApi[K] };

export const WEATHER: SecretSummary = SecretSummary.parse({
  id: 'sec_weather',
  name: 'Weather API',
  createdAt: '2026-12-20T09:30:00Z',
  updatedAt: '2026-12-20T09:30:00Z',
  lastUsedAt: '2026-12-23T10:00:00Z',
});

export const UNUSED: SecretSummary = SecretSummary.parse({
  id: 'sec_unused',
  name: '<b>Mail</b>',
  createdAt: '2026-12-21T09:30:00Z',
  updatedAt: '2026-12-21T09:30:00Z',
  lastUsedAt: null,
});

/** A fake SecretsApi: every call is recorded, then answered by `handlers` (or never). */
export const fakeSecretsApi = (handlers: Handlers = {}) => {
  const calls: SecretCall[] = [];
  const api: SecretsApi = {
    list: () => {
      calls.push({ method: 'list' });
      return handlers.list?.() ?? never();
    },
    create: (request, key) => {
      calls.push({ method: 'create', name: request.name, value: request.value, key });
      return handlers.create?.(request, key) ?? never();
    },
    replace: (id, value) => {
      calls.push({ method: 'replace', id, value });
      return handlers.replace?.(id, value) ?? never();
    },
    remove: (id) => {
      calls.push({ method: 'remove', id });
      return handlers.remove?.(id) ?? never();
    },
  };
  return { api, calls };
};
