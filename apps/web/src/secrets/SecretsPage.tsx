// The workspace's secrets (main menu → Secrets): API keys and passwords that blocks use, listed by
// name with when they were added and last used. Admins add one (name and value), replace its
// value, or delete it. A value is typed into a password field, sent to the server once and then
// cleared: it is never shown again, here or anywhere. Names are user data and shown as typed.
import {
  SecretName,
  maxNameLength,
  maxSecretValueLength,
  type SecretSummary,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Translate } from '../i18n/translate.js';
import { useSessionState } from '../session/SessionProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { EmptyState, ErrorState, LoadingState } from '../ui/states.js';
import type { SecretListState, SecretListStore } from './secret-list.js';

export const SECRETS_MAIN_ID = 'main';

export interface SecretsViewProps {
  readonly state: SecretListState;
  /** Admins add, replace and delete secrets. */
  readonly canEdit: boolean;
  readonly onRetry: () => void;
  readonly onCreate: () => void;
  readonly onReplace: (secret: SecretSummary) => void;
  readonly onDelete: (secret: SecretSummary) => void;
  readonly onDismissError: () => void;
}

function SecretRow({
  secret,
  canEdit,
  busy,
  onReplace,
  onDelete,
}: {
  readonly secret: SecretSummary;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onReplace: (secret: SecretSummary) => void;
  readonly onDelete: (secret: SecretSummary) => void;
}) {
  const { t, locale } = useI18n();
  const date = (iso: string) => formatDateTime(localeRulesOf(locale), iso, 'datetime');
  return (
    <li className="secret-list__item">
      <span className="secret-list__name">{secret.name}</span>
      <span className="secret-list__meta">
        {t('secrets.created', { date: date(secret.createdAt) })}
      </span>
      <span className="secret-list__meta">
        {secret.lastUsedAt === null
          ? t('secrets.neverUsed')
          : t('secrets.lastUsed', { date: date(secret.lastUsedAt) })}
      </span>
      {canEdit ? (
        <span className="secret-list__actions">
          <Button
            disabled={busy}
            onClick={() => {
              onReplace(secret);
            }}
          >
            {t('secrets.replace', { name: secret.name })}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              onDelete(secret);
            }}
          >
            {t('secrets.delete', { name: secret.name })}
          </Button>
        </span>
      ) : null}
    </li>
  );
}

/** The Secrets screen, from its state (rendered without effects, so it is tested statically). */
export function SecretsView({
  state,
  canEdit,
  onRetry,
  onCreate,
  onReplace,
  onDelete,
  onDismissError,
}: SecretsViewProps) {
  const { t } = useI18n();
  const { list, busy, error } = state;
  return (
    <main className="secret-list" id={SECRETS_MAIN_ID} tabIndex={-1}>
      <header className="secret-list__header">
        <h1 className="secret-list__title">{t('secrets.title')}</h1>
        <p className="secret-list__intro">{t('secrets.intro')}</p>
        {canEdit ? (
          <Button variant="primary" disabled={busy} onClick={onCreate}>
            {t('secrets.create')}
          </Button>
        ) : (
          <p className="secret-list__intro">{t('secrets.adminsOnly')}</p>
        )}
      </header>
      {error === undefined ? null : (
        <div className="secret-list__error" role="alert">
          <ErrorMessage error={error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      {list.status === 'loading' ? <LoadingState message="secrets.loading" /> : null}
      {list.status === 'error' ? <ErrorState error={list.error} onRetry={onRetry} /> : null}
      {list.status === 'ready' && list.data.length === 0 ? (
        <EmptyState
          message="secrets.empty"
          {...(canEdit ? { description: 'secrets.emptyHint' as const } : {})}
        />
      ) : null}
      {list.status === 'ready' && list.data.length > 0 ? (
        <ul className="secret-list__items">
          {list.data.map((secret) => (
            <SecretRow
              key={secret.id}
              secret={secret}
              canEdit={canEdit}
              busy={busy}
              onReplace={onReplace}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
    </main>
  );
}

/** Why a typed name cannot be sent; undefined when it can. */
export const secretNameProblem = (name: string, t: Translate): string | undefined => {
  if (name.trim() === '') return t('secrets.nameRequired');
  return SecretName.safeParse(name).success
    ? undefined
    : t('secrets.tooLong', { max: maxNameLength });
};

/** Why a typed value cannot be sent; undefined when it can. */
export const secretValueProblem = (value: string, t: Translate): string | undefined => {
  if (value === '') return t('secrets.valueRequired');
  return value.length > maxSecretValueLength
    ? t('secrets.tooLong', { max: maxSecretValueLength })
    : undefined;
};

/** The value field: masked, never filled in or remembered by the browser. */
function SecretValueField({
  value,
  error,
  autoFocus = false,
  onChange,
}: {
  readonly value: string;
  readonly error: string | undefined;
  readonly autoFocus?: boolean;
  readonly onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <TextField
      label={t('secrets.value')}
      type="password"
      autoComplete="new-password"
      autoFocus={autoFocus}
      value={value}
      onChange={onChange}
      error={error}
    />
  );
}

export interface SecretsPageProps {
  readonly store: SecretListStore;
}

/** The Secrets screen with its dialogs, for the signed-in member. */
export function SecretsPage({ store }: SecretsPageProps) {
  const { t } = useI18n();
  const session = useSessionState();
  const current = session?.status === 'signedIn' ? session.current : undefined;
  const state = useStore(store);
  const [creating, setCreating] = useState(false);
  const [replacing, setReplacing] = useState<SecretSummary | undefined>(undefined);
  const [deleting, setDeleting] = useState<SecretSummary | undefined>(undefined);
  const [name, setName] = useState('');
  // The typed value (masked): cleared when the server has stored it or a dialog closes.
  const [value, setValue] = useState('');
  const [problems, setProblems] = useState<{
    name?: string | undefined;
    value?: string | undefined;
  }>({});

  useEffect(() => {
    void store.refresh();
  }, [store]);

  const canEdit = current?.role === 'admin';
  const closeAll = () => {
    setCreating(false);
    setReplacing(undefined);
    setValue('');
    setProblems({});
  };
  const create = () => {
    const found = { name: secretNameProblem(name, t), value: secretValueProblem(value, t) };
    if (found.name !== undefined || found.value !== undefined) {
      setProblems(found);
      return;
    }
    void store.create(name.trim(), value).then((stored) => {
      if (stored) closeAll();
    });
  };
  const replace = (secret: SecretSummary) => {
    const problem = secretValueProblem(value, t);
    if (problem !== undefined) {
      setProblems({ value: problem });
      return;
    }
    void store.replace(secret.id, value).then((stored) => {
      if (stored) closeAll();
    });
  };

  return (
    <>
      <SecretsView
        state={state}
        canEdit={canEdit}
        onRetry={() => {
          void store.refresh();
        }}
        onCreate={() => {
          setName('');
          setValue('');
          setProblems({});
          store.dismissError();
          setCreating(true);
        }}
        onReplace={(secret) => {
          setValue('');
          setProblems({});
          store.dismissError();
          setReplacing(secret);
        }}
        onDelete={setDeleting}
        onDismissError={store.dismissError}
      />
      <FormDialog
        open={creating}
        onOpenChange={(open) => {
          if (!open) closeAll();
        }}
        title={t('secrets.create')}
        description={t('secrets.create.description')}
        submitLabel={t('secrets.create.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy}
        onSubmit={create}
      >
        <TextField
          label={t('secrets.name')}
          value={name}
          autoFocus
          autoComplete="off"
          onChange={(typed) => {
            setName(typed);
            setProblems((found) => ({ ...found, name: undefined }));
          }}
          error={problems.name}
        />
        <SecretValueField
          value={value}
          error={problems.value}
          onChange={(typed) => {
            setValue(typed);
            setProblems((found) => ({ ...found, value: undefined }));
          }}
        />
        {state.error === undefined ? null : <ErrorMessage error={state.error} />}
      </FormDialog>
      <FormDialog
        open={replacing !== undefined}
        onOpenChange={(open) => {
          if (!open) closeAll();
        }}
        title={t('secrets.replace.title')}
        description={t('secrets.replace.description', { name: replacing?.name ?? '' })}
        submitLabel={t('secrets.replace.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy}
        onSubmit={() => {
          if (replacing !== undefined) replace(replacing);
        }}
      >
        <SecretValueField
          value={value}
          error={problems.value}
          autoFocus
          onChange={(typed) => {
            setValue(typed);
            setProblems({});
          }}
        />
        {state.error === undefined ? null : <ErrorMessage error={state.error} />}
      </FormDialog>
      <FormDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title={t('secrets.delete.title')}
        description={t('secrets.delete.description', { name: deleting?.name ?? '' })}
        submitLabel={t('secrets.delete.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy}
        onSubmit={() => {
          if (deleting === undefined) return;
          const id = deleting.id;
          setDeleting(undefined);
          void store.remove(id);
        }}
      />
    </>
  );
}
