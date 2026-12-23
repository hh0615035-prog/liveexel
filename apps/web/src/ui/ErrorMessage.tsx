import { useState } from 'react';
import {
  browserClipboard,
  copyText,
  type CopyResult,
  type TextClipboard,
} from '../errors/clipboard.js';
import { describeError } from '../errors/describe-error.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from './Button.js';

export interface ErrorMessageProps {
  /** An ApiError, an error envelope, or anything a failed request produced. */
  readonly error: unknown;
  /** Where "Copy request ID" writes; the browser clipboard by default. */
  readonly clipboard?: TextClipboard | undefined;
}

/**
 * A failure in words: what happened and what to do, translated, with the request ID and a
 * button that copies it for support. Raw error data is never shown.
 */
export function ErrorMessage({ error, clipboard = browserClipboard() }: ErrorMessageProps) {
  const { t } = useI18n();
  const [copy, setCopy] = useState<CopyResult | undefined>(undefined);
  const described = describeError(error);
  const { requestId } = described;

  return (
    <div className="error-message">
      <p className="error-message__title">{t(described.message, described.params)}</p>
      <p className="error-message__action">{t(described.action, described.params)}</p>
      {requestId === undefined ? null : (
        <div className="error-message__request">
          <span>
            {t('error.requestId')} <code className="error-message__id">{requestId}</code>
          </span>
          <Button
            onClick={() => {
              void copyText(requestId, clipboard).then(setCopy);
            }}
          >
            {t('error.copyRequestId')}
          </Button>
          <span className="error-message__copy-status" role="status">
            {copy === undefined ? '' : t(copy === 'copied' ? 'error.copied' : 'error.copyFailed')}
          </span>
        </div>
      )}
    </div>
  );
}
