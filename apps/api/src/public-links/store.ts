import {
  createPublicLinkRepository,
  createPublicViewRepository,
  type Database,
  type PublicLinkRepository,
  type PublicViewRepository,
} from '@livetables/server-core';

/**
 * Everything the public link routes need from the database (P40): admins create and revoke a
 * workbook's links, members list them, and visitors view and report a link by its token's hash.
 * Only hashes reach the store; tests use an in-memory stand-in with the same rules.
 */
export type PublicLinkStore = Pick<
  PublicLinkRepository,
  'createPublicLink' | 'listPublicLinks' | 'revokePublicLink'
> &
  Pick<PublicViewRepository, 'findPublicLink' | 'loadPublicWorkbook' | 'reportPublicLink'>;

export const createPostgresPublicLinkStore = (db: Database): PublicLinkStore => {
  const links = createPublicLinkRepository(db);
  const view = createPublicViewRepository(db);
  return {
    createPublicLink: links.createPublicLink,
    listPublicLinks: links.listPublicLinks,
    revokePublicLink: links.revokePublicLink,
    findPublicLink: view.findPublicLink,
    loadPublicWorkbook: view.loadPublicWorkbook,
    reportPublicLink: view.reportPublicLink,
  };
};
