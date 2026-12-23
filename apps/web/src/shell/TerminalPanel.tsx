import { useId } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { IconButton } from '../ui/IconButton.js';
import { ChevronIcon } from '../ui/icons.js';

export interface TerminalPanelProps {
  readonly open: boolean;
  readonly onToggle: () => void;
}

/**
 * The bottom terminal panel: run errors and messages will appear here (empty for now). Its
 * header stays visible when collapsed; the toggle says whether the body is expanded.
 */
export function TerminalPanel({ open, onToggle }: TerminalPanelProps) {
  const { t } = useI18n();
  const titleId = useId();
  const bodyId = useId();
  return (
    <section className="terminal" aria-labelledby={titleId}>
      <div className="terminal__header">
        <h2 className="terminal__title" id={titleId}>
          {t('terminal.title')}
        </h2>
        <IconButton
          label={t(open ? 'terminal.hide' : 'terminal.show')}
          icon={<ChevronIcon direction={open ? 'down' : 'up'} />}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        />
      </div>
      <div className="terminal__body" id={bodyId} role="log" hidden={!open}>
        <p className="empty-state">{t('terminal.empty')}</p>
      </div>
    </section>
  );
}
