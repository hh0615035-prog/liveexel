import { z } from 'zod';
import { CellSchema } from './cell-schema.js';

/**
 * Data format version of the schema editor's drafts, which the browser keeps apart from the
 * workbook. Bump it only together with a migration.
 */
export const SCHEMA_DRAFTS_VERSION = 1;

/** Where the user placed a node in the editor (layout only, not part of the schema). */
export const LayoutPoint = z.object({ x: z.number(), y: z.number() }).strict();
export type LayoutPoint = z.infer<typeof LayoutPoint>;

/** Unsaved changes to one cell's schema. */
export const SchemaDraft = z
  .object({
    /** The cell's stored schema when the draft began (null: it had none). */
    base: CellSchema.nullable(),
    /** The edited schema, not applied yet. */
    schema: CellSchema,
  })
  .strict();
export type SchemaDraft = z.infer<typeof SchemaDraft>;

/** One editor tab's draft (if any) and node positions, by node ID. */
export const SchemaDraftEntry = z
  .object({
    draft: SchemaDraft.optional(),
    positions: z.record(z.string(), LayoutPoint),
  })
  .strict();
export type SchemaDraftEntry = z.infer<typeof SchemaDraftEntry>;

/** The stored drafts of one workbook, by cell position ("tableId:rowId:columnId"). */
export const StoredSchemaDrafts = z
  .object({
    schemaVersion: z.literal(SCHEMA_DRAFTS_VERSION),
    workbookId: z.string(),
    entries: z.record(z.string(), SchemaDraftEntry),
  })
  .strict();
export type StoredSchemaDrafts = z.infer<typeof StoredSchemaDrafts>;
