// The root of a public view page (P40): no session, no workbook store, no settings: the page in
// the chosen language with the app's default display preferences.
import type { PublicLinkToken } from '@livetables/contracts';
import { useEffect, useState } from 'react';
import type { PublicViewApi } from '../api/public-links.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { DEFAULT_LOCALE, translate, type Locale } from '../i18n/translate.js';
import { DEFAULT_PREFERENCES, preferenceAttributes } from '../preferences.js';
import { DegradationBanner } from '../shell/DegradationBanner.js';
import { useServiceBanner, type ServiceStatusSource } from '../shell/service-status.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { PublicViewPage } from './PublicViewPage.js';

/** How long the pointer rests on a control before its tooltip shows (as in the app). */
const TOOLTIP_DELAY_MS = 400;

export interface PublicAppProps {
  readonly api: PublicViewApi;
  readonly token: PublicLinkToken | null;
  readonly initialLocale?: Locale;
  /** Keeps a language picked here for the next page. */
  readonly saveLocale?: (locale: Locale) => void;
  /** The operator's degradation banner (GET /status, P48). Absent: no banner. */
  readonly serviceStatus?: ServiceStatusSource | undefined;
}

export function PublicApp({
  api,
  token,
  initialLocale = DEFAULT_LOCALE,
  saveLocale = () => undefined,
  serviceStatus,
}: PublicAppProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const banner = useServiceBanner(serviceStatus);

  // The document's language and title follow the chosen locale.
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, 'publicView.documentTitle');
  }, [locale]);

  return (
    <I18nProvider locale={locale}>
      <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
        <div className="app app--page" {...preferenceAttributes(DEFAULT_PREFERENCES)}>
          <DegradationBanner text={banner} />
          <PublicViewPage
            api={api}
            token={token}
            locale={locale}
            onLocaleChange={(next) => {
              setLocale(next);
              saveLocale(next);
            }}
          />
        </div>
      </TooltipProvider>
    </I18nProvider>
  );
}
