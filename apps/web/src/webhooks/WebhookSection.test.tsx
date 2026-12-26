import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translatorFor } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { WebhookSectionView, type WebhookSectionViewProps } from './WebhookSection.js';
import type { WebhookPanelState } from './webhook-panel.js';
import { HOOK, SIGNING_KEY, TOKEN, USED } from './webhooks-testing.js';

const en = translatorFor('en');

const state = (
  list: WebhookPanelState['list'],
  extra: Partial<WebhookPanelState> = {},
): WebhookPanelState => ({ list, busy: false, error: undefined, revealed: undefined, ...extra });

const render = (props: Partial<WebhookSectionViewProps> = {}) =>
  renderToStaticMarkup(
    <I18nProvider locale="en">
      <WebhookSectionView
        state={state({ status: 'ready', data: [HOOK, USED] })}
        canEdit
        copy={undefined}
        onRetry={vi.fn()}
        onCreate={vi.fn()}
        onRevoke={vi.fn()}
        onCopy={vi.fn()}
        onHide={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const URL = `https://api.example.com/hooks/${TOKEN}`;
const REVEALED = { id: HOOK.id, url: URL, signingKey: SIGNING_KEY };

describe('WebhookSectionView', () => {
  it('lists each webhook by when it was created and last used, never by token', () => {
    const html = render();
    expect(html).toContain(en('table.cellSettings.webhooks.title'));
    expect(html).toContain(en('table.cellSettings.webhooks.intro').replace(/"/g, '&quot;'));
    expect(html).toContain(en('table.cellSettings.webhooks.neverUsed'));
    expect(html).toContain('2026');
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain('wh_1');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('offers create and revoke to admins only', () => {
    const admin = render();
    expect(admin).toContain(en('table.cellSettings.webhooks.create'));
    expect(admin).toContain('Revoke webhook created');
    const member = render({ canEdit: false });
    expect(member).not.toContain(en('table.cellSettings.webhooks.create'));
    expect(member).not.toContain('Revoke webhook created');
    expect(member).toContain(en('table.cellSettings.webhooks.adminsOnly'));
  });

  it('shows a new URL and signing key once, with copy buttons and how to sign', () => {
    const html = render({
      state: state({ status: 'ready', data: [HOOK] }, { revealed: REVEALED }),
    });
    expect(html).toContain(en('table.cellSettings.webhooks.shownOnce'));
    expect(html).toContain(`<code class="webhook-section__value">${URL}</code>`);
    expect(html).toContain(`<code class="webhook-section__value">${SIGNING_KEY}</code>`);
    expect(html).toContain(en('table.cellSettings.webhooks.copyUrl'));
    expect(html).toContain(en('table.cellSettings.webhooks.copyKey'));
    expect(html).toContain('X-LiveTables-Signature');
    expect(html).toContain(en('table.cellSettings.webhooks.hide'));
  });

  it('says whether copying worked, next to the value copied', () => {
    const copied = render({
      state: state({ status: 'ready', data: [] }, { revealed: REVEALED }),
      copy: { what: 'url', result: 'copied' },
    });
    expect(copied).toContain(en('table.cellSettings.webhooks.copied'));
    const failed = render({
      state: state({ status: 'ready', data: [] }, { revealed: REVEALED }),
      copy: { what: 'key', result: 'failed' },
    });
    expect(failed).toContain(en('table.cellSettings.webhooks.copyFailed'));
  });

  it('shows the loading, empty, error and turned-off states', () => {
    expect(render({ state: state({ status: 'loading' }) })).toContain(
      en('table.cellSettings.webhooks.loading'),
    );
    expect(render({ state: state({ status: 'ready', data: [] }) })).toContain(
      en('table.cellSettings.webhooks.empty'),
    );
    const failed = render({ state: state({ status: 'error', error: { kind: 'network' } }) });
    expect(failed).toContain('role="alert"');
    const off = render({ state: state({ status: 'disabled' }) });
    expect(off).toContain(en('table.cellSettings.webhooks.disabled'));
    expect(off).not.toContain(en('table.cellSettings.webhooks.create'));
  });

  it('shows why a change failed, translated', () => {
    const html = render({
      state: state(
        { status: 'ready', data: [HOOK] },
        { error: apiError('CONFLICT', 'errors.webhook.shownOnce') },
      ),
    });
    expect(html).toContain(en('errors.webhook.shownOnce'));
    expect(leakedKeys(html)).toEqual([]);
  });
});
