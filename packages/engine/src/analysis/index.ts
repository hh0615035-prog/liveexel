export { analyzeChange, cellTypesOf } from './analyze.js';
export {
  portConflict,
  schemaPortTypes,
  type CellTypeOf,
  type PortConflict,
  type SchemaPortTypes,
} from './schema-check.js';
export { changedCellsOf } from './changed-cells.js';
export { dryRun } from './dry-run.js';
export {
  DIAGNOSTIC_CODES,
  type BodyPath,
  type ChangeAnalysis,
  type ChangeDiagnostic,
  type ConvertSuggestion,
  type DiagnosticCode,
  type DiagnosticSeverity,
  type DryRunContext,
  type DryRunResult,
} from './types.js';
