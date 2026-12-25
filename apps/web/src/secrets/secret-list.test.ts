import { DeletedSecret, SecretRef } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed } from '../session/testing.js';
import { answered, counterKeys, settle } from '../workbook/server-testing.js';
import { createSecretListStore } from './secret-list.js';
import { UNUSED, WEATHER, fakeSecretsApi } from './secrets-testing.js';

const VALUE = 'sk-live-typed-0123456789';
const ID = SecretRef.parse('sec_weather');

const setup = (server: ReturnType<typeof fakeSecretsApi>) =>
  createSecretListStore({ api: server.api, newKey: counterKeys() });

describe('secret list store', () => {
  it('starts loading, then holds the metadata', async () => {
    const server = fakeSecretsApi({ list: () => answered({ secrets: [WEATHER, UNUSED] }) });
    const store = setup(server);
    expect(store.getState().list).toEqual({ status: 'loading' });
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'ready', data: [WEATHER, UNUSED] });
  });

  it('holds the error when the list could not be loaded', async () => {
    const server = fakeSecretsApi({ list: () => Promise.resolve(failed({ kind: 'network' }, 0)) });
    const store = setup(server);
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'error', error: { kind: 'network' } });
  });

  it('sends a new secret, then reloads the list; the value is never kept', async () => {
    const server = fakeSecretsApi({
      create: () => answered(WEATHER),
      list: () => answered({ secrets: [WEATHER] }),
    });
    const store = setup(server);
    const pending = store.create('Weather API', VALUE);
    expect(store.getState().busy).toBe(true);
    expect(await pending).toBe(true);
    expect(server.calls).toEqual([
      { method: 'create', name: 'Weather API', value: VALUE, key: 'idempotency-key-0001' },
      { method: 'list' },
    ]);
    expect(store.getState()).toMatchObject({ busy: false, error: undefined });
    expect(JSON.stringify(store.getState())).not.toContain(VALUE);
  });

  it('keeps the refusal and does not reload when the server refuses', async () => {
    const refusal = apiError('CONFLICT', 'errors.secret.nameTaken');
    const server = fakeSecretsApi({
      create: () => Promise.resolve(failed(refusal, 409)),
    });
    const store = setup(server);
    expect(await store.create('Weather API', VALUE)).toBe(false);
    expect(store.getState().error).toEqual(refusal);
    expect(server.calls.map((c) => c.method)).toEqual(['create']);
    expect(JSON.stringify(store.getState())).not.toContain(VALUE);
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });

  it('retries an unanswered create with the same key, so the server stores it once', async () => {
    let attempt = 0;
    const server = fakeSecretsApi({
      create: () => {
        attempt += 1;
        return attempt === 1 ? Promise.resolve(failed({ kind: 'network' }, 0)) : answered(WEATHER);
      },
      list: () => answered({ secrets: [WEATHER] }),
    });
    const store = setup(server);
    expect(await store.create('Weather API', VALUE)).toBe(false);
    expect(await store.create('Weather API', VALUE)).toBe(true);
    // A later create is a new one: it gets a new key.
    expect(await store.create('Other', VALUE)).toBe(true);
    const keys = server.calls.flatMap((c) => (c.method === 'create' ? [c.key] : []));
    expect(keys).toEqual(['idempotency-key-0001', 'idempotency-key-0001', 'idempotency-key-0002']);
  });

  it('replaces a value and deletes a secret, reloading the list after each', async () => {
    const server = fakeSecretsApi({
      replace: () => answered(WEATHER),
      remove: (id) => answered(DeletedSecret.parse({ id, deleted: true })),
      list: () => answered({ secrets: [] }),
    });
    const store = setup(server);
    expect(await store.replace(ID, VALUE)).toBe(true);
    expect(await store.remove(ID)).toBe(true);
    await settle();
    expect(server.calls).toEqual([
      { method: 'replace', id: ID, value: VALUE },
      { method: 'list' },
      { method: 'remove', id: ID },
      { method: 'list' },
    ]);
    expect(store.getState().list).toEqual({ status: 'ready', data: [] });
  });

  it('keeps the error of a failed delete', async () => {
    const refusal = apiError('NOT_FOUND', 'errors.secret.notFound');
    const server = fakeSecretsApi({
      remove: () => Promise.resolve(failed(refusal, 404)),
    });
    const store = setup(server);
    expect(await store.remove(ID)).toBe(false);
    expect(store.getState()).toMatchObject({ busy: false, error: refusal });
  });
});
