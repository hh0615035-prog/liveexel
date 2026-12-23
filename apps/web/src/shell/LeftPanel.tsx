import { useI18n } from '../i18n/I18nProvider.js';
import { Tabs } from '../ui/Tabs.js';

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
            content: <p className="empty-state">{t('leftPanel.tables.empty')}</p>,
          },
          {
            value: 'blocks',
            label: t('leftPanel.tabs.blocks'),
            content: <p className="empty-state">{t('leftPanel.blocks.empty')}</p>,
          },
        ]}
      />
    </aside>
  );
}
