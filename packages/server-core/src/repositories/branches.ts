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
  UserId,
  WorkbookId,
  maxChangesPerDraft,
  type Operation,
} from '@livetables/contracts';
import { z } from 'zod';
import { ANY_ROLE, DRAFT_ROLES, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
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
