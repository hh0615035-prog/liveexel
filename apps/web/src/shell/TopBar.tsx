import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { DESIGN_PATH } from '../routes.js';
import { FormDialog } from '../ui/FormDialog.js';
import { IconButton } from '../ui/IconButton.js';
import { Menu, type MenuItem } from '../ui/Menu.js';
import { MenuIcon, SettingsIcon } from '../ui/icons.js';
import { useOptionalWorkbookStore, useWorkbook } from '../workbook/WorkbookProvider.js';
import type { SaveStatus } from '../workbook/persistence.js';
import { selectWorkbookName } from '../workbook/selectors.js';

const BYTES_PER_MEGABYTE = 1024 * 1024;

const SAVE_MESSAGES: Readonly<
  Record<Exclude<SaveStatus['kind'], 'idle' | 'tooLarge'>, MessageKey>
> = {
  saving: 'save.saving',
  saved: 'save.saved',
  failed: 'save.failed',
  unreadable: 'save.unreadable',
  unavailable: 'save.unavailable',
};

/** The save status in words; empty when there is nothing to say. */
export const saveStatusText = (status: SaveStatus, t: Translate): string => {
  switch (status.kind) {
    case 'idle':
      return '';
    case 'tooLarge':
      return t('save.tooLarge', { max: Math.round(status.maxBytes / BYTES_PER_MEGABYTE) });
    default:
      return t(SAVE_MESSAGES[status.kind]);
  }
};

/** Whether the status is a problem (shown as one, not only by colour). */
const isProblem = (status: SaveStatus): boolean =>
  status.kind !== 'idle' && status.kind !== 'saving' && status.kind !== 'saved';

/** The loaded workbook's name (user data, shown as typed). */
function LoadedWorkbookName() {
  const name = useWorkbook(selectWorkbookName);
  return <span className="top-bar__workbook">{name}</span>;
}

export interface TopBarProps {
  readonly onOpenSettings: () => void;
  /** Replaces the workbook with a new, empty one; the menu asks first. */
  readonly onNewWorkbook?: () => void;
  readonly saveStatus?: SaveStatus;
}

export function TopBar({ onOpenSettings, onNewWorkbook, saveStatus }: TopBarProps) {
  const { t } = useI18n();
  const store = useOptionalWorkbookStore();
  const [confirmNew, setConfirmNew] = useState(false);
  const items: MenuItem[] = [
    ...(onNewWorkbook === undefined
      ? []
      : [
          {
            id: 'new-workbook',
            label: t('menu.newWorkbook'),
            onSelect: () => {
              setConfirmNew(true);
            },
          },
        ]),
    { id: 'settings', label: t('menu.settings'), onSelect: onOpenSettings },
    { id: 'design', label: t('menu.designSystem'), href: DESIGN_PATH },
  ];
  const status = saveStatus === undefined ? '' : saveStatusText(saveStatus, t);
  return (
    <header className="top-bar">
      <p className="top-bar__brand">{t('app.name')}</p>
      {store === undefined ? (
        <span className="top-bar__workbook">{t('topBar.workbookName')}</span>
      ) : (
        <LoadedWorkbookName />
      )}
      <p
        className={
          saveStatus !== undefined && isProblem(saveStatus)
            ? 'top-bar__save top-bar__save--problem'
            : 'top-bar__save'
        }
        role="status"
      >
        {status}
      </p>
      <div className="top-bar__actions">
        <IconButton label={t('topBar.settings')} icon={<SettingsIcon />} onClick={onOpenSettings} />
        <Menu trigger={<IconButton label={t('topBar.menu')} icon={<MenuIcon />} />} items={items} />
      </div>
      {onNewWorkbook === undefined ? null : (
        <FormDialog
          open={confirmNew}
          onOpenChange={setConfirmNew}
          title={t('workbook.new.title')}
          description={t('workbook.new.description')}
          submitLabel={t('workbook.new.submit')}
          cancelLabel={t('dialog.cancel')}
          onSubmit={() => {
            setConfirmNew(false);
            onNewWorkbook();
          }}
        />
      )}
    </header>
  );
}
