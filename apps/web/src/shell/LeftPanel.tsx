import { useI18n } from '../i18n/I18nProvider.js';
import { Tabs } from '../ui/Tabs.js';
import { EmptyState } from '../ui/states.js';

/** The workbook's tables and custom blocks (empty until later steps fill them). */
export function LeftPanel() {
  const { t } = useI18n();
  return (
    <aside className="left-panel" aria-label={t('leftPanel.label')}>
      <Tabs
        label={t('leftPanel.tabs.label')}
        tabs={[
          {
            value: 'tables',
            label: t('leftPanel.tabs.tables'),
            content: <EmptyState message="leftPanel.tables.empty" />,
          },
          {
            value: 'blocks',
            label: t('leftPanel.tabs.blocks'),
            content: <EmptyState message="leftPanel.blocks.empty" />,
          },
        ]}
      />
    </aside>
  );
}
