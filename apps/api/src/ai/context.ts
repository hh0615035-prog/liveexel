// What the model may know about a workbook (AGENTS.md invariant 14). By default: metadata and
// schema only, meaning table, column and row names, column types and formats, and the node
// graphs that compute cells (node kinds, operators, the labels of referenced cells, port types,
// edge counts). Never a cell value,
// a constant, a URL, a secret reference, a notification text or a comment. With the workspace's
// opt-in setting, a few sample values per column are added, redacted to their shape: every
// letter and digit is replaced, so the content never leaves the server.
import {
  maxAiContextChars,
  maxAiRowNamesPerTable,
  maxAiSampleValueChars,
  maxAiSampleValuesPerColumn,
  type Cell,
  type CellValue,
  type SchemaNode,
  type Table,
  type Workbook,
} from '@livetables/contracts';

export interface ContextOptions {
  /** The workspace opted in to redacted sample values (AiSettings.includeSampleValues). */
  readonly sampleValues: boolean;
}

interface NodeContext {
  readonly kind: string;
  /** The operator of logic, math and aggregate nodes (a fixed name, never user text). */
  readonly op?: string;
  /** The display label of the cell a cellRef node reads ("Prices / Unit price / 1"). */
  readonly refers?: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
}

interface ComputedCellContext {
  readonly row: string;
  readonly column: string;
  readonly nodes: readonly NodeContext[];
  readonly edges: number;
  readonly schedule?: 'interval' | 'daily';
  readonly paused?: true;
  readonly triggerOnDependencyChange?: true;
  readonly webhookTrigger?: true;
  readonly historyEnabled?: true;
}

interface ColumnContext {
  readonly name: string;
  readonly type: string;
  readonly format?: string;
  /** Only with the opt-in setting: redacted shapes of a few values. */
  readonly samples?: readonly string[];
}

interface TableContext {
  readonly name: string;
  readonly rowCount: number;
  readonly namedRows: readonly string[];
  readonly columns: readonly ColumnContext[];
  readonly mergedRanges: number;
  readonly computedCells: readonly ComputedCellContext[];
}

export interface WorkbookContext {
  readonly workbook: string;
  readonly sampleValues: 'none' | 'redacted';
  readonly tables: readonly TableContext[];
  /** Tables left out because the context reached maxAiContextChars. */
  readonly omittedTables: number;
  readonly customBlocks: number;
}

const OPERATOR_KINDS: ReadonlySet<SchemaNode['kind']> = new Set(['logic', 'math', 'aggregate']);

/** A node's kind, operator and port types: never its configuration values. */
const nodeContextOf = (node: SchemaNode): NodeContext => {
  const config: unknown = 'config' in node ? node.config : undefined;
  const op =
    OPERATOR_KINDS.has(node.kind) &&
    typeof config === 'object' &&
    config !== null &&
    'op' in config &&
    typeof config.op === 'string'
      ? config.op
      : undefined;
  const refers = node.kind === 'cellRef' ? node.config.ref.label : undefined;
  return {
    kind: node.kind,
    ...(op === undefined ? {} : { op }),
    ...(refers === undefined ? {} : { refers }),
    inputs: node.inputs.map((port) => port.type),
    outputs: node.outputs.map((port) => port.type),
  };
};

/** Replaces every letter by a or A and every digit by 9; other characters stay (the shape). */
const maskText = (text: string): string => {
  const masked = Array.from(text, (char) => {
    if (/\p{Lu}/u.test(char)) return 'A';
    if (/\p{L}|\p{M}/u.test(char)) return 'a';
    if (/\p{N}/u.test(char)) return '9';
    if (/\s/u.test(char)) return ' ';
    return char;
  });
  return masked.length > maxAiSampleValueChars
    ? `${masked.slice(0, maxAiSampleValueChars).join('')}…`
    : masked.join('');
};

/**
 * The redacted shape of a value, or null for an empty one. Booleans, JSON and arrays keep only
 * their type: their content cannot be masked character by character.
 */
export const redactSample = (value: CellValue): string | null => {
  switch (value.type) {
    case 'empty':
      return null;
    case 'number':
    case 'text':
    case 'datetime':
      return maskText(value.value);
    case 'currency':
      return `${maskText(value.amount)} ${value.currency}`;
    case 'boolean':
      return '<boolean>';
    case 'json':
      return '<json>';
    case 'array':
      return `<array of ${String(value.items.length)}>`;
  }
};

const rowLabel = (table: Table, index: number): string =>
  table.rows[index]?.name ?? `row ${String(index + 1)}`;

const computedCellOf = (table: Table, cell: Cell): ComputedCellContext | null => {
  if (cell.schema === undefined) return null;
  const rowIndex = table.rows.findIndex((row) => row.id === cell.rowId);
  const column = table.columns.find((c) => c.id === cell.columnId);
  const settings = cell.settings;
  return {
    row: rowLabel(table, rowIndex),
    column: column?.name ?? '?',
    nodes: cell.schema.nodes.map(nodeContextOf),
    edges: cell.schema.edges.length,
    ...(settings?.schedule === undefined ? {} : { schedule: settings.schedule.type }),
    ...(settings?.paused === true ? { paused: true } : {}),
    ...(settings?.triggerOnDependencyChange === true ? { triggerOnDependencyChange: true } : {}),
    ...(settings?.webhookTrigger === true ? { webhookTrigger: true } : {}),
    ...(settings?.historyEnabled === true ? { historyEnabled: true } : {}),
  };
};

const samplesOf = (table: Table, columnId: string): string[] => {
  const samples: string[] = [];
  for (const cell of table.cells) {
    if (samples.length >= maxAiSampleValuesPerColumn) break;
    if (cell.columnId !== columnId) continue;
    const sample = redactSample(cell.value);
    if (sample !== null) samples.push(sample);
  }
  return samples;
};

const tableContextOf = (table: Table, options: ContextOptions): TableContext => ({
  name: table.name,
  rowCount: table.rows.length,
  namedRows: table.rows
    .flatMap((row) => (row.name === undefined ? [] : [row.name]))
    .slice(0, maxAiRowNamesPerTable),
  columns: table.columns.map((column) => ({
    name: column.name,
    type: column.type,
    ...(column.format === undefined ? {} : { format: column.format }),
    ...(options.sampleValues ? { samples: samplesOf(table, column.id) } : {}),
  })),
  mergedRanges: table.merges?.length ?? 0,
  computedCells: table.cells.flatMap((cell) => {
    const computed = computedCellOf(table, cell);
    return computed === null ? [] : [computed];
  }),
});

/**
 * The model's view of `workbook`: metadata and schema only, plus redacted samples when the
 * workspace opted in. Tables are added in order while the JSON stays within maxAiContextChars.
 */
export const buildWorkbookContext = (
  workbook: Workbook,
  options: ContextOptions,
): WorkbookContext => {
  const tables: TableContext[] = [];
  const base = {
    workbook: workbook.name,
    sampleValues: options.sampleValues ? ('redacted' as const) : ('none' as const),
    customBlocks: workbook.customBlocks?.length ?? 0,
  };
  let size = JSON.stringify({ ...base, tables, omittedTables: workbook.tables.length }).length;
  for (const table of workbook.tables) {
    const context = tableContextOf(table, options);
    const added = JSON.stringify(context).length + 1;
    if (size + added > maxAiContextChars) break;
    tables.push(context);
    size += added;
  }
  return { ...base, tables, omittedTables: workbook.tables.length - tables.length };
};
