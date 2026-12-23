import { useEffect, useRef, useState } from 'react';
import { Canvas, type CanvasHandle } from '../canvas/Canvas.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Motion } from '../motion.js';
import type { Preferences } from '../preferences.js';
import type { OperationMaker } from '../table/commands.js';
import { EmptyState } from '../ui/states.js';
import { useOptionalWorkbookStore } from '../workbook/WorkbookProvider.js';
import { handleHistoryKey } from '../workbook/history-keys.js';
import { browserIdentity, browserIds } from '../workbook/identity.js';
import type { SaveStatus } from '../workbook/persistence.js';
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
  /** IDs and timestamps of the operations the canvas and the table views make. */
  readonly maker?: OperationMaker;
  /** Replaces the workbook with a new, empty one (after the user confirms). */
  readonly onNewWorkbook?: () => void;
  /** Whether the workbook is saved in the browser. */
  readonly saveStatus?: SaveStatus;
  /** Whether the app animates, and why not (shown in settings). */
  readonly motion?: Motion;
}

const ANIMATING: Motion = { animate: true };

/** Top bar, left panel, the canvas and the collapsible terminal panel. */
export function AppShell({
  preferences,
  onPreferencesChange,
  initialTerminalOpen = true,
  maker = BROWSER_MAKER,
  onNewWorkbook,
  saveStatus,
  motion = ANIMATING,
}: AppShellProps) {
  const { t } = useI18n();
  const [terminalOpen, setTerminalOpen] = useState(initialTerminalOpen);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openTableId, setOpenTableId] = useState<string | undefined>(undefined);
  const canvasRef = useRef<CanvasHandle>(null);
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
        {...(onNewWorkbook === undefined ? {} : { onNewWorkbook })}
        {...(saveStatus === undefined ? {} : { saveStatus })}
      />
      <div className="workspace">
        <LeftPanel
          openTableId={openTableId}
          onOpenTable={(tableId) => {
            setOpenTableId(tableId);
            canvasRef.current?.zoomToTable(tableId);
          }}
        />
        <main className="main-area" id={MAIN_ID} tabIndex={-1}>
          <h1 className="visually-hidden">{t('main.canvas.title')}</h1>
          {store === undefined ? (
            <EmptyState message="main.canvas.empty" />
          ) : (
            <Canvas
              ref={canvasRef}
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
        onSelectCell={(cellId) => {
          canvasRef.current?.selectCell(cellId);
        }}
      />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        preferences={preferences}
        onPreferencesChange={onPreferencesChange}
        motion={motion}
      />
    </>
  );
}
