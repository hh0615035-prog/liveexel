import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { NotificationBell } from '../notifications/NotificationBell.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import {
  DESIGN_PATH,
  MEMBERS_PATH,
  SECRETS_PATH,
  WORKBOOK_LIST_PATH,
  draftsPath,
  historyPath,
} from '../routes.js';
import { useOptionalSession, useSessionState } from '../session/SessionProvider.js';
import { ROLE_LABELS, userLabel } from '../session/account.js';
import type { CurrentUser } from '../session/session-store.js';
import { FormDialog } from '../ui/FormDialog.js';
import { IconButton } from '../ui/IconButton.js';
import { Menu, type MenuItem } from '../ui/Menu.js';
import { MenuIcon, SettingsIcon } from '../ui/icons.js';
import { Button } from '../ui/Button.js';
import type { DraftsApi } from '../api/drafts.js';
import type { PublicLinksApi } from '../api/public-links.js';
import { MyDraft } from '../drafts/MyDraft.js';
import { browserIdempotencyKey } from '../workbook/identity.js';
import { ShareDialog } from '../sharing/ShareDialog.js';
import { useOptionalWorkbookStore, useWorkbook } from '../workbook/WorkbookProvider.js';
import { isSaveProblem, type SaveStatus } from '../workbook/save-status.js';
import { selectTables, selectWorkbook, selectWorkbookName } from '../workbook/selectors.js';

const SAVE_MESSAGES: Readonly<Record<Exclude<SaveStatus['kind'], 'idle'>, MessageKey>> = {
  notSaved: 'save.notSaved',
  saving: 'save.saving',
  saved: 'save.saved',
  offline: 'save.offline',
  retrying: 'save.retrying',
  conflict: 'save.conflict',
  rejected: 'save.rejected',
  paused: 'save.paused',
};

/** The save status in words; empty when there is nothing to say. */
export const saveStatusText = (status: SaveStatus, t: Translate): string =>
  status.kind === 'idle' ? '' : t(SAVE_MESSAGES[status.kind]);

/** The loaded workbook's name (user data, shown as typed). */
function LoadedWorkbookName() {
  const name = useWorkbook(selectWorkbookName);
  return <span className="top-bar__workbook">{name}</span>;
}

/** Who is signed in, and their role in which workspace (names are user data, shown as typed). */
function Account({ current }: { readonly current: CurrentUser }) {
  const { t } = useI18n();
  return (
    <p className="top-bar__account">
      <span className="top-bar__user">{userLabel(current)}</span>
      <span className="top-bar__role">
        {t('account.roleInWorkspace', {
          role: t(ROLE_LABELS[current.role]),
          workspace: current.workspace.name,
        })}
      </span>
    </p>
  );
}

/** The Share button and dialog of the loaded server workbook (P40): admins make public links. */
function ShareButton({
  api,
  canEdit,
}: {
  readonly api: PublicLinksApi;
  readonly canEdit: boolean;
}) {
  const { t } = useI18n();
  const workbookId = useWorkbook(selectWorkbook).id;
  const tables = useWorkbook(selectTables);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('share.open')}
      </Button>
      <ShareDialog
        open={open}
        onOpenChange={setOpen}
        api={api}
        workbookId={workbookId}
        tables={tables}
        canEdit={canEdit}
      />
    </>
  );
}

/** A member's "My draft" indicator of the loaded server workbook (P43). */
function MyDraftOfWorkbook({
  api,
  saveStatus,
}: {
  readonly api: DraftsApi;
  readonly saveStatus: SaveStatus | undefined;
}) {
  const workbookId = useWorkbook(selectWorkbook).id;
  return (
    <MyDraft
      key={workbookId}
      api={api}
      workbookId={workbookId}
      saveStatus={saveStatus}
      newKey={browserIdempotencyKey}
    />
  );
}

/** The admin's link to the loaded server workbook's draft review screen (P43). */
function ReviewDraftsLink() {
  const { t } = useI18n();
  const workbookId = useWorkbook(selectWorkbook).id;
  return (
    <a className="button top-bar__link" href={draftsPath(workbookId)}>
      {t('drafts.review.open')}
    </a>
  );
}

/** The link to the loaded server workbook's snapshots and change history (P44, any member). */
function HistoryLink() {
  const { t } = useI18n();
  const workbookId = useWorkbook(selectWorkbook).id;
  return (
    <a className="button top-bar__link" href={historyPath(workbookId)}>
      {t('history.open')}
    </a>
  );
}

export interface MainMenuActions {
  /** With a server: links to the workbook list and to the workspace's secrets. */
  readonly showWorkbookList?: boolean | undefined;
  /** Asks whether to replace the workbook with a new one. Absent: no such entry. */
  readonly onNewWorkbook?: (() => void) | undefined;
  readonly onOpenSettings: () => void;
  /** Ends the session. Absent (not signed in): no such entry. */
  readonly onSignOut?: (() => void) | undefined;
}

/** The main menu's entries, in order. */
export const mainMenuItems = (
  t: Translate,
  { showWorkbookList, onNewWorkbook, onOpenSettings, onSignOut }: MainMenuActions,
): MenuItem[] => [
  ...(showWorkbookList === true
    ? [
        { id: 'all-workbooks', label: t('menu.allWorkbooks'), href: WORKBOOK_LIST_PATH },
        { id: 'secrets', label: t('menu.secrets'), href: SECRETS_PATH },
        { id: 'members', label: t('menu.members'), href: MEMBERS_PATH },
      ]
    : []),
  ...(onNewWorkbook === undefined
    ? []
    : [{ id: 'new-workbook', label: t('menu.newWorkbook'), onSelect: onNewWorkbook }]),
  { id: 'settings', label: t('menu.settings'), onSelect: onOpenSettings },
  { id: 'design', label: t('menu.designSystem'), href: DESIGN_PATH },
  ...(onSignOut === undefined
    ? []
    : [{ id: 'sign-out', label: t('menu.signOut'), onSelect: onSignOut }]),
];

export interface TopBarProps {
  readonly onOpenSettings: () => void;
  /** Replaces the workbook with a new, empty one; the menu asks first. */
  readonly onNewWorkbook?: () => void;
  readonly saveStatus?: SaveStatus;
  /** With a server: the menu links back to the workbook list. */
  readonly showWorkbookList?: boolean;
  /** Shows the workbook's name (off on pages without a workbook, such as the list). */
  readonly showWorkbookName?: boolean;
}

export function TopBar({
  onOpenSettings,
  onNewWorkbook,
  saveStatus,
  showWorkbookList,
  showWorkbookName = true,
}: TopBarProps) {
  const { t } = useI18n();
  const store = useOptionalWorkbookStore();
  const session = useOptionalSession();
  const sessionState = useSessionState();
  const signedIn = sessionState?.status === 'signedIn' ? sessionState : undefined;
  const [confirmNew, setConfirmNew] = useState(false);
  const items = mainMenuItems(t, {
    showWorkbookList,
    onNewWorkbook:
      onNewWorkbook === undefined
        ? undefined
        : () => {
            setConfirmNew(true);
          },
    onOpenSettings,
    onSignOut:
      session === undefined || signedIn === undefined
        ? undefined
        : () => {
            void session.store.logout();
          },
  });
  const status = saveStatus === undefined ? '' : saveStatusText(saveStatus, t);
  // The approval flow (P43) on a server workbook: members see their draft, admins the review.
  const draftsOn =
    signedIn !== undefined &&
    session?.drafts !== undefined &&
    store !== undefined &&
    showWorkbookList === true
      ? { api: session.drafts, role: signedIn.current.role }
      : undefined;
  return (
    <header className="top-bar">
      <p className="top-bar__brand">{t('app.name')}</p>
      {!showWorkbookName ? null : store === undefined ? (
        <span className="top-bar__workbook">{t('topBar.workbookName')}</span>
      ) : (
        <LoadedWorkbookName />
      )}
      <p
        className={
          saveStatus !== undefined && isSaveProblem(saveStatus)
            ? 'top-bar__save top-bar__save--problem'
            : 'top-bar__save'
        }
        role="status"
      >
        {status}
      </p>
      {/*
        The account keys below reset a part when the account changes. Siblings need different
        keys: equal ones made React repeat the Share button after a re-render (P49).
      */}
      <div className="top-bar__actions">
        {signedIn === undefined ? null : <Account current={signedIn.current} />}
        {draftsOn?.role === 'member' && signedIn !== undefined ? (
          <MyDraftOfWorkbook
            key={`draft/${signedIn.current.workspace.id}/${signedIn.current.user.id}`}
            api={draftsOn.api}
            saveStatus={saveStatus}
          />
        ) : null}
        {draftsOn?.role === 'admin' ? <ReviewDraftsLink /> : null}
        {signedIn !== undefined &&
        session?.history !== undefined &&
        store !== undefined &&
        showWorkbookList === true ? (
          <HistoryLink />
        ) : null}
        {signedIn === undefined ||
        session?.publicLinks === undefined ||
        store === undefined ||
        showWorkbookList !== true ? null : (
          <ShareButton
            key={`share/${signedIn.current.workspace.id}/${signedIn.current.user.id}`}
            api={session.publicLinks}
            canEdit={signedIn.current.role === 'admin'}
          />
        )}
        {signedIn === undefined || session?.notifications === undefined ? null : (
          <NotificationBell
            key={`bell/${signedIn.current.workspace.id}/${signedIn.current.user.id}`}
            api={session.notifications}
          />
        )}
        <IconButton label={t('topBar.settings')} icon={<SettingsIcon />} onClick={onOpenSettings} />
        <Menu trigger={<IconButton label={t('topBar.menu')} icon={<MenuIcon />} />} items={items} />
      </div>
      {onNewWorkbook === undefined ? null : (
        <FormDialog
          open={confirmNew}
          onOpenChange={setConfirmNew}
          title={t('workbook.new.title')}
          description={t('workbook.new.description')}
          submitLabel={t('workbook.new.submit')}
          cancelLabel={t('dialog.cancel')}
          onSubmit={() => {
            setConfirmNew(false);
            onNewWorkbook();
          }}
        />
      )}
    </header>
  );
}
