// The admin's draft review screen of a server workbook (P43): the drafts members submitted, and
// for the one opened its conflicts with main (each resolved by keeping main, keeping the draft or
// typing a value), what it changes (the review panel, main against the merged result), a note,
// and Approve and Reject.
import {
  maxDraftNoteLength,
  type BranchId,
  type DraftReview,
  type DraftSummary,
  type IdempotencyKey,
  type MergeChoice,
  type MergeConflict,
  type MergeConflictCell,
  type WorkbookId,
} from '@livetables/contracts';
import { useEffect, useId, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import type { DraftsApi } from '../api/drafts.js';
import { canonicalText } from '../grid/cell-text.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { valueText } from '../review/entries.js';
import { ReviewPanel } from '../review/ReviewPanel.js';
import { workbookPath } from '../routes.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextAreaField, TextField } from '../ui/Field.js';
import { EmptyState, ErrorState, LoadingState } from '../ui/states.js';
import {
  createDraftReviewStore,
  resolutionsOf,
  type ConflictChoice,
  type DraftReviewState,
  type DraftReviewStore,
} from './draft-review.js';

/** The id of the screen's main region (the skip link's target). */
export const DRAFT_REVIEW_MAIN_ID = 'main';

const CHOICES: readonly [MergeChoice, MessageKey][] = [
  ['main', 'drafts.conflict.keepMain'],
  ['draft', 'drafts.conflict.keepDraft'],
  ['edit', 'drafts.conflict.edit'],
];

const REASONS: Readonly<Record<MergeConflict['reason'], MessageKey>> = {
  changedOnMain: 'drafts.conflict.changedOnMain',
  notApplicable: 'drafts.conflict.notApplicable',
};

function DraftItem({
  draft,
  selected,
  onSelect,
}: {
  readonly draft: DraftSummary;
  readonly selected: boolean;
  readonly onSelect: (id: BranchId) => void;
}) {
  const { t, locale } = useI18n();
  const submitted =
    draft.submittedAt === null
      ? ''
      : formatDateTime(localeRulesOf(locale), draft.submittedAt, 'datetime');
  return (
    <li className="member-list__item">
      <Button
        className="draft-review__open"
        aria-pressed={selected}
        onClick={() => {
          onSelect(draft.branchId);
        }}
      >
        {draft.name ?? t('drafts.unnamed')}
      </Button>
      <span className="member-list__meta">
        {t('drafts.review.by', { author: draft.authorName })}
      </span>
      <span className="member-list__meta">
        {t('drafts.review.changes', { count: draft.changes })}
      </span>
      <span className="member-list__meta">{t('drafts.review.submitted', { date: submitted })}</span>
    </li>
  );
}

/** Where a conflict's cell is: its table, column and row (names are user data). */
const cellPlace = (cell: MergeConflictCell, t: ReturnType<typeof useI18n>['t']): string =>
  t('drafts.conflict.cell', {
    table: cell.tableName,
    column: cell.columnName,
    row: cell.rowName ?? (cell.rowNumber === null ? '?' : String(cell.rowNumber)),
  });

function ConflictItem({
  conflict,
  chosen,
  busy,
  onChoose,
}: {
  readonly conflict: MergeConflict;
  readonly chosen: ConflictChoice | undefined;
  readonly busy: boolean;
  readonly onChoose: (key: string, choice: ConflictChoice) => void;
}) {
  const { t } = useI18n();
  const words = useMemo(() => cellWordsOf(t), [t]);
  const name = useId();
  const [only, ...more] = conflict.cells;
  const single = only !== undefined && more.length === 0 ? only : undefined;
  const allowed: Readonly<Record<MergeChoice, boolean>> = {
    main: true,
    draft: conflict.draftPossible,
    edit: conflict.editable,
  };
  const editText = () => {
    const value = single?.draftValue ?? single?.mainValue ?? null;
    return value === null ? '' : canonicalText(value, words);
  };
  return (
    <li className="draft-review__conflict">
      <p className="draft-review__place">
        {single !== undefined
          ? cellPlace(single, t)
          : t('drafts.conflict.table', {
              table: conflict.tableName ?? t('drafts.conflict.workbook'),
            })}
      </p>
      <p className="member-list__intro">{t(REASONS[conflict.reason])}</p>
      {conflict.cells.length === 0 ? null : (
        <ul className="draft-review__values">
          {conflict.cells.map((cell) => (
            <li key={cell.cellId} className="draft-review__value">
              {single === undefined ? (
                <span className="draft-review__place">{cellPlace(cell, t)}</span>
              ) : null}
              {t('drafts.conflict.values', {
                main: valueText(cell.mainValue, t, words),
                draft: valueText(cell.draftValue, t, words),
              })}
            </li>
          ))}
        </ul>
      )}
      <fieldset className="draft-review__choices" disabled={busy}>
        <legend>{t('drafts.conflict.choice')}</legend>
        {CHOICES.map(([choice, label]) => (
          <label key={choice} className="draft-review__choice">
            <input
              type="radio"
              name={name}
              value={choice}
              checked={chosen?.choice === choice}
              disabled={!allowed[choice]}
              onChange={() => {
                onChoose(conflict.key, {
                  choice,
                  text: chosen?.choice === 'edit' ? chosen.text : editText(),
                });
              }}
            />
            {t(label)}
          </label>
        ))}
      </fieldset>
      {chosen?.choice === 'edit' ? (
        <TextField
          label={t('drafts.conflict.editValue')}
          value={chosen.text}
          onChange={(text) => {
            onChoose(conflict.key, { choice: 'edit', text });
          }}
        />
      ) : null}
    </li>
  );
}

function ReviewDetail({
  review,
  state,
  onChoose,
  onNoteChange,
  onApprove,
  onReject,
  onDismissError,
}: {
  readonly review: DraftReview;
  readonly state: DraftReviewState;
  readonly onChoose: (key: string, choice: ConflictChoice) => void;
  readonly onNoteChange: (note: string) => void;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onDismissError: () => void;
}) {
  const { t } = useI18n();
  const { draft, conflicts } = review;
  const resolved = resolutionsOf(conflicts, state.choices) !== undefined;
  const unresolved = conflicts.filter((c) => !Object.hasOwn(state.choices, c.key)).length;
  const noteTooLong = state.note.trim().length > maxDraftNoteLength;
  return (
    <section className="member-list__section" aria-labelledby="draft-review-detail">
      <h2 className="member-list__heading" id="draft-review-detail">
        {draft.name ?? t('drafts.unnamed')}
      </h2>
      <p className="member-list__intro draft-review__meta">
        <span>{t('drafts.review.by', { author: draft.authorName })}</span>
        <span>{t('drafts.review.changes', { count: draft.changes })}</span>
      </p>
      <h3 className="member-list__heading">
        {t('drafts.conflicts.title', { count: conflicts.length })}
      </h3>
      {conflicts.length === 0 ? (
        <p className="member-list__intro">{t('drafts.conflicts.none')}</p>
      ) : (
        <>
          <p className="member-list__intro">{t('drafts.conflicts.intro')}</p>
          <ul className="member-list__items draft-review__conflicts">
            {conflicts.map((conflict) => (
              <ConflictItem
                key={conflict.key}
                conflict={conflict}
                chosen={
                  Object.hasOwn(state.choices, conflict.key)
                    ? state.choices[conflict.key]
                    : undefined
                }
                busy={state.busy}
                onChoose={onChoose}
              />
            ))}
          </ul>
        </>
      )}
      <h3 className="member-list__heading">{t('drafts.review.diffTitle')}</h3>
      <div className="draft-review__diff">
        <ReviewPanel
          base={review.workbook}
          draft={review.merged}
          intro="drafts.review.diffIntro"
          emptyMessage="drafts.review.diffEmpty"
        />
      </div>
      <div className="draft-review__note">
        <TextAreaField
          label={t('drafts.review.note')}
          value={state.note}
          onChange={onNoteChange}
          rows={3}
          spellCheck
          error={
            noteTooLong ? t('drafts.review.noteTooLong', { max: maxDraftNoteLength }) : undefined
          }
        />
      </div>
      {state.error === undefined ? null : (
        <div className="member-list__error" role="alert">
          <ErrorMessage error={state.error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      {unresolved === 0 ? null : (
        <p className="member-list__intro">{t('drafts.review.unresolved', { count: unresolved })}</p>
      )}
      <div className="member-list__actions">
        <Button
          variant="primary"
          disabled={state.busy || !resolved || noteTooLong}
          onClick={onApprove}
        >
          {t('drafts.review.approve')}
        </Button>
        <Button disabled={state.busy || noteTooLong} onClick={onReject}>
          {t('drafts.review.reject')}
        </Button>
      </div>
    </section>
  );
}

export interface DraftReviewViewProps {
  readonly workbookId: WorkbookId;
  readonly state: DraftReviewState;
  readonly onRetry: () => void;
  readonly onSelect: (id: BranchId) => void;
  readonly onChoose: (key: string, choice: ConflictChoice) => void;
  readonly onNoteChange: (note: string) => void;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onDismissError: () => void;
}

/** The review screen from its state (rendered without effects, so it is tested statically). */
export function DraftReviewView({
  workbookId,
  state,
  onRetry,
  onSelect,
  ...detail
}: DraftReviewViewProps) {
  const { t } = useI18n();
  const { list, review, decided, selected } = state;
  return (
    <main className="member-list draft-review" id={DRAFT_REVIEW_MAIN_ID} tabIndex={-1}>
      <header className="member-list__header">
        <h1 className="member-list__title">{t('drafts.review.title')}</h1>
        <p className="member-list__intro">{t('drafts.review.intro')}</p>
        <a href={workbookPath(workbookId)}>{t('drafts.review.back')}</a>
      </header>
      {decided === undefined ? null : (
        <p className="draft-review__decided" role="status">
          {t(decided.status === 'approved' ? 'drafts.review.approved' : 'drafts.review.rejected', {
            name: decided.name ?? t('drafts.unnamed'),
          })}
        </p>
      )}
      <section className="member-list__section" aria-labelledby="draft-review-list">
        <h2 className="member-list__heading" id="draft-review-list">
          {t('drafts.review.listTitle')}
        </h2>
        {list.status === 'loading' ? <LoadingState message="drafts.review.loading" /> : null}
        {list.status === 'error' ? <ErrorState error={list.error} onRetry={onRetry} /> : null}
        {list.status === 'ready' && list.data.length === 0 ? (
          <EmptyState message="drafts.review.empty" />
        ) : null}
        {list.status === 'ready' && list.data.length > 0 ? (
          <ul className="member-list__items">
            {list.data.map((draft) => (
              <DraftItem
                key={draft.branchId}
                draft={draft}
                selected={draft.branchId === selected}
                onSelect={onSelect}
              />
            ))}
          </ul>
        ) : null}
      </section>
      {review?.status === 'loading' ? <LoadingState message="drafts.review.loadingDraft" /> : null}
      {review?.status === 'error' ? (
        <ErrorState
          error={review.error}
          onRetry={() => {
            if (selected !== undefined) onSelect(selected);
          }}
        />
      ) : null}
      {review?.status === 'ready' ? (
        <ReviewDetail
          key={review.data.draft.branchId}
          review={review.data}
          state={state}
          {...detail}
        />
      ) : null}
    </main>
  );
}

export interface DraftReviewPageProps {
  readonly api: DraftsApi;
  readonly workbookId: WorkbookId;
  readonly newKey: () => IdempotencyKey;
}

export function DraftReviewPage({ api, workbookId, newKey }: DraftReviewPageProps) {
  const [store] = useState<DraftReviewStore>(() =>
    createDraftReviewStore({ api, workbookId, newKey }),
  );
  const state = useStore(store);
  useEffect(() => {
    void store.refresh();
  }, [store]);
  return (
    <DraftReviewView
      workbookId={workbookId}
      state={state}
      onRetry={() => void store.refresh()}
      onSelect={(id) => void store.select(id)}
      onChoose={store.choose}
      onNoteChange={store.setNote}
      onApprove={() => void store.approve()}
      onReject={() => void store.reject()}
      onDismissError={store.dismissError}
    />
  );
}
