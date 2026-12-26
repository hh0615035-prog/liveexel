import { BranchId, IdempotencyKey, WorkbookId } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { apiError, failed, ok } from '../session/testing.js';
import { createDraftReviewStore, editLikeOf, editValueOf, resolutionsOf } from './draft-review.js';
import {
  GONE_CONFLICT,
  MIA_DRAFT,
  QUANTITY_CONFLICT,
  fakeDraftsApi,
  reviewOf,
} from './drafts-testing.js';

describe('editValueOf', () => {
  it.each([
    ['', { type: 'number', value: '1' }, { type: 'empty' }],
    ['  ', null, { type: 'empty' }],
    ['7', { type: 'number', value: '1' }, { type: 'number', value: '7' }],
    ['-2.5', { type: 'number', value: '1' }, { type: 'number', value: '-2.5' }],
    ['7,5', { type: 'number', value: '1' }, { type: 'text', value: '7,5' }],
    [
      '3.5',
      { type: 'currency', amount: '1', currency: 'EUR' },
      { type: 'currency', amount: '3.5', currency: 'EUR' },
    ],
    ['true', { type: 'boolean', value: false }, { type: 'boolean', value: true }],
    ['истина', { type: 'boolean', value: false }, { type: 'boolean', value: true }],
    ['maybe', { type: 'boolean', value: false }, { type: 'text', value: 'maybe' }],
    ['7', null, { type: 'text', value: '7' }],
    ['=1+1', { type: 'text', value: 'a' }, { type: 'text', value: '=1+1' }],
  ] as const)('reads %j like %j', (text, like, expected) => {
    expect(editValueOf(text, like)).toEqual(expected);
  });

  it('edits like the value on main, else the draft', () => {
    expect(editLikeOf(QUANTITY_CONFLICT)).toEqual({ type: 'number', value: '4' });
    expect(editLikeOf(GONE_CONFLICT)).toBeNull();
  });
});

describe('resolutionsOf', () => {
  it('needs a choice for every conflict', () => {
    expect(resolutionsOf([QUANTITY_CONFLICT, GONE_CONFLICT], {})).toBeUndefined();
    expect(
      resolutionsOf([QUANTITY_CONFLICT, GONE_CONFLICT], {
        [QUANTITY_CONFLICT.key]: { choice: 'edit', text: '7' },
        [GONE_CONFLICT.key]: { choice: 'main', text: '' },
      }),
    ).toEqual([
      { key: QUANTITY_CONFLICT.key, choice: 'edit', value: { type: 'number', value: '7' } },
      { key: GONE_CONFLICT.key, choice: 'main' },
    ]);
    expect(resolutionsOf([], {})).toEqual([]);
  });
});

const setup = () => {
  const fake = fakeDraftsApi();
  let n = 0;
  const store = createDraftReviewStore({
    api: fake.api,
    workbookId: WorkbookId.parse('wb_1'),
    newKey: () => {
      n += 1;
      return IdempotencyKey.parse(`review-key-${String(n).padStart(8, '0')}`);
    },
  });
  return { ...fake, store };
};

describe('createDraftReviewStore', () => {
  it('lists the drafts and opens one with empty choices', async () => {
    const { store, calls } = setup();
    await store.refresh();
    expect(store.getState().list).toEqual({ status: 'ready', data: [MIA_DRAFT] });
    store.setNote('old');
    await store.select(MIA_DRAFT.branchId);
    expect(store.getState()).toMatchObject({
      selected: MIA_DRAFT.branchId,
      review: { status: 'ready' },
      choices: {},
      note: '',
    });
    expect(calls).toEqual([{ method: 'list' }, { method: 'review', id: MIA_DRAFT.branchId }]);
  });

  it('does not approve while a conflict has no choice', async () => {
    const { store, calls } = setup();
    await store.select(MIA_DRAFT.branchId);
    expect(await store.approve()).toBe(false);
    expect(calls.some((call) => call.method === 'approve')).toBe(false);
  });

  it('approves with the choices and note, on the revision it showed, then lists again', async () => {
    const { store, calls } = setup();
    await store.select(MIA_DRAFT.branchId);
    store.choose(QUANTITY_CONFLICT.key, { choice: 'draft', text: '' });
    store.setNote('  Thanks ');
    expect(await store.approve()).toBe(true);
    expect(calls.find((call) => call.method === 'approve')).toEqual({
      method: 'approve',
      id: MIA_DRAFT.branchId,
      request: {
        baseRevision: reviewOf([]).workbook.revision,
        resolutions: [{ key: QUANTITY_CONFLICT.key, choice: 'draft' }],
        note: 'Thanks',
      },
      key: 'review-key-00000001',
    });
    expect(store.getState()).toMatchObject({
      selected: undefined,
      review: undefined,
      choices: {},
      note: '',
      decided: { status: 'approved', name: MIA_DRAFT.name },
    });
    expect(calls.at(-1)).toEqual({ method: 'list' });
  });

  it('shows the review again after a conflict answer, keeping the choices', async () => {
    const { store, calls, answers } = setup();
    await store.select(MIA_DRAFT.branchId);
    store.choose(QUANTITY_CONFLICT.key, { choice: 'main', text: '' });
    answers.approve = () => failed(apiError('CONFLICT', 'errors.workbook.revisionConflict'), 409);
    expect(await store.approve()).toBe(false);
    expect(calls.at(-1)).toEqual({ method: 'review', id: MIA_DRAFT.branchId });
    expect(store.getState()).toMatchObject({
      busy: false,
      error: { message: 'errors.workbook.revisionConflict' },
      choices: { [QUANTITY_CONFLICT.key]: { choice: 'main' } },
    });
  });

  it('rejects with the note; a retry after no answer keeps the key', async () => {
    const { store, calls, answers } = setup();
    await store.select(MIA_DRAFT.branchId);
    store.setNote('Not now');
    answers.reject = () => failed({ kind: 'network' }, 0);
    expect(await store.reject()).toBe(false);
    answers.reject = () => ok({ ...MIA_DRAFT, status: 'rejected' });
    expect(await store.reject()).toBe(true);
    const rejects = calls.filter((call) => call.method === 'reject');
    expect(rejects.map((call) => [call.request, call.key])).toEqual([
      [{ note: 'Not now' }, 'review-key-00000001'],
      [{ note: 'Not now' }, 'review-key-00000001'],
    ]);
    expect(store.getState().decided).toEqual({ status: 'rejected', name: MIA_DRAFT.name });
  });

  it('ignores the answer for a draft that is no longer the one open', async () => {
    const { store, calls } = setup();
    const first = store.select(BranchId.parse('br_other'));
    const second = store.select(MIA_DRAFT.branchId);
    await Promise.all([first, second]);
    expect(calls.map((call) => call.method)).toEqual(['review', 'review']);
    expect(store.getState()).toMatchObject({
      selected: MIA_DRAFT.branchId,
      review: { status: 'ready', data: { draft: MIA_DRAFT } },
    });
  });
});
