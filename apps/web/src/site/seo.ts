// What search engines and link previews read (P49), built when the app is built (vite.config.ts):
// each site page's <head> (title, description, Open Graph, canonical link), robots.txt and
// sitemap.xml. Plain functions without the DOM, so they run in the Vite config and in tests.
// Texts come from the English messages: the static <head> is in English, and the page switches
// the title and description to the visitor's language once it runs.
import { en } from '../i18n/messages/en.js';
import { SITE_PAGES, type SitePage } from './pages.js';

/** Escapes text for HTML text and double-quoted attribute values. */
export const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/**
 * The site URL (VITE_PUBLIC_SITE_URL) without trailing slashes, or undefined when unset. Checked
 * like the browser variable (an http(s) URL without user name, query or fragment).
 * @throws Error when it is set but not such a URL.
 */
export const siteUrlOf = (raw: string | undefined): string | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const problem = new Error(
    'VITE_PUBLIC_SITE_URL must be an http(s) URL without user name, query or fragment',
  );
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw problem;
  }
  const authority = raw.replace(/^https?:\/\//i, '').split('/')[0] ?? '';
  if (!/^https?:$/.test(url.protocol) || authority.includes('@') || /[?#]/.test(raw)) {
    throw problem;
  }
  return raw.replace(/\/+$/, '');
};

/** The page's absolute URL on the site. */
export const pageUrl = (siteUrl: string, page: SitePage): string => `${siteUrl}${page.path}`;

/**
 * The <head> tags of a site page: title, description, Open Graph and, with a site URL, the
 * canonical link and og:url. Search engines may index the page (robots "index, follow").
 */
export const siteHeadHtml = (page: SitePage, siteUrl: string | undefined): string => {
  const title = escapeHtml(en[page.titleKey]);
  const description = escapeHtml(en[page.descriptionKey]);
  const siteName = escapeHtml(en['app.name']);
  const url = siteUrl === undefined ? undefined : escapeHtml(pageUrl(siteUrl, page));
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<meta name="robots" content="index, follow" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${siteName}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:locale" content="en_US" />`,
    ...(url === undefined
      ? []
      : [`<meta property="og:url" content="${url}" />`, `<link rel="canonical" href="${url}" />`]),
  ].join('\n    ');
};

/** Where siteHeadHtml goes in each site page's HTML file. */
export const SITE_HEAD_MARKER = '<!-- site-head -->';

/**
 * robots.txt: crawling is allowed everywhere, so search engines can read the "noindex" of the
 * app and of public view links (a page they may not crawl can still be listed by its address).
 */
export const robotsTxt = (siteUrl: string | undefined): string =>
  [
    'User-agent: *',
    'Allow: /',
    ...(siteUrl === undefined ? [] : ['', `Sitemap: ${siteUrl}/sitemap.xml`]),
    '',
  ].join('\n');

/** sitemap.xml: the site pages only (never the app or public links). */
export const sitemapXml = (siteUrl: string, lastModified: string): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...SITE_PAGES.map(
      (page) =>
        `  <url><loc>${escapeHtml(pageUrl(siteUrl, page))}</loc><lastmod>${lastModified}</lastmod></url>`,
    ),
    '</urlset>',
    '',
  ].join('\n');
