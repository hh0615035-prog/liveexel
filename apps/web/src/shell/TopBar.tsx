import { useI18n } from '../i18n/I18nProvider.js';
import { DESIGN_PATH } from '../routes.js';
import { IconButton } from '../ui/IconButton.js';
import { Menu } from '../ui/Menu.js';
import { MenuIcon, SettingsIcon } from '../ui/icons.js';
import { useOptionalWorkbookStore, useWorkbook } from '../workbook/WorkbookProvider.js';
import { selectWorkbookName } from '../workbook/selectors.js';

/** The loaded workbook's name (user data, shown as typed). */
function LoadedWorkbookName() {
  const name = useWorkbook(selectWorkbookName);
  return <span className="top-bar__workbook">{name}</span>;
}

export function TopBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useI18n();
  const store = useOptionalWorkbookStore();
  return (
    <header className="top-bar">
      <p className="top-bar__brand">{t('app.name')}</p>
      {store === undefined ? (
        <span className="top-bar__workbook">{t('topBar.workbookName')}</span>
      ) : (
        <LoadedWorkbookName />
      )}
      <div className="top-bar__actions">
        <IconButton label={t('topBar.settings')} icon={<SettingsIcon />} onClick={onOpenSettings} />
        <Menu
          trigger={<IconButton label={t('topBar.menu')} icon={<MenuIcon />} />}
          items={[
            { id: 'settings', label: t('menu.settings'), onSelect: onOpenSettings },
            { id: 'design', label: t('menu.designSystem'), href: DESIGN_PATH },
          ]}
        />
      </div>
    </header>
  );
}
