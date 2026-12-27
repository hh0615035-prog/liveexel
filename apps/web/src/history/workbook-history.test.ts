import { IdempotencyKey, WorkbookId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed, ok } from '../session/testing.js';
import { BEFORE_SNAPSHOT, fakeHistoryApi, revisionOf } from './history-testing.js';
import {
  createWorkbookHistoryStore,
  currentRevisionOf,
  snapshotNameProblem,
} from './workbook-history.js';

const WORKBOOK = WorkbookId.parse('wb_1');

const setup = () => {
  const fake = fakeHistoryApi();
  let keys = 0;
  const store = createWorkbookHistoryStore({
    api: fake.api,
    workbookId: WORKBOOK,
    newKey: () => {
      keys += 1;
      return IdempotencyKey.parse(`history-key-${String(keys).padStart(6, '0')}`);
    },
  });
  return { ...fake, store };
};

describe('snapshotNameProblem', () => {
  it('needs a name of at most maxNameLength characters', () => {
    expect(snapshotNameProblem('  ')).toBe('required');
    expect(snapshotNameProblem('x'.repeat(201))).toBe('tooLong');
    expect(snapshotNameProblem(' Before ')).toBeUndefined();
  });
});

describe('the workbook history store', () => {
  it('loads the snapshots and the first page of changes', async () => {
    const { store, calls } = setup();
    expect(store.getState().changes).toEqual({ status: 'loading' });
    await store.refresh();
    expect(calls).toEqual([{ method: 'snapshots' }, { method: 'changes', before: null }]);
    expect(store.getState().snapshots).toEqual({ status: 'ready', data: [BEFORE_SNAPSHOT] });
    expect(currentRevisionOf(store.getState())).toBe(3);
  });

  it('pages older changes, once at a time', async () => {
    const { store, calls, answers } = setup();
    answers.changes = (before) =>
      before === null
        ? ok({ revisions: [revisionOf(3)], nextBefore: 3 })
        : ok({ revisions: [revisionOf(2), revisionOf(1)], nextBefore: null });
    await store.refresh();
    const more = store.loadMore();
    await store.loadMore();
    await more;
    const changes = store.getState().changes;
    expect(changes.status === 'ready' ? changes.data.revisions.map((r) => r.revision) : []).toEqual(
      [3, 2, 1],
    );
    expect(calls.filter((c) => c.method === 'changes')).toEqual([
      { method: 'changes', before: null },
      { method: 'changes', before: 3 },
    ]);
    await store.loadMore();
    expect(calls.filter((c) => c.method === 'changes')).toHaveLength(2);
  });

  it('takes a named snapshot, trimmed, and lists the snapshots again', async () => {
    const { store, calls } = setup();
    await store.refresh();
    expect(await store.takeSnapshot()).toBe(false);
    store.setSnapshotName('  After prices ');
    expect(await store.takeSnapshot()).toBe(true);
    expect(calls).toContainEqual(
      expect.objectContaining({ method: 'createSnapshot', request: { name: 'After prices' } }),
    );
    expect(store.getState()).toMatchObject({
      snapshotName: '',
      notice: { kind: 'snapshotTaken', name: 'After prices' },
    });
    expect(calls.filter((c) => c.method === 'snapshots')).toHaveLength(2);
  });

  it('keeps the name and shows why a snapshot was refused; a retry after no answer reuses the key', async () => {
    const { store, calls, answers } = setup();
    await store.refresh();
    store.setSnapshotName('Before');
    answers.createSnapshot = () => failed(apiError('CONFLICT', 'errors.snapshot.nameTaken'), 409);
    expect(await store.takeSnapshot()).toBe(false);
    expect(store.getState()).toMatchObject({ snapshotName: 'Before', busy: false });
    expect(store.getState().error).toMatchObject({ message: 'errors.snapshot.nameTaken' });

    answers.createSnapshot = () => failed({ kind: 'network' }, 0);
    await store.takeSnapshot();
    await store.takeSnapshot();
    const keys = calls.flatMap((c) => (c.method === 'createSnapshot' ? [c.key] : []));
    expect(keys[1]).toBe(keys[2]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('rolls back the confirmed choice on the newest revision, then loads the changes again', async () => {
    const { store, calls } = setup();
    await store.refresh();
    expect(await store.rollback()).toBe(false);
    store.confirmRollback({ kind: 'snapshot', snapshot: BEFORE_SNAPSHOT });
    expect(await store.rollback()).toBe(true);
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'rollback',
        request: { baseRevision: 3, target: { kind: 'snapshot', snapshotId: 'sn_before' } },
      }),
    );
    expect(store.getState()).toMatchObject({
      confirming: undefined,
      notice: { kind: 'rolledBack', revision: 4, restored: 1 },
    });
    expect(calls.at(-1)).toEqual({ method: 'changes', before: null });

    store.confirmRollback({ kind: 'revision', revision: 2 });
    await store.rollback();
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'rollback',
        request: { baseRevision: 3, target: { kind: 'revision', revision: 2 } },
      }),
    );
  });

  it('shows a refused rollback and reloads the changes when main moved on', async () => {
    const { store, calls, answers } = setup();
    await store.refresh();
    answers.rollback = () => failed(apiError('CONFLICT', 'errors.workbook.revisionConflict'), 409);
    store.confirmRollback({ kind: 'revision', revision: 1 });
    expect(await store.rollback()).toBe(false);
    expect(store.getState().error).toMatchObject({ message: 'errors.workbook.revisionConflict' });
    expect(store.getState().confirming).toBeUndefined();
    expect(calls.at(-1)).toEqual({ method: 'changes', before: null });
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });
});
