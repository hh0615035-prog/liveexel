// The static check of a proposed cell schema (P46: schemas written by the AI assistant), without
// running it: everything compiling finds (unknown nodes and ports, bad configs, blocks the
// workbook does not have), node cycles, edges whose types cannot match, and bodies nested deeper
// than maxDepth. Unlike analyzeChange, which reports only what a change adds, this reports every
// finding of the schema, so a proposal with an old problem is not passed as clean.
import { maxDepth, type CellSchema, type Workbook } from '@livetables/contracts';
import { cellTypesOf } from './analyze.js';
import { checkSchema, type SchemaFindings } from './schema-check.js';

export interface StaticSchemaCheck extends SchemaFindings {
  /** Deepest repeat / map body nesting of the schema (0: no bodies). */
  readonly depth: number;
  /** Whether that nesting is deeper than maxDepth. */
  readonly tooDeep: boolean;
}

/** Deepest body nesting of a schema, without recursion. */
const nestingOf = (schema: CellSchema): number => {
  let deepest = 0;
  const pending: { schema: CellSchema; depth: number }[] = [{ schema, depth: 0 }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    deepest = Math.max(deepest, item.depth);
    for (const node of item.schema.nodes) {
      if (node.kind === 'repeat' || node.kind === 'map') {
        pending.push({ schema: node.config.body, depth: item.depth + 1 });
      }
    }
  }
  return deepest;
};

/**
 * Checks `schema` as the schema of a cell of `workbook`: cellRef nodes read the types of the
 * workbook's columns, and customBlock nodes its custom blocks.
 */
export const staticSchemaCheck = (workbook: Workbook, schema: CellSchema): StaticSchemaCheck => {
  const findings = checkSchema(schema, cellTypesOf(workbook), workbook.customBlocks ?? []);
  const depth = nestingOf(schema);
  return { ...findings, depth, tooDeep: depth > maxDepth };
};

/** Whether a static check found nothing. */
export const staticCheckPassed = (check: StaticSchemaCheck): boolean =>
  check.cycles.length === 0 &&
  check.mismatches.length === 0 &&
  check.errors.length === 0 &&
  !check.tooDeep;
