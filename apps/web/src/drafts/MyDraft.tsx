// The "My draft" indicator of a member on a server workbook (P43): how many changes their open
// draft has, with a Submit button that asks for the draft's name; which draft waits for review;
// and how the last one was decided, with the admin's note.
import {
  maxNameLength,
  type IdempotencyKey,
  type MyDrafts,
  type WorkbookId,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { DraftsApi } from '../api/drafts.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import type { SaveStatus } from '../workbook/save-status.js';
import { createMyDraftStore, type MyDraftState, type MyDraftStore } from './my-draft.js';

export interface MyDraftViewProps {
  readonly mine: MyDrafts;
  readonly busy: boolean;
  readonly onOpenSubmit: () => void;
}

/** The indicator from the member's drafts (rendered without effects, so it is tested statically). */
export function MyDraftView({ mine, busy, onOpenSubmit }: MyDraftViewProps) {
  const { t } = useI18n();
  const { open, submitted, lastDecision } = mine;
  const decision = open === null && submitted === null ? lastDecision : null;
  if (open === null && submitted === null && decision === null) return null;
  const nameOf = (name: string | null) => name ?? t('drafts.unnamed');
  return (
    <div className="my-draft" role="group" aria-label={t('drafts.mine.label')}>
      {submitted === null ? null : (
        <span className="my-draft__text">
          {t('drafts.mine.submitted', { name: nameOf(submitted.name) })}
        </span>
      )}
      {open === null ? null : (
        <>
          <span className="my-draft__text">{t('drafts.mine.open', { count: open.changes })}</span>
          <Button disabled={busy || submitted !== null} onClick={onOpenSubmit}>
            {t('drafts.submit.open')}
          </Button>
        </>
      )}
      {decision === null ? null : (
        <span className="my-draft__text">
          {t(decision.status === 'approved' ? 'drafts.mine.approved' : 'drafts.mine.rejected', {
            name: nameOf(decision.name),
          })}
          {decision.note === null ? null : (
            <span className="my-draft__note">
              {' '}
              {t('drafts.mine.note', { note: decision.note })}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export interface MyDraftProps {
  readonly api: DraftsApi;
  readonly workbookId: WorkbookId;
  /** The workbook's save status: the indicator reloads after each save. */
  readonly saveStatus: SaveStatus | undefined;
  readonly newKey: () => IdempotencyKey;
}

export function MyDraft({ api, workbookId, saveStatus, newKey }: MyDraftProps) {
  const { t } = useI18n();
  const [store] = useState<MyDraftStore>(() => createMyDraftStore({ api, workbookId, newKey }));
  const state: MyDraftState = useStore(store);
  const [submitting, setSubmitting] = useState(false);
  const [name, setName] = useState('');
  const saved = saveStatus?.kind === 'saved';

  useEffect(() => {
    void store.refresh();
  }, [store]);
  useEffect(() => {
    if (saved) void store.refresh();
  }, [store, saved]);

  const nameProblem =
    name.trim() === ''
      ? t('drafts.submit.nameRequired')
      : name.trim().length > maxNameLength
        ? t('drafts.submit.nameTooLong', { max: maxNameLength })
        : undefined;
  return (
    <>
      {state.mine.status === 'ready' ? (
        <MyDraftView
          mine={state.mine.data}
          busy={state.busy}
          onOpenSubmit={() => {
            store.dismissError();
            setName(t('drafts.submit.defaultName'));
            setSubmitting(true);
          }}
        />
      ) : null}
      <FormDialog
        open={submitting}
        onOpenChange={setSubmitting}
        title={t('drafts.submit.title')}
        description={t('drafts.submit.description')}
        submitLabel={t('drafts.submit.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy || nameProblem !== undefined}
        onSubmit={() => {
          void store.submit(name.trim()).then((done) => {
            if (done) setSubmitting(false);
          });
        }}
      >
        <TextField
          label={t('drafts.submit.name')}
          value={name}
          onChange={setName}
          error={nameProblem}
          autoFocus
        />
        {state.error === undefined ? null : <ErrorMessage error={state.error} />}
      </FormDialog>
    </>
  );
}
