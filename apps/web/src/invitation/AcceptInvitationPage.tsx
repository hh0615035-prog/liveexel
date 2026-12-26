// The page of an invitation link (P39): the signed-in person accepts the invitation to join a
// workspace, or puts it aside. Accepting moves their session to that workspace (the API sets a
// new session cookie), so the app then starts again there. The account's email address is shown,
// because only the invited address can accept.
import type { InvitationToken } from '@livetables/contracts';
import { useState } from 'react';
import type { ApiFailure } from '../api/failure.js';
import type { MembersApi } from '../api/members.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { useSessionState } from '../session/SessionProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { EmptyState } from '../ui/states.js';

export type AcceptState =
  | { readonly status: 'ready' }
  | { readonly status: 'accepting' }
  | { readonly status: 'error'; readonly error: ApiFailure };

export interface AcceptInvitationViewProps {
  /** There is a token to accept (from the link, or kept while signing in). */
  readonly hasToken: boolean;
  /** The signed-in account's address. */
  readonly email: string | undefined;
  readonly state: AcceptState;
  readonly onAccept: () => void;
  /** Puts the invitation aside and goes to the workbooks. */
  readonly onDecline: () => void;
}

/** The invitation page, from its state (rendered without effects, so it is tested statically). */
export function AcceptInvitationView({
  hasToken,
  email,
  state,
  onAccept,
  onDecline,
}: AcceptInvitationViewProps) {
  const { t } = useI18n();
  return (
    <main className="invitation-page" id="main" tabIndex={-1}>
      <h1 className="invitation-page__title">{t('invitation.title')}</h1>
      {hasToken ? (
        <>
          <p className="invitation-page__intro">{t('invitation.intro')}</p>
          {email === undefined ? null : (
            <p className="invitation-page__intro">{t('invitation.signedInAs', { email })}</p>
          )}
          {state.status === 'error' ? (
            <div className="invitation-page__error" role="alert">
              <ErrorMessage error={state.error} />
            </div>
          ) : null}
          <div className="invitation-page__actions">
            <Button variant="primary" disabled={state.status === 'accepting'} onClick={onAccept}>
              {t(state.status === 'accepting' ? 'invitation.accepting' : 'invitation.accept')}
            </Button>
            <Button disabled={state.status === 'accepting'} onClick={onDecline}>
              {t('invitation.decline')}
            </Button>
          </div>
        </>
      ) : (
        <EmptyState message="invitation.missing" description="invitation.missingHint">
          <Button onClick={onDecline}>{t('invitation.toWorkbooks')}</Button>
        </EmptyState>
      )}
    </main>
  );
}

export interface AcceptInvitationPageProps {
  readonly api: MembersApi;
  readonly token: InvitationToken | undefined;
  /** Forgets the pending token. */
  readonly forget: () => void;
  /** Goes to another page (a full page load in the browser). */
  readonly navigate: (path: string) => void;
}

/** The invitation page for the signed-in person. */
export function AcceptInvitationPage({ api, token, forget, navigate }: AcceptInvitationPageProps) {
  const session = useSessionState();
  const email = session?.status === 'signedIn' ? session.current.user.email : undefined;
  const [state, setState] = useState<AcceptState>({ status: 'ready' });
  const toWorkbooks = () => {
    forget();
    navigate('/');
  };
  const accept = () => {
    if (token === undefined || state.status === 'accepting') return;
    setState({ status: 'accepting' });
    void api.accept(token).then((result) => {
      if (result.ok) {
        // The session works in the invitation's workspace now: start the app again there.
        toWorkbooks();
        return;
      }
      setState({ status: 'error', error: result.error });
    });
  };
  return (
    <AcceptInvitationView
      hasToken={token !== undefined}
      email={email}
      state={state}
      onAccept={accept}
      onDecline={toWorkbooks}
    />
  );
}
