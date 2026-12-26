// The webhook part of the cell settings panel (P37), shown only with a server: the cell's active
// webhook URLs (when created, when last used), and for admins "Create webhook URL" and "Revoke".
// A new URL and its signing key are shown once, with copy buttons, until hidden or the panel
// closes; the server cannot show them again.
import type { CellId, WebhookId, WebhookSummary, WorkbookId } from '@livetables/contracts';
import { createContext, useContext, useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { WebhooksApi } from '../api/webhooks.js';
import { browserClipboard, copyText, type TextClipboard } from '../errors/clipboard.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { useSessionState } from '../session/SessionProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { ErrorState } from '../ui/states.js';
import { browserIdempotencyKey } from '../workbook/identity.js';
import {
  createWebhookPanelStore,
  type WebhookPanelState,
  type WebhookPanelStore,
} from './webhook-panel.js';

const WebhooksContext = createContext<WebhooksApi | undefined>(undefined);

/** Makes the API's webhook routes available to the cell settings panel. */
export const WebhooksApiProvider = WebhooksContext.Provider;

/** The webhook routes, or undefined without a server. */
export const useWebhooksApi = (): WebhooksApi | undefined => useContext(WebhooksContext);

/** Which value a copy button copied, and whether it worked. */
export type CopyStatus =
  { readonly what: 'url' | 'key'; readonly result: 'copied' | 'failed' } | undefined;

export interface WebhookSectionViewProps {
  readonly state: WebhookPanelState;
  /** Admins create and revoke webhook URLs. */
  readonly canEdit: boolean;
  readonly copy: CopyStatus;
  readonly onRetry: () => void;
  readonly onCreate: () => void;
  readonly onRevoke: (id: WebhookId) => void;
  readonly onCopy: (what: 'url' | 'key') => void;
  readonly onHide: () => void;
  readonly onDismissError: () => void;
}

function WebhookRow({
  webhook,
  canEdit,
  busy,
  onRevoke,
}: {
  readonly webhook: WebhookSummary;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onRevoke: (id: WebhookId) => void;
}) {
  const { t, locale } = useI18n();
  const date = (iso: string) => formatDateTime(localeRulesOf(locale), iso, 'datetime');
  const created = date(webhook.createdAt);
  return (
    <li className="webhook-section__item">
      <span className="webhook-section__meta">
        {t('table.cellSettings.webhooks.created', { date: created })}
      </span>
      <span className="webhook-section__meta">
        {webhook.lastUsedAt === null
          ? t('table.cellSettings.webhooks.neverUsed')
          : t('table.cellSettings.webhooks.lastUsed', { date: date(webhook.lastUsedAt) })}
      </span>
      {canEdit ? (
        <Button
          disabled={busy}
          onClick={() => {
            onRevoke(webhook.id);
          }}
        >
          {t('table.cellSettings.webhooks.revoke', { date: created })}
        </Button>
      ) : null}
    </li>
  );
}

/** The section, from its state (rendered without effects, so it is tested statically). */
export function WebhookSectionView({
  state,
  canEdit,
  copy,
  onRetry,
  onCreate,
  onRevoke,
  onCopy,
  onHide,
  onDismissError,
}: WebhookSectionViewProps) {
  const { t } = useI18n();
  const { list, busy, error, revealed } = state;
  const copyMessage = (what: 'url' | 'key') =>
    copy?.what === what ? (
      <span className="webhook-section__meta" role="status">
        {t(
          copy.result === 'copied'
            ? 'table.cellSettings.webhooks.copied'
            : 'table.cellSettings.webhooks.copyFailed',
        )}
      </span>
    ) : null;
  return (
    <section className="webhook-section" aria-labelledby="webhook-section-title">
      <h3 className="webhook-section__title" id="webhook-section-title">
        {t('table.cellSettings.webhooks.title')}
      </h3>
      {list.status === 'disabled' ? (
        <p className="webhook-section__intro">{t('table.cellSettings.webhooks.disabled')}</p>
      ) : (
        <>
          <p className="webhook-section__intro">{t('table.cellSettings.webhooks.intro')}</p>
          {error === undefined ? null : (
            <div className="webhook-section__error" role="alert">
              <ErrorMessage error={error} />
              <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
            </div>
          )}
          {revealed === undefined ? null : (
            <div className="webhook-section__revealed">
              <p className="webhook-section__warning">
                {t('table.cellSettings.webhooks.shownOnce')}
              </p>
              <span className="webhook-section__label">{t('table.cellSettings.webhooks.url')}</span>
              <code className="webhook-section__value">{revealed.url}</code>
              <span className="webhook-section__actions">
                <Button
                  onClick={() => {
                    onCopy('url');
                  }}
                >
                  {t('table.cellSettings.webhooks.copyUrl')}
                </Button>
                {copyMessage('url')}
              </span>
              <span className="webhook-section__label">
                {t('table.cellSettings.webhooks.signingKey')}
              </span>
              <code className="webhook-section__value">{revealed.signingKey}</code>
              <span className="webhook-section__actions">
                <Button
                  onClick={() => {
                    onCopy('key');
                  }}
                >
                  {t('table.cellSettings.webhooks.copyKey')}
                </Button>
                {copyMessage('key')}
              </span>
              <p className="webhook-section__meta">
                {t('table.cellSettings.webhooks.signingHint')}
              </p>
              <Button onClick={onHide}>{t('table.cellSettings.webhooks.hide')}</Button>
            </div>
          )}
          {list.status === 'loading' ? (
            <p className="webhook-section__meta" role="status">
              {t('table.cellSettings.webhooks.loading')}
            </p>
          ) : null}
          {list.status === 'error' ? <ErrorState error={list.error} onRetry={onRetry} /> : null}
          {list.status === 'ready' && list.data.length === 0 ? (
            <p className="webhook-section__meta">{t('table.cellSettings.webhooks.empty')}</p>
          ) : null}
          {list.status === 'ready' && list.data.length > 0 ? (
            <ul className="webhook-section__items">
              {list.data.map((webhook) => (
                <WebhookRow
                  key={webhook.id}
                  webhook={webhook}
                  canEdit={canEdit}
                  busy={busy}
                  onRevoke={onRevoke}
                />
              ))}
            </ul>
          ) : null}
          {canEdit ? (
            <Button disabled={busy || list.status !== 'ready'} onClick={onCreate}>
              {t('table.cellSettings.webhooks.create')}
            </Button>
          ) : (
            <p className="webhook-section__meta">{t('table.cellSettings.webhooks.adminsOnly')}</p>
          )}
        </>
      )}
    </section>
  );
}

export interface WebhookSectionProps {
  readonly api: WebhooksApi;
  readonly workbookId: WorkbookId;
  readonly cellId: CellId;
  /** Where the copy buttons write; the browser clipboard by default. */
  readonly clipboard?: TextClipboard | undefined;
}

/** The section with its store, for the signed-in member. */
export function WebhookSection({
  api,
  workbookId,
  cellId,
  clipboard = browserClipboard(),
}: WebhookSectionProps) {
  const session = useSessionState();
  const current = session?.status === 'signedIn' ? session.current : undefined;
  const [store] = useState<WebhookPanelStore>(() =>
    createWebhookPanelStore({ api, workbookId, cellId, newKey: browserIdempotencyKey }),
  );
  const state = useStore(store);
  const [copy, setCopy] = useState<CopyStatus>(undefined);

  useEffect(() => {
    void store.refresh();
  }, [store]);

  return (
    <WebhookSectionView
      state={state}
      canEdit={current?.role === 'admin'}
      copy={copy}
      onRetry={() => void store.refresh()}
      onCreate={() => {
        setCopy(undefined);
        void store.create();
      }}
      onRevoke={(id) => void store.revoke(id)}
      onCopy={(what) => {
        const { revealed } = store.getState();
        if (revealed === undefined) return;
        void copyText(what === 'url' ? revealed.url : revealed.signingKey, clipboard).then(
          (result) => {
            setCopy({ what, result });
          },
        );
      }}
      onHide={() => {
        setCopy(undefined);
        store.dismissRevealed();
      }}
      onDismissError={store.dismissError}
    />
  );
}
