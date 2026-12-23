import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Density, Preferences } from '../preferences.js';
import type { OperationMaker } from '../table/commands.js';
import { TableView } from '../table/TableView.js';
import { EmptyState } from '../ui/states.js';
import { useOptionalWorkbookStore, useWorkbook } from '../workbook/WorkbookProvider.js';
import { handleHistoryKey } from '../workbook/history-keys.js';
import { browserIdentity, browserIds } from '../workbook/identity.js';
import { selectTables } from '../workbook/selectors.js';
import { LeftPanel } from './LeftPanel.js';
import { SettingsDialog } from './SettingsDialog.js';
import { TerminalPanel } from './TerminalPanel.js';
import { TopBar } from './TopBar.js';
import { isTerminalShortcut } from './shortcuts.js';

export const MAIN_ID = 'main';

const BROWSER_MAKER: OperationMaker = { identity: browserIdentity, newId: browserIds };

export interface AppShellProps {
  readonly preferences: Preferences;
  readonly onPreferencesChange: (preferences: Preferences) => void;
  readonly initialTerminalOpen?: boolean;
  /** IDs and timestamps of the operations the table view makes. */
  readonly maker?: OperationMaker;
}

/** The open table of the loaded workbook (the first one until another is picked). */
function OpenTable({
  tableId,
  density,
  onDensityChange,
  maker,
}: {
  readonly tableId: string | undefined;
  readonly density: Density;
  readonly onDensityChange: (density: Density) => void;
  readonly maker: OperationMaker;
}) {
  const tables = useWorkbook(selectTables);
  const table = tables.find((candidate) => candidate.id === tableId) ?? tables[0];
  if (table === undefined) return <EmptyState message="main.canvas.empty" />;
  return (
    <TableView
      key={table.id}
      table={table}
      density={density}
      onDensityChange={onDensityChange}
      maker={maker}
    />
  );
}

/** Top bar, left panel, main area and the collapsible terminal panel. */
export function AppShell({
  preferences,
  onPreferencesChange,
  initialTerminalOpen = true,
  maker = BROWSER_MAKER,
}: AppShellProps) {
  const { t } = useI18n();
  const [terminalOpen, setTerminalOpen] = useState(initialTerminalOpen);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openTableId, setOpenTableId] = useState<string | undefined>(undefined);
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
        <LeftPanel openTableId={openTableId} onOpenTable={setOpenTableId} />
        <main className="main-area" id={MAIN_ID} tabIndex={-1}>
          <h1 className="visually-hidden">{t('main.canvas.title')}</h1>
          {store === undefined ? (
            <EmptyState message="main.canvas.empty" />
          ) : (
            <OpenTable
              tableId={openTableId}
              density={preferences.density}
              onDensityChange={(density) => {
                onPreferencesChange({ ...preferences, density });
              }}
              maker={maker}
            />
          )}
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
