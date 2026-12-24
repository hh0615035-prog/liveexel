import { CellId, CustomBlock, CustomBlockId, type CellValue } from '@livetables/contracts';
import { analyzeChange, type ChangeDiagnostic, type OperationError } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { translatorFor } from '../i18n/translate.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { operation } from '../workbook/test-kit.js';
import {
  TYPE_LABELS,
  cellLabelOf,
  describeDiagnostic,
  describeHistoryError,
  describeOperationError,
} from './describe.js';

const t = translatorFor('en');
const show = (value: CellValue): string =>
  value.type === 'currency' ? `${value.amount} ${value.currency}` : value.type;
const id = (text: string) => CellId.parse(text);

describe('cellLabelOf', () => {
  it('names a cell by table, column and row number, or row name', () => {
    expect(cellLabelOf(sampleWorkbook, 'order-total-2', t)).toBe('Order › Line total, row 2');
    const named = structuredClone(sampleWorkbook);
    const row = named.tables[1]?.rows[3];
    if (row !== undefined) row.name = 'Total';
    expect(cellLabelOf(named, 'order-total-4', t)).toBe('Order › Line total, row Total');
  });

  it('falls back to the ID of a cell that is gone', () => {
    expect(cellLabelOf(sampleWorkbook, 'gone', t)).toBe('gone');
  });
});

describe('describeOperationError', () => {
  const cases: [OperationError, string][] = [
    [
      { code: 'MergeBlocked', reason: 'schema', cellId: id('order-total-1') },
      'Cells with a schema cannot be merged. Order › Line total, row 1 has one.',
    ],
    [
      { code: 'MergeBlocked', reason: 'hiddenValue', cellId: id('prices-item-2') },
      'Only the top-left cell of a merged cell may hold a value. Clear Prices › Item, row 2 first.',
    ],
    [{ code: 'MergeBlocked', reason: 'overlap' }, t('opError.mergeOverlap')],
    [{ code: 'MergeBlocked', reason: 'singleCell' }, t('opError.mergeSingle')],
    [{ code: 'MergeBlocked', reason: 'invertedRange' }, t('opError.mergeSingle')],
    [{ code: 'CellMerged', cellId: id('x'), reason: 'schema' }, t('opError.mergedSchema')],
    [{ code: 'CellMerged', cellId: id('x'), reason: 'covered' }, t('opError.mergedCovered')],
    [{ code: 'MergeEdge', entity: 'row', id: 'r' }, t('opError.mergeEdgeRow')],
    [{ code: 'MergeEdge', entity: 'column', id: 'c' }, t('opError.mergeEdgeColumn')],
    [
      { code: 'LimitExceeded', limit: 'maxRowsPerTable', max: 10_000 },
      'A table can have at most 10000 rows.',
    ],
    [{ code: 'Conflict', field: 'from' }, t('opError.conflict')],
    [{ code: 'NotFound', entity: 'row', id: 'r' }, t('opError.notFound')],
    [{ code: 'InvalidIndex', index: 9, max: 3 }, t('opError.generic')],
    [{ code: 'CellNotBlank', cellId: id('x') }, t('opError.generic')],
  ];

  it.each(cases)('describes %j', (error, text) => {
    expect(describeOperationError(error, sampleWorkbook, t)).toBe(text);
  });

  it('describes custom block errors by the blocks’ names (or IDs when they are gone)', () => {
    const block = CustomBlock.parse({
      id: 'tax',
      name: 'Tax',
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'k', port: 'value' } }],
          body: { schemaVersion: 1, nodes: [], edges: [] },
        },
      ],
    });
    const book = { ...sampleWorkbook, customBlocks: [block] };
    const tax = CustomBlockId.parse('tax');
    const other = CustomBlockId.parse('other');
    const text = (error: OperationError) => describeOperationError(error, book, t);
    expect(text({ code: 'UnknownBlock', blockId: other, version: 2 })).toBe(
      t('opError.unknownBlock', { block: 'other' }),
    );
    expect(
      text({ code: 'BlockInUse', blockId: tax, usedBy: { kind: 'cell', cellId: 'order-total-1' } }),
    ).toBe('Custom block “Tax” is still used by Order › Line total, row 1.');
    expect(
      text({ code: 'BlockInUse', blockId: other, usedBy: { kind: 'block', blockId: tax } }),
    ).toBe('Custom block “other” is still used by block “Tax”.');
    expect(
      text({
        code: 'InvalidBlock',
        blockId: tax,
        problem: { code: 'BlockCycle', cycle: [tax, other, tax] },
      }),
    ).toBe('A block cannot use itself: Tax → other → Tax.');
    expect(text({ code: 'InvalidBlock', blockId: tax, problem: { code: 'VersionsChanged' } })).toBe(
      t('opError.blockVersionsChanged'),
    );
    expect(
      text({
        code: 'InvalidBlock',
        blockId: tax,
        problem: {
          code: 'InvalidBody',
          version: 2,
          error: { code: 'InternalError', scope: [] },
        },
      }),
    ).toBe(t('opError.blockBody', { version: 2 }));
    expect(
      text({
        code: 'InvalidBlock',
        blockId: tax,
        problem: { code: 'InvalidPort', version: 3, port: 'in1', reason: 'unknownTarget' },
      }),
    ).toBe(t('opError.blockPort', { version: 3, port: 'in1' }));
    expect(text({ code: 'LimitExceeded', limit: 'maxCustomBlocksPerWorkbook', max: 200 })).toBe(
      'A workbook can have at most 200 custom blocks.',
    );
  });

  it('says there is nothing to do for an empty history step', () => {
    for (const code of ['NothingToUndo', 'NothingToRedo', 'NothingToApply'] as const) {
      expect(describeHistoryError({ code }, sampleWorkbook, t)).toBe(t('opError.nothingToDo'));
    }
    expect(describeHistoryError({ code: 'Conflict', field: 'from' }, sampleWorkbook, t)).toBe(
      t('opError.conflict'),
    );
  });
});

describe('describeDiagnostic', () => {
  const describeAll = (diagnostics: readonly ChangeDiagnostic[]) =>
    diagnostics.map((diagnostic) => describeDiagnostic(diagnostic, sampleWorkbook, t, show));

  it('describes what deleting a referenced row would do, from analyzeChange', () => {
    const prices = sampleWorkbook.tables[0];
    const remove = operation({
      kind: 'removeRow',
      tableId: 'prices',
      row: prices?.rows[0],
      index: 0,
      cells: prices?.cells.filter((cell) => cell.rowId === 'prices-r1'),
    });
    const analysis = analyzeChange(sampleWorkbook, remove);
    expect(analysis.canApply).toBe(true);
    expect(describeAll(analysis.diagnostics)).toEqual([
      'Order › Line total, row 1: it would refer to a deleted cell.',
      'Cells that would recompute: 2.',
    ]);
  });

  it('describes a rejected change by its operation error', () => {
    const stale = operation({ kind: 'renameTable', tableId: 'prices', from: 'Old', to: 'New' });
    const analysis = analyzeChange(sampleWorkbook, stale);
    expect(analysis.canApply).toBe(false);
    expect(describeAll(analysis.diagnostics)).toEqual([t('opError.conflict')]);
  });

  it('describes every other code', () => {
    const cell = id('order-total-1');
    const label = {
      cellId: cell,
      tableId: 'order',
      tableName: 'Order',
      columnId: 'order-total',
      columnName: 'Line total',
      rowId: 'order-r1',
      rowNumber: 1,
    } as const;
    const value: CellValue = { type: 'currency', amount: '7', currency: 'USD' };
    const port = { nodeId: 'price', port: 'value' };
    const diagnostics = [
      {
        severity: 'error',
        code: 'INVALID_WORKBOOK',
        error: { code: 'InvalidWorkbook', issues: [] },
      },
      { severity: 'error', code: 'WORKBOOK_CYCLE', cycle: [label, label], introduced: true },
      { severity: 'warning', code: 'SCHEMA_CYCLE', cellId: cell, path: [], cycle: [] },
      {
        severity: 'warning',
        code: 'TYPE_MISMATCH',
        cellId: cell,
        path: [],
        from: port,
        to: port,
        produced: ['text'],
        accepted: ['number', 'currency'],
        suggestion: { insert: 'convert', to: 'number' },
      },
      {
        severity: 'warning',
        code: 'TYPE_MISMATCH',
        cellId: cell,
        path: [],
        from: port,
        to: port,
        produced: ['boolean'],
        accepted: ['datetime'],
      },
      { severity: 'warning', code: 'LAST_GOOD_VALUE_LOST', cellId: cell, reason: 'deleted', value },
      {
        severity: 'warning',
        code: 'LAST_GOOD_VALUE_LOST',
        cellId: cell,
        reason: 'overwritten',
        value,
      },
      { severity: 'info', code: 'AFFECTED_CELLS', cells: [cell, cell] },
    ] as unknown as ChangeDiagnostic[];
    expect(describeAll(diagnostics)).toEqual([
      t('diagnostic.invalidWorkbook'),
      'Cells would depend on each other in a loop: Order › Line total, row 1 → Order › Line total, row 1.',
      'Order › Line total, row 1: its blocks would form a loop.',
      'Order › Line total, row 1: a block would get Text but accepts only Number, Currency. A convert block to Number would fix it.',
      'Order › Line total, row 1: a block would get True or false but accepts only Date and time.',
      'Order › Line total, row 1: its last computed value (7 USD) would be deleted.',
      'Order › Line total, row 1: its last computed value (7 USD) would be overwritten.',
      'Cells that would recompute: 2.',
    ]);
  });

  it('describes broken references to deleted cells and columns', () => {
    const broken = (missing: 'cell' | 'column') =>
      ({
        severity: 'warning',
        code: 'BROKEN_REFERENCE',
        cellId: id('order-total-1'),
        nodeId: 'price',
        via: 'cellRef',
        ref: { kind: 'cell', id: 'prices-unit-1', label: 'x' },
        missing,
      }) as unknown as ChangeDiagnostic;
    expect(describeAll([broken('cell'), broken('column')])).toEqual([
      'Order › Line total, row 1: it would refer to a deleted cell.',
      'Order › Line total, row 1: it would refer to a cell in a deleted column.',
    ]);
  });

  it('has a translated label for every type', () => {
    for (const key of Object.values(TYPE_LABELS)) expect(t(key)).not.toBe(key);
  });
});
