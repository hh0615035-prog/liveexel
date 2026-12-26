// The workspace's members (main menu → Members, P39): every member with their role and status
// (active or blocked). Admins invite people by email address, change roles, block and unblock
// members, and see and revoke open invitations; members and viewers see the member list only.
// Every change asks first in a dialog; the API writes it to security_log. Names and addresses are
// user data and shown as typed (as text).
import {
  EmailAddress,
  Role,
  invitationExpiryHours,
  type IdempotencyKey,
  type InvitationSummary,
  type MemberInfo,
  type UserId,
} from '@livetables/contracts';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { MembersApi } from '../api/members.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { ROLE_LABELS } from '../session/account.js';
import { useSessionState } from '../session/SessionProvider.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { SelectField, TextField } from '../ui/Field.js';
import { FormDialog } from '../ui/FormDialog.js';
import { EmptyState, ErrorState, LoadingState } from '../ui/states.js';
import {
  createMemberListStore,
  type MemberListState,
  type MemberListStore,
} from './member-list.js';

export const MEMBERS_MAIN_ID = 'main';

const EMAIL_STATUS: Readonly<Record<InvitationSummary['emailStatus'], MessageKey>> = {
  pending: 'invitations.email.pending',
  sent: 'invitations.email.sent',
  failed: 'invitations.email.failed',
};

export interface MembersViewProps {
  readonly state: MemberListState;
  /** Admins invite, change roles, block and unblock, and revoke invitations. */
  readonly canEdit: boolean;
  /** The signed-in member: never offered blocking themselves. */
  readonly currentUserId: UserId | undefined;
  readonly onRetry: () => void;
  readonly onInvite: () => void;
  readonly onChangeRole: (member: MemberInfo) => void;
  readonly onSetBlocked: (member: MemberInfo, blocked: boolean) => void;
  readonly onRevoke: (invitation: InvitationSummary) => void;
  readonly onDismissError: () => void;
}

function MemberRow({
  member,
  isSelf,
  canEdit,
  busy,
  onChangeRole,
  onSetBlocked,
}: {
  readonly member: MemberInfo;
  readonly isSelf: boolean;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onChangeRole: (member: MemberInfo) => void;
  readonly onSetBlocked: (member: MemberInfo, blocked: boolean) => void;
}) {
  const { t } = useI18n();
  const name = member.displayName;
  return (
    <li className="member-list__item">
      <span className="member-list__name">
        {name}
        {isSelf ? <span className="member-list__self"> {t('members.you')}</span> : null}
      </span>
      <span className="member-list__meta">{t(ROLE_LABELS[member.role])}</span>
      <span
        className={
          member.blocked
            ? 'member-list__status member-list__status--blocked'
            : 'member-list__status'
        }
      >
        {t(member.blocked ? 'members.status.blocked' : 'members.status.active')}
      </span>
      {canEdit ? (
        <span className="member-list__actions">
          <Button
            disabled={busy}
            onClick={() => {
              onChangeRole(member);
            }}
          >
            {t('members.changeRole', { name })}
          </Button>
          {isSelf ? null : (
            <Button
              disabled={busy}
              onClick={() => {
                onSetBlocked(member, !member.blocked);
              }}
            >
              {t(member.blocked ? 'members.unblock' : 'members.block', { name })}
            </Button>
          )}
        </span>
      ) : null}
    </li>
  );
}

function InvitationRow({
  invitation,
  busy,
  onRevoke,
}: {
  readonly invitation: InvitationSummary;
  readonly busy: boolean;
  readonly onRevoke: (invitation: InvitationSummary) => void;
}) {
  const { t, locale } = useI18n();
  const date = formatDateTime(localeRulesOf(locale), invitation.expiresAt, 'datetime');
  return (
    <li className="member-list__item">
      <span className="member-list__name">{invitation.email}</span>
      <span className="member-list__meta">{t(ROLE_LABELS[invitation.role])}</span>
      <span
        className={
          invitation.status === 'expired'
            ? 'member-list__status member-list__status--blocked'
            : 'member-list__status'
        }
      >
        {invitation.status === 'expired'
          ? t('invitations.status.expired', { date })
          : t('invitations.status.pending', { date })}
      </span>
      <span className="member-list__meta">{t(EMAIL_STATUS[invitation.emailStatus])}</span>
      <span className="member-list__actions">
        <Button
          disabled={busy}
          onClick={() => {
            onRevoke(invitation);
          }}
        >
          {t('invitations.revoke', { email: invitation.email })}
        </Button>
      </span>
    </li>
  );
}

/** The members screen, from its state (rendered without effects, so it is tested statically). */
export function MembersView({
  state,
  canEdit,
  currentUserId,
  onRetry,
  onInvite,
  onChangeRole,
  onSetBlocked,
  onRevoke,
  onDismissError,
}: MembersViewProps) {
  const { t } = useI18n();
  const { members, invitations, busy, error } = state;
  return (
    <main className="member-list" id={MEMBERS_MAIN_ID} tabIndex={-1}>
      <header className="member-list__header">
        <h1 className="member-list__title">{t('members.title')}</h1>
        <p className="member-list__intro">{t('members.intro')}</p>
        {canEdit ? (
          <Button variant="primary" disabled={busy} onClick={onInvite}>
            {t('invitations.invite')}
          </Button>
        ) : (
          <p className="member-list__intro">{t('members.adminsOnly')}</p>
        )}
      </header>
      {error === undefined ? null : (
        <div className="member-list__error" role="alert">
          <ErrorMessage error={error} />
          <Button onClick={onDismissError}>{t('session.dismiss')}</Button>
        </div>
      )}
      <section className="member-list__section" aria-labelledby="members-heading">
        <h2 className="member-list__heading" id="members-heading">
          {t('members.listTitle')}
        </h2>
        {members.status === 'loading' ? <LoadingState message="members.loading" /> : null}
        {members.status === 'error' ? <ErrorState error={members.error} onRetry={onRetry} /> : null}
        {members.status === 'ready' && members.data.length === 0 ? (
          <EmptyState message="members.empty" />
        ) : null}
        {members.status === 'ready' && members.data.length > 0 ? (
          <ul className="member-list__items">
            {members.data.map((member) => (
              <MemberRow
                key={member.userId}
                member={member}
                isSelf={member.userId === currentUserId}
                canEdit={canEdit}
                busy={busy}
                onChangeRole={onChangeRole}
                onSetBlocked={onSetBlocked}
              />
            ))}
          </ul>
        ) : null}
      </section>
      {invitations.status === 'hidden' ? null : (
        <section className="member-list__section" aria-labelledby="invitations-heading">
          <h2 className="member-list__heading" id="invitations-heading">
            {t('invitations.title')}
          </h2>
          {invitations.status === 'loading' ? <LoadingState message="invitations.loading" /> : null}
          {invitations.status === 'error' ? (
            <ErrorState error={invitations.error} onRetry={onRetry} />
          ) : null}
          {invitations.status === 'ready' && invitations.data.length === 0 ? (
            <EmptyState message="invitations.empty" description="invitations.emptyHint" />
          ) : null}
          {invitations.status === 'ready' && invitations.data.length > 0 ? (
            <ul className="member-list__items">
              {invitations.data.map((invitation) => (
                <InvitationRow
                  key={invitation.id}
                  invitation={invitation}
                  busy={busy}
                  onRevoke={onRevoke}
                />
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </main>
  );
}

/** Why a typed address cannot be invited; undefined when it can. */
export const invitationEmailProblem = (email: string, t: Translate): string | undefined => {
  if (email.trim() === '') return t('invitations.emailRequired');
  return EmailAddress.safeParse(email.trim()).success ? undefined : t('invitations.emailInvalid');
};

/** The role choices, in the order of the contracts. */
const roleOptions = (t: Translate) =>
  Role.options.map((role) => ({ value: role, label: t(ROLE_LABELS[role]) }));

const roleOf = (value: string): Role => {
  const parsed = Role.safeParse(value);
  return parsed.success ? parsed.data : 'member';
};

export interface MembersPageProps {
  readonly api: MembersApi;
  /** The signed-in member is an admin of the workspace. */
  readonly admin: boolean;
  readonly currentUserId: UserId | undefined;
  /** A new Idempotency-Key for each invitation. */
  readonly newKey: () => IdempotencyKey;
}

type Confirming =
  | { readonly kind: 'role'; readonly member: MemberInfo; readonly role: Role }
  | { readonly kind: 'block'; readonly member: MemberInfo; readonly blocked: boolean }
  | { readonly kind: 'revoke'; readonly invitation: InvitationSummary };

/** The members screen with its dialogs, for one member (see MembersScreen). */
export function MembersPage({ api, admin, currentUserId, newKey }: MembersPageProps) {
  const { t, locale } = useI18n();
  const [store] = useState<MemberListStore>(() => createMemberListStore({ api, admin, newKey }));
  const state = useStore(store);
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('member');
  const [emailProblem, setEmailProblem] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<Confirming | undefined>(undefined);

  useEffect(() => {
    void store.refresh();
  }, [store]);

  const closeInvite = () => {
    setInviting(false);
    setEmailProblem(undefined);
  };
  const invite = () => {
    const problem = invitationEmailProblem(email, t);
    if (problem !== undefined) {
      setEmailProblem(problem);
      return;
    }
    void store.invite({ email: email.trim(), role: inviteRole, locale }).then((made) => {
      if (made) closeInvite();
    });
  };
  const confirm = () => {
    if (confirming === undefined) return;
    const done = (changed: boolean) => {
      if (changed) setConfirming(undefined);
    };
    switch (confirming.kind) {
      case 'role':
        void store.changeRole(confirming.member.userId, confirming.role).then(done);
        return;
      case 'block':
        void store.setBlocked(confirming.member.userId, confirming.blocked).then(done);
        return;
      case 'revoke':
        void store.revoke(confirming.invitation.id).then(done);
        return;
    }
  };

  const dialogText = (): {
    readonly title: string;
    readonly description: string;
    readonly submit: string;
  } => {
    if (confirming === undefined) return { title: '', description: '', submit: '' };
    switch (confirming.kind) {
      case 'role':
        return {
          title: t('members.role.title'),
          description: t('members.role.description', { name: confirming.member.displayName }),
          submit: t('members.role.submit'),
        };
      case 'block':
        return confirming.blocked
          ? {
              title: t('members.block.title'),
              description: t('members.block.description', {
                name: confirming.member.displayName,
              }),
              submit: t('members.block.submit'),
            }
          : {
              title: t('members.unblock.title'),
              description: t('members.unblock.description', {
                name: confirming.member.displayName,
              }),
              submit: t('members.unblock.submit'),
            };
      case 'revoke':
        return {
          title: t('invitations.revoke.title'),
          description: t('invitations.revoke.description', {
            email: confirming.invitation.email,
          }),
          submit: t('invitations.revoke.submit'),
        };
    }
  };
  const text = dialogText();
  const unchangedRole = confirming?.kind === 'role' && confirming.role === confirming.member.role;

  return (
    <>
      <MembersView
        state={state}
        canEdit={admin}
        currentUserId={currentUserId}
        onRetry={() => {
          void store.refresh();
        }}
        onInvite={() => {
          setEmail('');
          setInviteRole('member');
          setEmailProblem(undefined);
          store.dismissError();
          setInviting(true);
        }}
        onChangeRole={(member) => {
          store.dismissError();
          setConfirming({ kind: 'role', member, role: member.role });
        }}
        onSetBlocked={(member, blocked) => {
          store.dismissError();
          setConfirming({ kind: 'block', member, blocked });
        }}
        onRevoke={(invitation) => {
          store.dismissError();
          setConfirming({ kind: 'revoke', invitation });
        }}
        onDismissError={store.dismissError}
      />
      <FormDialog
        open={inviting}
        onOpenChange={(open) => {
          if (!open) closeInvite();
        }}
        title={t('invitations.invite')}
        description={t('invitations.invite.description', { hours: invitationExpiryHours })}
        submitLabel={t('invitations.invite.submit')}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy}
        onSubmit={invite}
      >
        <TextField
          label={t('invitations.email')}
          type="email"
          autoComplete="off"
          autoFocus
          value={email}
          onChange={(typed) => {
            setEmail(typed);
            setEmailProblem(undefined);
          }}
          error={emailProblem}
        />
        <SelectField
          label={t('invitations.role')}
          value={inviteRole}
          options={roleOptions(t)}
          onChange={(value) => {
            setInviteRole(roleOf(value));
          }}
        />
        {state.error === undefined ? null : <ErrorMessage error={state.error} />}
      </FormDialog>
      <FormDialog
        open={confirming !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined);
        }}
        title={text.title}
        description={text.description}
        submitLabel={text.submit}
        cancelLabel={t('dialog.cancel')}
        submitDisabled={state.busy || unchangedRole}
        onSubmit={confirm}
      >
        {confirming?.kind === 'role' ? (
          <SelectField
            label={t('members.role.label')}
            value={confirming.role}
            options={roleOptions(t)}
            onChange={(value) => {
              setConfirming({ ...confirming, role: roleOf(value) });
            }}
          />
        ) : null}
        {state.error === undefined ? null : <ErrorMessage error={state.error} />}
      </FormDialog>
    </>
  );
}

/**
 * The members screen for the signed-in member: made again when they move to another workspace
 * or their role changes, so admin controls follow the role.
 */
export function MembersScreen({
  api,
  newKey,
}: {
  readonly api: MembersApi;
  readonly newKey: () => IdempotencyKey;
}) {
  const session = useSessionState();
  const current = session?.status === 'signedIn' ? session.current : undefined;
  const admin = current?.role === 'admin';
  return (
    <MembersPage
      key={`${current?.workspace.id ?? ''}/${current?.role ?? ''}`}
      api={api}
      admin={admin}
      currentUserId={current?.user.id}
      newKey={newKey}
    />
  );
}
