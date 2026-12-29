import { useI18n } from '../i18n/I18nProvider.js';
import { WorkbookReview } from '../review/ReviewPanel.js';
import type { ReviewTarget } from '../review/entries.js';
import { latestVersion } from '../schema-editor/custom-blocks.js';
import { Tabs } from '../ui/Tabs.js';
import { EmptyState } from '../ui/states.js';
import { useOptionalWorkbookStore, useWorkbook } from '../workbook/WorkbookProvider.js';
import { selectCustomBlocks, selectTables } from '../workbook/selectors.js';

export interface LeftPanelProps {
  /** The table picked last (the canvas zoomed to it); none at first. */
  readonly openTableId?: string | undefined;
  readonly onOpenTable?: (tableId: string) => void;
  /** Shows a reviewed change on the canvas. */
  readonly onLocate?: (target: ReviewTarget) => void;
}

/** The loaded workbook's tables, as buttons that show them on the canvas. */
function TableList({ openTableId, onOpenTable }: LeftPanelProps) {
  const { t } = useI18n();
  const tables = useWorkbook(selectTables);
  if (tables.length === 0) return <EmptyState message="leftPanel.tables.empty" />;
  return (
    <ul className="table-list" aria-label={t('leftPanel.tables.list')}>
      {tables.map((table) => (
        <li key={table.id}>
          <button
            type="button"
            className="table-list__item"
            aria-current={table.id === openTableId ? 'true' : undefined}
            onClick={() => {
              onOpenTable?.(table.id);
            }}
          >
            {table.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The workbook's custom blocks and their latest versions (the schema editor adds and edits them). */
export function BlockList() {
  const { t } = useI18n();
  const blocks = useWorkbook(selectCustomBlocks);
  if (blocks.length === 0) return <EmptyState message="leftPanel.blocks.empty" />;
  return (
    <ul className="block-list" aria-label={t('leftPanel.blocks.list')}>
      {blocks.map((block) => (
        <li key={block.id}>
          <span className="block-list__name">{block.name}</span>
          <span className="block-list__version">
            {t('schema.blockInfo.custom', { version: latestVersion(block) })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The workbook's tables, custom blocks and the changes made since it was opened. */
export function LeftPanel({ openTableId, onOpenTable, onLocate }: LeftPanelProps) {
  const { t } = useI18n();
  const store = useOptionalWorkbookStore();
  return (
    <aside className="left-panel" aria-label={t('leftPanel.label')}>
      <Tabs
        label={t('leftPanel.tabs.label')}
        tabs={[
          {
            value: 'tables',
            label: t('leftPanel.tabs.tables'),
            content:
              store === undefined ? (
                <EmptyState message="leftPanel.tables.empty" />
              ) : (
                <TableList
                  openTableId={openTableId}
                  {...(onOpenTable === undefined ? {} : { onOpenTable })}
                />
              ),
          },
          {
            value: 'blocks',
            label: t('leftPanel.tabs.blocks'),
            content:
              store === undefined ? <EmptyState message="leftPanel.blocks.empty" /> : <BlockList />,
          },
          {
            value: 'review',
            label: t('leftPanel.tabs.review'),
            content:
              store === undefined ? (
                <EmptyState message="review.empty" />
              ) : (
                <WorkbookReview onLocate={onLocate} />
              ),
          },
        ]}
      />
    </aside>
  );
}
