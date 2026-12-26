// What diffWorkbooks reports (P42). Values, schemas, settings and styles are the canonical data
// of the contracts, never display strings: the host formats them (and translates every word).
import type {
  CanvasPosition,
  CanvasSize,
  CellId,
  CellSchema,
  CellSettings,
  CellStyle,
  CellValue,
  Column,
  ColumnId,
  CustomBlockId,
  MergedRange,
  Row,
  RowId,
  TableId,
} from '@livetables/contracts';

/** The separate groups of a diff, in the order they are listed. */
export type DiffGroup = 'structure' | 'content' | 'style';
export const DIFF_GROUPS: readonly DiffGroup[] = ['structure', 'content', 'style'];

export type DiffChange = 'added' | 'changed' | 'removed';
export const DIFF_CHANGES: readonly DiffChange[] = ['added', 'changed', 'removed'];

/** A table as people name it: its name in the draft (in the base, once removed). */
export interface DiffTableRef {
  readonly tableId: TableId;
  readonly tableName: string;
}

/** A cell as people name it: table, column name and row number (and row name, if any). */
export interface DiffCellRef extends DiffTableRef {
  readonly cellId: CellId;
  readonly columnId: ColumnId;
  readonly columnName: string;
  readonly rowId: RowId;
  /** Counted from 1, in the draft. */
  readonly rowNumber: number;
  readonly rowName: string | null;
}

/** A table's own fields (its columns, rows and cells are diffed separately). */
export interface DiffTableShape {
  readonly name: string;
  readonly position: CanvasPosition;
  readonly size: CanvasSize;
}

/**
 * What changed in a cell's schema, counted over all its nodes, including the bodies of repeat
 * and map blocks. A node is changed when its kind, version, ports or config changed.
 */
export interface SchemaChangeSummary {
  readonly nodesAdded: number;
  readonly nodesRemoved: number;
  readonly nodesChanged: number;
  readonly edgesAdded: number;
  readonly edgesRemoved: number;
}

interface EntryBase {
  /** Stable and unique within one diff (for lists). */
  readonly key: string;
  readonly change: DiffChange;
}

export type StructureEntry = EntryBase & { readonly group: 'structure' } & (
    | {
        readonly target: 'table';
        readonly table: DiffTableRef;
        /** The fields that differ (changed tables only). */
        readonly fields: readonly (keyof DiffTableShape)[];
        readonly before: DiffTableShape | null;
        readonly after: DiffTableShape | null;
        /** Cells of an added or removed table (they are not listed one by one). */
        readonly cells: number;
      }
    | {
        readonly target: 'column';
        readonly table: DiffTableRef;
        readonly fields: readonly (keyof Column)[];
        readonly before: Column | null;
        readonly after: Column | null;
        /** Cells of an added or removed column. */
        readonly cells: number;
      }
    | {
        readonly target: 'row';
        readonly table: DiffTableRef;
        /** Counted from 1, in the draft (in the base, once removed). */
        readonly rowNumber: number;
        readonly fields: readonly (keyof Row)[];
        readonly before: Row | null;
        readonly after: Row | null;
        /** Cells of an added or removed row. */
        readonly cells: number;
      }
    | {
        readonly target: 'merge';
        readonly table: DiffTableRef;
        readonly range: MergedRange;
      }
  );

export type ContentEntry = EntryBase & { readonly group: 'content' } & (
    | {
        readonly target: 'cell';
        readonly aspect: 'value';
        readonly cell: DiffCellRef;
        /** Null: empty (or no cell at all). */
        readonly before: CellValue | null;
        readonly after: CellValue | null;
        /** The cell has a schema in the draft: its value is computed, not typed. */
        readonly computed: boolean;
      }
    | {
        readonly target: 'cell';
        readonly aspect: 'schema';
        readonly cell: DiffCellRef;
        readonly before: CellSchema | null;
        readonly after: CellSchema | null;
        readonly summary: SchemaChangeSummary;
      }
    | {
        readonly target: 'cell';
        readonly aspect: 'settings';
        readonly cell: DiffCellRef;
        readonly before: CellSettings | null;
        readonly after: CellSettings | null;
        readonly fields: readonly (keyof CellSettings)[];
      }
    | {
        readonly target: 'customBlock';
        readonly blockId: CustomBlockId;
        readonly name: string;
        /** Versions in the base and in the draft (0: none). */
        readonly versionsBefore: number;
        readonly versionsAfter: number;
      }
  );

export type StyleEntry = EntryBase & {
  readonly group: 'style';
  readonly target: 'cell';
  readonly cell: DiffCellRef;
  /** Null: no style. */
  readonly before: CellStyle | null;
  readonly after: CellStyle | null;
  readonly fields: readonly (keyof CellStyle)[];
};

export type DiffEntry = StructureEntry | ContentEntry | StyleEntry;
