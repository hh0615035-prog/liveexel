import type { DevLoginRequest } from '@livetables/contracts';
import { useId, useState } from 'react';
import type { ApiFailure } from '../api/failure.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextField } from '../ui/Field.js';
import { devLoginInput, type DevLoginInput } from './login-form.js';

export interface LoginPageProps {
  /** The API's single sign-on start; a plain link, so the browser goes there and comes back. */
  readonly loginUrl: string;
  /** Shows the development login form. */
  readonly devLogin: boolean;
  /** A sign-in is on its way: the form waits. */
  readonly pending: boolean;
  /** Why the last sign-in was refused, or why the session ended. */
  readonly error?: ApiFailure | undefined;
  readonly onDevLogin: (request: DevLoginRequest) => void;
}

type InvalidInput = Extract<DevLoginInput, { ok: false }>;

/**
 * The page shown without a session: sign in with single sign-on (two-factor authentication is
 * up to the identity provider), or, in development builds, with an email address only.
 */
export function LoginPage({ loginUrl, devLogin, pending, error, onDevLogin }: LoginPageProps) {
  const { t } = useI18n();
  const titleId = useId();
  const devTitleId = useId();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [invalid, setInvalid] = useState<InvalidInput | undefined>(undefined);
  const fieldError = (field: InvalidInput['field']) =>
    invalid?.field === field ? t(invalid.message, invalid.params) : undefined;

  return (
    <main className="session-screen login" id="main" tabIndex={-1} aria-labelledby={titleId}>
      <div className="login__panel">
        <p className="login__brand">{t('app.name')}</p>
        <h1 className="login__title" id={titleId}>
          {t('login.title')}
        </h1>
        <p className="login__intro">{t('login.intro')}</p>
        {error === undefined ? null : (
          <div className="login__error" role="alert">
            <ErrorMessage error={error} />
          </div>
        )}
        <a className="button button--primary login__sso" href={loginUrl}>
          {t('login.sso')}
        </a>
        <p className="login__note">{t('login.twoFactor')}</p>
        {devLogin ? (
          <form
            className="login__dev"
            aria-labelledby={devTitleId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const input = devLoginInput(email, displayName);
              if (!input.ok) {
                setInvalid(input);
                return;
              }
              setInvalid(undefined);
              onDevLogin(input.request);
            }}
          >
            <h2 className="login__dev-title" id={devTitleId}>
              {t('login.dev.title')}
            </h2>
            <p className="login__warning">{t('login.dev.warning')}</p>
            <TextField
              label={t('login.dev.email')}
              type="email"
              autoComplete="email"
              value={email}
              onChange={setEmail}
              error={fieldError('email')}
            />
            <TextField
              label={t('login.dev.displayName')}
              autoComplete="name"
              value={displayName}
              onChange={setDisplayName}
              error={fieldError('displayName')}
            />
            <Button type="submit" disabled={pending}>
              {t(pending ? 'login.dev.signingIn' : 'login.dev.submit')}
            </Button>
          </form>
        ) : null}
      </div>
    </main>
  );
}
