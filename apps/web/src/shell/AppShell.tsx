import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, type CanvasHandle } from '../canvas/Canvas.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Motion } from '../motion.js';
import type { Preferences } from '../preferences.js';
import { SchemaEditor } from '../schema-editor/SchemaEditor.js';
import {
  SchemaEditorOpenerProvider,
  useOptionalSchemaDrafts,
  type SchemaEditorOpener,
} from '../schema-editor/context.js';
import { draftKey } from '../schema-editor/drafts.js';
import type { OperationMaker } from '../table/commands.js';
import { EmptyState } from '../ui/states.js';
import { useOptionalWorkbookStore } from '../workbook/WorkbookProvider.js';
import { handleHistoryKey } from '../workbook/history-keys.js';
import { browserIdentity, browserIds } from '../workbook/identity.js';
import type { SaveStatus } from '../workbook/save-status.js';
import { LeftPanel } from './LeftPanel.js';
import { CANVAS_TAB, MainTabs, closeTab, openTab, type SchemaTab } from './MainTabs.js';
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
  /** Whether the workbook is saved on the server. */
  readonly saveStatus?: SaveStatus;
  /** With a server: the menu links back to the workbook list. */
  readonly showWorkbookList?: boolean;
  /** Whether the app animates, and why not (shown in settings). */
  readonly motion?: Motion;
}

const ANIMATING: Motion = { animate: true };

/**
 * Top bar, left panel, the main area and the collapsible terminal panel. The main area shows the
 * canvas, or a cell's schema editor full size (without the left panel), one tab each.
 */
export function AppShell({
  preferences,
  onPreferencesChange,
  initialTerminalOpen = true,
  maker = BROWSER_MAKER,
  onNewWorkbook,
  saveStatus,
  showWorkbookList = false,
  motion = ANIMATING,
}: AppShellProps) {
  const { t } = useI18n();
  const [terminalOpen, setTerminalOpen] = useState(initialTerminalOpen);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openTableId, setOpenTableId] = useState<string | undefined>(undefined);
  const canvasRef = useRef<CanvasHandle>(null);
  const store = useOptionalWorkbookStore();
  const drafts = useOptionalSchemaDrafts();
  const [tabs, setTabs] = useState<readonly SchemaTab[]>([]);
  const [active, setActive] = useState(CANVAS_TAB);
  // Tabs belong to one workbook: a new workbook starts with the canvas only.
  const [tabsStore, setTabsStore] = useState(store);
  if (tabsStore !== store) {
    setTabsStore(store);
    setTabs([]);
    setActive(CANVAS_TAB);
  }
  const opener = useMemo<SchemaEditorOpener>(
    () => ({
      open: (position) => {
        setTabs((current) => openTab(current, position));
        setActive(draftKey(position));
      },
    }),
    [],
  );
  const activeTab = tabs.find((tab) => tab.key === active);
  const editing = store !== undefined && drafts !== undefined ? activeTab : undefined;

  const onDensityChange = (density: Preferences['density']) => {
    onPreferencesChange({ ...preferences, density });
  };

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
        showWorkbookList={showWorkbookList}
      />
      <div className={editing === undefined ? 'workspace' : 'workspace workspace--full'}>
        {editing === undefined ? (
          <LeftPanel
            openTableId={openTableId}
            onOpenTable={(tableId) => {
              setOpenTableId(tableId);
              canvasRef.current?.zoomToTable(tableId);
            }}
            onLocate={(target) => {
              setActive(CANVAS_TAB);
              if (target.kind === 'table') canvasRef.current?.zoomToTable(target.tableId);
              else canvasRef.current?.selectPosition(target.tableId, target.rowId, target.columnId);
            }}
          />
        ) : null}
        <main className="main-area" id={MAIN_ID} tabIndex={-1}>
          <h1 className="visually-hidden">{t('main.canvas.title')}</h1>
          {store === undefined ? (
            <EmptyState message="main.canvas.empty" />
          ) : (
            <SchemaEditorOpenerProvider value={drafts === undefined ? undefined : opener}>
              {drafts === undefined || tabs.length === 0 ? null : (
                <MainTabs
                  tabs={tabs}
                  active={activeTab === undefined ? CANVAS_TAB : active}
                  drafts={drafts}
                  onSelect={setActive}
                  onClose={(key) => {
                    const next = closeTab(tabs, key, active);
                    setTabs(next.tabs);
                    setActive(next.active);
                  }}
                />
              )}
              <div className="main-view" hidden={editing !== undefined}>
                <Canvas
                  ref={canvasRef}
                  density={preferences.density}
                  onDensityChange={onDensityChange}
                  maker={maker}
                />
              </div>
              {editing === undefined ? null : (
                <SchemaEditor
                  key={editing.key}
                  position={editing.position}
                  split={editing.split}
                  onSplitChange={(split) => {
                    setTabs((current) =>
                      current.map((tab) => (tab.key === editing.key ? { ...tab, split } : tab)),
                    );
                  }}
                  density={preferences.density}
                  onDensityChange={onDensityChange}
                  maker={maker}
                />
              )}
            </SchemaEditorOpenerProvider>
          )}
        </main>
      </div>
      <TerminalPanel
        open={terminalOpen}
        onToggle={() => {
          setTerminalOpen((open) => !open);
        }}
        onSelectCell={(cellId) => {
          setActive(CANVAS_TAB);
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
