// The history page data of a server workbook (P44), as a Zustand store: its snapshots (taking a
// named one), the change history of main a page at a time, and an admin's rollback to a
// snapshot or to an earlier revision, confirmed first.
import {
  maxNameLength,
  type IdempotencyKey,
  type RevisionSummary,
  type RollbackRequest,
  type SnapshotSummary,
  type WorkbookId,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { HistoryApi } from '../api/history.js';
import type { ScreenState } from '../ui/states.js';

/** What a rollback restores, as the confirmation shows it. */
export type RollbackChoice =
  | { readonly kind: 'snapshot'; readonly snapshot: SnapshotSummary }
  | { readonly kind: 'revision'; readonly revision: number };

/** The change history loaded so far, newest first. */
export interface LoadedChanges {
  readonly revisions: readonly RevisionSummary[];
  /** Where the next page starts; null when every revision is loaded. */
  readonly nextBefore: number | null;
}

/** What the last action did, shown until the next one. */
export type HistoryNotice =
  | { readonly kind: 'snapshotTaken'; readonly name: string }
  | { readonly kind: 'rolledBack'; readonly revision: number; readonly restored: number };

export interface WorkbookHistoryState {
  readonly snapshots: ScreenState<readonly SnapshotSummary[]>;
  readonly changes: ScreenState<LoadedChanges>;
  /** Another page of the change history on its way. */
  readonly loadingMore: boolean;
  /** The name typed for a new snapshot. */
  readonly snapshotName: string;
  /** The rollback waiting for the admin's confirmation. */
  readonly confirming: RollbackChoice | undefined;
  /** A snapshot or rollback on its way. */
  readonly busy: boolean;
  /** Why the last action (snapshot, rollback, next page) failed. */
  readonly error: ApiFailure | undefined;
  readonly notice: HistoryNotice | undefined;
}

/** Main's revision as the history knows it: the newest logged one; undefined before any. */
export const currentRevisionOf = (state: WorkbookHistoryState): number | undefined =>
  state.changes.status === 'ready' ? state.changes.data.revisions[0]?.revision : undefined;

/** Why a snapshot name cannot be used as it is; undefined when it can. */
export const snapshotNameProblem = (name: string): 'required' | 'tooLong' | undefined => {
  const trimmed = name.trim();
  if (trimmed === '') return 'required';
  return trimmed.length > maxNameLength ? 'tooLong' : undefined;
};

export interface WorkbookHistoryStore {
  readonly getState: () => WorkbookHistoryState;
  readonly getInitialState: () => WorkbookHistoryState;
  readonly subscribe: (
    listener: (state: WorkbookHistoryState, previous: WorkbookHistoryState) => void,
  ) => () => void;
  /** Loads the snapshots and the first page of the change history (at start, "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Loads the next page of the change history. */
  readonly loadMore: () => Promise<void>;
  readonly setSnapshotName: (name: string) => void;
  /** Takes a snapshot under the typed name. True when it was taken. */
  readonly takeSnapshot: () => Promise<boolean>;
  /** Asks to confirm a rollback (undefined: cancels). */
  readonly confirmRollback: (choice: RollbackChoice | undefined) => void;
  /** Rolls back to the confirmed choice. True when main was rolled back. */
  readonly rollback: () => Promise<boolean>;
  readonly dismissError: () => void;
}

export interface WorkbookHistoryOptions {
  readonly api: HistoryApi;
  readonly workbookId: WorkbookId;
  readonly newKey: () => IdempotencyKey;
}

export const createWorkbookHistoryStore = ({
  api,
  workbookId,
  newKey,
}: WorkbookHistoryOptions): WorkbookHistoryStore => {
  const state = createStore<WorkbookHistoryState>()(() => ({
    snapshots: { status: 'loading' },
    changes: { status: 'loading' },
    loadingMore: false,
    snapshotName: '',
    confirming: undefined,
    busy: false,
    error: undefined,
    notice: undefined,
  }));
  /** The key of a request that got no answer: trying the same again reuses it. */
  let unanswered: { readonly key: IdempotencyKey; readonly request: string } | undefined;
  const keyFor = (request: string) => (unanswered?.request === request ? unanswered.key : newKey());

  const loadSnapshots = async () => {
    const result = await api.snapshots(workbookId);
    state.setState({
      snapshots: result.ok
        ? { status: 'ready', data: result.data.snapshots }
        : { status: 'error', error: result.error },
    });
  };
  const loadChanges = async () => {
    const result = await api.changes(workbookId);
    state.setState({
      changes: result.ok
        ? { status: 'ready', data: result.data }
        : { status: 'error', error: result.error },
      loadingMore: false,
    });
  };
  const refresh = async () => {
    state.setState({ snapshots: { status: 'loading' }, changes: { status: 'loading' } });
    await Promise.all([loadSnapshots(), loadChanges()]);
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    loadMore: async () => {
      const { changes, loadingMore } = state.getState();
      if (changes.status !== 'ready' || changes.data.nextBefore === null || loadingMore) return;
      state.setState({ loadingMore: true, error: undefined });
      const result = await api.changes(workbookId, changes.data.nextBefore);
      const now = state.getState().changes;
      if (!result.ok || now.status !== 'ready') {
        state.setState({ loadingMore: false, error: result.ok ? undefined : result.error });
        return;
      }
      const known = new Set(now.data.revisions.map((r) => r.revision));
      state.setState({
        loadingMore: false,
        changes: {
          status: 'ready',
          data: {
            revisions: [
              ...now.data.revisions,
              ...result.data.revisions.filter((r) => !known.has(r.revision)),
            ],
            nextBefore: result.data.nextBefore,
          },
        },
      });
    },
    setSnapshotName: (snapshotName) => {
      state.setState({ snapshotName });
    },
    takeSnapshot: async () => {
      const { snapshotName, busy } = state.getState();
      if (busy || snapshotNameProblem(snapshotName) !== undefined) return false;
      const request = { name: snapshotName.trim() };
      const body = `snapshot ${JSON.stringify(request)}`;
      const key = keyFor(body);
      state.setState({ busy: true, error: undefined, notice: undefined });
      const result = await api.createSnapshot(workbookId, request, key);
      unanswered = !result.ok && result.status === 0 ? { key, request: body } : undefined;
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      state.setState({
        busy: false,
        snapshotName: '',
        notice: { kind: 'snapshotTaken', name: result.data.name },
      });
      await loadSnapshots();
      return true;
    },
    confirmRollback: (confirming) => {
      state.setState({ confirming, error: undefined });
    },
    rollback: async () => {
      const current = state.getState();
      const { confirming, busy } = current;
      const baseRevision = currentRevisionOf(current);
      if (busy || confirming === undefined || baseRevision === undefined) return false;
      const request: RollbackRequest = {
        baseRevision,
        target:
          confirming.kind === 'snapshot'
            ? { kind: 'snapshot', snapshotId: confirming.snapshot.id }
            : { kind: 'revision', revision: confirming.revision },
      };
      const body = `rollback ${JSON.stringify(request)}`;
      const key = keyFor(body);
      state.setState({ busy: true, error: undefined, notice: undefined });
      const result = await api.rollback(workbookId, request, key);
      unanswered = !result.ok && result.status === 0 ? { key, request: body } : undefined;
      if (!result.ok) {
        state.setState({ busy: false, confirming: undefined, error: result.error });
        // Main moved on meanwhile: show the history as it is now.
        if (result.status === 409) await loadChanges();
        return false;
      }
      state.setState({
        busy: false,
        confirming: undefined,
        notice: {
          kind: 'rolledBack',
          revision: result.data.revision,
          restored: result.data.restoredRevision,
        },
      });
      await loadChanges();
      return true;
    },
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
