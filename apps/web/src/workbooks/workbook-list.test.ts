import {
  CreatedWorkbook,
  DeletedWorkbook,
  WorkbookId,
  WorkbookSummary,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed } from '../session/testing.js';
import { memoryQueueStorage } from '../workbook/offline-queue.js';
import { answered, fakeWorkbooksApi, settle } from '../workbook/server-testing.js';
import { createWorkbookListStore } from './workbook-list.js';

const Q1 = WorkbookSummary.parse({
  id: 'wb-1',
  name: 'Q1',
  revision: 2,
  updatedAt: '2026-12-23T10:00:00Z',
});
const ID = WorkbookId.parse('wb-1');

const setup = (server: ReturnType<typeof fakeWorkbooksApi>) => {
  const queue = memoryQueueStorage();
  const store = createWorkbookListStore({
    api: server.api,
    queue: queue.storage,
    newId: () => 'new-id',
  });
  return { store, queue };
};

describe('workbook list store', () => {
  it('starts loading, then holds the workbooks', async () => {
    const server = fakeWorkbooksApi({ list: () => answered({ workbooks: [Q1] }) });
    const { store } = setup(server);
    expect(store.getState().list).toEqual({ status: 'loading' });
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'ready', data: [Q1] });
  });

  it('holds the error when the list could not be loaded', async () => {
    const server = fakeWorkbooksApi({
      list: () => Promise.resolve(failed({ kind: 'network' }, 0)),
    });
    const { store } = setup(server);
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'error', error: { kind: 'network' } });
  });

  it('creates an empty workbook with the name, in the workspace', async () => {
    const created: unknown[] = [];
    const server = fakeWorkbooksApi({
      create: (workbook) => {
        created.push(workbook);
        return answered(CreatedWorkbook.parse({ id: 'wb-2', name: workbook.name, revision: 0 }));
      },
    });
    const { store } = setup(server);
    const pending = store.create('Budget', 'w_ada');
    expect(store.getState().busy).toBe(true);
    expect(await pending).toEqual({ ok: true, id: 'wb-2' });
    expect(store.getState()).toMatchObject({ busy: false, error: undefined });
    expect(created).toEqual([
      expect.objectContaining({ id: 'new-id', name: 'Budget', workspaceId: 'w_ada', tables: [] }),
    ]);
  });

  it('keeps why creating failed until dismissed', async () => {
    const forbidden = apiError('FORBIDDEN', 'errors.auth.forbidden');
    const server = fakeWorkbooksApi({ create: () => Promise.resolve(failed(forbidden, 403)) });
    const { store } = setup(server);
    expect(await store.create('Budget', 'w_ada')).toEqual({ ok: false, error: forbidden });
    expect(store.getState().error).toEqual(forbidden);
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });

  it('deletes a workbook, forgets its queued changes and reloads the list', async () => {
    const server = fakeWorkbooksApi({
      remove: () => answered(DeletedWorkbook.parse({ id: ID, deleted: true })),
      list: () => answered({ workbooks: [] }),
    });
    const { store, queue } = setup(server);
    await queue.storage.save({ workbookId: ID, revision: 1, sending: null, waiting: [] });
    expect(await store.remove(ID)).toBe(true);
    await settle();
    expect(queue.peek(ID)).toBeUndefined();
    expect(server.calls.map((call) => call.method)).toEqual(['remove', 'list']);
    expect(store.getState().list).toEqual({ status: 'ready', data: [] });
  });

  it('keeps the workbook and says why when deleting failed', async () => {
    const missing = apiError('NOT_FOUND', 'errors.workbook.notFound');
    const server = fakeWorkbooksApi({ remove: () => Promise.resolve(failed(missing, 404)) });
    const { store, queue } = setup(server);
    await queue.storage.save({ workbookId: ID, revision: 1, sending: null, waiting: [] });
    expect(await store.remove(ID)).toBe(false);
    expect(store.getState()).toMatchObject({ busy: false, error: missing });
    expect(queue.peek(ID)).toBeDefined();
  });
});
