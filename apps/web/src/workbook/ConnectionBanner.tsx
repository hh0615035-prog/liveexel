import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';

/** "No connection": changes are kept on this device; "Try now" sends them at once. */
export function ConnectionBanner({ onRetry }: { readonly onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="connection-banner" role="status">
      <p className="connection-banner__text">{t('connection.offline')}</p>
      <Button onClick={onRetry}>{t('connection.retry')}</Button>
    </div>
  );
}
