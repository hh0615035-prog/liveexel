import { NotificationSummary } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translatorFor } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import {
  NotificationBellView,
  NotificationPanel,
  type NotificationBellViewProps,
} from './NotificationBell.js';
import type { NotificationCenterState } from './notification-center.js';

const en = translatorFor('en');

const NOTE = NotificationSummary.parse({
  id: 'n_1',
  workbookId: 'wb_1',
  cellId: 'order-total-1',
  message: '<b>Stock</b> is low',
  email: true,
  createdAt: '2026-12-26T10:00:00Z',
  readAt: null,
});
const READ = NotificationSummary.parse({
  ...NOTE,
  id: 'n_2',
  message: 'Old news',
  email: false,
  readAt: '2026-12-26T11:00:00Z',
});

const state = (extra: Partial<NotificationCenterState> = {}): NotificationCenterState => ({
  list: { status: 'ready', data: [NOTE, READ] },
  unread: 1,
  settings: {
    status: 'ready',
    data: { enabled: true, locale: 'en', addressConfirmed: true, paused: false },
  },
  busy: false,
  error: undefined,
  ...extra,
});

/** Renders the bell; the dialog's content only renders while open (a portal is not static). */
const render = (props: Partial<NotificationBellViewProps> = {}) =>
  renderToStaticMarkup(
    <I18nProvider locale="en">
      <TooltipProvider>
        <NotificationBellView
          state={state()}
          open={false}
          onOpenChange={vi.fn()}
          onRetry={vi.fn()}
          onRetrySettings={vi.fn()}
          onMarkRead={vi.fn()}
          onMarkAllRead={vi.fn()}
          onSaveSettings={vi.fn()}
          onDismissError={vi.fn()}
          {...props}
        />
      </TooltipProvider>
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('NotificationBellView', () => {
  it('names the bell with the unread count and shows a badge', () => {
    const html = render();
    expect(html).toContain(`aria-label="${en('notifications.openUnread', { count: '1' })}"`);
    expect(html).toContain('notifications__badge');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('has no badge without unread notifications, and caps the count', () => {
    const none = render({ state: state({ unread: 0 }) });
    expect(none).toContain(`aria-label="${en('notifications.open')}"`);
    expect(none).not.toContain('notifications__badge');
    expect(render({ state: state({ unread: 250 }) })).toContain('99+');
  });
});

describe('NotificationPanel', () => {
  const panel = (extra: Partial<NotificationCenterState> = {}) =>
    renderToStaticMarkup(
      <I18nProvider locale="en">
        <NotificationPanel
          state={state(extra)}
          onRetry={vi.fn()}
          onRetrySettings={vi.fn()}
          onMarkRead={vi.fn()}
          onMarkAllRead={vi.fn()}
          onSaveSettings={vi.fn()}
          onDismissError={vi.fn()}
        />
      </I18nProvider>,
    );

  it('shows each message as plain text with a link to its workbook', () => {
    const html = panel();
    expect(html).toContain('&lt;b&gt;Stock&lt;/b&gt; is low');
    expect(html).not.toContain('<b>Stock</b>');
    expect(html).toContain('href="/workbooks/wb_1"');
    expect(html).toContain(en('notifications.emailed'));
    expect(leakedKeys(html)).toEqual([]);
  });

  it('offers Mark as read only for unread notifications', () => {
    const html = panel();
    expect(html.split(en('notifications.markRead')).length - 1).toBe(1);
    expect(html).toContain(en('notifications.markAllRead'));
  });

  it('shows the empty state and the email settings with their notes', () => {
    const html = panel({
      list: { status: 'ready', data: [] },
      unread: 0,
      settings: {
        status: 'ready',
        data: { enabled: false, locale: 'ru', addressConfirmed: false, paused: true },
      },
    });
    expect(html).toContain(en('notifications.empty'));
    expect(html).toContain(en('notifications.email.enabled'));
    expect(html).toContain(en('notifications.email.unconfirmed'));
    expect(html).toContain(en('notifications.email.paused'));
    expect(html).toContain('<option value="ru" selected="">');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('shows a failed change until dismissed, and a failed load with a retry', () => {
    const error = apiError('NOT_FOUND', 'errors.notification.notFound');
    expect(panel({ error })).toContain(en('errors.notification.notFound'));
    const failedLoad = panel({ list: { status: 'error', error } });
    expect(failedLoad).toContain(en('states.retry'));
  });
});
