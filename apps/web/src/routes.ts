// The app's pages. No router library: the path picks the page once, and links are plain
// anchors (a full page load), which is all the shell needs for now.
export type Route = 'workbook' | 'design';

export const DESIGN_PATH = '/design';
export const WORKBOOK_PATH = '/';
/** With a server, the list of the workspace's workbooks. */
export const WORKBOOK_LIST_PATH = '/';
/** With a server, the workspace's secrets (main menu → Secrets). */
export const SECRETS_PATH = '/secrets';

const WORKBOOKS_PREFIX = '/workbooks/';

const trimmed = (pathname: string): string => pathname.replace(/\/+$/, '');

/** The page for a URL path; unknown paths show the workbook. */
export const routeOf = (pathname: string): Route =>
  trimmed(pathname) === DESIGN_PATH ? 'design' : 'workbook';

/** The path of one server workbook. */
export const workbookPath = (id: string): string => `${WORKBOOKS_PREFIX}${encodeURIComponent(id)}`;

/** A page when the app works with a server. */
export type ServerPage =
  | { readonly kind: 'list' }
  | { readonly kind: 'workbook'; readonly id: string }
  | { readonly kind: 'secrets' }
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
  if (path.startsWith(WORKBOOKS_PREFIX)) {
    const segment = path.slice(WORKBOOKS_PREFIX.length);
    const id = segment.includes('/') ? undefined : decoded(segment);
    if (id !== undefined && id !== '') return { kind: 'workbook', id };
  }
  return { kind: 'list' };
};
