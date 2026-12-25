// Shown when the server did not take the user's changes: someone else saved first (a conflict),
// or the changes were refused. Sending has stopped; the user reloads the saved version or keeps
// theirs as a new workbook. It cannot be dismissed, since editing on would save nothing.
import * as RadixDialog from '@radix-ui/react-dialog';
import type { ApiFailure } from '../api/failure.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';

export type SyncProblem =
  { readonly kind: 'conflict' } | { readonly kind: 'rejected'; readonly error: ApiFailure };

export interface SyncProblemDialogProps {
  readonly problem: SyncProblem;
  /** A reload or copy on its way: the buttons wait for it. */
  readonly busy: boolean;
  /** Why keeping the copy failed. */
  readonly copyError?: ApiFailure | undefined;
  readonly onReload: () => void;
  readonly onKeepCopy: () => void;
}

/** The dialog's title and description for a problem. */
export const syncProblemText = (
  problem: SyncProblem,
): { readonly title: MessageKey; readonly description: MessageKey } =>
  problem.kind === 'conflict'
    ? { title: 'sync.conflict.title', description: 'sync.conflict.description' }
    : { title: 'sync.rejected.title', description: 'sync.rejected.description' };

const keepOpen = (event: Event) => {
  event.preventDefault();
};

export function SyncProblemDialog({
  problem,
  busy,
  copyError,
  onReload,
  onKeepCopy,
}: SyncProblemDialogProps) {
  const { t } = useI18n();
  const text = syncProblemText(problem);
  return (
    <RadixDialog.Root open>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="dialog__overlay" />
        <RadixDialog.Content
          className="dialog__content"
          role="alertdialog"
          onEscapeKeyDown={keepOpen}
          onPointerDownOutside={keepOpen}
          onInteractOutside={keepOpen}
        >
          <RadixDialog.Title className="dialog__title">{t(text.title)}</RadixDialog.Title>
          <RadixDialog.Description className="dialog__description">
            {t(text.description)}
          </RadixDialog.Description>
          {problem.kind === 'rejected' ? <ErrorMessage error={problem.error} /> : null}
          {copyError === undefined ? null : (
            <div role="alert">
              <ErrorMessage error={copyError} />
            </div>
          )}
          <div className="dialog__footer">
            <Button disabled={busy} onClick={onKeepCopy}>
              {t('sync.copy')}
            </Button>
            <Button variant="primary" disabled={busy} onClick={onReload}>
              {t('sync.reload')}
            </Button>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
