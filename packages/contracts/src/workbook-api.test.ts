import { describe, expect, it } from 'vitest';
import { maxOperationsPerBatch } from './limits.js';
import { WORKBOOK_SCHEMA_VERSION } from './workbook.js';
import {
  CellErrorCode,
  IncomingWorkbook,
  ValuesSinceParam,
  WorkbookOperationsRequest,
  WorkbookOperationsResult,
  WorkbookSummary,
  WorkbookValues,
} from './workbook-api.js';

const workbook = {
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Budget',
  schemaVersion: WORKBOOK_SCHEMA_VERSION,
  revision: 3,
  tables: [],
};

const renameTable = {
  id: 'op1',
  at: '2026-01-01T00:00:00Z',
  kind: 'renameTable',
  tableId: 't1',
  from: 'Old',
  to: 'New',
};

describe('IncomingWorkbook', () => {
  it('accepts a current workbook unchanged', () => {
    expect(IncomingWorkbook.parse(workbook)).toEqual(workbook);
  });

  it.each([
    ['a newer data format', { ...workbook, schemaVersion: WORKBOOK_SCHEMA_VERSION + 1 }],
    ['no data format version', { ...workbook, schemaVersion: undefined }],
    ['version 0', { ...workbook, schemaVersion: 0 }],
    ['an unknown field', { ...workbook, extra: true }],
    ['a broken table', { ...workbook, tables: [{ id: 't1' }] }],
    ['not an object', 'workbook'],
  ])('refuses %s', (_name, data) => {
    expect(IncomingWorkbook.safeParse(data).success).toBe(false);
  });
});

describe('WorkbookOperationsRequest', () => {
  it('accepts a batch of operations with a base revision', () => {
    const body = { baseRevision: 0, operations: [renameTable] };
    expect(WorkbookOperationsRequest.parse(body)).toEqual(body);
  });

  it.each([
    ['an empty batch', { baseRevision: 0, operations: [] }],
    ['a negative revision', { baseRevision: -1, operations: [renameTable] }],
    ['a fractional revision', { baseRevision: 1.5, operations: [renameTable] }],
    ['no revision', { operations: [renameTable] }],
    ['an invalid operation', { baseRevision: 0, operations: [{ kind: 'eraseEverything' }] }],
    [
      'too many operations',
      {
        baseRevision: 0,
        operations: Array.from({ length: maxOperationsPerBatch + 1 }, () => renameTable),
      },
    ],
    ['an unknown field', { baseRevision: 0, operations: [renameTable], force: true }],
  ])('refuses %s', (_name, body) => {
    expect(WorkbookOperationsRequest.safeParse(body).success).toBe(false);
  });
});

describe('response shapes', () => {
  it('a summary carries a UTC timestamp', () => {
    const summary = { id: 'wb1', name: 'Budget', revision: 0, updatedAt: '2026-01-01T00:00:00Z' };
    expect(WorkbookSummary.parse(summary)).toEqual(summary);
    expect(
      WorkbookSummary.safeParse({ ...summary, updatedAt: '2026-01-01T00:00:00+02:00' }).success,
    ).toBe(false);
  });

  it('an operations result lists values, errors and pending cells', () => {
    const result = {
      revision: 4,
      values: [{ cellId: 'c1', value: { type: 'number', value: '2' } }],
      errors: [{ cellId: 'c2', codes: ['BrokenReference'] }],
      pending: ['c3'],
    };
    expect(WorkbookOperationsResult.parse(result)).toEqual(result);
    expect(
      WorkbookOperationsResult.safeParse({ ...result, errors: [{ cellId: 'c2', codes: [] }] })
        .success,
    ).toBe(false);
  });

  it.each(['BUDGET_EXCEEDED', 'CycleDetected', 'ValueNotStored'])(
    'accepts the error code %s',
    (code) => {
      expect(CellErrorCode.parse(code)).toBe(code);
    },
  );

  it.each(['', 'not a code', 'errors.x', '_x'])('refuses the error code %j', (code) => {
    expect(CellErrorCode.safeParse(code).success).toBe(false);
  });
});

describe('GET /workbooks/:id/values', () => {
  it.each([
    ['0', 0],
    ['7', 7],
    ['2147483647', 2_147_483_647],
  ])('reads since=%s', (text, version) => {
    expect(ValuesSinceParam.parse(text)).toBe(version);
  });

  it.each([[''], ['-1'], ['01'], ['1.5'], ['1e3'], ['2147483648'], ['99999999999'], [' 1']])(
    'refuses since=%j',
    (text) => {
      expect(ValuesSinceParam.safeParse(text).success).toBe(false);
    },
  );

  it('carries changed values and errors, with when a source became unavailable', () => {
    const data = {
      valuesVersion: 12,
      revision: 3,
      cells: [
        {
          cellId: 'c1',
          value: { type: 'number', value: '21.5' },
          errors: ['TIMEOUT'],
          unavailableSince: '2026-12-25T10:05:00Z',
        },
        { cellId: 'c2', value: { type: 'empty' }, errors: [], unavailableSince: null },
      ],
    };
    expect(WorkbookValues.parse(data)).toEqual(data);
    expect(
      WorkbookValues.safeParse({ ...data, cells: [{ ...data.cells[1], errors: ['bad code!'] }] })
        .success,
    ).toBe(false);
    expect(WorkbookValues.safeParse({ ...data, extra: 1 }).success).toBe(false);
  });
});
