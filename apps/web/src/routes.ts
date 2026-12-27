import { INVITATION_PATH, PUBLIC_VIEW_PATH } from '@livetables/contracts';

// The app's pages. No router library: the path picks the page once, and links are plain
// anchors (a full page load), which is all the shell needs for now.
export type Route = 'workbook' | 'design';

export const DESIGN_PATH = '/design';
export const WORKBOOK_PATH = '/';
/** With a server, the list of the workspace's workbooks. */
export const WORKBOOK_LIST_PATH = '/';
/** With a server, the workspace's secrets (main menu → Secrets). */
export const SECRETS_PATH = '/secrets';
/** With a server, the workspace's members and invitations (main menu → Members, P39). */
export const MEMBERS_PATH = '/members';

const WORKBOOKS_PREFIX = '/workbooks/';

const trimmed = (pathname: string): string => pathname.replace(/\/+$/, '');

/** The page for a URL path; unknown paths show the workbook. */
export const routeOf = (pathname: string): Route =>
  trimmed(pathname) === DESIGN_PATH ? 'design' : 'workbook';

/**
 * Whether a URL path is a public view page (P40): shown without signing in, its link's token in
 * the fragment.
 */
export const isPublicViewPath = (pathname: string): boolean =>
  trimmed(pathname) === PUBLIC_VIEW_PATH;

/** The path of one server workbook. */
export const workbookPath = (id: string): string => `${WORKBOOKS_PREFIX}${encodeURIComponent(id)}`;

const DRAFTS_SUFFIX = '/drafts';

/** The path of a server workbook's draft review screen (admins, P43). */
export const draftsPath = (id: string): string => `${workbookPath(id)}${DRAFTS_SUFFIX}`;

const HISTORY_SUFFIX = '/history';

/** The path of a server workbook's snapshots and change history (P44). */
export const historyPath = (id: string): string => `${workbookPath(id)}${HISTORY_SUFFIX}`;

/** A page when the app works with a server. */
export type ServerPage =
  | { readonly kind: 'list' }
  | { readonly kind: 'workbook'; readonly id: string }
  /** The submitted drafts of a workbook, for admins to review (P43). */
  | { readonly kind: 'drafts'; readonly id: string }
  /** The snapshots and change history of a workbook (P44). */
  | { readonly kind: 'history'; readonly id: string }
  | { readonly kind: 'secrets' }
  | { readonly kind: 'members' }
  /** An invitation link (P39); its token is in the fragment, read at start. */
  | { readonly kind: 'invitation' }
  | { readonly kind: 'design' };

const decoded = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

/** The page for a URL path with a server; unknown paths show the list. */
export const serverPageOf = (pathname: string): ServerPage => {
  const path = trimmed(pathname);
  if (path === DESIGN_PATH) return { kind: 'design' };
  if (path === SECRETS_PATH) return { kind: 'secrets' };
  if (path === MEMBERS_PATH) return { kind: 'members' };
  if (path === INVITATION_PATH) return { kind: 'invitation' };
  if (path.startsWith(WORKBOOKS_PREFIX)) {
    const segment = path.slice(WORKBOOKS_PREFIX.length);
    const suffix = [DRAFTS_SUFFIX, HISTORY_SUFFIX].find((end) => segment.endsWith(end));
    const idPart = suffix === undefined ? segment : segment.slice(0, -suffix.length);
    const id = idPart.includes('/') ? undefined : decoded(idPart);
    const kind =
      suffix === DRAFTS_SUFFIX ? 'drafts' : suffix === HISTORY_SUFFIX ? 'history' : 'workbook';
    if (id !== undefined && id !== '') return { kind, id };
  }
  return { kind: 'list' };
};
