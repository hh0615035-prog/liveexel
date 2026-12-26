// Test support only (excluded from the build): an in-memory PublicLinkStore with the same rules
// as the server-core repositories (workspace ownership, admin-only create and revoke, a table of
// the workbook only, at most maxPublicLinksPerWorkbook links that are not revoked, one abuse
// report per visitor, the link disabled after abuseReportsToDisableLink), which
// packages/server-core/src/db.integration.test.ts checks against PostgreSQL. Membership and
// blocking are left to the session guard here.
import {
  abuseReportsToDisableLink,
  maxPublicLinksPerWorkbook,
  type AbuseReportReason,
  type WorkbookId,
  type WorkspaceId,
} from '@livetables/contracts';
import {
  ADMIN_ROLES,
  hasRole,
  type PublicLinkInfo,
  type PublicLinkTarget,
} from '@livetables/server-core';
import type { PublicLinkStore } from '../public-links/store.js';
import type { StoredWorkbook } from './memory-workbook-store.js';

export interface StoredLink {
  readonly workspaceId: WorkspaceId;
  readonly tokenHash: string;
  info: PublicLinkInfo;
}

export interface StoredReport {
  readonly linkId: string;
  readonly reason: AbuseReportReason;
  readonly details: string;
  readonly reporterHash: string;
}

/** `peek` reads a stored workbook of the memory workbook store (deleted or not). */
export const createMemoryPublicLinkStore = (
  now: () => number,
  peek: (id: WorkbookId) => StoredWorkbook | undefined,
) => {
  const links: StoredLink[] = [];
  const reports: StoredReport[] = [];
  /** How many times a workbook was assembled for a visitor (the cache saves the rest). */
  let loads = 0;

  const reportsOf = (linkId: string) => reports.filter((r) => r.linkId === linkId).length;
  const infoOf = (link: StoredLink): PublicLinkInfo => ({
    ...link.info,
    reports: reportsOf(link.info.id),
  });
  const liveWorkbook = (workspaceId: string, id: WorkbookId): StoredWorkbook | undefined => {
    const stored = peek(id);
    return stored === undefined || stored.deleted || stored.workbook.workspaceId !== workspaceId
      ? undefined
      : stored;
  };

  /** The active link with this hash at `at`, with its workbook. */
  const activeLink = (tokenHash: string, at: Date) => {
    const link = links.find((l) => l.tokenHash === tokenHash);
    if (link === undefined) return undefined;
    const { info } = link;
    if (info.revokedAt !== null || info.disabledAt !== null) return undefined;
    if (info.expiresAt !== null && info.expiresAt.getTime() <= at.getTime()) return undefined;
    const stored = liveWorkbook(link.workspaceId, info.workbookId);
    return stored === undefined ? undefined : { link, stored };
  };

  const targetOf = (link: StoredLink, stored: StoredWorkbook): PublicLinkTarget => ({
    workspaceId: link.workspaceId,
    linkId: link.info.id,
    workbookId: link.info.workbookId,
    tableId: link.info.tableId,
    revision: stored.workbook.revision,
    valuesVersion: stored.valuesVersion,
  });

  const store: PublicLinkStore = {
    createPublicLink: (actor, input) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const mine = links.filter((l) => l.workspaceId === actor.workspaceId);
      const existing = mine.find((l) => l.info.id === input.id);
      if (existing !== undefined) {
        return Promise.resolve({ status: 'id_taken', link: infoOf(existing) });
      }
      const stored = liveWorkbook(actor.workspaceId, input.workbookId);
      if (stored === undefined) return Promise.resolve({ status: 'not_found' });
      if (input.tableId !== null && !stored.workbook.tables.some((t) => t.id === input.tableId)) {
        return Promise.resolve({ status: 'not_found' });
      }
      const open = mine.filter(
        (l) => l.info.workbookId === input.workbookId && l.info.revokedAt === null,
      );
      if (open.length >= maxPublicLinksPerWorkbook) return Promise.resolve({ status: 'too_many' });
      const createdAt = new Date(now());
      if (input.expiresAt !== null && input.expiresAt.getTime() <= createdAt.getTime()) {
        return Promise.reject(new Error('public_links_expiry_check'));
      }
      const link: StoredLink = {
        workspaceId: actor.workspaceId,
        tokenHash: input.tokenHash,
        info: {
          id: input.id,
          workbookId: input.workbookId,
          tableId: input.tableId,
          createdAt,
          expiresAt: input.expiresAt,
          disabledAt: null,
          revokedAt: null,
          reports: 0,
        },
      };
      links.push(link);
      return Promise.resolve({ status: 'created', link: infoOf(link) });
    },

    listPublicLinks: (actor, workbookId) => {
      if (liveWorkbook(actor.workspaceId, workbookId) === undefined) return Promise.resolve([]);
      return Promise.resolve(
        links
          .filter(
            (l) =>
              l.workspaceId === actor.workspaceId &&
              l.info.workbookId === workbookId &&
              l.info.revokedAt === null,
          )
          .map(infoOf)
          .reverse(),
      );
    },

    revokePublicLink: (actor, workbookId, id) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const link = links.find(
        (l) =>
          l.workspaceId === actor.workspaceId &&
          l.info.workbookId === workbookId &&
          l.info.id === id,
      );
      if (link === undefined) return Promise.resolve({ status: 'not_found' });
      link.info = { ...link.info, revokedAt: link.info.revokedAt ?? new Date(now()) };
      return Promise.resolve({ status: 'revoked', link: infoOf(link) });
    },

    findPublicLink: (tokenHash, at) => {
      const found = activeLink(tokenHash, at);
      return Promise.resolve(found === undefined ? null : targetOf(found.link, found.stored));
    },

    loadPublicWorkbook: (tokenHash, at) => {
      const found = activeLink(tokenHash, at);
      if (found === undefined) return Promise.resolve(null);
      loads += 1;
      return Promise.resolve({
        target: targetOf(found.link, found.stored),
        state: {
          workbook: structuredClone(found.stored.workbook),
          valuesVersion: found.stored.valuesVersion,
        },
      });
    },

    reportPublicLink: (tokenHash, at, report) => {
      const found = activeLink(tokenHash, at);
      if (found === undefined) return Promise.resolve({ status: 'not_found' });
      const linkId = found.link.info.id;
      if (!reports.some((r) => r.linkId === linkId && r.reporterHash === report.reporterHash)) {
        reports.push({
          linkId,
          reason: report.reason,
          details: report.details,
          reporterHash: report.reporterHash,
        });
      }
      if (reportsOf(linkId) < abuseReportsToDisableLink) {
        return Promise.resolve({ status: 'received', disabled: false });
      }
      found.link.info = { ...found.link.info, disabledAt: at };
      return Promise.resolve({ status: 'received', disabled: true });
    },
  };

  return {
    store,
    links,
    reports,
    /** How many times a workbook was assembled for a visitor. */
    loads: () => loads,
  };
};
