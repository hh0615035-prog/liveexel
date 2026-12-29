import {
  PUBLIC_ROBOTS,
  PUBLIC_VIEW_PATH,
  parseWebEnv,
  type EnvValidationError,
} from '@livetables/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import appHtml from '../../index.html?raw';
import homeHtml from '../../home/index.html?raw';
import privacyHtml from '../../privacy/index.html?raw';
import termsHtml from '../../terms/index.html?raw';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { LOCALES, translate, type Locale } from '../i18n/translate.js';
import {
  PUBLIC_VIEW_HEADER_PATHS,
  PUBLIC_VIEW_ROBOTS,
  contentSecurityPolicy,
  headersFile,
  webSecurityHeaders,
} from './headers.js';
import { SITE_PAGES, sitePage, sitePageOfHtml, type SitePageId } from './pages.js';
import {
  SITE_HEAD_MARKER,
  escapeHtml,
  robotsTxt,
  siteHeadHtml,
  siteUrlOf,
  sitemapXml,
} from './seo.js';
import { SiteScreen, formatLegalDate } from './SiteScreen.js';
import { withSiteHead } from './vite-plugin.js';

const render = (page: SitePageId, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <SiteScreen page={page} locale={locale} onLocaleChange={() => undefined} />
    </I18nProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'");

describe('the HTML pages', () => {
  it('keeps the app out of search engines', () => {
    expect(appHtml).toContain(`<meta name="robots" content="${PUBLIC_ROBOTS}" />`);
  });

  it.each([
    ['home', homeHtml],
    ['terms', termsHtml],
    ['privacy', privacyHtml],
  ] as const)('gives the %s page its head marker and its page name', (id, html) => {
    expect(html.split(SITE_HEAD_MARKER)).toHaveLength(2);
    expect(html).toContain(`data-site-page="${id}"`);
    expect(html).toContain('<html lang="en">');
    expect(sitePageOfHtml(`${sitePage(id).path}index.html`)?.id).toBe(id);
  });

  it('fills the head of site pages only, and needs the marker', () => {
    const filled = withSiteHead(termsHtml, '/terms/index.html', 'https://app.example.com');
    expect(filled).toContain('<link rel="canonical" href="https://app.example.com/terms/" />');
    expect(filled).not.toContain(SITE_HEAD_MARKER);
    expect(withSiteHead(appHtml, '/index.html', 'https://app.example.com')).toBe(appHtml);
    expect(() => withSiteHead('<head></head>', '/home/index.html', undefined)).toThrow(/site-head/);
  });
});

describe('the site head', () => {
  const home = sitePage('home');

  it('has the title, description, Open Graph tags and canonical link', () => {
    const head = siteHeadHtml(home, 'https://app.example.com');
    const title = escapeHtml(translate('en', 'site.home.title'));
    expect(head).toContain(`<title>${title}</title>`);
    expect(head).toContain(
      `<meta name="description" content="${escapeHtml(translate('en', 'site.home.description'))}" />`,
    );
    expect(head).toContain(`<meta property="og:title" content="${title}" />`);
    expect(head).toContain('<meta property="og:type" content="website" />');
    expect(head).toContain('<meta property="og:url" content="https://app.example.com/home/" />');
    expect(head).toContain('<link rel="canonical" href="https://app.example.com/home/" />');
    expect(head).toContain('<meta name="robots" content="index, follow" />');
  });

  it('leaves the canonical link and og:url out without a site URL', () => {
    const head = siteHeadHtml(home, undefined);
    expect(head).not.toContain('canonical');
    expect(head).not.toContain('og:url');
  });

  it('escapes text for HTML', () => {
    expect(escapeHtml(`a<b>&"c'`)).toBe('a&lt;b&gt;&amp;&quot;c&#39;');
  });

  it('gives every site page its own title and description', () => {
    expect(new Set(SITE_PAGES.map((page) => page.titleKey)).size).toBe(SITE_PAGES.length);
    expect(new Set(SITE_PAGES.map((page) => page.descriptionKey)).size).toBe(SITE_PAGES.length);
  });
});

describe('the site URL', () => {
  it.each([
    ['https://app.example.com', 'https://app.example.com'],
    ['https://app.example.com/', 'https://app.example.com'],
    ['http://localhost:5173', 'http://localhost:5173'],
  ])('reads %s as %s, as the browser variable does', (value, expected) => {
    expect(siteUrlOf(value)).toBe(expected);
    expect(parseWebEnv({ VITE_PUBLIC_SITE_URL: value }).VITE_PUBLIC_SITE_URL).toBe(expected);
  });

  it.each([
    'app.example.com',
    'ftp://x.example.com',
    'https://u:p@x.example.com',
    'https://x.com/?a',
    'https://x.com/#a',
  ])('rejects %s, as the browser variable does', (value) => {
    expect(() => siteUrlOf(value)).toThrow(/VITE_PUBLIC_SITE_URL/);
    expect(() => parseWebEnv({ VITE_PUBLIC_SITE_URL: value })).toThrow(
      expect.objectContaining<Partial<EnvValidationError>>({ name: 'EnvValidationError' }),
    );
  });

  it('is optional', () => {
    expect(siteUrlOf(undefined)).toBeUndefined();
    expect(siteUrlOf('')).toBeUndefined();
  });
});

describe('robots.txt and sitemap.xml', () => {
  it('lets crawlers read every page (the app says noindex itself) and names the sitemap', () => {
    expect(robotsTxt('https://app.example.com')).toBe(
      'User-agent: *\nAllow: /\n\nSitemap: https://app.example.com/sitemap.xml\n',
    );
    expect(robotsTxt(undefined)).toBe('User-agent: *\nAllow: /\n');
  });

  it('lists the site pages only', () => {
    const xml = sitemapXml('https://app.example.com', '2026-12-29');
    expect([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual([
      'https://app.example.com/home/',
      'https://app.example.com/terms/',
      'https://app.example.com/privacy/',
    ]);
    expect(xml).toContain('<lastmod>2026-12-29</lastmod>');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  });
});

describe('the hosting headers', () => {
  it('allows only the app itself and the API in the Content-Security-Policy', () => {
    const csp = contentSecurityPolicy('https://api.example.com/v1');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("connect-src 'self' https://api.example.com;");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|\*/);
    expect(contentSecurityPolicy(undefined)).toContain("connect-src 'self';");
  });

  it('writes the headers for every path and keeps public links out of search engines', () => {
    const file = headersFile('https://api.example.com');
    const lines = file.split('\n');
    expect(lines[1]).toBe('/*');
    for (const [name, value] of Object.entries(webSecurityHeaders('https://api.example.com'))) {
      expect(lines).toContain(`  ${name}: ${value}`);
    }
    expect(PUBLIC_VIEW_ROBOTS).toBe(PUBLIC_ROBOTS);
    expect(PUBLIC_VIEW_HEADER_PATHS).toEqual([PUBLIC_VIEW_PATH, `${PUBLIC_VIEW_PATH}/`]);
    for (const path of PUBLIC_VIEW_HEADER_PATHS) {
      expect(file).toContain(`${path}\n  X-Robots-Tag: ${PUBLIC_ROBOTS}\n`);
    }
  });
});

describe('the site pages', () => {
  it('shows the landing page with a static Pricing section of placeholder plans', () => {
    const html = render('home');
    expect(html).toContain(translate('en', 'site.home.heading'));
    expect(html).toContain('id="pricing"');
    for (const key of [
      'site.pricing.heading',
      'site.pricing.intro',
      'site.pricing.free.name',
      'site.pricing.team.price',
      'site.pricing.business.text',
    ] as const) {
      expect(text(html)).toContain(translate('en', key));
    }
    // Display only: no prices to pay and no buttons that choose a plan.
    expect(html).not.toMatch(/<button|<form/);
  });

  it('describes the sources the app has: APIs, no databases', () => {
    const html = text(render('home'));
    expect(html).toContain('fetch data from your APIs on a schedule');
    expect(html).not.toMatch(/database/i);
  });

  it('says in the Terms that Live Tables is not financial advice and to check calculations', () => {
    const html = text(render('terms'));
    expect(html).toContain('Not financial advice');
    expect(html).toContain('is financial, investment, tax or legal advice');
    expect(html).toContain('Check your calculations before you rely on them');
    expect(html).toContain(`Last updated: ${formatLegalDate('en', '2026-12-29')}`);
  });

  it('says in the Privacy Policy where data is hosted and that there are no trackers', () => {
    const html = text(render('privacy'));
    expect(html).toContain(
      'The database is hosted in one region: [region to be filled in when hosting is chosen].',
    );
    expect(html).toContain('no third-party trackers, so there is no cookie banner');
    // The API sets two cookies (apps/api/src/auth/cookies.ts); logs hold no IP addresses.
    expect(html).toContain('We use two cookies, both only for signing in');
    expect(html).toContain('your IP address only to limit abuse and do not keep it in these logs');
  });

  it.each(LOCALES.flatMap((locale) => SITE_PAGES.map((page) => [page.id, locale] as const)))(
    'renders the %s page in %s with one h1, a skip link and the current page marked',
    (id, locale) => {
      const html = render(id, locale);
      expect(html.match(/<h1/g)).toHaveLength(1);
      expect(html).toContain(
        `<a class="skip-link" href="#main">${translate(locale, 'app.skipToMain')}</a>`,
      );
      expect(html).toContain('<main class="site__main" id="main" tabindex="-1">');
      expect(html).toMatch(/<nav class="site__nav" aria-label="[^"]+">/);
      const current = [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>/g)];
      expect(current).toHaveLength(1);
      expect(current[0]?.[0]).toContain(`href="${sitePage(id).path}"`);
      expect(html).toContain(translate(locale, 'site.footer.disclaimer'));
    },
  );

  it('formats the legal date in the visitor’s language', () => {
    expect(formatLegalDate('en', '2026-12-29')).toBe('December 29, 2026');
    expect(formatLegalDate('es', '2026-12-29')).toBe('29 de diciembre de 2026');
  });
});
