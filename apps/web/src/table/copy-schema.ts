// "Copy with schema": the selected cells with their values and schemas, as JSON for the internal
// clipboard. IDs stay as they are (cells, rows, columns, nodes, blocks), the custom blocks the
// schemas use come along, and every secretRef is taken out (stripSecretRefs): the blocks that had
// one are marked "needs a secret".
import {
  stripSecretRefs,
  type CellSchema,
  type CellValue,
  type CustomBlock,
  type NodeId,
  type Workbook,
} from '@livetables/contracts';
import { blocksUsedBy } from '@livetables/engine';
import { rangePositions, type Range } from '../grid/selection.js';
import type { TableModel } from './table-model.js';

/** What the clip says it is, for whoever reads it back. */
export const SCHEMA_CLIP_FORMAT = 'livetables/cells-with-schema';

export interface CopiedCell {
  readonly cellId: string;
  readonly rowId: string;
  readonly columnId: string;
  readonly value: CellValue;
  readonly schema?: CellSchema;
  /** Nodes of the schema that lost their secretRef. */
  readonly needsSecret?: readonly NodeId[];
}

export interface SchemaClip {
  readonly format: typeof SCHEMA_CLIP_FORMAT;
  readonly version: 1;
  readonly tableId: string;
  /** The range's stored cells, row by row. */
  readonly cells: readonly CopiedCell[];
  /** The custom blocks the schemas use, directly or through other blocks. */
  readonly blocks: readonly CustomBlock[];
}

export interface SchemaCopy {
  readonly clip: SchemaClip;
  /** The clip as JSON. */
  readonly text: string;
  /** How many nodes now need a secret. */
  readonly needsSecret: number;
}

/** The stored cells of a range, with their schemas stripped of secretRefs. */
export const copyWithSchema = (workbook: Workbook, model: TableModel, range: Range): SchemaCopy => {
  const library = workbook.customBlocks ?? [];
  const used = new Set<string>();
  let needsSecret = 0;
  const cells = [...rangePositions(range)].flatMap(({ row, col }): CopiedCell[] => {
    const rowId = model.rows[row]?.id;
    const columnId = model.columns[col]?.id;
    const cell =
      rowId === undefined || columnId === undefined ? undefined : model.cellAt(rowId, columnId);
    if (cell === undefined) return [];
    const base = { cellId: cell.id, rowId: cell.rowId, columnId: cell.columnId, value: cell.value };
    if (cell.schema === undefined) return [base];
    const stripped = stripSecretRefs(cell.schema);
    for (const block of blocksUsedBy(library, cell.schema)) used.add(block.id);
    needsSecret += stripped.needsSecret.length;
    return [
      {
        ...base,
        schema: stripped.schema,
        ...(stripped.needsSecret.length === 0 ? {} : { needsSecret: stripped.needsSecret }),
      },
    ];
  });
  const clip: SchemaClip = {
    format: SCHEMA_CLIP_FORMAT,
    version: 1,
    tableId: model.table.id,
    cells,
    blocks: library.filter((block) => used.has(block.id)),
  };
  return { clip, text: JSON.stringify(clip), needsSecret };
};
