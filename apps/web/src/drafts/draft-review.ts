// The admin's draft review screen data (P43), as a Zustand store: the submitted drafts of a
// workbook, the one being reviewed (main, the merged result and its conflicts), the admin's
// choice for each conflict (keep main, keep the draft, or an edited value), the note, and
// approving or rejecting.
import {
  DecimalString,
  type ApproveDraftRequest,
  type BranchId,
  type CellValue,
  type DraftReview,
  type DraftSummary,
  type IdempotencyKey,
  type MergeChoice,
  type MergeConflict,
  type MergeResolution,
  type WorkbookId,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { DraftsApi } from '../api/drafts.js';
import type { ApiFailure } from '../api/failure.js';
import { BOOLEAN_WORDS } from '../grid/words.js';
import { booleanOf } from '../grid/cell-text.js';
import type { ScreenState } from '../ui/states.js';

/** The admin's choice for one conflict; `text` is the typed value of an edit. */
export interface ConflictChoice {
  readonly choice: MergeChoice;
  readonly text: string;
}

/** The decision made last on this screen, shown until another draft is opened. */
export interface MadeDecision {
  readonly status: 'approved' | 'rejected';
  readonly name: string | null;
}

export interface DraftReviewState {
  readonly list: ScreenState<readonly DraftSummary[]>;
  readonly selected: BranchId | undefined;
  /** The selected draft's review; undefined when none is selected. */
  readonly review: ScreenState<DraftReview> | undefined;
  /** By conflict key. */
  readonly choices: Readonly<Record<string, ConflictChoice>>;
  readonly note: string;
  /** An approve or reject on its way. */
  readonly busy: boolean;
  /** Why the last approve or reject failed. */
  readonly error: ApiFailure | undefined;
  readonly decided: MadeDecision | undefined;
}

/**
 * The value an edit sends: empty text clears the cell; otherwise a value of the kind the cell
 * holds (a number or amount written with a dot, true or false), or else text.
 */
export const editValueOf = (text: string, like: CellValue | null): CellValue => {
  const trimmed = text.trim();
  if (trimmed === '') return { type: 'empty' };
  const decimal = DecimalString.safeParse(trimmed);
  if (like?.type === 'number' && decimal.success) return { type: 'number', value: decimal.data };
  if (like?.type === 'currency' && decimal.success) {
    return { type: 'currency', amount: decimal.data, currency: like.currency };
  }
  if (like?.type === 'boolean') {
    const value = booleanOf(trimmed, BOOLEAN_WORDS);
    if (value !== undefined) return { type: 'boolean', value };
  }
  return { type: 'text', value: text };
};

/** The cell value a conflict's edit is like: main's, else the draft's. */
export const editLikeOf = (conflict: MergeConflict): CellValue | null =>
  conflict.cells[0]?.mainValue ?? conflict.cells[0]?.draftValue ?? null;

/** The resolutions for the request; undefined while a conflict has no choice. */
export const resolutionsOf = (
  conflicts: readonly MergeConflict[],
  choices: Readonly<Record<string, ConflictChoice>>,
): MergeResolution[] | undefined => {
  const resolutions: MergeResolution[] = [];
  for (const conflict of conflicts) {
    const chosen = Object.hasOwn(choices, conflict.key) ? choices[conflict.key] : undefined;
    if (chosen === undefined) return undefined;
    resolutions.push(
      chosen.choice === 'edit'
        ? {
            key: conflict.key,
            choice: 'edit',
            value: editValueOf(chosen.text, editLikeOf(conflict)),
          }
        : { key: conflict.key, choice: chosen.choice },
    );
  }
  return resolutions;
};

export interface DraftReviewStore {
  readonly getState: () => DraftReviewState;
  readonly getInitialState: () => DraftReviewState;
  readonly subscribe: (
    listener: (state: DraftReviewState, previous: DraftReviewState) => void,
  ) => () => void;
  /** Loads the submitted drafts (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Opens a draft's review; its choices and note start empty. */
  readonly select: (id: BranchId) => Promise<void>;
  readonly choose: (key: string, choice: ConflictChoice) => void;
  readonly setNote: (note: string) => void;
  /** Approves the open draft with the choices. True when it was merged. */
  readonly approve: () => Promise<boolean>;
  /** Rejects the open draft with the note. True when it was rejected. */
  readonly reject: () => Promise<boolean>;
  readonly dismissError: () => void;
}

export interface DraftReviewOptions {
  readonly api: DraftsApi;
  readonly workbookId: WorkbookId;
  readonly newKey: () => IdempotencyKey;
}

export const createDraftReviewStore = ({
  api,
  workbookId,
  newKey,
}: DraftReviewOptions): DraftReviewStore => {
  const state = createStore<DraftReviewState>()(() => ({
    list: { status: 'loading' },
    selected: undefined,
    review: undefined,
    choices: {},
    note: '',
    busy: false,
    error: undefined,
    decided: undefined,
  }));
  /** The key of a decision that got no answer: trying the same again reuses it. */
  let unanswered: { readonly key: IdempotencyKey; readonly request: string } | undefined;
  const keyFor = (request: string) => (unanswered?.request === request ? unanswered.key : newKey());

  const refresh = async () => {
    state.setState({ list: { status: 'loading' } });
    const result = await api.list(workbookId);
    state.setState({
      list: result.ok
        ? { status: 'ready', data: result.data.drafts }
        : { status: 'error', error: result.error },
    });
  };

  const load = async (id: BranchId) => {
    const result = await api.review(workbookId, id);
    if (state.getState().selected !== id) return;
    state.setState({
      review: result.ok
        ? { status: 'ready', data: result.data }
        : { status: 'error', error: result.error },
    });
  };

  /** After a decision: nothing open, the list again. */
  const closed = async (decided: MadeDecision) => {
    state.setState({
      busy: false,
      selected: undefined,
      review: undefined,
      choices: {},
      note: '',
      decided,
    });
    await refresh();
  };

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    select: async (id) => {
      state.setState({
        selected: id,
        review: { status: 'loading' },
        choices: {},
        note: '',
        error: undefined,
        decided: undefined,
      });
      await load(id);
    },
    choose: (key, choice) => {
      state.setState({ choices: { ...state.getState().choices, [key]: choice } });
    },
    setNote: (note) => {
      state.setState({ note });
    },
    approve: async () => {
      const { selected, review, choices, note } = state.getState();
      if (selected === undefined || review?.status !== 'ready') return false;
      const resolutions = resolutionsOf(review.data.conflicts, choices);
      if (resolutions === undefined) return false;
      const request: ApproveDraftRequest = {
        baseRevision: review.data.workbook.revision,
        resolutions,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      };
      const body = `approve ${selected} ${JSON.stringify(request)}`;
      const key = keyFor(body);
      state.setState({ busy: true, error: undefined });
      const result = await api.approve(workbookId, selected, request, key);
      unanswered = !result.ok && result.status === 0 ? { key, request: body } : undefined;
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        // Main or the draft moved on: show the review as it is now; the choices stay.
        if (result.status === 409) await load(selected);
        return false;
      }
      await closed({ status: 'approved', name: result.data.draft.name });
      return true;
    },
    reject: async () => {
      const { selected, note } = state.getState();
      if (selected === undefined) return false;
      const request = note.trim() === '' ? {} : { note: note.trim() };
      const body = `reject ${selected} ${JSON.stringify(request)}`;
      const key = keyFor(body);
      state.setState({ busy: true, error: undefined });
      const result = await api.reject(workbookId, selected, request, key);
      unanswered = !result.ok && result.status === 0 ? { key, request: body } : undefined;
      if (!result.ok) {
        state.setState({ busy: false, error: result.error });
        return false;
      }
      await closed({ status: 'rejected', name: result.data.name });
      return true;
    },
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
