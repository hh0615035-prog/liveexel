import { useI18n } from '../i18n/I18nProvider.js';

/**
 * The operator's notice that the service is degraded, on every page while it is set. The text
 * comes from the server as plain text (written by the operator, in their language) and is shown
 * as text, never as markup.
 */
export function DegradationBanner({ text }: { readonly text: string | null }) {
  const { t } = useI18n();
  if (text === null) return null;
  return (
    <div className="degradation-banner" role="status" aria-label={t('degradationBanner.label')}>
      {text}
    </div>
  );
}
