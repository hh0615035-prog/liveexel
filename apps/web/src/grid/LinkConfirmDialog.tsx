import { useI18n } from '../i18n/I18nProvider.js';
import { Dialog } from '../ui/Dialog.js';
import { ExternalLink } from '../ui/ExternalLink.js';

/**
 * Asks before opening a link from a cell. Shows the full address (international hosts in
 * punycode, so look-alike letters stand out); the link opens in a new tab with
 * rel="noopener noreferrer", so the other site gets no handle on this page and no referrer.
 */
export function LinkConfirmDialog({
  href,
  onClose,
}: {
  /** The address to open (an http or https URL from `safeHref`); undefined: closed. */
  readonly href: string | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open={href !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('link.confirm.title')}
      description={t('link.confirm.description')}
      closeLabel={t('link.confirm.cancel')}
      closeVariant="secondary"
    >
      {href === undefined ? null : (
        <>
          <p className="link-confirm__address">
            <code>{href}</code>
          </p>
          <ExternalLink
            className="button button--primary link-confirm__open"
            href={href}
            onClick={onClose}
          >
            {t('link.confirm.open')}
          </ExternalLink>
        </>
      )}
    </Dialog>
  );
}
