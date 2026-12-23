import type { Workbook } from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { DesignPage } from './design/DesignPage.js';
import { I18nProvider } from './i18n/I18nProvider.js';
import { translate } from './i18n/translate.js';
import { DEFAULT_PREFERENCES, preferenceAttributes, type Preferences } from './preferences.js';
import { routeOf } from './routes.js';
import { AppShell } from './shell/AppShell.js';
import { TooltipProvider } from './ui/Tooltip.js';
import { WorkbookProvider } from './workbook/WorkbookProvider.js';
import type { IdentitySource } from './workbook/history.js';
import { browserIdentity } from './workbook/identity.js';
import { createWorkbookStore } from './workbook/store.js';

/** How long the pointer rests on a control before its tooltip shows. */
const TOOLTIP_DELAY_MS = 400;

export interface AppProps {
  /** The URL path, which picks the page. */
  readonly path: string;
  readonly initialPreferences?: Preferences;
  readonly initialTerminalOpen?: boolean;
  /** The workbook to open (the sample workbook in development). Absent: none is loaded. */
  readonly workbook?: Workbook | undefined;
  /** IDs and timestamps of the operations the workbook store creates. */
  readonly identity?: IdentitySource;
}

export function App({
  path,
  initialPreferences = DEFAULT_PREFERENCES,
  initialTerminalOpen = true,
  workbook,
  identity = browserIdentity,
}: AppProps) {
  const [preferences, setPreferences] = useState(initialPreferences);
  // The app's one workbook store, created once.
  const [store] = useState(() =>
    workbook === undefined ? undefined : createWorkbookStore(workbook, identity),
  );
  const { locale } = preferences;

  // The document's language and title follow the chosen locale.
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, 'app.name');
  }, [locale]);

  const route = routeOf(path);
  const shell = (
    <AppShell
      preferences={preferences}
      onPreferencesChange={setPreferences}
      initialTerminalOpen={initialTerminalOpen}
    />
  );
  return (
    <I18nProvider locale={locale}>
      <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
        <div
          className={route === 'design' ? 'app app--page' : 'app'}
          {...preferenceAttributes(preferences)}
        >
          {route === 'design' ? (
            <DesignPage preferences={preferences} />
          ) : store === undefined ? (
            shell
          ) : (
            <WorkbookProvider store={store}>{shell}</WorkbookProvider>
          )}
        </div>
      </TooltipProvider>
    </I18nProvider>
  );
}
