import { useEffect, useState } from 'react';
import { DesignPage } from './design/DesignPage.js';
import { I18nProvider } from './i18n/I18nProvider.js';
import { translate } from './i18n/translate.js';
import { DEFAULT_PREFERENCES, preferenceAttributes, type Preferences } from './preferences.js';
import { routeOf } from './routes.js';
import { AppShell } from './shell/AppShell.js';
import { TooltipProvider } from './ui/Tooltip.js';

/** How long the pointer rests on a control before its tooltip shows. */
const TOOLTIP_DELAY_MS = 400;

export interface AppProps {
  /** The URL path, which picks the page. */
  readonly path: string;
  readonly initialPreferences?: Preferences;
  readonly initialTerminalOpen?: boolean;
}

export function App({
  path,
  initialPreferences = DEFAULT_PREFERENCES,
  initialTerminalOpen = true,
}: AppProps) {
  const [preferences, setPreferences] = useState(initialPreferences);
  const { locale } = preferences;

  // The document's language and title follow the chosen locale.
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, 'app.name');
  }, [locale]);

  const route = routeOf(path);
  return (
    <I18nProvider locale={locale}>
      <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
        <div
          className={route === 'design' ? 'app app--page' : 'app'}
          {...preferenceAttributes(preferences)}
        >
          {route === 'design' ? (
            <DesignPage preferences={preferences} />
          ) : (
            <AppShell
              preferences={preferences}
              onPreferencesChange={setPreferences}
              initialTerminalOpen={initialTerminalOpen}
            />
          )}
        </div>
      </TooltipProvider>
    </I18nProvider>
  );
}
