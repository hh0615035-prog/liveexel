// The bell menu of the top bar (P38), shown only when signed in to a server: a bell with the
// unread count, and a dialog with the newest notifications (their messages are user text, shown
// as plain text), marking them read, and the member's email settings for this workspace (on or
// off, the language of the emails, and why none may go out: an unconfirmed address or paused
// emails).
import {
  EMAIL_LOCALES,
  type EmailLocale,
  type NotificationId,
  type NotificationSummary,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { NotificationsApi } from '../api/notifications.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { LOCALE_LABELS } from '../preferences.js';
import { workbookPath } from '../routes.js';
import { Button } from '../ui/Button.js';
import { Dialog } from '../ui/Dialog.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { CheckboxField, SelectField } from '../ui/Field.js';
import { IconButton } from '../ui/IconButton.js';
import { BellIcon } from '../ui/icons.js';
import { StateView } from '../ui/states.js';
import { browserTimers, type SyncTimers } from '../workbook/sync.js';
import {
  createNotificationCenter,
  type NotificationCenterState,
  type NotificationCenterStore,
} from './notification-center.js';

/** The badge shows at most this; more reads "99+". */
const MAX_BADGE = 99;

export interface NotificationBellViewProps {
  readonly state: NotificationCenterState;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRetry: () => void;
  readonly onRetrySettings: () => void;
  readonly onMarkRead: (id: NotificationId) => void;
  readonly onMarkAllRead: () => void;
  readonly onSaveSettings: (enabled: boolean, locale: EmailLocale) => void;
  readonly onDismissError: () => void;
}

const isEmailLocale = (value: string): value is EmailLocale =>
  (EMAIL_LOCALES as readonly string[]).includes(value);

function NotificationItem({
  notification,
  busy,
  onMarkRead,
}: {
  readonly notification: NotificationSummary;
  readonly busy: boolean;
  readonly onMarkRead: (id: NotificationId) => void;
}) {
  const { t, locale } = useI18n();
  const unread = notification.readAt === null;
  return (
    <li
      className={unread ? 'notifications__item notifications__item--unread' : 'notifications__item'}
    >
      <p className="notifications__message">{notification.message}</p>
      <span className="notifications__meta">
        {formatDateTime(localeRulesOf(locale), notification.createdAt, 'datetime')}
        {unread ? ` · ${t('notifications.unread')}` : ''}
        {notification.email ? ` · ${t('notifications.emailed')}` : ''}
      </span>
      <span className="notifications__actions">
        <a href={workbookPath(notification.workbookId)}>{t('notifications.openWorkbook')}</a>
        {unread ? (
          <Button
            disabled={busy}
            onClick={() => {
              onMarkRead(notification.id);
            }}
          >
            {t('notifications.markRead')}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

export type NotificationPanelProps = Omit<NotificationBellViewProps, 'open' | 'onOpenChange'>;

/** The dialog's content: the list, "Mark all as read" and the email settings. */
export function NotificationPanel({
  state,
  onRetry,
  onRetrySettings,
  onMarkRead,
  onMarkAllRead,
  onSaveSettings,
  onDismissError,
}: NotificationPanelProps) {
  const { t } = useI18n();
  const { list, unread, settings, busy, error } = state;
  return (
    <>
      {error === undefined ? null : (
        <div className="notifications__error" role="alert">
          <ErrorMessage error={error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      <StateView
        state={list}
        empty={{ message: 'notifications.empty' }}
        isEmpty={(data) => data.length === 0}
        onRetry={onRetry}
      >
        {(data) => (
          <ul className="notifications__items">
            {data.map((notification) => (
              <NotificationItem
                key={notification.id}
                notification={notification}
                busy={busy}
                onMarkRead={onMarkRead}
              />
            ))}
          </ul>
        )}
      </StateView>
      <Button disabled={busy || unread === 0} onClick={onMarkAllRead}>
        {t('notifications.markAllRead')}
      </Button>
      <section className="notifications__email" aria-labelledby="notifications-email-title">
        <h3 className="notifications__email-title" id="notifications-email-title">
          {t('notifications.email.title')}
        </h3>
        <StateView
          state={settings}
          empty={{ message: 'notifications.empty' }}
          isEmpty={() => false}
          onRetry={onRetrySettings}
        >
          {(data) => (
            <>
              <CheckboxField
                label={t('notifications.email.enabled')}
                checked={data.enabled}
                onChange={(enabled) => {
                  if (!busy) onSaveSettings(enabled, data.locale);
                }}
              />
              <SelectField
                label={t('notifications.email.language')}
                value={data.locale}
                options={EMAIL_LOCALES.map((locale) => ({
                  value: locale,
                  label: t(LOCALE_LABELS[locale]),
                }))}
                onChange={(value) => {
                  if (!busy && isEmailLocale(value)) onSaveSettings(data.enabled, value);
                }}
              />
              {data.addressConfirmed ? null : (
                <p className="notifications__note">{t('notifications.email.unconfirmed')}</p>
              )}
              {data.paused ? (
                <p className="notifications__note">{t('notifications.email.paused')}</p>
              ) : null}
            </>
          )}
        </StateView>
      </section>
    </>
  );
}

/** The bell and its dialog, from the state (rendered without effects, so tested statically). */
export function NotificationBellView({ open, onOpenChange, ...panel }: NotificationBellViewProps) {
  const { t } = useI18n();
  const { unread } = panel.state;
  const badge = unread > MAX_BADGE ? `${String(MAX_BADGE)}+` : String(unread);
  return (
    <>
      <span className="notifications__bell">
        <IconButton
          label={
            unread === 0
              ? t('notifications.open')
              : t('notifications.openUnread', { count: String(unread) })
          }
          icon={<BellIcon />}
          onClick={() => {
            onOpenChange(true);
          }}
        />
        {unread === 0 ? null : (
          <span className="notifications__badge" aria-hidden="true">
            {badge}
          </span>
        )}
      </span>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={t('notifications.title')}
        description={t('notifications.description')}
        closeLabel={t('settings.close')}
      >
        <NotificationPanel {...panel} />
      </Dialog>
    </>
  );
}

export interface NotificationBellProps {
  readonly api: NotificationsApi;
  readonly timers?: SyncTimers;
}

/** The bell with its store: polls the unread count while mounted. */
export function NotificationBell({ api, timers = browserTimers }: NotificationBellProps) {
  const [store] = useState<NotificationCenterStore>(() =>
    createNotificationCenter({ api, timers }),
  );
  const state = useStore(store);
  const [open, setOpen] = useState(false);

  useEffect(() => store.start(), [store]);

  return (
    <NotificationBellView
      state={state}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          void store.refresh();
          void store.loadSettings();
        }
      }}
      onRetry={() => void store.refresh()}
      onRetrySettings={() => void store.loadSettings()}
      onMarkRead={(id) => void store.markRead(id)}
      onMarkAllRead={() => void store.markAllRead()}
      onSaveSettings={(enabled, locale) => void store.saveSettings(enabled, locale)}
      onDismissError={store.dismissError}
    />
  );
}
