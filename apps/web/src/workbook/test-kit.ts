// Helpers for the workbook store tests: operations on the sample workbook, checked by the
// contracts, and a deterministic identity source.
import { Operation } from '@livetables/contracts';
import type { IdentitySource } from './history.js';
import { identitySource } from './identity.js';

/** In the form the identity source makes from a Date (with milliseconds). */
export const NOW = '2026-12-23T10:00:00.000Z';

/** An operation from plain data (with a fixed ID and time unless given), parsed by the contracts. */
export const operation = (data: Record<string, unknown>): Operation =>
  Operation.parse({ id: 'op-test', at: NOW, ...data });

/** IDs op-1, op-2, … at one fixed time. */
export const counterIdentity = (): IdentitySource => {
  let next = 0;
  return identitySource(
    () => {
      next += 1;
      return `op-${String(next)}`;
    },
    () => new Date(NOW),
  );
};

const QUANTITY_1 = {
  tableId: 'order',
  cellId: 'order-quantity-1',
  rowId: 'order-r1',
  columnId: 'order-quantity',
};
const number = (value: string) => ({ type: 'number', value });

/** Sets the quantity of the Order's first line (2 in the sample) from `from` to `to`. */
export const setQuantity = (from: string, to: string): Operation =>
  operation({
    kind: 'setCellValue',
    cell: QUANTITY_1,
    presence: 'existing',
    from: number(from),
    to: number(to),
  });

/** Renames the Prices table. */
export const renamePrices = (from: string, to: string): Operation =>
  operation({ kind: 'renameTable', tableId: 'prices', from, to });
