// The public marketing and legal pages (P49): static HTML pages of their own, next to the app,
// that search engines may index. The app itself ("/" and every other path) and public view
// links stay out of search engines (noindex).
import type { MessageKey } from '../i18n/translate.js';

export type SitePageId = 'home' | 'terms' | 'privacy';

export interface SitePage {
  readonly id: SitePageId;
  /** The page's path, with a trailing slash: the folder its index.html is in. */
  readonly path: `/${string}/`;
  readonly titleKey: MessageKey;
  readonly descriptionKey: MessageKey;
}

export const SITE_PAGES: readonly SitePage[] = [
  {
    id: 'home',
    path: '/home/',
    titleKey: 'site.home.title',
    descriptionKey: 'site.home.description',
  },
  {
    id: 'terms',
    path: '/terms/',
    titleKey: 'site.terms.title',
    descriptionKey: 'site.terms.description',
  },
  {
    id: 'privacy',
    path: '/privacy/',
    titleKey: 'site.privacy.title',
    descriptionKey: 'site.privacy.description',
  },
];

/** The site page whose HTML file is at `htmlPath` (e.g. "/terms/index.html"), if any. */
export const sitePageOfHtml = (htmlPath: string): SitePage | undefined =>
  SITE_PAGES.find((page) => htmlPath === `${page.path}index.html`);

/** The site page with this id. */
export const sitePage = (id: SitePageId): SitePage => {
  const page = SITE_PAGES.find((candidate) => candidate.id === id);
  if (page === undefined) throw new Error(`unknown site page ${id}`);
  return page;
};

/** When the Terms and the Privacy Policy last changed (ISO date). */
export const LEGAL_UPDATED = '2026-12-29';
