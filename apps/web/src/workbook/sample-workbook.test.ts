import { CellId, Workbook, type Cell, type SchemaNode } from '@livetables/contracts';
import {
  analyzeChange,
  buildWorkbookGraph,
  defaultEvaluationLimits,
  initialEvaluationState,
  recomputeWorkbook,
} from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import sample from './fixtures/sample-workbook.json';
import { sampleWorkbook } from './sample-workbook.js';
import { NOW, setQuantity } from './test-kit.js';

const environment = {
  external: {},
  now: NOW,
  limits: defaultEvaluationLimits(() => 0),
};

const tableOf = new Map(
  sampleWorkbook.tables.flatMap((table) => table.cells.map((cell) => [cell.id, table.id])),
);
const schemaCells: readonly Cell[] = sampleWorkbook.tables.flatMap((table) =>
  table.cells.filter((cell) => cell.schema !== undefined),
);
const nodesOf = (cell: Cell): readonly SchemaNode[] => cell.schema?.nodes ?? [];
const refTargets = (cell: Cell): CellId[] =>
  nodesOf(cell).flatMap((node) => (node.kind === 'cellRef' ? [node.config.ref.id] : []));

describe('sample workbook fixture', () => {
  it('is a valid workbook by the contracts', () => {
    expect(Workbook.safeParse(sample).success).toBe(true);
    expect(sampleWorkbook).toEqual(sample);
  });

  it('has two tables', () => {
    expect(sampleWorkbook.tables.map((table) => table.name)).toEqual(['Prices', 'Order']);
  });

  it('links them: cells with cellRef + math schemas that read the other table', () => {
    const linked = schemaCells.filter((cell) => {
      const own = tableOf.get(cell.id);
      const readsOther = refTargets(cell).some((target) => tableOf.get(target) !== own);
      const hasMath = nodesOf(cell).some((node) => node.kind === 'math');
      return readsOther && hasMath;
    });
    expect(linked.map((cell) => cell.id)).toEqual([
      'order-total-1',
      'order-total-2',
      'order-total-3',
    ]);
  });

  it('only references cells that exist', () => {
    for (const cell of schemaCells) {
      for (const target of refTargets(cell)) expect(tableOf.has(target), target).toBe(true);
    }
  });

  it('has no cycle', () => {
    expect(buildWorkbookGraph(sampleWorkbook).ok).toBe(true);
  });

  it('stores the values its schemas compute', () => {
    const all = sampleWorkbook.tables.flatMap((table) => table.cells.map((cell) => cell.id));
    const result = recomputeWorkbook(sampleWorkbook, all, initialEvaluationState, environment);
    if (!result.ok) throw new Error(result.error.code);
    for (const cell of schemaCells) {
      const outcome = result.cells[cell.id];
      expect(outcome?.errors).toEqual([]);
      expect(outcome?.warnings).toEqual([]);
      expect(outcome?.value, cell.id).toEqual(cell.value);
    }
    expect(result.changedCells).toEqual([]);
  });

  it('recomputes the Order totals when a price in Prices changes', () => {
    const priceId = CellId.parse('prices-unit-1');
    const result = recomputeWorkbook(
      sampleWorkbook,
      [priceId],
      initialEvaluationState,
      environment,
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.order).toEqual([priceId, 'order-total-1', 'order-total-4']);
  });

  it('declares port types that match its connections (no diagnostics but affected cells)', () => {
    const analysis = analyzeChange(sampleWorkbook, setQuantity('2', '5'));
    expect(analysis.canApply).toBe(true);
    expect(analysis.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['AFFECTED_CELLS']);
  });
});
