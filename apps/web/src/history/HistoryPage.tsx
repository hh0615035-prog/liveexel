// The snapshots and change history page of a server workbook (P44): its snapshots (admins and
// members take named ones), the change history of main (revision, author, draft, time and a
// summary of what changed), and for admins a rollback to a snapshot or to an earlier revision,
// confirmed first. A rollback is a new revision: the history above it stays.
import type {
  IdempotencyKey,
  OperationKindName,
  RevisionSummary,
  Role,
  SnapshotSummary,
  WorkbookId,
} from '@livetables/contracts';
import { maxNameLength } from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { HistoryApi } from '../api/history.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { workbookPath } from '../routes.js';
import { useSessionState } from '../session/SessionProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { EmptyState, ErrorState, LoadingState } from '../ui/states.js';
import {
  createWorkbookHistoryStore,
  currentRevisionOf,
  snapshotNameProblem,
  type RollbackChoice,
  type WorkbookHistoryState,
  type WorkbookHistoryStore,
} from './workbook-history.js';

/** The id of the page's main region (the skip link's target). */
export const HISTORY_MAIN_ID = 'main';

/** How each kind of operation reads in a revision's summary, with its count. */
const KIND_LABELS: Readonly<Record<OperationKindName, MessageKey>> = {
  setCellValue: 'history.kind.setCellValue',
  setCellSchema: 'history.kind.setCellSchema',
  setCellSettings: 'history.kind.setCellSettings',
  setCellStyle: 'history.kind.setCellStyle',
  addTable: 'history.kind.addTable',
  removeTable: 'history.kind.removeTable',
  renameTable: 'history.kind.renameTable',
  moveTable: 'history.kind.moveTable',
  resizeTable: 'history.kind.resizeTable',
  addColumn: 'history.kind.addColumn',
  removeColumn: 'history.kind.removeColumn',
  renameColumn: 'history.kind.renameColumn',
  changeColumnType: 'history.kind.changeColumnType',
  addRow: 'history.kind.addRow',
  removeRow: 'history.kind.removeRow',
  renameRow: 'history.kind.renameRow',
  setRowHeight: 'history.kind.setRowHeight',
  setColumnWidth: 'history.kind.setColumnWidth',
  setColumnFormat: 'history.kind.setColumnFormat',
  mergeCells: 'history.kind.mergeCells',
  unmergeCells: 'history.kind.unmergeCells',
  setCustomBlock: 'history.kind.setCustomBlock',
};

/** What a revision changed, one phrase per kind of operation, for its summary. */
export const revisionSummaryParts = (revision: RevisionSummary, t: Translate): string[] => [
  ...(revision.rollback === null
    ? []
    : [
        revision.rollback.snapshotName === null
          ? t('history.changes.rolledBackTo', { revision: revision.rollback.revision })
          : t('history.changes.rolledBackToSnapshot', {
              name: revision.rollback.snapshotName,
              revision: revision.rollback.revision,
            }),
      ]),
  ...revision.kinds.map((kind) => t(KIND_LABELS[kind.kind], { count: kind.count })),
];

function SnapshotItem({
  snapshot,
  canRestore,
  onRestore,
}: {
  readonly snapshot: SnapshotSummary;
  readonly canRestore: boolean;
  readonly onRestore: (choice: RollbackChoice) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <li className="member-list__item">
      <span className="history-page__name">{snapshot.name}</span>
      <span className="member-list__meta">
        {t('history.by', { author: snapshot.createdByName ?? t('history.unknownAuthor') })}
      </span>
      <span className="member-list__meta">
        {t('history.revision', { revision: snapshot.revision })}
      </span>
      <span className="member-list__meta">
        {formatDateTime(localeRulesOf(locale), snapshot.createdAt, 'datetime')}
      </span>
      {canRestore ? (
        <Button
          onClick={() => {
            onRestore({ kind: 'snapshot', snapshot });
          }}
        >
          {t('history.snapshots.restore')}
        </Button>
      ) : null}
    </li>
  );
}

function RevisionItem({
  revision,
  canRollBack,
  onRollBack,
}: {
  readonly revision: RevisionSummary;
  readonly canRollBack: boolean;
  readonly onRollBack: (choice: RollbackChoice) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <li className="history-page__revision">
      <div className="history-page__revision-head">
        <span className="history-page__name">
          {t('history.revision', { revision: revision.revision })}
        </span>
        <span className="member-list__meta">
          {t('history.by', { author: revision.authorName ?? t('history.unknownAuthor') })}
        </span>
        {revision.branchName === null ? null : (
          <span className="member-list__meta">
            {t('history.changes.fromDraft', { name: revision.branchName })}
          </span>
        )}
        <span className="member-list__meta">
          {formatDateTime(localeRulesOf(locale), revision.appliedAt, 'datetime')}
        </span>
      </div>
      <ul className="history-page__summary">
        {revisionSummaryParts(revision, t).map((part) => (
          <li key={part}>{part}</li>
        ))}
      </ul>
      {canRollBack ? (
        <Button
          onClick={() => {
            onRollBack({ kind: 'revision', revision: revision.revision });
          }}
        >
          {t('history.changes.rollBackHere')}
        </Button>
      ) : null}
    </li>
  );
}

function RollbackDialog({
  confirming,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly confirming: RollbackChoice | undefined;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  const description =
    confirming === undefined
      ? ''
      : confirming.kind === 'snapshot'
        ? t('history.rollback.toSnapshot', {
            name: confirming.snapshot.name,
            revision: confirming.snapshot.revision,
          })
        : t('history.rollback.toRevision', { revision: confirming.revision });
  return (
    <FormDialog
      open={confirming !== undefined}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={t('history.rollback.title')}
      description={description}
      submitLabel={t('history.rollback.submit')}
      cancelLabel={t('dialog.cancel')}
      submitDisabled={busy}
      onSubmit={onConfirm}
    />
  );
}

export interface HistoryViewProps {
  readonly workbookId: WorkbookId;
  /** The signed-in member's role: members take snapshots, admins also roll back. */
  readonly role: Role;
  readonly state: WorkbookHistoryState;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onSnapshotNameChange: (name: string) => void;
  readonly onTakeSnapshot: () => void;
  readonly onConfirmRollback: (choice: RollbackChoice | undefined) => void;
  readonly onRollback: () => void;
  readonly onDismissError: () => void;
}

/** The history page from its state (rendered without effects, so it is tested statically). */
export function HistoryView({
  workbookId,
  role,
  state,
  onRetry,
  onLoadMore,
  onSnapshotNameChange,
  onTakeSnapshot,
  onConfirmRollback,
  onRollback,
  onDismissError,
}: HistoryViewProps) {
  const { t } = useI18n();
  const { snapshots, changes, notice } = state;
  const current = currentRevisionOf(state);
  const admin = role === 'admin';
  const canSnapshot = role === 'admin' || role === 'member';
  const nameProblem = snapshotNameProblem(state.snapshotName);
  return (
    <main className="member-list history-page" id={HISTORY_MAIN_ID} tabIndex={-1}>
      <header className="member-list__header">
        <h1 className="member-list__title">{t('history.title')}</h1>
        <p className="member-list__intro">{t(admin ? 'history.introAdmin' : 'history.intro')}</p>
        <a href={workbookPath(workbookId)}>{t('history.back')}</a>
      </header>
      {notice === undefined ? null : (
        <p className="history-page__notice" role="status">
          {notice.kind === 'snapshotTaken'
            ? t('history.snapshots.taken', { name: notice.name })
            : t('history.rollback.done', { revision: notice.revision, restored: notice.restored })}
        </p>
      )}
      {state.error === undefined ? null : (
        <div className="member-list__error" role="alert">
          <ErrorMessage error={state.error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      <section className="member-list__section" aria-labelledby="history-snapshots">
        <h2 className="member-list__heading" id="history-snapshots">
          {t('history.snapshots.title')}
        </h2>
        <p className="member-list__intro">{t('history.snapshots.intro')}</p>
        {canSnapshot ? (
          <form
            className="history-page__take"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              onTakeSnapshot();
            }}
          >
            <TextField
              label={t('history.snapshots.name')}
              value={state.snapshotName}
              onChange={onSnapshotNameChange}
              error={
                nameProblem === 'tooLong'
                  ? t('history.snapshots.nameTooLong', { max: maxNameLength })
                  : undefined
              }
            />
            <Button
              type="submit"
              variant="primary"
              disabled={state.busy || nameProblem !== undefined}
            >
              {t('history.snapshots.take')}
            </Button>
          </form>
        ) : null}
        {snapshots.status === 'loading' ? (
          <LoadingState message="history.snapshots.loading" />
        ) : null}
        {snapshots.status === 'error' ? (
          <ErrorState error={snapshots.error} onRetry={onRetry} />
        ) : null}
        {snapshots.status === 'ready' && snapshots.data.length === 0 ? (
          <EmptyState message="history.snapshots.empty" />
        ) : null}
        {snapshots.status === 'ready' && snapshots.data.length > 0 ? (
          <ul className="member-list__items">
            {snapshots.data.map((snapshot) => (
              <SnapshotItem
                key={snapshot.id}
                snapshot={snapshot}
                canRestore={
                  admin && !state.busy && current !== undefined && snapshot.revision < current
                }
                onRestore={onConfirmRollback}
              />
            ))}
          </ul>
        ) : null}
      </section>
      <section className="member-list__section" aria-labelledby="history-changes">
        <h2 className="member-list__heading" id="history-changes">
          {t('history.changes.title')}
        </h2>
        {changes.status === 'loading' ? <LoadingState message="history.changes.loading" /> : null}
        {changes.status === 'error' ? <ErrorState error={changes.error} onRetry={onRetry} /> : null}
        {changes.status === 'ready' && changes.data.revisions.length === 0 ? (
          <EmptyState message="history.changes.empty" />
        ) : null}
        {changes.status === 'ready' && changes.data.revisions.length > 0 ? (
          <ol className="member-list__items history-page__revisions">
            {changes.data.revisions.map((revision) => (
              <RevisionItem
                key={revision.revision}
                revision={revision}
                canRollBack={
                  admin && !state.busy && current !== undefined && revision.revision < current
                }
                onRollBack={onConfirmRollback}
              />
            ))}
          </ol>
        ) : null}
        {changes.status === 'ready' && changes.data.nextBefore !== null ? (
          <Button disabled={state.loadingMore} onClick={onLoadMore}>
            {t(state.loadingMore ? 'history.changes.loadingMore' : 'history.changes.more')}
          </Button>
        ) : null}
      </section>
      {admin ? (
        <RollbackDialog
          confirming={state.confirming}
          busy={state.busy}
          onCancel={() => {
            onConfirmRollback(undefined);
          }}
          onConfirm={onRollback}
        />
      ) : null}
    </main>
  );
}

export interface HistoryPageProps {
  readonly api: HistoryApi;
  readonly workbookId: WorkbookId;
  readonly newKey: () => IdempotencyKey;
}

/** The history page of the signed-in member (shown only signed in: the session gate). */
export function HistoryPage({ api, workbookId, newKey }: HistoryPageProps) {
  const session = useSessionState();
  // Until the session is known, offer only what any member may do: read.
  const role: Role = session?.status === 'signedIn' ? session.current.role : 'viewer';
  const [store] = useState<WorkbookHistoryStore>(() =>
    createWorkbookHistoryStore({ api, workbookId, newKey }),
  );
  const state = useStore(store);
  useEffect(() => {
    void store.refresh();
  }, [store]);
  return (
    <HistoryView
      workbookId={workbookId}
      role={role}
      state={state}
      onRetry={() => void store.refresh()}
      onLoadMore={() => void store.loadMore()}
      onSnapshotNameChange={store.setSnapshotName}
      onTakeSnapshot={() => void store.takeSnapshot()}
      onConfirmRollback={store.confirmRollback}
      onRollback={() => void store.rollback()}
      onDismissError={store.dismissError}
    />
  );
}
