// Public view pages (P40): GET /public/<token> and its abuse reports. Like the webhook delivery
// repository, its methods take no Actor: the caller holds no session, only a link's token,
// which the API has already checked (format, rate limits) and passes here as its SHA-256. Every
// statement requires that very link to be active: not revoked, not disabled by abuse reports,
// not expired at `at`, and its workbook not deleted. A link gives read access to its workbook
// only (the API shows one table of it for a table link); a report may disable the link.
import {
  AbuseReportId,
  PublicLinkId,
  TableId,
  WorkbookId,
  WorkspaceId,
  abuseReportsToDisableLink,
  type AbuseReportReason,
} from '@livetables/contracts';
import { z } from 'zod';
import type { Database, Queryable } from '../db/database.js';
import { jsonb, sql, type SqlQuery } from '../db/sql.js';
import { loadStateWhere, type WorkbookState } from './workbooks.js';

/** What an active link points to, and the version of what it shows. */
export interface PublicLinkTarget {
  readonly workspaceId: WorkspaceId;
  readonly linkId: PublicLinkId;
  readonly workbookId: WorkbookId;
  /** Null: the whole workbook. */
  readonly tableId: TableId | null;
  /** The workbook's revision and values version: together, what its view depends on. */
  readonly revision: number;
  readonly valuesVersion: number;
}

export interface AbuseReportInput {
  readonly id: AbuseReportId;
  readonly reason: AbuseReportReason;
  /** Up to maxAbuseReportDetailsLength characters; may be empty. */
  readonly details: string;
  /** HMAC-SHA256 of the visitor's IP address and the link, 64 lowercase hex digits. */
  readonly reporterHash: string;
}

export type AbuseReportResult =
  /** Stored, or this visitor had reported the link already. `disabled`: this report disabled it. */
  | { readonly status: 'received'; readonly disabled: boolean }
  /** No active link has this hash. */
  | { readonly status: 'not_found' };

const HASH = /^[0-9a-f]{64}$/;

const TargetRow = z.object({
  workspace_id: WorkspaceId,
  id: PublicLinkId,
  workbook_id: WorkbookId,
  table_id: TableId.nullable(),
  revision: z.int(),
  values_version: z.int(),
});
const ReportCountRow = z.object({ reports: z.coerce.number().int() });

/** The link with this token hash is active at `at` (its workbook is checked separately). */
const isActive = (tokenHash: string, at: Date): SqlQuery => sql`pl.token_hash = ${tokenHash}
  AND pl.revoked_at IS NULL AND pl.disabled_at IS NULL
  AND (pl.expires_at IS NULL OR pl.expires_at > ${at})`;

/** The active link with this hash and its workbook, if both are there. */
const findTarget = async (
  tx: Queryable,
  tokenHash: string,
  at: Date,
  lock: boolean,
): Promise<PublicLinkTarget | null> => {
  const [raw] = await tx.query(sql`
    SELECT pl.workspace_id, pl.id, pl.workbook_id, pl.table_id, w.revision, w.values_version
    FROM public_links pl
    JOIN workbooks w ON w.workspace_id = pl.workspace_id AND w.id = pl.workbook_id
    WHERE ${isActive(tokenHash, at)} AND w.deleted_at IS NULL
    ${lock ? sql`FOR UPDATE OF pl` : sql``}`);
  if (raw === undefined) return null;
  const row = TargetRow.parse(raw);
  return {
    workspaceId: row.workspace_id,
    linkId: row.id,
    workbookId: row.workbook_id,
    tableId: row.table_id,
    revision: row.revision,
    valuesVersion: row.values_version,
  };
};

export const createPublicViewRepository = (db: Database) => ({
  /** What the active link with this token hash shows (cheap: no cells). Null when none. */
  findPublicLink: async (tokenHash: string, at: Date): Promise<PublicLinkTarget | null> => {
    if (!HASH.test(tokenHash)) return null;
    return db.transaction((tx) => findTarget(tx, tokenHash, at, false), { readOnly: true });
  },

  /**
   * The workbook of the active link with this token hash, assembled like a member's load (with
   * schemas: the API computes the view and leaves them out). Every statement requires the link.
   * Null when there is no active link with this hash.
   */
  loadPublicWorkbook: async (
    tokenHash: string,
    at: Date,
  ): Promise<{ readonly target: PublicLinkTarget; readonly state: WorkbookState } | null> => {
    if (!HASH.test(tokenHash)) return null;
    return db.transaction(
      async (tx) => {
        const target = await findTarget(tx, tokenHash, at, false);
        if (target === null) return null;
        const granted = sql`EXISTS (SELECT 1 FROM public_links pl
          WHERE pl.workspace_id = ${target.workspaceId} AND pl.workbook_id = ${target.workbookId}
            AND ${isActive(tokenHash, at)})`;
        const state = await loadStateWhere(tx, target.workspaceId, target.workbookId, granted);
        return state === null
          ? null
          : {
              target: {
                ...target,
                revision: state.workbook.revision,
                valuesVersion: state.valuesVersion,
              },
              state,
            };
      },
      { readOnly: true },
    );
  },

  /**
   * Stores an abuse report for the active link with this token hash, once per visitor (by
   * `reporterHash`). When abuseReportsToDisableLink visitors have reported it, the link is
   * disabled at `at` and the event goes to security_log (without a user).
   */
  reportPublicLink: async (
    tokenHash: string,
    at: Date,
    report: AbuseReportInput,
  ): Promise<AbuseReportResult> => {
    if (!HASH.test(tokenHash)) return { status: 'not_found' };
    if (!HASH.test(report.reporterHash)) throw new TypeError('reporter hash must be 64 hex digits');
    return db.transaction(async (tx): Promise<AbuseReportResult> => {
      const target = await findTarget(tx, tokenHash, at, true);
      if (target === null) return { status: 'not_found' };
      const ws = target.workspaceId;
      await tx.query(sql`
        INSERT INTO abuse_reports
          (workspace_id, id, link_id, reason, details, reporter_hash, created_at)
        VALUES (${ws}, ${report.id}, ${target.linkId}, ${report.reason}, ${report.details},
          ${report.reporterHash}, ${at})
        ON CONFLICT (workspace_id, link_id, reporter_hash) DO NOTHING`);
      const [count] = await tx.query(sql`
        SELECT count(*) AS reports FROM abuse_reports ar
        WHERE ar.workspace_id = ${ws} AND ar.link_id = ${target.linkId}`);
      const reports = ReportCountRow.parse(count).reports;
      if (reports < abuseReportsToDisableLink) return { status: 'received', disabled: false };
      const disabled = await tx.query(sql`
        UPDATE public_links pl SET disabled_at = ${at}
        WHERE pl.workspace_id = ${ws} AND pl.id = ${target.linkId} AND pl.disabled_at IS NULL
        RETURNING pl.id`);
      if (disabled.length === 0) return { status: 'received', disabled: false };
      await tx.query(sql`
        INSERT INTO security_log (workspace_id, user_id, event, detail)
        VALUES (${ws}, NULL, 'public_link.disabled', ${jsonb({
          link: target.linkId,
          reports,
        })}::jsonb)`);
      return { status: 'received', disabled: true };
    });
  },
});

export type PublicViewRepository = ReturnType<typeof createPublicViewRepository>;
