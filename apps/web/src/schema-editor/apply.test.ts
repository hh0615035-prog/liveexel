import { CellSchema, Workbook, type Operation } from '@livetables/contracts';
import { applyOperation } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { counterIdentity } from '../workbook/test-kit.js';
import { applyPlan, changedSinceDraft, siteOf, storedSchemaAt } from './apply.js';
import { EMPTY_SCHEMA } from './graph.js';

const maker = () => ({ identity: counterIdentity(), newId: () => 'new-cell' });

const TOTAL_1 = { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' };
const QUANTITY_4 = { tableId: 'order', rowId: 'order-r4', columnId: 'order-quantity' };
const ITEM_1 = { tableId: 'order', rowId: 'order-r1', columnId: 'order-item' };

const COMMENT = CellSchema.parse({
  schemaVersion: 1,
  nodes: [
    { id: 'n', kind: 'comment', kindVersion: 1, inputs: [], outputs: [], config: { text: 'x' } },
  ],
  edges: [],
});

const stored = storedSchemaAt(sampleWorkbook, TOTAL_1);
const STORED = (() => {
  if (stored === null) throw new Error('sample schema missing');
  return stored;
})();

const operationOf = (plan: ReturnType<typeof applyPlan>): Operation => {
  if (plan.kind !== 'operation') throw new Error(plan.kind);
  return plan.operation;
};

const applied = (operation: Operation): Workbook => {
  const result = applyOperation(sampleWorkbook, operation);
  if (!result.ok) throw new Error(result.error.code);
  return result.workbook;
};

describe('where a position is', () => {
  it('finds the table and the cell stored there', () => {
    const site = siteOf(sampleWorkbook, TOTAL_1);
    expect(site?.table.id).toBe('order');
    expect(site?.cell?.id).toBe('order-total-1');
    expect(siteOf(sampleWorkbook, QUANTITY_4)?.cell).toBeUndefined();
  });

  it('is gone when its table, row or column is', () => {
    expect(siteOf(sampleWorkbook, { ...TOTAL_1, tableId: 'nope' })).toBeUndefined();
    expect(siteOf(sampleWorkbook, { ...TOTAL_1, rowId: 'nope' })).toBeUndefined();
    expect(siteOf(sampleWorkbook, { ...TOTAL_1, columnId: 'nope' })).toBeUndefined();
  });

  it('reads the stored schema, or null', () => {
    expect(stored?.nodes.map((node) => node.id)).toEqual(['price', 'quantity', 'line']);
    expect(storedSchemaAt(sampleWorkbook, QUANTITY_4)).toBeNull();
    expect(storedSchemaAt(sampleWorkbook, ITEM_1)).toBeNull();
    expect(storedSchemaAt(sampleWorkbook, { ...TOTAL_1, tableId: 'nope' })).toBeNull();
  });
});

describe('applying a draft', () => {
  it('replaces the schema of an existing cell', () => {
    const operation = operationOf(applyPlan(sampleWorkbook, TOTAL_1, COMMENT, maker()));
    expect(operation).toMatchObject({
      id: 'op-1',
      kind: 'setCellSchema',
      cell: { ...TOTAL_1, cellId: 'order-total-1' },
      presence: 'existing',
      from: stored,
      to: COMMENT,
    });
    const workbook = applied(operation);
    expect(storedSchemaAt(workbook, TOTAL_1)).toEqual(COMMENT);
  });

  it('creates the cell when none is stored at the position', () => {
    const operation = operationOf(applyPlan(sampleWorkbook, QUANTITY_4, COMMENT, maker()));
    expect(operation).toMatchObject({
      cell: { ...QUANTITY_4, cellId: 'new-cell' },
      presence: 'create',
      from: null,
      to: COMMENT,
    });
    expect(storedSchemaAt(applied(operation), QUANTITY_4)).toEqual(COMMENT);
  });

  it('drops the schema for an empty graph, keeping a cell that holds a value', () => {
    const operation = operationOf(applyPlan(sampleWorkbook, TOTAL_1, EMPTY_SCHEMA, maker()));
    expect(operation).toMatchObject({ presence: 'existing', from: stored, to: null });
    expect(siteOf(applied(operation), TOTAL_1)?.cell?.schema).toBeUndefined();
  });

  it('removes a cell that holds nothing once its schema is dropped', () => {
    const withSchema = applied(
      operationOf(applyPlan(sampleWorkbook, QUANTITY_4, COMMENT, maker())),
    );
    const plan = applyPlan(withSchema, QUANTITY_4, EMPTY_SCHEMA, maker());
    const operation = operationOf(plan);
    expect(operation).toMatchObject({ presence: 'remove', cell: { cellId: 'new-cell' }, to: null });
    const result = applyOperation(withSchema, operation);
    expect(result.ok && siteOf(result.workbook, QUANTITY_4)?.cell).toBeUndefined();
  });

  it('keeps a cell with a style or settings when its schema is dropped', () => {
    const styled = Workbook.parse({
      ...sampleWorkbook,
      tables: sampleWorkbook.tables.map((table) =>
        table.id !== 'order'
          ? table
          : {
              ...table,
              cells: [
                ...table.cells,
                {
                  id: 'styled',
                  rowId: 'order-r4',
                  columnId: 'order-quantity',
                  value: { type: 'empty' },
                  schema: COMMENT,
                  style: { bold: true },
                },
              ],
            },
      ),
    });
    expect(operationOf(applyPlan(styled, QUANTITY_4, EMPTY_SCHEMA, maker()))).toMatchObject({
      presence: 'existing',
    });
  });

  it('has nothing to apply when the draft is what is stored', () => {
    expect(applyPlan(sampleWorkbook, TOTAL_1, structuredClone(STORED), maker())).toEqual({
      kind: 'unchanged',
    });
    expect(applyPlan(sampleWorkbook, QUANTITY_4, EMPTY_SCHEMA, maker())).toEqual({
      kind: 'unchanged',
    });
  });

  it('cannot apply to a position that is gone', () => {
    expect(applyPlan(sampleWorkbook, { ...TOTAL_1, rowId: 'gone' }, COMMENT, maker())).toEqual({
      kind: 'gone',
    });
  });
});

describe('changes since the draft began', () => {
  it('compares the stored schema with the draft’s base', () => {
    expect(changedSinceDraft(sampleWorkbook, TOTAL_1, stored)).toBe(false);
    expect(changedSinceDraft(sampleWorkbook, TOTAL_1, null)).toBe(true);
    expect(changedSinceDraft(sampleWorkbook, QUANTITY_4, null)).toBe(false);
    expect(changedSinceDraft(sampleWorkbook, QUANTITY_4, COMMENT)).toBe(true);
  });
});
