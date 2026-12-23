// The app's two pages. No router library: the path picks the page once, and links are plain
// anchors (a full page load), which is all the shell needs for now.
export type Route = 'workbook' | 'design';

export const DESIGN_PATH = '/design';
export const WORKBOOK_PATH = '/';

/** The page for a URL path; unknown paths show the workbook. */
export const routeOf = (pathname: string): Route =>
  pathname.replace(/\/+$/, '') === DESIGN_PATH ? 'design' : 'workbook';
