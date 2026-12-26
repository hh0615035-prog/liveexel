// The token of an invitation link (P39), kept in the tab's sessionStorage from the moment the
// link opens until the invitation is accepted or put aside. Signing in with single sign-on
// leaves the app and comes back to its start page: the token must survive that trip. The token
// arrives in the URL fragment, which the browser never sends to a server; it is removed from the
// address bar at once.
import { INVITATION_PATH, invitationTokenOf, type InvitationToken } from '@livetables/contracts';

/** sessionStorage, as far as this file uses it. */
export interface InvitationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PENDING_INVITATION_KEY = 'livetables:invitation';

const trimmed = (pathname: string): string => pathname.replace(/\/+$/, '') || '/';

/**
 * Takes the token of an invitation link (`/invitation#<token>`) into `storage` and returns the
 * pending token: the new one, or one kept before signing in. `clearFragment` removes the token
 * from the address bar.
 */
export const takePendingInvitation = (
  location: { readonly pathname: string; readonly hash: string },
  storage: InvitationStorage,
  clearFragment: () => void,
): InvitationToken | undefined => {
  if (trimmed(location.pathname) === INVITATION_PATH && location.hash !== '') {
    const fromLink = invitationTokenOf(location.hash);
    clearFragment();
    if (fromLink !== null) {
      storage.setItem(PENDING_INVITATION_KEY, fromLink);
      return fromLink;
    }
  }
  return invitationTokenOf(storage.getItem(PENDING_INVITATION_KEY) ?? '') ?? undefined;
};

/** Forgets the pending token (accepted, or put aside). */
export const forgetPendingInvitation = (storage: InvitationStorage): void => {
  storage.removeItem(PENDING_INVITATION_KEY);
};

/**
 * The path that picks the page: with a pending invitation, the start page (where single sign-on
 * returns) shows the invitation instead.
 */
export const pathWithInvitation = (
  pathname: string,
  pending: InvitationToken | undefined,
): string => (pending !== undefined && trimmed(pathname) === '/' ? INVITATION_PATH : pathname);
