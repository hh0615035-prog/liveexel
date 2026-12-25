// The workspace's workbooks: open one, create a new one, delete one (create and delete for
// admins, as the API allows). Names are user data and shown as typed.
import type { WorkbookId, WorkbookSummary } from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { localeRulesOf, formatDateTime } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { workbookPath } from '../routes.js';
import { useSessionState } from '../session/SessionProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { EmptyState, ErrorState, LoadingState } from '../ui/states.js';
import type { WorkbookListState, WorkbookListStore } from './workbook-list.js';

export const WORKBOOK_LIST_MAIN_ID = 'main';

export interface WorkbookListViewProps {
  readonly state: WorkbookListState;
  /** The workspace's name (user data). */
  readonly workspaceName: string;
  /** Admins create and delete workbooks. */
  readonly canEdit: boolean;
  readonly onRetry: () => void;
  readonly onCreate: () => void;
  readonly onDelete: (workbook: WorkbookSummary) => void;
  readonly onDismissError: () => void;
}

function WorkbookRow({
  workbook,
  canEdit,
  busy,
  onDelete,
}: {
  readonly workbook: WorkbookSummary;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onDelete: (workbook: WorkbookSummary) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <li className="workbook-list__item">
      <a className="workbook-list__open" href={workbookPath(workbook.id)}>
        {workbook.name}
      </a>
      <span className="workbook-list__updated">
        {t('workbooks.updated', {
          date: formatDateTime(localeRulesOf(locale), workbook.updatedAt, 'datetime'),
        })}
      </span>
      {canEdit ? (
        <Button
          disabled={busy}
          onClick={() => {
            onDelete(workbook);
          }}
        >
          {t('workbooks.delete', { name: workbook.name })}
        </Button>
      ) : null}
    </li>
  );
}

/** The list screen, from its state (rendered without effects, so it is tested statically). */
export function WorkbookListView({
  state,
  workspaceName,
  canEdit,
  onRetry,
  onCreate,
  onDelete,
  onDismissError,
}: WorkbookListViewProps) {
  const { t } = useI18n();
  const { list, busy, error } = state;
  return (
    <main className="workbook-list" id={WORKBOOK_LIST_MAIN_ID} tabIndex={-1}>
      <header className="workbook-list__header">
        <h1 className="workbook-list__title">{t('workbooks.title')}</h1>
        <p className="workbook-list__workspace">
          {t('workbooks.list', { workspace: workspaceName })}
        </p>
        {canEdit ? (
          <Button variant="primary" disabled={busy} onClick={onCreate}>
            {t('workbooks.create')}
          </Button>
        ) : null}
      </header>
      {error === undefined ? null : (
        <div className="workbook-list__error" role="alert">
          <ErrorMessage error={error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      {list.status === 'loading' ? <LoadingState message="workbooks.loading" /> : null}
      {list.status === 'error' ? <ErrorState error={list.error} onRetry={onRetry} /> : null}
      {list.status === 'ready' && list.data.length === 0 ? (
        <EmptyState
          message="workbooks.empty"
          {...(canEdit ? { description: 'workbooks.emptyHint' as const } : {})}
        />
      ) : null}
      {list.status === 'ready' && list.data.length > 0 ? (
        <ul className="workbook-list__items">
          {list.data.map((workbook) => (
            <WorkbookRow
              key={workbook.id}
              workbook={workbook}
              canEdit={canEdit}
              busy={busy}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
    </main>
  );
}

export interface WorkbookListPageProps {
  readonly store: WorkbookListStore;
  /** Goes to another page (a full page load in the browser). */
  readonly navigate: (path: string) => void;
}

/** The list screen with its dialogs, for the signed-in member. */
export function WorkbookListPage({ store, navigate }: WorkbookListPageProps) {
  const { t } = useI18n();
  const session = useSessionState();
  const current = session?.status === 'signedIn' ? session.current : undefined;
  const state = useStore(store);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState(false);
  const [deleting, setDeleting] = useState<WorkbookSummary | undefined>(undefined);

  useEffect(() => {
    void store.refresh();
  }, [store]);

  const canEdit = current?.role === 'admin';
  const create = () => {
    const trimmed = name.trim();
    if (trimmed === '' || current === undefined) {
      setNameError(true);
      return;
    }
    void store.create(trimmed, current.workspace.id).then((result) => {
      if (!result.ok) {
        setCreating(false);
        return;
      }
      navigate(workbookPath(result.id));
    });
  };
  const remove = (id: WorkbookId) => {
    setDeleting(undefined);
    void store.remove(id);
  };

  return (
    <>
      <WorkbookListView
        state={state}
        workspaceName={current?.workspace.name ?? ''}
        canEdit={canEdit}
        onRetry={() => {
          void store.refresh();
        }}
        onCreate={() => {
          setName('');
          setNameError(false);
          setCreating(true);
        }}
        onDelete={setDeleting}
        onDismissError={store.dismissError}
      />
      <FormDialog
        open={creating}
        onOpenChange={setCreating}
        title={t('workbooks.create')}
        description={t('workbooks.create.description')}
        submitLabel={t('workbooks.create.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy}
        onSubmit={create}
      >
        <TextField
          label={t('workbooks.create.name')}
          value={name}
          autoFocus
          onChange={(value) => {
            setName(value);
            setNameError(false);
          }}
          error={nameError ? t('workbooks.create.nameRequired') : undefined}
        />
      </FormDialog>
      <FormDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title={t('workbooks.delete.title')}
        description={t('workbooks.delete.description', { name: deleting?.name ?? '' })}
        submitLabel={t('workbooks.delete.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy}
        onSubmit={() => {
          if (deleting !== undefined) remove(deleting.id);
        }}
      />
    </>
  );
}
