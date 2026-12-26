import { IdempotencyKey, WorkbookId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed, ok } from '../session/testing.js';
import { MIA_DRAFT, fakeDraftsApi } from './drafts-testing.js';
import { createMyDraftStore } from './my-draft.js';

const keys = () => {
  let n = 0;
  return () => {
    n += 1;
    return IdempotencyKey.parse(`submit-key-${String(n).padStart(8, '0')}`);
  };
};

const setup = () => {
  const fake = fakeDraftsApi();
  const store = createMyDraftStore({
    api: fake.api,
    workbookId: WorkbookId.parse('wb_1'),
    newKey: keys(),
  });
  return { ...fake, store };
};

const OPEN = { ...MIA_DRAFT, status: 'open' as const, name: null, submittedAt: null };

describe('createMyDraftStore', () => {
  it('loads the member drafts, keeping what it shows when a reload fails', async () => {
    const { store, answers } = setup();
    expect(store.getState().mine).toEqual({ status: 'loading' });
    answers.mine = () => ok({ open: OPEN, submitted: null, lastDecision: null });
    await store.refresh();
    expect(store.getState().mine).toMatchObject({ status: 'ready', data: { open: OPEN } });
    answers.mine = () => failed({ kind: 'network' }, 0);
    await store.refresh();
    expect(store.getState().mine).toMatchObject({ status: 'ready', data: { open: OPEN } });
  });

  it('shows the error of a first load that failed', async () => {
    const { store, answers } = setup();
    answers.mine = () => failed(apiError('NOT_FOUND', 'errors.workbook.notFound'), 404);
    await store.refresh();
    expect(store.getState().mine.status).toBe('error');
  });

  it('submits the open draft under a name, then reloads', async () => {
    const { store, calls, answers } = setup();
    answers.mine = () => ok({ open: null, submitted: MIA_DRAFT, lastDecision: null });
    expect(await store.submit('Price fixes')).toBe(true);
    expect(calls).toEqual([
      { method: 'submit', request: { name: 'Price fixes' }, key: 'submit-key-00000001' },
      { method: 'mine' },
    ]);
    expect(store.getState()).toMatchObject({
      busy: false,
      error: undefined,
      mine: { status: 'ready', data: { submitted: MIA_DRAFT } },
    });
  });

  it('keeps the error of a refused submit, and reuses the key after no answer', async () => {
    const { store, calls, answers } = setup();
    answers.submit = () => failed({ kind: 'network' }, 0);
    expect(await store.submit('Mine')).toBe(false);
    expect(store.getState().error).toEqual({ kind: 'network' });
    answers.submit = () => failed(apiError('CONFLICT', 'errors.draft.alreadySubmitted'), 409);
    expect(await store.submit('Mine')).toBe(false);
    expect(await store.submit('Mine')).toBe(false);
    const used = calls.flatMap((call) => (call.method === 'submit' ? [call.key] : []));
    expect(used).toEqual(['submit-key-00000001', 'submit-key-00000001', 'submit-key-00000002']);
    expect(store.getState().error).toMatchObject({ message: 'errors.draft.alreadySubmitted' });
    store.dismissError();
    expect(store.getState().error).toBeUndefined();
  });
});
