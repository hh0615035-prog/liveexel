// Compares a base workbook with a draft of it (P42). Pure: no clock, no I/O, inputs untouched.
// Tables, columns, rows and cells are matched by id; a cell by its position (table, row,
// column). Cells inside an added or removed table, row or column are not listed one by one: the
// structure entry counts them instead.
import {
  CellSettings,
  CellStyle,
  Column,
  Row,
  type Cell,
  type CellSchema,
  type CellValue,
  type CustomBlock,
  type MergedRange,
  type SchemaNode,
  type Table,
  type Workbook,
} from '@livetables/contracts';
import { sameData } from '../operations/same-data.js';
import type {
  ContentEntry,
  DiffCellRef,
  DiffEntry,
  DiffTableRef,
  DiffTableShape,
  SchemaChangeSummary,
  StructureEntry,
  StyleEntry,
} from './types.js';

const TABLE_FIELDS: readonly (keyof DiffTableShape)[] = ['name', 'position', 'size'];
const COLUMN_FIELDS = Column.keyof().options;
const ROW_FIELDS = Row.keyof().options;
const STYLE_FIELDS = CellStyle.keyof().options;
const SETTINGS_FIELDS = CellSettings.keyof().options;

/** The fields whose values differ (an absent object counts as all fields absent). */
const changedFields = <T extends object, K extends keyof T>(
  fields: readonly K[],
  before: T | null,
  after: T | null,
): K[] => fields.filter((field) => !sameData(before?.[field], after?.[field]));

const byId = <T extends { readonly id: string }>(items: readonly T[]): Map<string, T> =>
  new Map(items.map((item) => [item.id, item]));

/** Draft items in draft order, then the removed ones in base order. */
const inListOrder = <T extends { readonly id: string }>(
  base: readonly T[],
  draft: readonly T[],
): { readonly before: T | null; readonly after: T | null; readonly index: number }[] => {
  const baseById = byId(base);
  const draftIds = new Set(draft.map((item) => item.id));
  return [
    ...draft.map((item, index) => ({ before: baseById.get(item.id) ?? null, after: item, index })),
    ...base
      .map((item, index) => ({ before: item, after: null, index }))
      .filter((entry) => !draftIds.has(entry.before.id)),
  ];
};

const changeOf = (before: unknown, after: unknown): 'added' | 'removed' | 'changed' =>
  before === null ? 'added' : after === null ? 'removed' : 'changed';

const positionKey = (rowId: string, columnId: string): string => `${rowId}\u0000${columnId}`;

const valueOf = (cell: Cell | undefined): CellValue | null =>
  cell === undefined || cell.value.type === 'empty' ? null : cell.value;

/** A style with no field set is no style. */
const styleOf = (cell: Cell | undefined): CellStyle | null => {
  const style = cell?.style;
  return style === undefined || STYLE_FIELDS.every((field) => style[field] === undefined)
    ? null
    : style;
};

const tableShape = (table: Table): DiffTableShape => ({
  name: table.name,
  position: table.position,
  size: table.size,
});

const mergeKey = (range: MergedRange): string =>
  [range.topRowId, range.leftColumnId, range.bottomRowId, range.rightColumnId].join(':');

// --- Schemas -------------------------------------------------------------------------------

/** A node without its repeat / map body: the body's nodes are compared on their own. */
const nodeShape = (node: SchemaNode): unknown => {
  if (node.kind === 'repeat') return { ...node, config: { iterations: node.config.iterations } };
  if (node.kind === 'map') return { ...node, config: {} };
  return node;
};

interface FlatSchema {
  readonly nodes: Map<string, unknown>;
  readonly edges: Set<string>;
}

/** Every node and edge, keyed by its path through repeat / map bodies. Iterative. */
const flatten = (schema: CellSchema | null): FlatSchema => {
  const nodes = new Map<string, unknown>();
  const edges = new Set<string>();
  const pending: [CellSchema, string][] = schema === null ? [] : [[schema, '']];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [graph, prefix] = next;
    for (const node of graph.nodes) {
      const path = `${prefix}${node.id}`;
      nodes.set(path, nodeShape(node));
      if (node.kind === 'repeat' || node.kind === 'map')
        pending.push([node.config.body, `${path}/`]);
    }
    for (const edge of graph.edges) {
      edges.add(`${prefix}${edge.from.nodeId}.${edge.from.port}>${edge.to.nodeId}.${edge.to.port}`);
    }
  }
  return { nodes, edges };
};

/** Counts what changed between two schemas (null: no schema). */
export const summarizeSchemaChange = (
  before: CellSchema | null,
  after: CellSchema | null,
): SchemaChangeSummary => {
  const old = flatten(before);
  const next = flatten(after);
  let nodesAdded = 0;
  let nodesChanged = 0;
  for (const [path, shape] of next.nodes) {
    if (!old.nodes.has(path)) nodesAdded += 1;
    else if (!sameData(old.nodes.get(path), shape)) nodesChanged += 1;
  }
  const nodesRemoved = [...old.nodes.keys()].filter((path) => !next.nodes.has(path)).length;
  const edgesAdded = [...next.edges].filter((edge) => !old.edges.has(edge)).length;
  const edgesRemoved = [...old.edges].filter((edge) => !next.edges.has(edge)).length;
  return { nodesAdded, nodesRemoved, nodesChanged, edgesAdded, edgesRemoved };
};

// --- Tables --------------------------------------------------------------------------------

interface Groups {
  readonly structure: StructureEntry[];
  readonly content: ContentEntry[];
  readonly style: StyleEntry[];
}

const countCells = (table: Table, keep: (cell: Cell) => boolean): number =>
  table.cells.filter(keep).length;

const diffColumns = (groups: Groups, ref: DiffTableRef, base: Table, draft: Table): void => {
  for (const { before, after } of inListOrder(base.columns, draft.columns)) {
    const fields = changedFields(COLUMN_FIELDS, before, after);
    if (fields.length === 0) continue;
    const change = changeOf(before, after);
    const columnId = (after ?? before)?.id;
    const source = after === null ? base : draft;
    groups.structure.push({
      key: `column:${ref.tableId}:${columnId ?? ''}`,
      group: 'structure',
      target: 'column',
      change,
      table: ref,
      fields: change === 'changed' ? fields : [],
      before,
      after,
      cells: change === 'changed' ? 0 : countCells(source, (cell) => cell.columnId === columnId),
    });
  }
};

const diffRows = (groups: Groups, ref: DiffTableRef, base: Table, draft: Table): void => {
  for (const { before, after, index } of inListOrder(base.rows, draft.rows)) {
    const fields = changedFields(ROW_FIELDS, before, after);
    if (fields.length === 0) continue;
    const change = changeOf(before, after);
    const rowId = (after ?? before)?.id;
    const source = after === null ? base : draft;
    groups.structure.push({
      key: `row:${ref.tableId}:${rowId ?? ''}`,
      group: 'structure',
      target: 'row',
      change,
      table: ref,
      rowNumber: index + 1,
      fields: change === 'changed' ? fields : [],
      before,
      after,
      cells: change === 'changed' ? 0 : countCells(source, (cell) => cell.rowId === rowId),
    });
  }
};

const diffMerges = (groups: Groups, ref: DiffTableRef, base: Table, draft: Table): void => {
  const baseKeys = new Set((base.merges ?? []).map(mergeKey));
  const draftKeys = new Set((draft.merges ?? []).map(mergeKey));
  const push = (range: MergedRange, change: 'added' | 'removed'): void => {
    groups.structure.push({
      key: `merge:${ref.tableId}:${mergeKey(range)}`,
      group: 'structure',
      target: 'merge',
      change,
      table: ref,
      range,
    });
  };
  for (const range of draft.merges ?? []) if (!baseKeys.has(mergeKey(range))) push(range, 'added');
  for (const range of base.merges ?? [])
    if (!draftKeys.has(mergeKey(range))) push(range, 'removed');
};

const diffCells = (groups: Groups, ref: DiffTableRef, base: Table, draft: Table): void => {
  const baseRows = new Set(base.rows.map((row) => row.id));
  const baseColumns = new Set(base.columns.map((column) => column.id));
  const rowIndex = new Map(draft.rows.map((row, index) => [row.id, index]));
  const columnIndex = new Map(draft.columns.map((column, index) => [column.id, index]));
  const columns = byId(draft.columns);
  const shared = (cell: Cell): boolean =>
    baseRows.has(cell.rowId) &&
    baseColumns.has(cell.columnId) &&
    rowIndex.has(cell.rowId) &&
    columnIndex.has(cell.columnId);
  const baseCells = new Map(
    base.cells.filter(shared).map((cell) => [positionKey(cell.rowId, cell.columnId), cell]),
  );
  const draftCells = new Map(
    draft.cells.filter(shared).map((cell) => [positionKey(cell.rowId, cell.columnId), cell]),
  );
  const positions = [...new Map([...baseCells, ...draftCells]).values()]
    .map((cell) => ({
      rowId: cell.rowId,
      columnId: cell.columnId,
      row: rowIndex.get(cell.rowId) ?? 0,
      column: columnIndex.get(cell.columnId) ?? 0,
    }))
    .sort((left, right) => left.row - right.row || left.column - right.column);

  for (const { rowId, columnId, row } of positions) {
    const position = positionKey(rowId, columnId);
    const before = baseCells.get(position);
    const after = draftCells.get(position);
    const cellId = (after ?? before)?.id;
    if (cellId === undefined) continue;
    const draftRow = draft.rows[row];
    const cell: DiffCellRef = {
      ...ref,
      cellId,
      columnId,
      columnName: columns.get(columnId)?.name ?? '',
      rowId,
      rowNumber: row + 1,
      rowName: draftRow?.name ?? null,
    };
    const key = `${ref.tableId}:${rowId}:${columnId}`;

    const valueBefore = valueOf(before);
    const valueAfter = valueOf(after);
    if (!sameData(valueBefore, valueAfter)) {
      groups.content.push({
        key: `value:${key}`,
        group: 'content',
        target: 'cell',
        aspect: 'value',
        change: changeOf(valueBefore, valueAfter),
        cell,
        before: valueBefore,
        after: valueAfter,
        computed: after?.schema !== undefined,
      });
    }

    const schemaBefore = before?.schema ?? null;
    const schemaAfter = after?.schema ?? null;
    if (!sameData(schemaBefore, schemaAfter)) {
      groups.content.push({
        key: `schema:${key}`,
        group: 'content',
        target: 'cell',
        aspect: 'schema',
        change: changeOf(schemaBefore, schemaAfter),
        cell,
        before: schemaBefore,
        after: schemaAfter,
        summary: summarizeSchemaChange(schemaBefore, schemaAfter),
      });
    }

    const settingsBefore = before?.settings ?? null;
    const settingsAfter = after?.settings ?? null;
    const settingsFields = changedFields(SETTINGS_FIELDS, settingsBefore, settingsAfter);
    if (!sameData(settingsBefore, settingsAfter)) {
      groups.content.push({
        key: `settings:${key}`,
        group: 'content',
        target: 'cell',
        aspect: 'settings',
        change: changeOf(settingsBefore, settingsAfter),
        cell,
        before: settingsBefore,
        after: settingsAfter,
        fields: settingsFields,
      });
    }

    const styleBefore = styleOf(before);
    const styleAfter = styleOf(after);
    const styleFields = changedFields(STYLE_FIELDS, styleBefore, styleAfter);
    if (styleFields.length > 0) {
      groups.style.push({
        key: `style:${key}`,
        group: 'style',
        target: 'cell',
        change: changeOf(styleBefore, styleAfter),
        cell,
        before: styleBefore,
        after: styleAfter,
        fields: styleFields,
      });
    }
  }
};

const diffTable = (groups: Groups, before: Table | null, after: Table | null): void => {
  const table = after ?? before;
  if (table === null) return;
  const ref: DiffTableRef = { tableId: table.id, tableName: table.name };
  if (before === null || after === null) {
    groups.structure.push({
      key: `table:${table.id}`,
      group: 'structure',
      target: 'table',
      change: before === null ? 'added' : 'removed',
      table: ref,
      fields: [],
      before: before === null ? null : tableShape(before),
      after: after === null ? null : tableShape(after),
      cells: table.cells.length,
    });
    return;
  }
  const fields = changedFields(TABLE_FIELDS, tableShape(before), tableShape(after));
  if (fields.length > 0) {
    groups.structure.push({
      key: `table:${table.id}`,
      group: 'structure',
      target: 'table',
      change: 'changed',
      table: ref,
      fields,
      before: tableShape(before),
      after: tableShape(after),
      cells: 0,
    });
  }
  diffColumns(groups, ref, before, after);
  diffRows(groups, ref, before, after);
  diffMerges(groups, ref, before, after);
  diffCells(groups, ref, before, after);
};

const diffCustomBlocks = (
  groups: Groups,
  base: readonly CustomBlock[],
  draft: readonly CustomBlock[],
): void => {
  for (const { before, after } of inListOrder(base, draft)) {
    const block = after ?? before;
    if (block === null || sameData(before, after)) continue;
    groups.content.push({
      key: `block:${block.id}`,
      group: 'content',
      target: 'customBlock',
      change: changeOf(before, after),
      blockId: block.id,
      name: block.name,
      versionsBefore: before?.versions.length ?? 0,
      versionsAfter: after?.versions.length ?? 0,
    });
  }
};

/**
 * Everything that differs between `base` and `draft`, as one ordered list: the structure group
 * (tables, then per table its columns, rows and merges), the content group (cell values, schemas
 * and settings, then custom blocks) and the style group. Tables, columns, rows and cells follow
 * the draft's order; removed ones follow, in the base's order.
 */
export const diffWorkbooks = (base: Workbook, draft: Workbook): DiffEntry[] => {
  const groups: Groups = { structure: [], content: [], style: [] };
  for (const { before, after } of inListOrder(base.tables, draft.tables)) {
    diffTable(groups, before, after);
  }
  diffCustomBlocks(groups, base.customBlocks ?? [], draft.customBlocks ?? []);
  return [...groups.structure, ...groups.content, ...groups.style];
};
