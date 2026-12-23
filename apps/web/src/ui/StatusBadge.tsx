import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';

export const STATUSES = ['live', 'ok', 'warn', 'error'] as const;
export type Status = (typeof STATUSES)[number];

const LABELS: Readonly<Record<Status, MessageKey>> = {
  live: 'status.live',
  ok: 'status.ok',
  warn: 'status.warn',
  error: 'status.error',
};

/** A status with its color and its name: the color is never the only signal. */
export function StatusBadge({ status }: { status: Status }) {
  const { t } = useI18n();
  return (
    <span className={`status-badge status-badge--${status}`}>
      <span className="status-badge__mark" aria-hidden="true" />
      {t(LABELS[status])}
    </span>
  );
}
