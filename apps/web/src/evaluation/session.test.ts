import { Workbook, type CellValue } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createWorkbookStore } from '../workbook/store.js';
import { counterIdentity, renamePrices, setQuantity } from '../workbook/test-kit.js';
import type { EvaluationSnapshot, WorkerReply } from './protocol.js';
import { createEvaluationSession, type SessionClock } from './session.js';

const clock: SessionClock = { now: () => '2026-12-23T10:00:00Z', millis: () => 0 };
const money = (amount: string): CellValue => ({ type: 'currency', amount, currency: 'USD' });
const num = (value: string): CellValue => ({ type: 'number', value });
const TOTALS = ['order-total-1', 'order-total-2', 'order-total-3', 'order-total-4'];

const snapshotOf = (reply: WorkerReply | undefined): EvaluationSnapshot => {
  if (reply?.type !== 'snapshot')
    throw new Error(`expected a snapshot, got ${JSON.stringify(reply)}`);
  return reply.snapshot;
};

/** The workbook with one table changed. */
const withTable = (
  workbook: Workbook,
  tableId: string,
  change: (table: Workbook['tables'][number]) => unknown,
): Workbook =>
  Workbook.parse({
    ...workbook,
    tables: workbook.tables.map((table) => (table.id === tableId ? change(table) : table)),
  });

const withoutQuantity = (workbook: Workbook): Workbook =>
  withTable(workbook, 'order', (table) => ({
    ...table,
    columns: table.columns.filter((column) => column.id !== 'order-quantity'),
    cells: table.cells.filter((cell) => cell.columnId !== 'order-quantity'),
  }));

const withPrice2 = (workbook: Workbook, amount: string): Workbook =>
  withTable(workbook, 'prices', (table) => ({
    ...table,
    cells: table.cells.map((cell) =>
      cell.id === 'prices-unit-2' ? { ...cell, value: money(amount) } : cell,
    ),
  }));

/** The workbook with extra cells in a new fourth row of Prices. */
const withPriceRow = (workbook: Workbook, cells: readonly Record<string, unknown>[]): Workbook =>
  withTable(workbook, 'prices', (table) => ({
    ...table,
    rows: [...table.rows, { id: 'prices-r4' }],
    cells: [
      ...table.cells,
      ...cells.map((cell) => ({ rowId: 'prices-r4', columnId: 'prices-unit', ...cell })),
    ],
  }));

const node = (id: string, kind: string, config: unknown) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config,
});
const schema = (...nodes: unknown[]) => ({ schemaVersion: 1, nodes, edges: [] });
const httpGet = (sample?: CellValue) =>
  schema(
    node('get', 'httpGet', {
      urlTemplate: 'https://api.example.com/rate',
      cacheTtlSeconds: 60,
      ...(sample === undefined ? {} : { sample }),
    }),
  );

describe('evaluation session', () => {
  it('evaluates the sample at first: its four totals are live, nothing is local or failing', () => {
    const snapshot = snapshotOf(createEvaluationSession(clock).update(sampleWorkbook));
    expect(snapshot.generation).toBe(1);
    expect(Object.keys(snapshot.cells).sort()).toEqual(TOTALS);
    expect(snapshot.cells['order-total-1']).toEqual({
      value: money('7'),
      live: true,
      local: false,
      server: false,
      pending: false,
      stale: false,
      errorCodes: [],
    });
    expect(snapshot.changed).toEqual([]);
    expect(snapshot.raised).toEqual([]);
  });

  it('recomputes the dependents of an edit, flags them local and leaves the workbook as stored', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const session = createEvaluationSession(clock);
    session.update(store.getState().workbook);
    store.dispatch(setQuantity('2', '4'));
    const snapshot = snapshotOf(session.update(store.getState().workbook));

    expect(snapshot.generation).toBe(2);
    expect(snapshot.cells['order-total-1']).toMatchObject({ value: money('14'), local: true });
    expect(snapshot.cells['order-total-4']).toMatchObject({ value: money('29.35'), local: true });
    expect(snapshot.cells['order-total-2']).toMatchObject({ value: money('2.75'), local: false });
    // The edited cell itself does not count as changed by the recompute; its dependents do.
    expect(snapshot.changed).toEqual(['order-total-1', 'order-total-4']);
    // Computed values are a layer of their own: the workbook keeps its stored values.
    const order = store.getState().workbook.tables.find((table) => table.id === 'order');
    expect(order?.cells.find((cell) => cell.id === 'order-total-1')?.value).toEqual(money('7'));
  });

  it('stops flagging a value local once it equals the stored one again', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const session = createEvaluationSession(clock);
    session.update(store.getState().workbook);
    store.dispatch(setQuantity('2', '4'));
    session.update(store.getState().workbook);
    store.undo();
    const snapshot = snapshotOf(session.update(store.getState().workbook));
    expect(snapshot.cells['order-total-1']).toMatchObject({ value: money('7'), local: false });
    expect(snapshot.cells['order-total-4']).toMatchObject({ value: money('22.35'), local: false });
    expect(snapshot.changed).toEqual(['order-total-1', 'order-total-4']);
  });

  it('sends nothing when no value or schema changed (a rename)', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const session = createEvaluationSession(clock);
    session.update(store.getState().workbook);
    store.dispatch(renamePrices('Prices', 'Costs'));
    expect(session.update(store.getState().workbook)).toBeUndefined();
  });

  it('reports errors once, keeps the last good values and marks dependents stale', () => {
    const session = createEvaluationSession(clock);
    session.update(sampleWorkbook);
    const broken = withoutQuantity(sampleWorkbook);
    const snapshot = snapshotOf(session.update(broken));

    for (const id of ['order-total-1', 'order-total-2', 'order-total-3']) {
      expect(snapshot.cells[id]?.errorCodes).toEqual(['BrokenReference']);
    }
    expect(snapshot.cells['order-total-1']?.value).toEqual(money('7'));
    expect(snapshot.cells['order-total-4']).toMatchObject({
      value: money('22.35'),
      stale: true,
      errorCodes: [],
    });
    expect(snapshot.raised).toEqual([
      { cellId: 'order-total-1', code: 'BrokenReference' },
      { cellId: 'order-total-2', code: 'BrokenReference' },
      { cellId: 'order-total-3', code: 'BrokenReference' },
    ]);

    // Running again with the same error does not report it again.
    const again = snapshotOf(session.update(withPrice2(broken, '3')));
    expect(again.cells['order-total-2']?.errorCodes).toEqual(['BrokenReference']);
    expect(again.raised).toEqual([]);

    // Putting the column back clears the errors and the stale mark.
    const fixed = snapshotOf(session.update(withPrice2(sampleWorkbook, '3')));
    expect(fixed.raised).toEqual([]);
    expect(fixed.cells['order-total-2']).toMatchObject({ value: money('3'), errorCodes: [] });
    expect(fixed.cells['order-total-4']).toMatchObject({ value: money('22.6'), stale: false });
  });

  it('shows the stored value again once a cell’s schema is removed', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const session = createEvaluationSession(clock);
    session.update(store.getState().workbook);
    store.dispatch(setQuantity('2', '4'));
    session.update(store.getState().workbook);
    const plain = withTable(store.getState().workbook, 'order', (table) => ({
      ...table,
      cells: table.cells.map((cell) =>
        Object.fromEntries(Object.entries(cell).filter(([key]) => key !== 'schema')),
      ),
    }));
    const snapshot = snapshotOf(session.update(plain));
    expect(snapshot.cells['order-total-1']).toBeUndefined();
    expect(snapshot.cells['order-total-4']).toBeUndefined();
  });

  it('keeps the local values through a rejected change, for the cells that read them later', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const session = createEvaluationSession(clock);
    session.update(store.getState().workbook);
    store.dispatch(setQuantity('2', '4'));
    session.update(store.getState().workbook);
    const good = store.getState().workbook;
    const total4 = good.tables
      .find((table) => table.id === 'order')
      ?.cells.find((cell) => cell.id === 'order-total-4');
    const cyclic = withTable(good, 'order', (table) => ({
      ...table,
      cells: table.cells.map((cell) =>
        cell.id === 'order-total-1' ? { ...cell, schema: total4?.schema } : cell,
      ),
    }));
    expect(session.update(cyclic)?.type).toBe('rejected');
    // The cycle is undone: nothing changed since the last snapshot.
    expect(session.update(good)).toBeUndefined();
    // Line total 4 reads line total 1's local value (14), not the stored 7.
    const snapshot = snapshotOf(session.update(withPrice2(good, '3')));
    expect(snapshot.cells['order-total-4']).toMatchObject({ value: money('29.6'), local: true });
  });

  it('reports the errors of a deleted cell again when it comes back', () => {
    const session = createEvaluationSession(clock);
    session.update(sampleWorkbook);
    const broken = withoutQuantity(sampleWorkbook);
    session.update(broken);
    session.update(
      withTable(broken, 'order', (table) => ({
        ...table,
        rows: table.rows.filter((row) => row.id !== 'order-r1'),
        cells: table.cells.filter((cell) => cell.rowId !== 'order-r1'),
      })),
    );
    const back = snapshotOf(session.update(broken));
    expect(back.raised).toContainEqual({ cellId: 'order-total-1', code: 'BrokenReference' });
  });

  it('forgets a deleted cell, and its readers fail', () => {
    const session = createEvaluationSession(clock);
    session.update(sampleWorkbook);
    const withoutFirstLine = withTable(sampleWorkbook, 'order', (table) => ({
      ...table,
      rows: table.rows.filter((row) => row.id !== 'order-r1'),
      cells: table.cells.filter((cell) => cell.rowId !== 'order-r1'),
    }));
    const snapshot = snapshotOf(session.update(withoutFirstLine));
    expect(snapshot.cells['order-total-1']).toBeUndefined();
    expect(snapshot.cells['order-total-4']?.errorCodes).toEqual(['BrokenReference']);
    expect(snapshot.raised).toEqual([{ cellId: 'order-total-4', code: 'BrokenReference' }]);
  });

  it('gives an httpGet block its recorded sample and marks the cell as the server’s', () => {
    const workbook = withPriceRow(sampleWorkbook, [
      { id: 'prices-unit-4', value: { type: 'empty' }, schema: httpGet(num('1.08')) },
    ]);
    const snapshot = snapshotOf(createEvaluationSession(clock).update(workbook));
    expect(snapshot.cells['prices-unit-4']).toEqual({
      value: num('1.08'),
      live: true,
      local: true,
      server: true,
      pending: false,
      stale: false,
      errorCodes: [],
    });
  });

  it('keeps the last known value of an httpGet block without a sample (no request is made)', () => {
    const workbook = withPriceRow(sampleWorkbook, [
      { id: 'prices-unit-4', value: num('1.1'), schema: httpGet() },
    ]);
    const snapshot = snapshotOf(createEvaluationSession(clock).update(workbook));
    expect(snapshot.cells['prices-unit-4']).toMatchObject({
      value: num('1.1'),
      local: false,
      server: true,
      pending: true,
      errorCodes: [],
    });
  });

  it('does nothing for a notify block: the cell still gets its value', () => {
    const notifying = schema(
      node('a-tell', 'notify', { channel: 'inApp', message: 'Prices changed', recipients: ['m1'] }),
      node('z-value', 'constant', { value: num('5') }),
    );
    const workbook = withPriceRow(sampleWorkbook, [
      { id: 'prices-unit-4', value: { type: 'empty' }, schema: notifying },
    ]);
    const snapshot = snapshotOf(createEvaluationSession(clock).update(workbook));
    expect(snapshot.cells['prices-unit-4']).toMatchObject({
      value: num('5'),
      server: false,
      errorCodes: [],
    });
  });

  it('reports a run that goes over its time budget as BUDGET_EXCEEDED', () => {
    let time = 0;
    const slow: SessionClock = {
      now: clock.now,
      millis: () => {
        time += 60_000;
        return time;
      },
    };
    const snapshot = snapshotOf(createEvaluationSession(slow).update(sampleWorkbook));
    expect(snapshot.cells['order-total-1']?.errorCodes).toEqual(['BUDGET_EXCEEDED']);
    expect(snapshot.cells['order-total-1']?.value).toEqual(money('7'));
    expect(snapshot.raised).toContainEqual({ cellId: 'order-total-1', code: 'BUDGET_EXCEEDED' });
  });

  it('rejects a workbook with a cycle and catches up once it is gone', () => {
    const store = createWorkbookStore(sampleWorkbook, counterIdentity());
    const session = createEvaluationSession(clock);
    session.update(store.getState().workbook);
    store.dispatch(setQuantity('2', '4'));
    const order = store.getState().workbook.tables.find((table) => table.id === 'order');
    const total4 = order?.cells.find((cell) => cell.id === 'order-total-4');
    const cyclic = withTable(store.getState().workbook, 'order', (table) => ({
      ...table,
      cells: table.cells.map((cell) =>
        cell.id === 'order-total-1' ? { ...cell, schema: total4?.schema } : cell,
      ),
    }));
    expect(session.update(cyclic)).toMatchObject({
      type: 'rejected',
      error: { code: 'CycleDetected' },
    });
    // The quantity changed while the workbook could not be evaluated: it still counts.
    const snapshot = snapshotOf(session.update(store.getState().workbook));
    expect(snapshot.cells['order-total-1']).toMatchObject({ value: money('14'), local: true });
  });
});
