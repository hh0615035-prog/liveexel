import {
  Operation,
  OperationId,
  Workbook,
  type CellValue,
  type MergeResolution,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { cellKey, touchedCellKeys } from './keys.js';
import { mergeDraft, type MergeInput, type MergeResult } from './merge.js';

const AT = '2026-12-26T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });
const ref = (cellId: string) => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'n1',
      kind: 'cellRef',
      kindVersion: 1,
      inputs: [],
      outputs: [{ key: 'value', type: 'any' }],
      config: { ref: { kind: 'cell', id: cellId, label: cellId } },
    },
  ],
  edges: [],
});

interface TableData {
  name: string;
  rows: Record<string, unknown>[];
  cells: Record<string, unknown>[];
}

/** Prices: c1 (row 1, Price) 1, c2 (row 1, Stock) 2, c3 (row 2, Price) 3. */
const workbook = (change: (table: TableData) => void = () => undefined) => {
  const table = {
    id: 't1',
    name: 'Prices',
    position: { x: 0, y: 0 },
    size: { width: 400, height: 300 },
    columns: [
      { id: 'k1', name: 'Price', type: 'number', width: 100 },
      { id: 'k2', name: 'Stock', type: 'number', width: 100 },
    ],
    rows: [{ id: 'r1' }, { id: 'r2', name: 'Tea' }, { id: 'r3' }],
    cells: [
      { id: 'c1', rowId: 'r1', columnId: 'k1', value: num('1') },
      { id: 'c2', rowId: 'r1', columnId: 'k2', value: num('2') },
      { id: 'c3', rowId: 'r2', columnId: 'k1', value: num('3') },
    ],
  };
  change(table);
  return Workbook.parse({
    id: 'wb1',
    workspaceId: 'ws1',
    name: 'Shop',
    schemaVersion: 1,
    revision: 5,
    tables: [table],
  });
};

const setValue = (id: string, cellId: string, rowId: string, from: string, to: string) =>
  Operation.parse({
    id,
    at: AT,
    kind: 'setCellValue',
    cell: { tableId: 't1', cellId, rowId, columnId: 'k1' },
    presence: 'existing',
    from: num(from),
    to: num(to),
  });

const setStyle = (id: string) =>
  Operation.parse({
    id,
    at: AT,
    kind: 'setCellStyle',
    cell: { tableId: 't1', cellId: 'c1', rowId: 'r1', columnId: 'k1' },
    presence: 'existing',
    from: null,
    to: { bold: true },
  });

const renameTable = (id: string, from: string, to: string) =>
  Operation.parse({ id, at: AT, kind: 'renameTable', tableId: 't1', from, to });

const removeRow1 = (base: Workbook, id = 'op-remove') => {
  const table = base.tables[0];
  return Operation.parse({
    id,
    at: AT,
    kind: 'removeRow',
    tableId: 't1',
    row: { id: 'r1' },
    index: 0,
    cells: table?.cells.filter((cell) => cell.rowId === 'r1') ?? [],
  });
};

const valueOf = (result: Workbook, cellId: string) =>
  result.tables[0]?.cells.find((cell) => cell.id === cellId)?.value;

const merge = (input: Partial<MergeInput> & Pick<MergeInput, 'main' | 'changes'>): MergeResult =>
  mergeDraft({
    mainTouched: new Set(),
    nextIdentity: () => ({ id: OperationId.parse('op-edit'), at: AT }),
    ...input,
  });

const merged = (result: MergeResult) => {
  if (result.status !== 'merged') throw new Error(`not merged: ${result.status}`);
  return result;
};
const reviewed = (result: MergeResult) => {
  if (result.status !== 'conflicts') throw new Error(`not a review: ${result.status}`);
  return result;
};

/** Freezes a value and everything inside it, so any mutation throws. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

const BASE = workbook();
const C1 = cellKey('t1', 'r1', 'k1');

describe('touchedCellKeys', () => {
  it('keys the cells operations change, including those rows and tables carry', () => {
    expect([...touchedCellKeys([setValue('a', 'c3', 'r2', '3', '4'), removeRow1(BASE)])]).toEqual([
      cellKey('t1', 'r2', 'k1'),
      C1,
      cellKey('t1', 'r1', 'k2'),
    ]);
    expect(touchedCellKeys([renameTable('a', 'Prices', 'Menu')]).size).toBe(0);
  });
});

describe('mergeDraft without conflicts', () => {
  const changes = [
    { operation: setValue('a', 'c1', 'r1', '1', '10') },
    { operation: renameTable('b', 'Prices', 'Menu') },
  ];

  it('reviews with no conflicts and the merged view', () => {
    const review = reviewed(merge({ main: BASE, changes }));
    expect(review.conflicts).toEqual([]);
    expect(review.unresolved).toEqual([]);
    expect(valueOf(review.workbook, 'c1')).toEqual(num('10'));
    expect(review.workbook.tables[0]?.name).toBe('Menu');
  });

  it('applies every Change in order and keeps main revision', () => {
    const result = merged(merge({ main: BASE, changes, resolutions: [] }));
    expect(result.operations.map((operation) => operation.id)).toEqual(['a', 'b']);
    expect(result.workbook.revision).toBe(5);
    expect(result.unsettled).toEqual(['c1']);
  });

  it('never changes its inputs', () => {
    const main = deepFreeze(workbook());
    const frozen = deepFreeze(changes.map((change) => ({ ...change })));
    expect(() => merge({ main, changes: frozen, resolutions: [] })).not.toThrow();
  });
});

describe('mergeDraft with a cell main also changed', () => {
  // Main set c1 from 1 to 7 after the draft's base; the draft set it from 1 to 10, then made it
  // bold, and changed c3 too.
  const main = workbook((table) => {
    table.cells.splice(0, 1, { id: 'c1', rowId: 'r1', columnId: 'k1', value: num('7') });
  });
  const changes = [
    { operation: setValue('a', 'c1', 'r1', '1', '10') },
    { operation: setValue('b', 'c3', 'r2', '3', '30') },
    { operation: setStyle('c') },
  ];
  const mainTouched = new Set([C1]);

  it('holds every operation on that cell and merges the rest', () => {
    const review = reviewed(merge({ main, changes, mainTouched }));
    expect(review.conflicts).toEqual([
      {
        key: C1,
        reason: 'changedOnMain',
        operations: ['a', 'c'],
        tableId: 't1',
        tableName: 'Prices',
        cells: [
          {
            tableId: 't1',
            rowId: 'r1',
            columnId: 'k1',
            cellId: 'c1',
            tableName: 'Prices',
            columnName: 'Price',
            rowNumber: 1,
            rowName: null,
            mainValue: num('7'),
            draftValue: num('10'),
          },
        ],
        draftPossible: true,
        editable: true,
      },
    ]);
    expect(review.unresolved).toEqual([C1]);
    expect(valueOf(review.workbook, 'c1')).toEqual(num('7'));
    expect(valueOf(review.workbook, 'c3')).toEqual(num('30'));
  });

  it('is blocked until every conflict has a resolution', () => {
    expect(reviewed(merge({ main, changes, mainTouched, resolutions: [] })).unresolved).toEqual([
      C1,
    ]);
  });

  it.each<[MergeResolution, CellValue, boolean, string[]]>([
    [{ key: C1, choice: 'main' }, num('7'), false, ['b']],
    [{ key: C1, choice: 'draft' }, num('10'), true, ['a', 'b', 'c']],
    [{ key: C1, choice: 'edit', value: num('8') }, num('8'), false, ['b', 'op-edit']],
  ])(
    'resolves %o, applying the Changes in the draft order',
    (resolution, value, bold, operations) => {
      const result = merged(merge({ main, changes, mainTouched, resolutions: [resolution] }));
      expect(valueOf(result.workbook, 'c1')).toEqual(value);
      expect(result.workbook.tables[0]?.cells[0]?.style?.bold === true).toBe(bold);
      expect(result.operations.map((operation) => operation.id)).toEqual(operations);
    },
  );

  it('rebases kept operations onto main as it is now', () => {
    const result = merged(
      merge({ main, changes, mainTouched, resolutions: [{ key: C1, choice: 'draft' }] }),
    );
    expect(result.operations[0]).toMatchObject({ id: 'a', from: num('7'), to: num('10') });
  });

  it.each<[string, MergeResolution[], string]>([
    ['an unknown key', [{ key: 'cell:t1:r9:k1', choice: 'main' }], 'unknownConflict'],
    [
      'two resolutions for one conflict',
      [
        { key: C1, choice: 'main' },
        { key: C1, choice: 'draft' },
      ],
      'duplicate',
    ],
  ])('refuses %s', (_label, resolutions, reason) => {
    expect(merge({ main, changes, mainTouched, resolutions })).toMatchObject({
      status: 'invalid',
      reason,
    });
  });
});

describe('mergeDraft with Changes that no longer apply', () => {
  it('makes a conflict of a cell whose row main removed, which only main can resolve', () => {
    const main = workbook((table) => {
      table.rows = [{ id: 'r1' }, { id: 'r3' }];
      table.cells = table.cells.filter((cell) => cell['rowId'] !== 'r2');
    });
    const changes = [{ operation: setValue('a', 'c3', 'r2', '3', '30') }];
    const key = cellKey('t1', 'r2', 'k1');
    const [conflict] = reviewed(merge({ main, changes })).conflicts;
    expect(conflict).toMatchObject({
      key,
      reason: 'notApplicable',
      draftPossible: false,
      editable: false,
    });
    expect(conflict?.cells[0]).toMatchObject({
      rowNumber: null,
      mainValue: null,
      draftValue: null,
    });
    expect(merge({ main, changes, resolutions: [{ key, choice: 'draft' }] })).toMatchObject({
      status: 'invalid',
      reason: 'draftImpossible',
    });
    expect(
      merge({ main, changes, resolutions: [{ key, choice: 'edit', value: num('1') }] }),
    ).toMatchObject({ status: 'invalid', reason: 'notEditable' });
    expect(
      merged(merge({ main, changes, resolutions: [{ key, choice: 'main' }] })).operations,
    ).toEqual([]);
  });

  it('makes a conflict of a table both renamed, without cells', () => {
    const main = workbook((table) => {
      table.name = 'Main name';
    });
    const changes = [{ operation: renameTable('a', 'Prices', 'Draft name') }];
    const [conflict] = reviewed(merge({ main, changes })).conflicts;
    expect(conflict).toMatchObject({
      key: 'table:t1',
      reason: 'notApplicable',
      tableName: 'Main name',
      cells: [],
      draftPossible: true,
      editable: false,
    });
    const result = merged(
      merge({ main, changes, resolutions: [{ key: 'table:t1', choice: 'draft' }] }),
    );
    expect(result.workbook.tables[0]?.name).toBe('Draft name');
    expect(result.operations[0]).toMatchObject({ from: 'Main name', to: 'Draft name' });
  });

  it('joins a removed row with the changed cells it carries into one conflict', () => {
    const main = workbook((table) => {
      table.cells.splice(0, 1, { id: 'c1', rowId: 'r1', columnId: 'k1', value: num('7') });
    });
    const changes = [{ operation: removeRow1(BASE) }];
    const [conflict, ...others] = reviewed(
      merge({ main, changes, mainTouched: new Set([C1]) }),
    ).conflicts;
    expect(others).toEqual([]);
    expect(conflict).toMatchObject({ key: C1, editable: false, draftPossible: true });
    expect(conflict?.cells.map((cell) => cell.cellId)).toEqual(['c1', 'c2']);
    const result = merged(
      merge({
        main,
        changes,
        mainTouched: new Set([C1]),
        resolutions: [{ key: C1, choice: 'draft' }],
      }),
    );
    expect(result.workbook.tables[0]?.rows.map((row) => row.id)).toEqual(['r2', 'r3']);
  });
});

describe('mergeDraft checks the merged result', () => {
  const schemaOp = (id: string, cellId: string, rowId: string, readCell: string) =>
    Operation.parse({
      id,
      at: AT,
      kind: 'setCellSchema',
      cell: { tableId: 't1', cellId, rowId, columnId: 'k1' },
      presence: 'existing',
      from: null,
      to: ref(readCell),
    });

  it('refuses a merge that creates a cycle, with its path', () => {
    const main = workbook((table) => {
      table.cells.splice(0, 1, {
        id: 'c1',
        rowId: 'r1',
        columnId: 'k1',
        value: num('1'),
        schema: ref('c3'),
      });
    });
    const changes = [{ operation: schemaOp('a', 'c3', 'r2', 'c1') }];
    const result = merge({ main, changes, resolutions: [] });
    expect(result.status).toBe('cycle');
    if (result.status === 'cycle') {
      expect(result.cycle.map((label) => label.cellId)).toEqual(['c1', 'c3', 'c1']);
    }
  });

  it('refuses a merge that breaks a link, but a review still shows it', () => {
    const main = workbook((table) => {
      table.cells.splice(2, 1, {
        id: 'c3',
        rowId: 'r2',
        columnId: 'k1',
        value: num('1'),
        schema: ref('c1'),
      });
    });
    const changes = [{ operation: removeRow1(main) }];
    expect(merge({ main, changes, resolutions: [] })).toEqual({
      status: 'brokenLinks',
      links: [{ cellId: 'c3', nodeId: 'n1', refId: 'c1', missing: 'cell' }],
    });
    expect(reviewed(merge({ main, changes })).conflicts).toEqual([]);
  });

  it('accepts a link a later Change repairs', () => {
    const main = workbook((table) => {
      table.cells.splice(2, 1, {
        id: 'c3',
        rowId: 'r2',
        columnId: 'k1',
        value: num('1'),
        schema: ref('c1'),
      });
    });
    const repaired = Operation.parse({
      id: 'b',
      at: AT,
      kind: 'setCellSchema',
      cell: { tableId: 't1', cellId: 'c3', rowId: 'r2', columnId: 'k1' },
      presence: 'existing',
      from: ref('c1'),
      to: null,
    });
    const changes = [{ operation: removeRow1(main) }, { operation: repaired }];
    expect(merge({ main, changes, resolutions: [] }).status).toBe('merged');
  });
});
