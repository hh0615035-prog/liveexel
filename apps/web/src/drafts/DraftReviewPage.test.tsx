import { WorkbookId } from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, MESSAGES, translatorFor, type Locale } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { DraftReviewView, type DraftReviewViewProps } from './DraftReviewPage.js';
import type { DraftReviewState } from './draft-review.js';
import { GONE_CONFLICT, MIA_DRAFT, QUANTITY_CONFLICT, reviewOf } from './drafts-testing.js';

const en = translatorFor('en');

const LISTED: DraftReviewState = {
  list: { status: 'ready', data: [MIA_DRAFT] },
  selected: undefined,
  review: undefined,
  choices: {},
  note: '',
  busy: false,
  error: undefined,
  decided: undefined,
};

const OPENED: DraftReviewState = {
  ...LISTED,
  selected: MIA_DRAFT.branchId,
  review: { status: 'ready', data: reviewOf([QUANTITY_CONFLICT, GONE_CONFLICT]) },
};

const render = (
  state: DraftReviewState,
  props: Partial<DraftReviewViewProps> = {},
  locale: Locale = 'en',
) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <DraftReviewView
        workbookId={WorkbookId.parse('wb_1')}
        state={state}
        onRetry={vi.fn()}
        onSelect={vi.fn()}
        onChoose={vi.fn()}
        onNoteChange={vi.fn()}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onDismissError={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));

const approveButton = (html: string) =>
  /<button[^>]*>([^<]*)<\/button>/g.exec(html.slice(html.indexOf(en('drafts.review.note'))));

describe('DraftReviewView', () => {
  it('is the main landmark with a heading and a way back to the workbook', () => {
    const html = render(LISTED);
    expect(html).toMatch(/^<main class="member-list draft-review" id="main" tabindex="-1">/);
    expect(html).toContain(`<h1 class="member-list__title">${en('drafts.review.title')}</h1>`);
    expect(html).toContain(`<a href="/workbooks/wb_1">${en('drafts.review.back')}</a>`);
  });

  it('lists submitted drafts with author and changes; names are text, not markup', () => {
    const html = render(LISTED);
    expect(html).toContain('&lt;i&gt;Price fixes&lt;/i&gt;');
    expect(html).not.toContain('<i>Price fixes</i>');
    expect(html).toContain(en('drafts.review.by', { author: 'Mia' }));
    expect(html).toContain(en('drafts.review.changes', { count: 2 }));
    expect(html).toContain('aria-pressed="false"');
    expect(leakedKeys(html)).toEqual([]);
  });

  it('shows loading, empty and error states of the list', () => {
    expect(render({ ...LISTED, list: { status: 'loading' } })).toContain(
      en('drafts.review.loading'),
    );
    expect(render({ ...LISTED, list: { status: 'ready', data: [] } })).toContain(
      en('drafts.review.empty'),
    );
    const failed = render({
      ...LISTED,
      list: { status: 'error', error: apiError('FORBIDDEN', 'errors.auth.forbidden') },
    });
    expect(failed).toContain(en('error.forbidden.action'));
  });

  it('shows each conflict with both values and the three choices', () => {
    const html = render(OPENED);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain(en('drafts.conflicts.title', { count: 2 }));
    expect(html).toContain(
      en('drafts.conflict.cell', { table: 'Order', column: 'Quantity', row: '1' }),
    );
    expect(html).toContain(en('drafts.conflict.values', { main: '4', draft: '9' }));
    expect(html).toContain(en('drafts.conflict.changedOnMain'));
    expect(html).toContain(en('drafts.conflict.notApplicable'));
    expect(html.split('type="radio"').length - 1).toBe(6);
    // The change that no longer applies can only keep main.
    expect(html.split('disabled=""').length - 1).toBeGreaterThanOrEqual(2);
    expect(html).toContain(en('drafts.review.unresolved', { count: 2 }));
    expect(html).toContain(en('drafts.review.diffTitle'));
    expect(leakedKeys(html)).toEqual([]);
  });

  it('enables Approve once every conflict has a choice, and shows the edit field', () => {
    const unresolved = render(OPENED);
    expect(approveButton(unresolved)?.[0]).toContain('disabled');
    const html = render({
      ...OPENED,
      choices: {
        [QUANTITY_CONFLICT.key]: { choice: 'edit', text: '7' },
        [GONE_CONFLICT.key]: { choice: 'main', text: '' },
      },
    });
    expect(approveButton(html)?.[1]).toBe(en('drafts.review.approve'));
    expect(approveButton(html)?.[0]).not.toContain('disabled');
    expect(html).toContain(en('drafts.conflict.editValue'));
    expect(html).toContain('value="7"');
    expect(html).not.toContain(en('drafts.review.unresolved', { count: 1 }));
  });

  it('says when there are no conflicts, and refuses a note that is too long', () => {
    const none = render({ ...OPENED, review: { status: 'ready', data: reviewOf([]) } });
    expect(none).toContain(en('drafts.conflicts.none'));
    expect(approveButton(none)?.[0]).not.toContain('disabled');
    const long = render({
      ...OPENED,
      review: { status: 'ready', data: reviewOf([]) },
      note: 'x'.repeat(1001),
    });
    expect(long).toContain(en('drafts.review.noteTooLong', { max: 1000 }));
    expect(approveButton(long)?.[0]).toContain('disabled');
  });

  it('shows a refused decision and the decision made', () => {
    const refused = render({
      ...OPENED,
      error: apiError('CONFLICT', 'errors.draft.conflicts'),
    });
    expect(refused).toContain('role="alert"');
    const decided = render({ ...LISTED, decided: { status: 'approved', name: 'Fixes' } });
    expect(decided).toContain(en('drafts.review.approved', { name: 'Fixes' }));
    expect(decided).toContain('role="status"');
  });

  it.each(LOCALES)('has every text in %s', (locale) => {
    const html = render({ ...OPENED, decided: { status: 'rejected', name: null } }, {}, locale);
    expect(leakedKeys(html)).toEqual([]);
  });
});
