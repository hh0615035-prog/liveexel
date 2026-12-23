// The tabs of the main area: the canvas, and one schema editor per cell opened from a table. A
// tab marks unsaved schema changes in words. Closing a tab keeps its draft: reopening the cell's
// schema shows it again.
import { positionLabel, type CellPosition } from '../canvas/flow.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Translate } from '../i18n/translate.js';
import { useDrafts } from '../schema-editor/context.js';
import { draftKey, entryOf, type SchemaDrafts } from '../schema-editor/drafts.js';
import { IconButton } from '../ui/IconButton.js';
import { CloseIcon } from '../ui/icons.js';
import { useWorkbook } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';

/** The canvas's tab key (schema tabs use their draft key, which always has two colons). */
export const CANVAS_TAB = 'canvas';

export interface SchemaTab {
  readonly key: string;
  readonly position: CellPosition;
  /** Whether the table shows beside the schema. */
  readonly split: boolean;
}

/** The tabs with the cell's schema tab added at the end, unless it is open already. */
export const openTab = (tabs: readonly SchemaTab[], position: CellPosition): SchemaTab[] => {
  const key = draftKey(position);
  return tabs.some((tab) => tab.key === key)
    ? [...tabs]
    : [...tabs, { key, position, split: false }];
};

/** The tabs without one, and the tab shown next: the one before it when it was shown. */
export const closeTab = (
  tabs: readonly SchemaTab[],
  key: string,
  active: string,
): { readonly tabs: SchemaTab[]; readonly active: string } => {
  const index = tabs.findIndex((tab) => tab.key === key);
  const rest = tabs.filter((tab) => tab.key !== key);
  if (active !== key) return { tabs: rest, active };
  return { tabs: rest, active: rest[index - 1]?.key ?? CANVAS_TAB };
};

/** A schema tab's label, marked when it has unsaved changes. */
export const tabLabel = (label: string | undefined, unsaved: boolean, t: Translate): string => {
  const tab = t('mainTabs.schema', { cell: label ?? t('flow.deletedCell') });
  return unsaved ? t('mainTabs.unsaved', { tab }) : tab;
};

export interface MainTabsProps {
  readonly tabs: readonly SchemaTab[];
  readonly active: string;
  readonly drafts: SchemaDrafts;
  readonly onSelect: (key: string) => void;
  readonly onClose: (key: string) => void;
}

export function MainTabs({ tabs, active, drafts, onSelect, onClose }: MainTabsProps) {
  const { t } = useI18n();
  const workbook = useWorkbook(selectWorkbook);
  const state = useDrafts(drafts, (current) => current);
  const tab = (key: string, label: string, close: boolean) => (
    <li key={key} className="main-tabs__item">
      <button
        type="button"
        className="main-tabs__tab"
        aria-current={key === active ? 'page' : undefined}
        onClick={() => {
          onSelect(key);
        }}
      >
        {label}
      </button>
      {close ? (
        <IconButton
          className="main-tabs__close"
          label={t('mainTabs.close', { tab: label })}
          icon={<CloseIcon />}
          onClick={() => {
            onClose(key);
          }}
        />
      ) : null}
    </li>
  );
  return (
    <nav className="main-tabs" aria-label={t('mainTabs.label')}>
      <ul className="main-tabs__list">
        {tab(CANVAS_TAB, t('mainTabs.canvas'), false)}
        {tabs.map((schemaTab) =>
          tab(
            schemaTab.key,
            tabLabel(
              positionLabel(workbook, schemaTab.position, t),
              entryOf(state, schemaTab.key).draft !== undefined,
              t,
            ),
            true,
          ),
        )}
      </ul>
    </nav>
  );
}
