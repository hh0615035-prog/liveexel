// The Vite plugin of the site pages (P49), used by vite.config.ts: fills each site page's <head>
// (seo.ts) and writes robots.txt, sitemap.xml (with a site URL) and the hosting's _headers file
// (headers.ts) into the build. Imports nothing from the workspace packages, which may not be
// built when the config loads.
import type { Plugin } from 'vite';
import { headersFile } from './headers.js';
import { LEGAL_UPDATED, sitePageOfHtml } from './pages.js';
import { SITE_HEAD_MARKER, robotsTxt, siteHeadHtml, sitemapXml } from './seo.js';

export interface SitePluginOptions {
  /** VITE_PUBLIC_SITE_URL, checked (siteUrlOf). */
  readonly siteUrl: string | undefined;
  /** VITE_PUBLIC_API_URL: the only other origin the Content-Security-Policy allows. */
  readonly apiUrl: string | undefined;
}

/** The HTML of a page with its site <head> filled in; other pages are returned unchanged. */
export const withSiteHead = (html: string, htmlPath: string, siteUrl: string | undefined) => {
  const page = sitePageOfHtml(htmlPath);
  if (page === undefined) return html;
  if (html.split(SITE_HEAD_MARKER).length !== 2) {
    throw new Error(`${htmlPath} must contain ${SITE_HEAD_MARKER} once`);
  }
  return html.replace(SITE_HEAD_MARKER, siteHeadHtml(page, siteUrl));
};

export const sitePlugin = ({ siteUrl, apiUrl }: SitePluginOptions): Plugin => ({
  name: 'livetables-site',
  transformIndexHtml: {
    order: 'pre',
    handler: (html, context) => withSiteHead(html, context.path, siteUrl),
  },
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(siteUrl) });
    if (siteUrl !== undefined) {
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: sitemapXml(siteUrl, LEGAL_UPDATED),
      });
    }
    this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile(apiUrl) });
  },
});
