import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, MESSAGES, translatorFor } from '../i18n/translate.js';
import { apiError } from '../session/testing.js';
import { ConnectionBanner } from './ConnectionBanner.js';
import { syncProblemOf } from './ServerWorkbookPage.js';
import { syncProblemText } from './SyncProblemDialog.js';
import { isSaveProblem, saveStatusOf } from './save-status.js';

const en = translatorFor('en');

describe('ConnectionBanner', () => {
  it('says the changes are kept, as a status, with a way to try now', () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="en">
        <ConnectionBanner onRetry={vi.fn()} />
      </I18nProvider>,
    );
    expect(html).toBe(
      `<div class="connection-banner" role="status"><p class="connection-banner__text">${en('connection.offline')}</p><button type="button" class="button">${en('connection.retry')}</button></div>`,
    );
  });
});

describe('sync problems', () => {
  const forbidden = apiError('FORBIDDEN', 'errors.auth.forbidden');

  it('asks the user only about a conflict or refused changes', () => {
    expect(syncProblemOf({ kind: 'conflict', revision: 3 })).toEqual({ kind: 'conflict' });
    expect(syncProblemOf({ kind: 'rejected', error: forbidden })).toEqual({
      kind: 'rejected',
      error: forbidden,
    });
    for (const kind of ['saved', 'saving', 'offline'] as const) {
      expect(syncProblemOf({ kind })).toBeUndefined();
    }
    expect(syncProblemOf({ kind: 'paused', error: forbidden })).toBeUndefined();
  });

  it('has a title and description for each, in every language', () => {
    const texts = [
      syncProblemText({ kind: 'conflict' }),
      syncProblemText({ kind: 'rejected', error: forbidden }),
    ];
    expect(texts.map((text) => text.title)).toEqual(['sync.conflict.title', 'sync.rejected.title']);
    for (const locale of LOCALES) {
      for (const key of [
        'sync.reload',
        'sync.copy',
        ...texts.flatMap((text) => [text.title, text.description]),
      ] as const) {
        expect(MESSAGES[locale][key]).not.toBe('');
      }
    }
  });
});

describe('save status', () => {
  it('follows the sync status, and marks what needs attention as a problem', () => {
    expect(saveStatusOf({ kind: 'saving' })).toEqual({ kind: 'saving' });
    expect(isSaveProblem({ kind: 'saved' })).toBe(false);
    expect(isSaveProblem({ kind: 'saving' })).toBe(false);
    expect(isSaveProblem({ kind: 'idle' })).toBe(false);
    for (const kind of [
      'offline',
      'retrying',
      'conflict',
      'rejected',
      'paused',
      'notSaved',
    ] as const) {
      expect(isSaveProblem({ kind })).toBe(true);
    }
  });
});
