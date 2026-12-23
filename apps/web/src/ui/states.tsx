// The three states every screen (and every panel that loads something) shows while it has no
// content to show: loading, empty, and error. Texts are message keys, so they are always
// translated (props are named `message`, not `title` or `label`, which the lint check reserves
// for literal text). StateView picks the right one from a screen's status.
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import type { TextClipboard } from '../errors/clipboard.js';
import { Button } from './Button.js';
import { ErrorMessage } from './ErrorMessage.js';

/** Something is on its way. Announced politely to screen readers. */
export function LoadingState({ message = 'states.loading' }: { message?: MessageKey }) {
  const { t } = useI18n();
  return (
    <div className="state state--loading" role="status">
      <span className="state__spinner" aria-hidden="true" />
      <span>{t(message)}</span>
    </div>
  );
}

export interface EmptyStateProps {
  /** What is missing, e.g. "No tables yet." */
  readonly message: MessageKey;
  /** How to add it, when that helps. */
  readonly description?: MessageKey;
  /** Actions such as an "Add table" button. */
  readonly children?: ReactNode;
}

/** Nothing to show yet: says what is missing and, optionally, how to add it. */
export function EmptyState({ message, description, children }: EmptyStateProps) {
  const { t } = useI18n();
  return (
    <div className="state state--empty">
      <p className="state__title">{t(message)}</p>
      {description === undefined ? null : <p className="state__description">{t(description)}</p>}
      {children}
    </div>
  );
}

export interface ErrorStateProps {
  /** An ApiError, an error envelope, or anything a failed request produced. */
  readonly error: unknown;
  /** Shows a "Try again" button. */
  readonly onRetry?: () => void;
  readonly clipboard?: TextClipboard | undefined;
}

/** Loading failed: the error in words (announced at once) and, optionally, a retry. */
export function ErrorState({ error, onRetry, clipboard }: ErrorStateProps) {
  const { t } = useI18n();
  return (
    <div className="state state--error" role="alert">
      <ErrorMessage error={error} clipboard={clipboard} />
      {onRetry === undefined ? null : <Button onClick={onRetry}>{t('states.retry')}</Button>}
    </div>
  );
}

/** Where a screen's content is: on its way, failed, or here. */
export type ScreenState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: unknown }
  | { readonly status: 'ready'; readonly data: T };

export interface StateViewProps<T> {
  readonly state: ScreenState<T>;
  /** The empty state, shown when the data is ready but `isEmpty` says there is nothing. */
  readonly empty: EmptyStateProps;
  readonly isEmpty: (data: T) => boolean;
  readonly onRetry?: () => void;
  readonly children: (data: T) => ReactNode;
}

/** Shows the loading, error or empty state, or the content once there is some. */
export function StateView<T>({ state, empty, isEmpty, onRetry, children }: StateViewProps<T>) {
  switch (state.status) {
    case 'loading':
      return <LoadingState />;
    case 'error':
      return <ErrorState error={state.error} {...(onRetry === undefined ? {} : { onRetry })} />;
    case 'ready':
      return isEmpty(state.data) ? <EmptyState {...empty} /> : <>{children(state.data)}</>;
  }
}
