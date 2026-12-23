import { CellId, type CellSchema } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { storedSchemaAt } from './apply.js';
import { cellForNodes, indexesOf, nodesForCell } from './sync.js';

const TOTAL: CellSchema = (() => {
  const schema = storedSchemaAt(sampleWorkbook, {
    tableId: 'order',
    rowId: 'order-r4',
    columnId: 'order-total',
  });
  if (schema === null) throw new Error('sample schema missing');
  return schema;
})();

describe('table to schema', () => {
  it('selects the blocks that read the selected cell', () => {
    expect(
      nodesForCell(TOTAL, sampleWorkbook, {
        tableId: 'order',
        rowId: 'order-r2',
        columnId: 'order-total',
      }),
    ).toEqual(['line2']);
  });

  it('selects nothing for a cell no block reads, or a position with no cell', () => {
    expect(
      nodesForCell(TOTAL, sampleWorkbook, {
        tableId: 'order',
        rowId: 'order-r1',
        columnId: 'order-item',
      }),
    ).toEqual([]);
    expect(
      nodesForCell(TOTAL, sampleWorkbook, {
        tableId: 'order',
        rowId: 'order-r4',
        columnId: 'order-quantity',
      }),
    ).toEqual([]);
  });
});

describe('schema to table', () => {
  it('selects the cell the only selected block points at', () => {
    expect(cellForNodes(TOTAL, sampleWorkbook, new Set(['line3']))).toEqual({
      cellId: 'order-total-3',
      tableId: 'order',
      rowId: 'order-r3',
      columnId: 'order-total',
      row: 2,
      col: 2,
    });
  });

  it('selects no cell for several blocks, none, or a block with no cell', () => {
    expect(cellForNodes(TOTAL, sampleWorkbook, new Set(['line1', 'line2']))).toBeUndefined();
    expect(cellForNodes(TOTAL, sampleWorkbook, new Set())).toBeUndefined();
    expect(cellForNodes(TOTAL, sampleWorkbook, new Set(['all']))).toBeUndefined();
    expect(cellForNodes(TOTAL, sampleWorkbook, new Set(['missing']))).toBeUndefined();
  });

  it('selects no cell when the cell a block points at is gone', () => {
    const gone: CellSchema = {
      ...TOTAL,
      nodes: TOTAL.nodes.map((node) =>
        node.id === 'line1' && node.kind === 'cellRef'
          ? { ...node, config: { ref: { ...node.config.ref, id: CellId.parse('gone') } } }
          : node,
      ),
    };
    expect(cellForNodes(gone, sampleWorkbook, new Set(['line1']))).toBeUndefined();
  });
});

describe('indexesOf', () => {
  it('finds a position’s row and column, and nothing once one is gone', () => {
    expect(
      indexesOf(sampleWorkbook, { tableId: 'prices', rowId: 'prices-r3', columnId: 'prices-unit' }),
    ).toEqual({ row: 2, col: 1 });
    expect(
      indexesOf(sampleWorkbook, { tableId: 'prices', rowId: 'gone', columnId: 'prices-unit' }),
    ).toBeUndefined();
    expect(
      indexesOf(sampleWorkbook, { tableId: 'prices', rowId: 'prices-r1', columnId: 'gone' }),
    ).toBeUndefined();
    expect(
      indexesOf(sampleWorkbook, { tableId: 'gone', rowId: 'prices-r1', columnId: 'prices-unit' }),
    ).toBeUndefined();
  });
});
