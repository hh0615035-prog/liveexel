import { z } from 'zod';
import { DraftOverlayInfo } from './drafts.js';
import { BranchId, CellId, WorkbookId } from './ids.js';
import { maxNameLength, maxOperationsPerBatch } from './limits.js';
import { applyMigrations } from './migrations.js';
import { Operation } from './operation.js';
import { CellValue, UtcDateTime } from './values.js';
import { DisplayName, Workbook } from './workbook.js';

/**
 * Workbook shapes of the API (apps/api): list, create (also used by import), get, delete, and
 * a batch of Operations applied on the server, which is the authority for cell values.
 */

/**
 * A full workbook of any stored data format version (`schemaVersion` 1 up to the current one),
 * as an import file or an older client sends it. Parsing upgrades it with the contracts
 * migrations, then validates it as a current `Workbook`. A version newer than the current one,
 * or one without a migration, is refused.
 */
export const IncomingWorkbook = z
  .object({ schemaVersion: z.int().min(1) })
  .catchall(z.unknown())
  .transform((data, ctx) => {
    try {
      return applyMigrations(data);
    } catch {
      ctx.addIssue({ code: 'custom', path: ['schemaVersion'], message: 'unsupported version' });
      return z.NEVER;
    }
  })
  .pipe(Workbook);

/** A workbook in a list: no tables. */
export const WorkbookSummary = z
  .object({
    id: WorkbookId,
    name: DisplayName,
    revision: z.int().min(0),
    updatedAt: UtcDateTime,
  })
  .strict();
export type WorkbookSummary = z.infer<typeof WorkbookSummary>;

/** Response data of `GET /workbooks`: the workbooks of the signed-in workspace, by name. */
export const WorkbookList = z.object({ workbooks: z.array(WorkbookSummary) }).strict();
export type WorkbookList = z.infer<typeof WorkbookList>;

/**
 * Response data of `GET /workbooks/:id`: the workbook, upgraded to the current data format. For
 * a member with an open draft (P41) it is main with the draft applied (its revision is main's),
 * and `draft` says so; absent: main as it is.
 */
export const WorkbookDetail = z
  .object({
    workbook: Workbook,
    draft: DraftOverlayInfo.optional(),
    /** The member's draft waiting for review (P43), also applied to their view, before `draft`. */
    submitted: DraftOverlayInfo.optional(),
  })
  .strict();
export type WorkbookDetail = z.infer<typeof WorkbookDetail>;

/**
 * Response data of `POST /workbooks`. The server gives the workbook a new ID, puts it in the
 * signed-in workspace and starts its revision at 0, whatever the sent workbook said.
 */
export const CreatedWorkbook = z
  .object({ id: WorkbookId, name: DisplayName, revision: z.int().min(0) })
  .strict();
export type CreatedWorkbook = z.infer<typeof CreatedWorkbook>;

/** Response data of `DELETE /workbooks/:id` (a soft delete: the workbook is hidden, not erased). */
export const DeletedWorkbook = z.object({ id: WorkbookId, deleted: z.literal(true) }).strict();
export type DeletedWorkbook = z.infer<typeof DeletedWorkbook>;

/** Body of `POST /workbooks/:id/operations`. */
export const WorkbookOperationsRequest = z
  .object({
    /** The revision the operations were made on. Any other stored revision is a CONFLICT. */
    baseRevision: z.int().min(0),
    /** Applied in order, all or nothing. */
    operations: z.array(Operation).min(1).max(maxOperationsPerBatch),
  })
  .strict();
export type WorkbookOperationsRequest = z.infer<typeof WorkbookOperationsRequest>;

/** An engine error code, such as "BUDGET_EXCEEDED" or "BrokenReference". */
export const CellErrorCode = z
  .string()
  .max(maxNameLength)
  .regex(/^[A-Za-z][A-Za-z_]*$/);

/** Response data of `POST /workbooks/:id/operations`. */
export const WorkbookOperationsResult = z
  .object({
    /** The workbook's revision after the batch. */
    revision: z.int().min(0),
    /**
     * The stored value of every cell the batch changed or recomputed (changed cells and their
     * dependents) that still exists, sorted by cell ID. These are the server's values.
     */
    values: z.array(z.object({ cellId: CellId, value: CellValue }).strict()),
    /** Recomputed cells that failed, with their error codes; they keep their last good value. */
    errors: z.array(z.object({ cellId: CellId, codes: z.array(CellErrorCode).min(1) }).strict()),
    /** Recomputed cells waiting for an external result; they keep their last good value. */
    pending: z.array(CellId),
    /**
     * Set when the batch was stored on the member's open draft (P41) instead of main: `revision`
     * is then main's, unchanged, and the values are those of the member's view.
     */
    draftId: BranchId.optional(),
  })
  .strict();
export type WorkbookOperationsResult = z.infer<typeof WorkbookOperationsResult>;

/** Most significant `since` of `GET /workbooks/:id/values` (values_version is a 32-bit integer). */
const MAX_VALUES_VERSION = 2_147_483_647;

/** A values version: how many times a workbook's values changed. */
export const ValuesVersion = z.int().min(0).max(MAX_VALUES_VERSION);

/**
 * The `since` query parameter of `GET /workbooks/:id/values`: the values version the client has,
 * as digits (0: it has none, so every live cell that ever changed comes back).
 */
export const ValuesSinceParam = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,9})$/)
  .transform(Number)
  .pipe(ValuesVersion);

/** One live cell whose value or errors changed: what the server has for it now. */
export const ServerCellState = z
  .object({
    cellId: CellId,
    /** The server's value: the last good value when the cell has errors. */
    value: CellValue,
    /** Error codes of the cell's last run, sorted; empty when it did not fail. */
    errors: z.array(CellErrorCode),
    /**
     * Since when the cell's external source fails, once it failed failuresBeforeUnavailable runs
     * in a row; null otherwise. The cell shows "unavailable since HH:MM".
     */
    unavailableSince: UtcDateTime.nullable(),
  })
  .strict();
export type ServerCellState = z.infer<typeof ServerCellState>;

/** Response data of `GET /workbooks/:id/values?since=N`: changed values and errors only. */
export const WorkbookValues = z
  .object({
    /** The workbook's values version now: ask with it next time. */
    valuesVersion: ValuesVersion,
    /** The workbook's revision now (user and structural changes). */
    revision: z.int().min(0),
    /** Live cells whose value or errors changed after `since`, sorted by cell ID. */
    cells: z.array(ServerCellState),
  })
  .strict();
export type WorkbookValues = z.infer<typeof WorkbookValues>;
