// A site page (P49): the landing page with its Pricing section, the Terms of Service or the
// Privacy Policy. A header with the site navigation and a language choice, the page, and a
// footer with the disclaimer and the legal links. Rendered without effects, so it is tested
// statically; SiteApp adds the language state and the document title.
import { useI18n } from '../i18n/I18nProvider.js';
import { LOCALES, type Locale, type MessageKey } from '../i18n/translate.js';
import { LOCALE_LABELS } from '../preferences.js';
import { SelectField } from '../ui/Field.js';
import { FEATURES, PLANS, PRIVACY, TERMS, type LegalDocument } from './content.js';
import { LEGAL_UPDATED, sitePage, type SitePageId } from './pages.js';

/** Where the app is: its workbook list (a path of the same site). */
export const APP_PATH = '/';

export interface SiteScreenProps {
  readonly page: SitePageId;
  readonly locale: Locale;
  readonly onLocaleChange: (locale: Locale) => void;
}

/** The date in the visitor's language, e.g. "29 December 2026". */
export const formatLegalDate = (locale: Locale, isoDate: string): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );

const NAV_LABELS: Readonly<Record<SitePageId, MessageKey>> = {
  home: 'site.nav.home',
  terms: 'site.nav.terms',
  privacy: 'site.nav.privacy',
};

/** A link to a site page; the current page's link says so to screen readers. */
function NavLink({ page, current }: { page: SitePageId; current: SitePageId }) {
  const { t } = useI18n();
  return (
    <a
      className="site__nav-link"
      href={sitePage(page).path}
      aria-current={page === current ? 'page' : undefined}
    >
      {t(NAV_LABELS[page])}
    </a>
  );
}

function HomeContent() {
  const { t } = useI18n();
  return (
    <>
      <section className="site__hero" aria-labelledby="site-heading">
        <h1 className="site__title" id="site-heading">
          {t('site.home.heading')}
        </h1>
        <p className="site__lead">{t('site.home.lead')}</p>
        <a className="button button--primary site__cta" href={APP_PATH}>
          {t('site.openApp')}
        </a>
      </section>
      <section className="site__section" aria-labelledby="site-features">
        <h2 className="site__heading" id="site-features">
          {t('site.home.features')}
        </h2>
        <ul className="site__cards">
          {FEATURES.map((feature) => (
            <li className="site__card" key={feature.title}>
              <h3 className="site__card-title">{t(feature.title)}</h3>
              <p>{t(feature.text)}</p>
            </li>
          ))}
        </ul>
      </section>
      <section className="site__section" id="pricing" aria-labelledby="site-pricing">
        <h2 className="site__heading" id="site-pricing">
          {t('site.pricing.heading')}
        </h2>
        <p className="site__note">{t('site.pricing.intro')}</p>
        <ul className="site__cards">
          {PLANS.map((plan) => (
            <li className="site__card" key={plan.id}>
              <h3 className="site__card-title">{t(plan.name)}</h3>
              <p className="site__price">{t(plan.price)}</p>
              <p>{t(plan.text)}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function LegalContent({ legal, locale }: { legal: LegalDocument; locale: Locale }) {
  const { t } = useI18n();
  return (
    <article className="site__legal" aria-labelledby="site-heading">
      <h1 className="site__title" id="site-heading">
        {t(legal.heading)}
      </h1>
      <p className="site__note">
        {t('site.updated', { date: formatLegalDate(locale, LEGAL_UPDATED) })}
      </p>
      <p className="site__draft">{t(legal.draft)}</p>
      {legal.sections.map((section) => (
        <section key={section.id} id={section.id} aria-labelledby={`${section.id}-heading`}>
          <h2 className="site__heading" id={`${section.id}-heading`}>
            {t(section.heading)}
          </h2>
          {section.paragraphs.map((paragraph) => (
            <p key={paragraph}>{t(paragraph)}</p>
          ))}
        </section>
      ))}
    </article>
  );
}

export function SiteScreen({ page, locale, onLocaleChange }: SiteScreenProps) {
  const { t } = useI18n();
  return (
    <div className="site">
      <a className="skip-link" href="#main">
        {t('app.skipToMain')}
      </a>
      <header className="site__header">
        <a className="site__brand" href={sitePage('home').path}>
          {t('app.name')}
        </a>
        <nav className="site__nav" aria-label={t('site.nav.label')}>
          <NavLink page="home" current={page} />
          <a className="site__nav-link" href={`${sitePage('home').path}#pricing`}>
            {t('site.nav.pricing')}
          </a>
          <a className="button button--primary" href={APP_PATH}>
            {t('site.openApp')}
          </a>
        </nav>
        <div className="site__language">
          <SelectField
            label={t('site.language')}
            value={locale}
            options={LOCALES.map((value) => ({ value, label: t(LOCALE_LABELS[value]) }))}
            onChange={(value) => {
              const next = LOCALES.find((candidate) => candidate === value);
              if (next !== undefined) onLocaleChange(next);
            }}
          />
        </div>
      </header>
      <main className="site__main" id="main" tabIndex={-1}>
        {page === 'home' ? <HomeContent /> : null}
        {page === 'terms' ? <LegalContent legal={TERMS} locale={locale} /> : null}
        {page === 'privacy' ? <LegalContent legal={PRIVACY} locale={locale} /> : null}
      </main>
      <footer className="site__footer">
        <p>{t('site.footer.disclaimer')}</p>
        <nav className="site__nav" aria-label={t('site.footer.label')}>
          <NavLink page="terms" current={page} />
          <NavLink page="privacy" current={page} />
        </nav>
      </footer>
    </div>
  );
}
