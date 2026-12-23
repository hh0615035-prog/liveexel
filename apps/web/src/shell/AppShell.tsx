import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Preferences } from '../preferences.js';
import { EmptyState } from '../ui/states.js';
import { useOptionalWorkbookStore } from '../workbook/WorkbookProvider.js';
import { handleHistoryKey } from '../workbook/history-keys.js';
import { LeftPanel } from './LeftPanel.js';
import { SettingsDialog } from './SettingsDialog.js';
import { TerminalPanel } from './TerminalPanel.js';
import { TopBar } from './TopBar.js';
import { isTerminalShortcut } from './shortcuts.js';

export const MAIN_ID = 'main';

export interface AppShellProps {
  readonly preferences: Preferences;
  readonly onPreferencesChange: (preferences: Preferences) => void;
  readonly initialTerminalOpen?: boolean;
}

/** Top bar, left panel, main area and the collapsible terminal panel. */
export function AppShell({
  preferences,
  onPreferencesChange,
  initialTerminalOpen = true,
}: AppShellProps) {
  const { t } = useI18n();
  const [terminalOpen, setTerminalOpen] = useState(initialTerminalOpen);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const store = useOptionalWorkbookStore();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (store !== undefined && handleHistoryKey(event, store)) return;
      if (!isTerminalShortcut(event)) return;
      event.preventDefault();
      setTerminalOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [store]);

  return (
    <>
      <a className="skip-link" href={`#${MAIN_ID}`}>
        {t('app.skipToMain')}
      </a>
      <TopBar
        onOpenSettings={() => {
          setSettingsOpen(true);
        }}
      />
      <div className="workspace">
        <LeftPanel />
        <main className="main-area" id={MAIN_ID} tabIndex={-1}>
          <h1 className="visually-hidden">{t('main.canvas.title')}</h1>
          <EmptyState message="main.canvas.empty" />
        </main>
      </div>
      <TerminalPanel
        open={terminalOpen}
        onToggle={() => {
          setTerminalOpen((open) => !open);
        }}
      />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        preferences={preferences}
        onPreferencesChange={onPreferencesChange}
      />
    </>
  );
}
