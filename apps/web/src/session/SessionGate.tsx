import type { ReactNode } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { ErrorState, LoadingState } from '../ui/states.js';
import { LoginPage } from './LoginPage.js';
import { useOptionalSession, useSessionState } from './SessionProvider.js';

/**
 * Shows `children` (the app) only with a session: while the API is asked, a loading state; when
 * it cannot answer, the error with "Try again"; without a session, the login page. Without
 * sign-in (no SessionProvider), the app shows as it is.
 */
export function SessionGate({ children }: { readonly children: ReactNode }) {
  const { t } = useI18n();
  const setup = useOptionalSession();
  const state = useSessionState();
  if (setup === undefined || state === undefined) return <>{children}</>;
  const { store } = setup;

  switch (state.status) {
    case 'checking':
      return (
        <main className="session-screen" id="main" tabIndex={-1}>
          <LoadingState message="session.checking" />
        </main>
      );
    case 'unavailable':
      return (
        <main className="session-screen" id="main" tabIndex={-1}>
          <ErrorState
            error={state.error}
            onRetry={() => {
              void store.refresh();
            }}
          />
        </main>
      );
    case 'signedOut':
      return (
        <LoginPage
          loginUrl={setup.loginUrl}
          devLogin={setup.devLogin}
          pending={state.pending}
          error={state.error}
          onDevLogin={(request) => {
            void store.devLogin(request);
          }}
        />
      );
    case 'signedIn':
      return (
        <>
          {children}
          {state.error === undefined ? null : (
            <div className="session-alert" role="alert">
              <ErrorMessage error={state.error} />
              <Button onClick={store.dismissError}>{t('session.dismiss')}</Button>
            </div>
          )}
        </>
      );
  }
}
