import type { MyDrafts } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { MyDraftView } from './MyDraft.js';
import { MIA_DRAFT } from './drafts-testing.js';

const en = translatorFor('en');

const OPEN = { ...MIA_DRAFT, status: 'open' as const, name: null, changes: 3, submittedAt: null };
const NONE: MyDrafts = { open: null, submitted: null, lastDecision: null };

const render = (mine: MyDrafts, busy = false, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <MyDraftView mine={mine} busy={busy} onOpenSubmit={vi.fn()} />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

describe('MyDraftView', () => {
  it('shows nothing without any draft', () => {
    expect(render(NONE)).toBe('');
  });

  it('shows the open draft with its changes and a Submit button', () => {
    const html = render({ ...NONE, open: OPEN });
    expect(html).toContain(`aria-label="${en('drafts.mine.label')}"`);
    expect(html).toContain(en('drafts.mine.open', { count: 3 }));
    expect(html).toContain(`>${en('drafts.submit.open')}</button>`);
    expect(html).not.toContain('disabled');
  });

  it('shows the draft waiting for review; another cannot be submitted meanwhile', () => {
    const html = render({ ...NONE, open: OPEN, submitted: MIA_DRAFT });
    expect(html).toContain(en('drafts.mine.submitted', { name: '&lt;i&gt;Price fixes&lt;/i&gt;' }));
    expect(html).toContain('disabled');
  });

  it('shows how the last draft was decided, with the note', () => {
    const rejected = { ...MIA_DRAFT, status: 'rejected' as const, note: 'Not this week' };
    const html = render({ ...NONE, lastDecision: rejected });
    expect(html).toContain(en('drafts.mine.rejected', { name: '&lt;i&gt;Price fixes&lt;/i&gt;' }));
    expect(html).toContain(en('drafts.mine.note', { note: 'Not this week' }));
    // A newer draft takes its place.
    expect(render({ ...NONE, open: OPEN, lastDecision: rejected })).not.toContain('Not this week');
  });

  it.each(LOCALES)('has every text in %s', (locale) => {
    const approved = { ...MIA_DRAFT, status: 'approved' as const, name: null };
    expect(leakedKeys(render({ ...NONE, lastDecision: approved }, false, locale))).toEqual([]);
    expect(leakedKeys(render({ ...NONE, open: OPEN }, true, locale))).toEqual([]);
  });
});
