// What the review panel shows for each diff entry (P42): filtering, the words for it, and where
// on the canvas it is. The engine's diff carries no display text; every word comes from i18n.
import type { CellSettings, CellStyle, CellValue, Column, Row } from '@livetables/contracts';
import type {
  DiffChange,
  DiffEntry,
  DiffGroup,
  DiffTableShape,
  SchemaChangeSummary,
  StructureEntry,
} from '@livetables/engine';
import { canonicalText, type CellWords } from '../grid/cell-text.js';
import type { MessageKey, Translate } from '../i18n/translate.js';

/** Which entries the panel lists. */
export interface ReviewFilter {
  readonly group: DiffGroup | 'all';
  readonly changes: ReadonlySet<DiffChange>;
  /** Values of cells with a schema change by themselves (recomputes): hidden unless asked for. */
  readonly computed: boolean;
}

export const DEFAULT_REVIEW_FILTER: ReviewFilter = {
  group: 'all',
  changes: new Set<DiffChange>(['added', 'changed', 'removed']),
  computed: false,
};

/** Entries shown at first, and added by each "show more". */
export const REVIEW_PAGE_SIZE = 200;

const isComputedValue = (entry: DiffEntry): boolean =>
  entry.group === 'content' &&
  entry.target === 'cell' &&
  entry.aspect === 'value' &&
  entry.computed;

export const filterEntries = (
  entries: readonly DiffEntry[],
  filter: ReviewFilter,
): readonly DiffEntry[] =>
  entries.filter(
    (entry) =>
      (filter.group === 'all' || entry.group === filter.group) &&
      filter.changes.has(entry.change) &&
      (filter.computed || !isComputedValue(entry)),
  );

/** Where an entry is on the canvas: a whole table, or a grid position in one. */
export type ReviewTarget =
  | { readonly kind: 'table'; readonly tableId: string }
  | {
      readonly kind: 'position';
      readonly tableId: string;
      readonly rowId: string | undefined;
      readonly columnId: string | undefined;
    };

const structureTarget = (entry: StructureEntry): ReviewTarget | undefined => {
  const tableId = entry.table.tableId;
  const table = { kind: 'table', tableId } as const;
  switch (entry.target) {
    case 'table':
      return entry.change === 'removed' ? undefined : table;
    case 'column':
      return entry.after === null
        ? table
        : { kind: 'position', tableId, rowId: undefined, columnId: entry.after.id };
    case 'row':
      return entry.after === null
        ? table
        : { kind: 'position', tableId, rowId: entry.after.id, columnId: undefined };
    case 'merge':
      return entry.change === 'removed'
        ? table
        : {
            kind: 'position',
            tableId,
            rowId: entry.range.topRowId,
            columnId: entry.range.leftColumnId,
          };
  }
};

/**
 * Where to show an entry; undefined when it is not on the canvas (a removed table, a custom
 * block). Removed columns, rows and merges show their table.
 */
export const reviewTargetOf = (entry: DiffEntry): ReviewTarget | undefined => {
  if (entry.group === 'structure') return structureTarget(entry);
  if (entry.target === 'customBlock') return undefined;
  const { tableId, rowId, columnId } = entry.cell;
  return { kind: 'position', tableId, rowId, columnId };
};

const CHANGE_KEYS: Readonly<Record<DiffChange, MessageKey>> = {
  added: 'review.change.added',
  changed: 'review.change.changed',
  removed: 'review.change.removed',
};

export const GROUP_KEYS: Readonly<Record<DiffGroup, MessageKey>> = {
  structure: 'review.group.structure',
  content: 'review.group.content',
  style: 'review.group.style',
};

export const changeLabel = (change: DiffChange, t: Translate): string => t(CHANGE_KEYS[change]);

/** Every field an entry can list (`id` never changes, but columns and rows have it). */
type EntryField =
  keyof DiffTableShape | keyof Column | keyof Row | keyof CellSettings | keyof CellStyle;

const FIELD_KEYS: Readonly<Record<EntryField, MessageKey>> = {
  id: 'review.field.id',
  name: 'review.field.name',
  position: 'review.field.position',
  size: 'review.field.size',
  type: 'review.field.type',
  width: 'review.field.width',
  format: 'review.field.format',
  height: 'review.field.height',
  schedule: 'review.field.schedule',
  paused: 'review.field.paused',
  triggerOnDependencyChange: 'review.field.triggerOnDependencyChange',
  webhookTrigger: 'review.field.webhookTrigger',
  changeThresholdPercent: 'review.field.changeThresholdPercent',
  historyEnabled: 'review.field.historyEnabled',
  textColor: 'review.field.textColor',
  backgroundColor: 'review.field.backgroundColor',
  bold: 'review.field.bold',
  italic: 'review.field.italic',
  underline: 'review.field.underline',
  align: 'review.field.align',
  border: 'review.field.border',
  radius: 'review.field.radius',
  font: 'review.field.font',
};

const fieldNames = (fields: readonly EntryField[], t: Translate): string =>
  fields.map((field) => t(FIELD_KEYS[field])).join(', ');

const fieldsText = (fields: readonly EntryField[], t: Translate): string =>
  fields.length === 0 ? '' : t('review.fields', { fields: fieldNames(fields, t) });

/** A value as stored (canonical), never in the user's locale format. */
export const valueText = (value: CellValue | null, t: Translate, words: CellWords): string =>
  value === null ? t('review.value.empty') : canonicalText(value, words);

const SUMMARY_KEYS: readonly [keyof SchemaChangeSummary, MessageKey][] = [
  ['nodesAdded', 'review.schema.nodesAdded'],
  ['nodesRemoved', 'review.schema.nodesRemoved'],
  ['nodesChanged', 'review.schema.nodesChanged'],
  ['edgesAdded', 'review.schema.edgesAdded'],
  ['edgesRemoved', 'review.schema.edgesRemoved'],
];

/** One line for a schema change, such as "nodes added: 2, edges removed: 1". */
export const schemaSummaryText = (summary: SchemaChangeSummary, t: Translate): string => {
  const parts = SUMMARY_KEYS.filter(([field]) => summary[field] > 0).map(([field, key]) =>
    t(key, { count: summary[field] }),
  );
  return parts.length === 0 ? t('review.schema.reordered') : parts.join(', ');
};

const cellsText = (cells: number, t: Translate): string =>
  cells === 0 ? '' : t('review.cells', { count: cells });

/** The non-empty parts of a detail line. */
const joined = (...parts: readonly string[]): string =>
  parts.filter((part) => part !== '').join(' · ');

/** What an entry is (its title) and what changed in it (its detail; may be empty). */
export interface EntryText {
  readonly title: string;
  readonly detail: string;
}

const structureText = (entry: StructureEntry, t: Translate): EntryText => {
  const table = entry.table.tableName;
  switch (entry.target) {
    case 'table':
      return {
        title: t('review.target.table', { table }),
        detail: joined(fieldsText(entry.fields, t), cellsText(entry.cells, t)),
      };
    case 'column':
      return {
        title: t('review.target.column', {
          column: (entry.after ?? entry.before)?.name ?? '',
          table,
        }),
        detail: joined(fieldsText(entry.fields, t), cellsText(entry.cells, t)),
      };
    case 'row':
      return {
        title: t('review.target.row', {
          row: entry.after?.name ?? entry.before?.name ?? entry.rowNumber,
          table,
        }),
        detail: joined(fieldsText(entry.fields, t), cellsText(entry.cells, t)),
      };
    case 'merge':
      return { title: t('review.target.merge', { table }), detail: '' };
  }
};

export const entryText = (entry: DiffEntry, t: Translate, words: CellWords): EntryText => {
  if (entry.group === 'structure') return structureText(entry, t);
  if (entry.target === 'customBlock') {
    return {
      title: t('review.target.block', { name: entry.name }),
      detail: t('review.versions', { before: entry.versionsBefore, after: entry.versionsAfter }),
    };
  }
  const { tableName, columnName, rowName, rowNumber } = entry.cell;
  const title = t('flow.reference', {
    table: tableName,
    field: columnName,
    row: rowName ?? rowNumber,
  });
  if (entry.group === 'style') {
    return { title, detail: t('review.styleFields', { fields: fieldNames(entry.fields, t) }) };
  }
  switch (entry.aspect) {
    case 'value':
      return {
        title,
        detail: t(entry.computed ? 'review.value.computedChange' : 'review.value.change', {
          before: valueText(entry.before, t, words),
          after: valueText(entry.after, t, words),
        }),
      };
    case 'schema':
      return {
        title,
        detail: t('review.schema', { summary: schemaSummaryText(entry.summary, t) }),
      };
    case 'settings':
      return { title, detail: t('review.settingsFields', { fields: fieldNames(entry.fields, t) }) };
  }
};
