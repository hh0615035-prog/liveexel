import { useI18n } from '../i18n/I18nProvider.js';
import { DESIGN_PATH } from '../routes.js';
import { IconButton } from '../ui/IconButton.js';
import { Menu } from '../ui/Menu.js';
import { MenuIcon, SettingsIcon } from '../ui/icons.js';

export function TopBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useI18n();
  return (
    <header className="top-bar">
      <p className="top-bar__brand">{t('app.name')}</p>
      <span className="top-bar__workbook">{t('topBar.workbookName')}</span>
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
