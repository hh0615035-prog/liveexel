// The Share dialog of a server workbook (P40): its public view links (what each shows, until
// when, whether it still works, how many abuse reports it got), and for admins making a link
// (the whole workbook or one table, with an optional expiry) and revoking one after a
// confirmation. A new link is shown once with a copy button; the server cannot show it again.
// Members and viewers see the list only.
import {
  TableId,
  type PublicLinkId,
  type PublicLinkStatus,
  type PublicLinkSummary,
  type WorkbookId,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { PublicLinksApi } from '../api/public-links.js';
import { browserClipboard, copyText, type TextClipboard } from '../errors/clipboard.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { Button } from '../ui/Button.js';
import { Dialog } from '../ui/Dialog.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { SelectField } from '../ui/Field.js';
import { ErrorState, LoadingState } from '../ui/states.js';
import { browserIdempotencyKey } from '../workbook/identity.js';
import {
  EXPIRY_CHOICES,
  createRequestOf,
  createShareLinksStore,
  type ExpiryChoice,
  type ShareLinksState,
  type ShareLinksStore,
} from './share-links.js';

/** A table the dialog offers: its ID and name (user data, shown as typed). */
export interface ShareTable {
  readonly id: TableId;
  readonly name: string;
}

const STATUS_LABELS: Readonly<Record<PublicLinkStatus, MessageKey>> = {
  active: 'share.status.active',
  expired: 'share.status.expired',
  disabled: 'share.status.disabled',
};

const EXPIRY_LABELS: Readonly<Record<ExpiryChoice, MessageKey>> = {
  never: 'share.expiry.never',
  '1': 'share.expiry.day',
  '7': 'share.expiry.week',
  '30': 'share.expiry.month',
  '365': 'share.expiry.year',
};

/** The scope select's value of the whole workbook (table IDs never contain "*"). */
const WHOLE_WORKBOOK = '*';

/** The form's choices: what to share and for how long. */
export interface ShareForm {
  readonly scope: string;
  readonly expiry: ExpiryChoice;
}

export type CopyResult = 'copied' | 'failed' | undefined;

export interface ShareLinksViewProps {
  readonly state: ShareLinksState;
  readonly tables: readonly ShareTable[];
  /** Admins make and revoke links. */
  readonly canEdit: boolean;
  readonly form: ShareForm;
  /** The link waiting for the revoke confirmation. */
  readonly confirming: PublicLinkId | undefined;
  readonly copy: CopyResult;
  readonly onFormChange: (form: ShareForm) => void;
  readonly onCreate: () => void;
  readonly onRetry: () => void;
  readonly onAskRevoke: (id: PublicLinkId | undefined) => void;
  readonly onRevoke: (id: PublicLinkId) => void;
  readonly onCopy: () => void;
  readonly onHide: () => void;
  readonly onDismissError: () => void;
}

function LinkRow({
  link,
  tables,
  canEdit,
  busy,
  confirming,
  onAskRevoke,
  onRevoke,
}: {
  readonly link: PublicLinkSummary;
  readonly tables: readonly ShareTable[];
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly onAskRevoke: (id: PublicLinkId | undefined) => void;
  readonly onRevoke: (id: PublicLinkId) => void;
}) {
  const { t, locale } = useI18n();
  const date = (iso: string) => formatDateTime(localeRulesOf(locale), iso, 'datetime');
  const table = tables.find((candidate) => candidate.id === link.tableId);
  const scope =
    link.tableId === null
      ? t('share.scope.workbook')
      : table === undefined
        ? t('share.scope.deletedTable')
        : t('share.scope.table', { table: table.name });
  return (
    <li className="share-dialog__item">
      <span className="share-dialog__scope">{scope}</span>
      <span className={`share-dialog__status share-dialog__status--${link.status}`}>
        {t(STATUS_LABELS[link.status])}
      </span>
      <span className="share-dialog__meta">
        {t('share.created', { date: date(link.createdAt) })}
      </span>
      <span className="share-dialog__meta">
        {link.expiresAt === null
          ? t('share.noExpiry')
          : t('share.expires', { date: date(link.expiresAt) })}
      </span>
      <span className="share-dialog__meta">{t('share.reports', { count: link.reports })}</span>
      {canEdit && !confirming ? (
        <Button
          disabled={busy}
          onClick={() => {
            onAskRevoke(link.id);
          }}
        >
          {t('share.revoke')}
        </Button>
      ) : null}
      {canEdit && confirming ? (
        <span className="share-dialog__confirm" role="group" aria-label={t('share.confirm')}>
          <span>{t('share.confirm')}</span>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              onRevoke(link.id);
            }}
          >
            {t('share.confirmRevoke')}
          </Button>
          <Button
            onClick={() => {
              onAskRevoke(undefined);
            }}
          >
            {t('dialog.cancel')}
          </Button>
        </span>
      ) : null}
    </li>
  );
}

/** The dialog's content, from its state (rendered without effects, so it is tested statically). */
export function ShareLinksView({
  state,
  tables,
  canEdit,
  form,
  confirming,
  copy,
  onFormChange,
  onCreate,
  onRetry,
  onAskRevoke,
  onRevoke,
  onCopy,
  onHide,
  onDismissError,
}: ShareLinksViewProps) {
  const { t } = useI18n();
  const { list, busy, error, revealed } = state;
  return (
    <div className="share-dialog">
      <p className="share-dialog__intro">{t('share.intro')}</p>
      {error === undefined ? null : (
        <div className="share-dialog__error" role="alert">
          <ErrorMessage error={error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      {revealed === undefined ? null : (
        <div className="share-dialog__revealed">
          <p className="share-dialog__warning">{t('share.shownOnce')}</p>
          <code className="share-dialog__url">{revealed.url}</code>
          <span className="share-dialog__actions">
            <Button onClick={onCopy}>{t('share.copy')}</Button>
            {copy === undefined ? null : (
              <span className="share-dialog__meta" role="status">
                {t(copy === 'copied' ? 'share.copied' : 'share.copyFailed')}
              </span>
            )}
            <Button onClick={onHide}>{t('share.hide')}</Button>
          </span>
        </div>
      )}
      {canEdit ? (
        <div className="share-dialog__form">
          <SelectField
            label={t('share.scope')}
            value={form.scope}
            options={[
              { value: WHOLE_WORKBOOK, label: t('share.scope.workbook') },
              ...tables.map((table) => ({
                value: table.id,
                label: t('share.scope.table', { table: table.name }),
              })),
            ]}
            onChange={(scope) => {
              onFormChange({ ...form, scope });
            }}
          />
          <SelectField
            label={t('share.expiry')}
            value={form.expiry}
            options={EXPIRY_CHOICES.map((value) => ({ value, label: t(EXPIRY_LABELS[value]) }))}
            onChange={(value) => {
              const expiry = EXPIRY_CHOICES.find((choice) => choice === value);
              if (expiry !== undefined) onFormChange({ ...form, expiry });
            }}
          />
          <Button variant="primary" disabled={busy || list.status !== 'ready'} onClick={onCreate}>
            {t('share.create')}
          </Button>
        </div>
      ) : (
        <p className="share-dialog__meta">{t('share.adminsOnly')}</p>
      )}
      <h3 className="share-dialog__title">{t('share.links')}</h3>
      {list.status === 'loading' ? <LoadingState message="share.loading" /> : null}
      {list.status === 'error' ? <ErrorState error={list.error} onRetry={onRetry} /> : null}
      {list.status === 'ready' && list.data.length === 0 ? (
        <p className="share-dialog__meta">{t('share.empty')}</p>
      ) : null}
      {list.status === 'ready' && list.data.length > 0 ? (
        <ul className="share-dialog__items">
          {list.data.map((link) => (
            <LinkRow
              key={link.id}
              link={link}
              tables={tables}
              canEdit={canEdit}
              busy={busy}
              confirming={confirming === link.id}
              onAskRevoke={onAskRevoke}
              onRevoke={onRevoke}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The table a scope value names, or null for the whole workbook. */
export const scopeTableOf = (scope: string): TableId | null => {
  if (scope === WHOLE_WORKBOOK) return null;
  const parsed = TableId.safeParse(scope);
  return parsed.success ? parsed.data : null;
};

export interface ShareDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly api: PublicLinksApi;
  readonly workbookId: WorkbookId;
  readonly tables: readonly ShareTable[];
  readonly canEdit: boolean;
  /** Where the copy button writes; the browser clipboard by default. */
  readonly clipboard?: TextClipboard | undefined;
  /** Clock, epoch milliseconds: when a chosen expiry ends. */
  readonly now?: () => number;
}

/** The dialog with its store; the store (and a shown link) is dropped when it closes. */
export function ShareDialog({
  open,
  onOpenChange,
  api,
  workbookId,
  tables,
  canEdit,
  clipboard = browserClipboard(),
  now = Date.now,
}: ShareDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('share.title')}
      description={t('share.description')}
      closeLabel={t('settings.close')}
    >
      {open ? (
        <ShareLinks
          api={api}
          workbookId={workbookId}
          tables={tables}
          canEdit={canEdit}
          clipboard={clipboard}
          now={now}
        />
      ) : null}
    </Dialog>
  );
}

function ShareLinks({
  api,
  workbookId,
  tables,
  canEdit,
  clipboard,
  now,
}: {
  readonly api: PublicLinksApi;
  readonly workbookId: WorkbookId;
  readonly tables: readonly ShareTable[];
  readonly canEdit: boolean;
  readonly clipboard: TextClipboard | undefined;
  readonly now: () => number;
}) {
  const [store] = useState<ShareLinksStore>(() =>
    createShareLinksStore({ api, workbookId, newKey: browserIdempotencyKey }),
  );
  const state = useStore(store);
  const [form, setForm] = useState<ShareForm>({ scope: WHOLE_WORKBOOK, expiry: 'never' });
  const [confirming, setConfirming] = useState<PublicLinkId | undefined>(undefined);
  const [copy, setCopy] = useState<CopyResult>(undefined);

  useEffect(() => {
    void store.refresh();
  }, [store]);

  return (
    <ShareLinksView
      state={state}
      tables={tables}
      canEdit={canEdit}
      form={form}
      confirming={confirming}
      copy={copy}
      onFormChange={setForm}
      onCreate={() => {
        setCopy(undefined);
        void store.create(createRequestOf(scopeTableOf(form.scope), form.expiry, now()));
      }}
      onRetry={() => void store.refresh()}
      onAskRevoke={setConfirming}
      onRevoke={(id) => {
        setConfirming(undefined);
        void store.revoke(id);
      }}
      onCopy={() => {
        const { revealed } = store.getState();
        if (revealed === undefined) return;
        void copyText(revealed.url, clipboard).then(setCopy);
      }}
      onHide={() => {
        setCopy(undefined);
        store.dismissRevealed();
      }}
      onDismissError={store.dismissError}
    />
  );
}
