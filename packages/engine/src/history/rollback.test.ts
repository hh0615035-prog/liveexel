import {
  Operation,
  OperationId,
  UtcDateTime,
  Workbook,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { applyOperation } from '../operations/apply.js';
import type { OperationIdentity } from '../operations/types.js';
import { rollbackOperations } from './rollback.js';

const AT = '2026-12-27T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });

const MAIN = Workbook.parse({
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: 1,
  revision: 4,
  tables: [
    {
      id: 't1',
      name: 'Prices',
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      columns: [{ id: 'k1', name: 'Price', type: 'number', width: 100 }],
      rows: [{ id: 'r1' }, { id: 'r2' }],
      cells: [{ id: 'c1', rowId: 'r1', columnId: 'k1', value: num('7') }],
      merges: [],
    },
  ],
});

let counter = 0;
const identity = (): OperationIdentity => ({
  id: OperationId.parse(`undo${String(++counter)}`),
  at: UtcDateTime.parse(AT),
});
const op = (id: string, data: Record<string, unknown>) => Operation.parse({ id, at: AT, ...data });
const setValue = (id: string, cellId: string, from: CellValue, to: CellValue) =>
  op(id, {
    kind: 'setCellValue',
    cell: { tableId: 't1', cellId, rowId: 'r1', columnId: 'k1' },
    presence: 'existing',
    from,
    to,
  });

/** Main after the operations, in order. */
const after = (workbook: Workbook, operations: readonly Operation[]): Workbook =>
  operations.reduce((current, operation) => {
    const result = applyOperation(current, operation);
    if (!result.ok) throw new Error(`does not apply: ${operation.id}`);
    return result.workbook;
  }, workbook);

describe('rollbackOperations', () => {
  it('undoes logged operations newest first and restores the earlier state', () => {
    const logged = [
      setValue('a1', 'c1', num('7'), num('8')),
      op('a2', { kind: 'renameTable', tableId: 't1', from: 'Prices', to: 'Costs' }),
      op('a3', { kind: 'addRow', tableId: 't1', row: { id: 'r3' }, index: 2, cells: [] }),
      setValue('a4', 'c1', num('8'), num('9')),
    ];
    const outcome = rollbackOperations({
      main: { ...after(MAIN, logged), revision: 8 },
      operations: logged,
      nextIdentity: identity,
    });
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.workbook).toEqual({ ...MAIN, revision: 8 });
    expect(outcome.operations.map((operation) => operation.kind)).toEqual([
      'setCellValue',
      'removeRow',
      'renameTable',
      'setCellValue',
    ]);
    expect(new Set(outcome.operations.map((operation) => operation.id)).size).toBe(4);
    expect(outcome.operations.some((operation) => logged.some((o) => o.id === operation.id))).toBe(
      false,
    );
    expect(outcome.changed).toEqual(['c1']);
  });

  it('reads the state it changes from main, not from the log', () => {
    // The logged `to` is stale (main recomputed or changed the cell since): undoing still works.
    const logged = [setValue('b1', 'c1', num('7'), num('8'))];
    const main = after(MAIN, [setValue('x', 'c1', num('7'), num('100'))]);
    const outcome = rollbackOperations({ main, operations: logged, nextIdentity: identity });
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.workbook.tables[0]?.cells[0]?.value).toEqual(num('7'));
    expect(outcome.operations[0]).toMatchObject({ from: num('100'), to: num('7') });
  });

  it('skips inverses that change nothing and reports when nothing is left to undo', () => {
    const logged = [setValue('d1', 'c1', num('7'), num('8'))];
    expect(rollbackOperations({ main: MAIN, operations: logged, nextIdentity: identity })).toEqual({
      ok: false,
      reason: 'nothingToUndo',
    });
    expect(rollbackOperations({ main: MAIN, operations: [], nextIdentity: identity })).toEqual({
      ok: false,
      reason: 'nothingToUndo',
    });
    // Later operations that put everything back: undoing them all changes nothing either.
    const roundTrip = [
      setValue('d2', 'c1', num('7'), num('8')),
      setValue('d3', 'c1', num('8'), num('7')),
    ];
    expect(
      rollbackOperations({
        main: after(MAIN, roundTrip),
        operations: roundTrip,
        nextIdentity: identity,
      }),
    ).toEqual({ ok: false, reason: 'nothingToUndo' });
  });

  it('names the logged operation whose inverse no longer applies', () => {
    const logged = [
      op('e1', { kind: 'renameTable', tableId: 't9', from: 'Old', to: 'New' }),
      op('e2', { kind: 'renameTable', tableId: 't1', from: 'Old', to: 'Prices' }),
    ];
    expect(rollbackOperations({ main: MAIN, operations: logged, nextIdentity: identity })).toEqual({
      ok: false,
      reason: 'notApplicable',
      operationId: 'e1',
    });
  });

  it('never mutates main or the log', () => {
    const logged = [setValue('f1', 'c1', num('7'), num('8'))];
    const main = after(MAIN, logged);
    const frozen = JSON.stringify({ main, logged });
    rollbackOperations({ main, operations: logged, nextIdentity: identity });
    expect(JSON.stringify({ main, logged })).toBe(frozen);
  });
});
