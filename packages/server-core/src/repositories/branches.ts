// Drafts (branches and branch_changes, P41, AGENTS.md invariant 20). A member's operations on a
// workbook are stored as Changes on that member's open draft, which is created automatically
// with their first change; admins change main directly and viewers never write. A draft is an
// overlay on main, not a copy: only the operations are stored, and its author's view is main
// with them applied (overlayDraft in @livetables/engine). Only the author reads their draft here.
import {
  Branch,
  BranchId,
  BranchStatus,
  Change,
  DraftSummary,
  UserId,
  WorkbookId,
  maxChangesPerDraft,
  maxDraftsListed,
  type MyDrafts,
  type Operation,
} from '@livetables/contracts';
import { z } from 'zod';
import {
  ADMIN_ROLES,
  ANY_ROLE,
  DRAFT_ROLES,
  actorIsMember,
  hasRole,
  type Actor,
} from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';

/** The author's open draft of a workbook, with its Changes in order. */
export interface OpenDraft {
  readonly branch: Branch;
  readonly changes: readonly Change[];
}

export interface AppendDraftInput {
  /** The ID of the draft when the author has no open draft of the workbook yet. */
  readonly newBranchId: BranchId;
  /** Main's revision the author's view showed; any other stored revision is a conflict. */
  readonly baseRevision: number;
  /**
   * How many Changes the author's view was built from. Another count means another request of
   * the author appended meanwhile: the view is outdated, so nothing is stored.
   */
  readonly expectedChanges: number;
  /** Applied in order on the author's view (main with the draft), all or nothing. */
  readonly operations: readonly Operation[];
}

export type AppendDraftResult =
  | { readonly status: 'appended'; readonly branch: Branch; readonly changes: number }
  /** Not a member (admins change main, viewers never write), or the role changed meanwhile. */
  | { readonly status: 'forbidden' }
  /** No such workbook in the actor's workspace, or it is deleted. */
  | { readonly status: 'not_found' }
  /** Main is at another revision than `baseRevision`. */
  | { readonly status: 'conflict'; readonly revision: number }
  /** The draft has another number of Changes than `expectedChanges`. */
  | { readonly status: 'draft_changed'; readonly changes: number }
  /** The draft would hold more than maxChangesPerDraft Changes. */
  | { readonly status: 'too_many'; readonly max: number };

const BRANCH_COLUMNS = sql`b.id, b.workbook_id, b.author_id, b.base_revision, b.status,
  b.created_at, b.updated_at`;

const BranchRow = z.object({
  id: BranchId,
  workbook_id: WorkbookId,
  author_id: UserId,
  base_revision: z.int(),
  status: BranchStatus,
  created_at: z.date(),
  updated_at: z.date(),
});
const ChangeRow = z.object({
  branch_id: z.string(),
  seq: z.int(),
  operation: z.unknown(),
  author_id: z.string(),
  base_revision: z.int(),
  created_at: z.date(),
});
const HeaderRow = z.object({ revision: z.int(), ok: z.boolean() });
const DraftStateRow = z.object({ id: BranchId, status: BranchStatus });
const MemberRow = z.object({ ok: z.boolean() });
const CheckedDraftRow = z.object({ id: z.string(), status: z.string(), ok: z.boolean() });
const CountRow = z.object({ changes: z.coerce.number().int() });

const branchOf = (raw: unknown): Branch => {
  const row = BranchRow.parse(raw);
  return Branch.parse({
    id: row.id,
    workbookId: row.workbook_id,
    authorId: row.author_id,
    baseRevision: row.base_revision,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
};

const changeOf = (raw: unknown): Change => {
  const row = ChangeRow.parse(raw);
  return Change.parse({
    branchId: row.branch_id,
    seq: row.seq,
    operation: row.operation,
    authorId: row.author_id,
    baseRevision: row.base_revision,
    createdAt: row.created_at.toISOString(),
  });
};

/** A member's own drafts of a workbook that their view shows (P43). */
export interface AuthorDrafts {
  /** The draft waiting for review, applied first. */
  readonly submitted: OpenDraft | null;
  /** The draft being edited, applied after it. */
  readonly open: OpenDraft | null;
}

export type SubmitDraftResult =
  | { readonly status: 'submitted'; readonly draft: DraftSummary }
  /** Not a member (only members have drafts). */
  | { readonly status: 'forbidden' }
  /** No such workbook in the actor's workspace, or it is deleted. */
  | { readonly status: 'not_found' }
  /** The member has no open draft of the workbook. */
  | { readonly status: 'no_draft' }
  /** Another draft of theirs waits for review already. */
  | { readonly status: 'already_submitted' };

export type RejectDraftResult =
  | { readonly status: 'rejected'; readonly draft: DraftSummary }
  | { readonly status: 'forbidden' }
  /** No such draft of the workbook in the actor's workspace. */
  | { readonly status: 'not_found' }
  /** It is not waiting for review (decided meanwhile, or still open). */
  | { readonly status: 'not_submitted' };

/** A submitted draft for review, with its Changes in order. */
export interface SubmittedDraft {
  readonly draft: DraftSummary;
  readonly changes: readonly Change[];
}

const SUMMARY_COLUMNS = sql`b.id, b.workbook_id, b.name, b.author_id, u.display_name, b.status,
  b.base_revision, b.created_at, b.submitted_at, b.decided_at, b.note, b.merged_revision,
  (SELECT count(*) FROM branch_changes c
    WHERE c.workspace_id = b.workspace_id AND c.branch_id = b.id) AS changes`;

const SummaryRow = z.object({
  id: z.string(),
  workbook_id: z.string(),
  name: z.string().nullable(),
  author_id: z.string(),
  display_name: z.string(),
  status: z.string(),
  base_revision: z.int(),
  created_at: z.date(),
  submitted_at: z.date().nullable(),
  decided_at: z.date().nullable(),
  note: z.string().nullable(),
  merged_revision: z.int().nullable(),
  changes: z.coerce.number().int(),
});

const summaryOf = (raw: unknown): DraftSummary => {
  const row = SummaryRow.parse(raw);
  return DraftSummary.parse({
    branchId: row.id,
    workbookId: row.workbook_id,
    name: row.name,
    authorId: row.author_id,
    authorName: row.display_name,
    status: row.status,
    baseRevision: row.base_revision,
    changes: row.changes,
    createdAt: row.created_at.toISOString(),
    submittedAt: row.submitted_at?.toISOString() ?? null,
    decidedAt: row.decided_at?.toISOString() ?? null,
    note: row.note,
    mergedRevision: row.merged_revision,
  });
};

/** The Changes of a draft of the actor's workspace, in order. */
const changesOf = async (tx: Queryable, actor: Actor, branchId: BranchId): Promise<Change[]> => {
  const rows = await tx.query(sql`
    SELECT c.branch_id, c.seq, c.operation, c.author_id, c.base_revision, c.created_at
    FROM branch_changes c
    WHERE c.workspace_id = ${actor.workspaceId} AND c.branch_id = ${branchId}
      AND ${actorIsMember(actor, ANY_ROLE)}
    ORDER BY c.seq`);
  return rows.map(changeOf);
};

export const createBranchRepository = (db: Database) => ({
  /**
   * The actor's own open draft of a workbook of their workspace, with its Changes in order; null
   * when they have none (or the workbook is unknown or deleted). Never another author's draft.
   */
  loadOpenDraft: async (actor: Actor, workbookId: WorkbookId): Promise<OpenDraft | null> =>
    db.transaction(
      async (tx): Promise<OpenDraft | null> => {
        const [raw] = await tx.query(sql`
          SELECT ${BRANCH_COLUMNS} FROM branches b
          JOIN workbooks w ON w.workspace_id = b.workspace_id AND w.id = b.workbook_id
          WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
            AND b.author_id = ${actor.userId} AND b.status = 'open' AND w.deleted_at IS NULL
            AND ${actorIsMember(actor, ANY_ROLE)}`);
        if (raw === undefined) return null;
        const branch = branchOf(raw);
        const rows = await tx.query(sql`
          SELECT c.branch_id, c.seq, c.operation, c.author_id, c.base_revision, c.created_at
          FROM branch_changes c
          WHERE c.workspace_id = ${actor.workspaceId} AND c.branch_id = ${branch.id}
            AND ${actorIsMember(actor, ANY_ROLE)}
          ORDER BY c.seq`);
        return { branch, changes: rows.map(changeOf) };
      },
      { readOnly: true },
    ),

  /**
   * The actor's own submitted and open drafts of a workbook of their workspace, with their
   * Changes in order (P43): what their view applies to main. Never another author's drafts.
   */
  loadAuthorDrafts: async (actor: Actor, workbookId: WorkbookId): Promise<AuthorDrafts> =>
    db.transaction(
      async (tx): Promise<AuthorDrafts> => {
        const rows = await tx.query(sql`
          SELECT ${BRANCH_COLUMNS} FROM branches b
          JOIN workbooks w ON w.workspace_id = b.workspace_id AND w.id = b.workbook_id
          WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
            AND b.author_id = ${actor.userId} AND b.status IN ('open', 'submitted')
            AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}`);
        let submitted: OpenDraft | null = null;
        let open: OpenDraft | null = null;
        for (const raw of rows) {
          const branch = branchOf(raw);
          const draft = { branch, changes: await changesOf(tx, actor, branch.id) };
          if (branch.status === 'submitted') submitted = draft;
          else open = draft;
        }
        return { submitted, open };
      },
      { readOnly: true },
    ),

  /**
   * The actor's own drafts of a workbook of their workspace as the "My draft" indicator shows
   * them (P43): the open one, the submitted one and the latest decided one. Null for an unknown
   * or deleted workbook.
   */
  loadMyDrafts: async (actor: Actor, workbookId: WorkbookId): Promise<MyDrafts | null> =>
    db.transaction(
      async (tx): Promise<MyDrafts | null> => {
        const [workbook] = await tx.query(sql`
          SELECT w.id FROM workbooks w
          WHERE w.id = ${workbookId} AND w.workspace_id = ${actor.workspaceId}
            AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}`);
        if (workbook === undefined) return null;
        const rows = await tx.query(sql`
          SELECT ${SUMMARY_COLUMNS} FROM branches b JOIN users u ON u.id = b.author_id
          WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
            AND b.author_id = ${actor.userId} AND b.status <> 'discarded'
            AND ${actorIsMember(actor, ANY_ROLE)}
          ORDER BY b.decided_at DESC NULLS LAST`);
        const drafts = rows.map(summaryOf);
        return {
          open: drafts.find((draft) => draft.status === 'open') ?? null,
          submitted: drafts.find((draft) => draft.status === 'submitted') ?? null,
          lastDecision:
            drafts.find((draft) => draft.status === 'approved' || draft.status === 'rejected') ??
            null,
        };
      },
      { readOnly: true },
    ),

  /**
   * Submits the actor's open draft of a workbook of their workspace for review, with a name
   * (P43). Members only; at most one submitted draft per author and workbook. Its author's next
   * edits start a new open draft.
   */
  submitDraft: async (
    actor: Actor,
    workbookId: WorkbookId,
    name: string,
  ): Promise<SubmitDraftResult> => {
    if (!hasRole(actor, DRAFT_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<SubmitDraftResult> => {
      const [workbook] = await tx.query(sql`
        SELECT w.id FROM workbooks w
        WHERE w.id = ${workbookId} AND w.workspace_id = ${actor.workspaceId}
          AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}`);
      if (workbook === undefined) return { status: 'not_found' };
      const mine = await tx.query(sql`
        SELECT b.id, b.status FROM branches b
        WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
          AND b.author_id = ${actor.userId} AND b.status IN ('open', 'submitted')
          AND ${actorIsMember(actor, DRAFT_ROLES)}
        FOR UPDATE OF b`);
      const drafts = mine.map((raw) => DraftStateRow.parse(raw));
      if (drafts.length === 0) {
        const [member] = await tx.query(sql`SELECT ${actorIsMember(actor, DRAFT_ROLES)} AS ok`);
        return MemberRow.parse(member).ok ? { status: 'no_draft' } : { status: 'forbidden' };
      }
      if (drafts.some((draft) => draft.status === 'submitted')) {
        return { status: 'already_submitted' };
      }
      const open = drafts.find((draft) => draft.status === 'open');
      if (open === undefined) return { status: 'no_draft' };
      const [updated] = await tx.query(sql`
        UPDATE branches b
        SET status = 'submitted', name = ${name}, submitted_at = now(), updated_at = now()
        FROM users u
        WHERE b.workspace_id = ${actor.workspaceId} AND b.id = ${open.id}
          AND b.status = 'open' AND u.id = b.author_id AND ${actorIsMember(actor, DRAFT_ROLES)}
        RETURNING ${SUMMARY_COLUMNS}`);
      if (updated === undefined) return { status: 'forbidden' };
      return { status: 'submitted', draft: summaryOf(updated) };
    });
  },

  /**
   * The submitted drafts of a workbook of the actor's workspace, oldest first, at most
   * maxDraftsListed (P43). Admins only: empty for anyone else.
   */
  listSubmittedDrafts: async (actor: Actor, workbookId: WorkbookId): Promise<DraftSummary[]> => {
    if (!hasRole(actor, ADMIN_ROLES)) return [];
    const rows = await db.query(sql`
      SELECT ${SUMMARY_COLUMNS} FROM branches b
      JOIN users u ON u.id = b.author_id
      JOIN workbooks w ON w.workspace_id = b.workspace_id AND w.id = b.workbook_id
      WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
        AND b.status = 'submitted' AND w.deleted_at IS NULL
        AND ${actorIsMember(actor, ADMIN_ROLES)}
      ORDER BY b.submitted_at, b.id
      LIMIT ${maxDraftsListed}`);
    return rows.map(summaryOf);
  },

  /**
   * A submitted draft of a workbook of the actor's workspace with its Changes in order, for
   * review (P43). Admins only. Null when there is no such submitted draft.
   */
  loadSubmittedDraft: async (
    actor: Actor,
    workbookId: WorkbookId,
    branchId: BranchId,
  ): Promise<SubmittedDraft | null> => {
    if (!hasRole(actor, ADMIN_ROLES)) return null;
    return db.transaction(
      async (tx): Promise<SubmittedDraft | null> => {
        const [raw] = await tx.query(sql`
          SELECT ${SUMMARY_COLUMNS} FROM branches b
          JOIN users u ON u.id = b.author_id
          JOIN workbooks w ON w.workspace_id = b.workspace_id AND w.id = b.workbook_id
          WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
            AND b.id = ${branchId} AND b.status = 'submitted' AND w.deleted_at IS NULL
            AND ${actorIsMember(actor, ADMIN_ROLES)}`);
        if (raw === undefined) return null;
        return { draft: summaryOf(raw), changes: await changesOf(tx, actor, branchId) };
      },
      { readOnly: true },
    );
  },

  /**
   * Rejects a submitted draft of a workbook of the actor's workspace, with an optional note
   * (P43). Admins only. Only that draft changes: the author's other drafts stay as they are.
   */
  rejectDraft: async (
    actor: Actor,
    workbookId: WorkbookId,
    branchId: BranchId,
    note: string | null,
  ): Promise<RejectDraftResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    return db.transaction(async (tx): Promise<RejectDraftResult> => {
      const [updated] = await tx.query(sql`
        UPDATE branches b
        SET status = 'rejected', decided_at = now(), decided_by = ${actor.userId},
          note = ${note}, updated_at = now()
        FROM users u, workbooks w
        WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
          AND b.id = ${branchId} AND b.status = 'submitted' AND u.id = b.author_id
          AND w.workspace_id = b.workspace_id AND w.id = b.workbook_id AND w.deleted_at IS NULL
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        RETURNING ${SUMMARY_COLUMNS}`);
      if (updated !== undefined) return { status: 'rejected', draft: summaryOf(updated) };
      const [raw] = await tx.query(sql`
        SELECT b.id, b.status, ${actorIsMember(actor, ADMIN_ROLES)} AS ok FROM branches b
        JOIN workbooks w ON w.workspace_id = b.workspace_id AND w.id = b.workbook_id
        WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
          AND b.id = ${branchId} AND w.deleted_at IS NULL
          AND ${actorIsMember(actor, ANY_ROLE)}`);
      if (raw === undefined) return { status: 'not_found' };
      const found = CheckedDraftRow.parse(raw);
      return found.ok ? { status: 'not_submitted' } : { status: 'forbidden' };
    });
  },

  /**
   * Stores `operations` as Changes on the actor's open draft of a workbook of their workspace,
   * after its existing Changes, creating the draft (based on main's revision) when there is none.
   * Members only. Holds main's row (FOR SHARE) until commit, so main cannot move between the
   * revision check and the append; the draft's row is locked so appends never interleave.
   */
  appendDraftChanges: async (
    actor: Actor,
    workbookId: WorkbookId,
    input: AppendDraftInput,
  ): Promise<AppendDraftResult> => {
    if (!hasRole(actor, DRAFT_ROLES)) return { status: 'forbidden' };
    if (input.operations.length === 0) throw new RangeError('a draft append needs operations');
    return db.transaction(async (tx): Promise<AppendDraftResult> => {
      const [headerRaw] = await tx.query(sql`
        SELECT w.revision, ${actorIsMember(actor, DRAFT_ROLES)} AS ok FROM workbooks w
        WHERE w.id = ${workbookId} AND w.workspace_id = ${actor.workspaceId}
          AND w.deleted_at IS NULL AND ${actorIsMember(actor, ANY_ROLE)}
        FOR SHARE OF w`);
      if (headerRaw === undefined) return { status: 'not_found' };
      const header = HeaderRow.parse(headerRaw);
      if (!header.ok) return { status: 'forbidden' };
      if (header.revision !== input.baseRevision) {
        return { status: 'conflict', revision: header.revision };
      }

      await tx.query(sql`
        INSERT INTO branches (workspace_id, id, workbook_id, author_id, base_revision)
        SELECT ${actor.workspaceId}, ${input.newBranchId}, ${workbookId}, ${actor.userId},
          ${header.revision}
        WHERE ${actorIsMember(actor, DRAFT_ROLES)}
        ON CONFLICT (workspace_id, workbook_id, author_id) WHERE status = 'open' DO NOTHING`);
      const [branchRaw] = await tx.query(sql`
        SELECT ${BRANCH_COLUMNS} FROM branches b
        WHERE b.workspace_id = ${actor.workspaceId} AND b.workbook_id = ${workbookId}
          AND b.author_id = ${actor.userId} AND b.status = 'open'
          AND ${actorIsMember(actor, DRAFT_ROLES)}
        FOR UPDATE OF b`);
      if (branchRaw === undefined) return { status: 'forbidden' };
      const branch = branchOf(branchRaw);

      const [countRaw] = await tx.query(sql`
        SELECT count(*) AS changes FROM branch_changes c
        WHERE c.workspace_id = ${actor.workspaceId} AND c.branch_id = ${branch.id}
          AND ${actorIsMember(actor, DRAFT_ROLES)}`);
      const { changes } = CountRow.parse(countRaw);
      if (changes !== input.expectedChanges) return { status: 'draft_changed', changes };
      if (changes + input.operations.length > maxChangesPerDraft) {
        return { status: 'too_many', max: maxChangesPerDraft };
      }

      const inserted = await tx.query(sql`
        INSERT INTO branch_changes
          (workspace_id, branch_id, seq, operation, author_id, base_revision)
        SELECT ${actor.workspaceId}, ${branch.id}, (${changes}::integer + o.ord)::integer, o.op,
          ${actor.userId}, ${header.revision}
        FROM jsonb_array_elements(${jsonb(input.operations)}::jsonb) WITH ORDINALITY AS o(op, ord)
        WHERE ${actorIsMember(actor, DRAFT_ROLES)}
        RETURNING seq`);
      if (inserted.length !== input.operations.length) return { status: 'forbidden' };
      const [updated] = await tx.query(sql`
        UPDATE branches b SET updated_at = now()
        WHERE b.workspace_id = ${actor.workspaceId} AND b.id = ${branch.id}
          AND ${actorIsMember(actor, DRAFT_ROLES)}
        RETURNING ${BRANCH_COLUMNS}`);
      return {
        status: 'appended',
        branch: updated === undefined ? branch : branchOf(updated),
        changes: changes + inserted.length,
      };
    });
  },
});

export type BranchRepository = ReturnType<typeof createBranchRepository>;
