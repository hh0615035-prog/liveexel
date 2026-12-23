import { CellId, Table } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { EMPTY_VIEW, withSnapshot } from '../evaluation/view.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { evaluatedCells, tableModelOf } from './table-model.js';

const order = Table.parse(sampleWorkbook.tables.find((table) => table.id === 'order'));
const model = tableModelOf(order);
const money = (amount: string) => ({ type: 'currency', amount, currency: 'USD' }) as const;

const view = withSnapshot(
  withSnapshot(EMPTY_VIEW, { generation: 1, cells: {}, changed: [], raised: [] }, 0),
  {
    generation: 4,
    cells: {
      'order-total-1': {
        value: money('14'),
        live: true,
        local: true,
        server: false,
        pending: false,
        stale: false,
        errorCodes: [],
        style: { bold: true },
      },
    },
    changed: [CellId.parse('order-total-1')],
    raised: [],
  },
  0,
);

describe('evaluatedCells', () => {
  const cells = evaluatedCells(model, view);

  it('shows the computed value over the stored one', () => {
    expect(cells.valueAt('order-r1', 'order-total')).toEqual(money('14'));
    expect(model.valueAt('order-r1', 'order-total')).toEqual(money('7'));
  });

  it('shows stored values for cells the evaluation does not know, and empty for missing ones', () => {
    expect(cells.valueAt('order-r2', 'order-total')).toEqual(money('2.75'));
    expect(cells.valueAt('order-r4', 'order-quantity')).toEqual({ type: 'empty' });
  });

  it('lays effect styles over the cell’s own style', () => {
    expect(cells.styleAt('order-r1', 'order-total')).toEqual({ bold: true });
    expect(cells.styleAt('order-r2', 'order-total')).toBeUndefined();
  });

  it('marks cells from the evaluation', () => {
    expect(cells.markAt('order-r1', 'order-total')).toEqual({
      state: 'live',
      local: true,
      server: false,
      flash: 4,
    });
    expect(cells.markAt('order-r1', 'order-item')).toBeUndefined();
    expect(cells.markAt('order-r4', 'order-quantity')).toBeUndefined();
  });

  it('without an evaluation, shows the table as stored', () => {
    const plain = evaluatedCells(model, EMPTY_VIEW);
    expect(plain.valueAt('order-r1', 'order-total')).toEqual(money('7'));
    expect(plain.markAt('order-r1', 'order-total')).toBeUndefined();
  });
});
