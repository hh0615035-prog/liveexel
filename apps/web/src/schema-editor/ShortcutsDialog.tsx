// The schema editor's shortcut list ("?" opens it).
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { Dialog } from '../ui/Dialog.js';
import { SHORTCUT_KEYS, type ShortcutName } from './shortcuts.js';

const SHORTCUT_TEXT: Readonly<Record<ShortcutName, MessageKey>> = {
  search: 'schema.shortcuts.search',
  run: 'schema.shortcuts.run',
  help: 'schema.shortcuts.help',
  delete: 'schema.shortcuts.delete',
  undo: 'schema.shortcuts.undo',
  redo: 'schema.shortcuts.redo',
};

/** The shortcuts in list order. */
export const SHORTCUT_ORDER: readonly ShortcutName[] = [
  'search',
  'run',
  'help',
  'delete',
  'undo',
  'redo',
];

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      title={t('schema.shortcuts.title')}
      description={t('schema.shortcuts.description')}
      closeLabel={t('schema.shortcuts.close')}
      open={open}
      onOpenChange={onOpenChange}
    >
      <ShortcutList />
    </Dialog>
  );
}

export function ShortcutList() {
  const { t } = useI18n();
  return (
    <dl className="shortcut-list">
      {SHORTCUT_ORDER.map((name) => (
        <div key={name} className="shortcut-list__item">
          <dt>
            {SHORTCUT_KEYS[name].map((key, index) => (
              <span key={key}>
                {index === 0 ? null : '+'}
                <kbd>{key}</kbd>
              </span>
            ))}
          </dt>
          <dd>{t(SHORTCUT_TEXT[name])}</dd>
        </div>
      ))}
    </dl>
  );
}
