import { describe, expect, it } from 'vitest';
import {
  Branch,
  BranchStatus,
  Change,
  DraftOverlayInfo,
  OperationLogEntry,
  Revision,
  Snapshot,
  SnapshotSummary,
} from './drafts.js';
import { WorkbookDetail, WorkbookOperationsResult } from './workbook-api.js';
import { WORKBOOK_SCHEMA_VERSION } from './workbook.js';

const AT = '2026-12-26T10:00:00.000Z';

/** A copy of `value` without the field `key`. */
const without = (value: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const operation = {
  id: 'op1',
  at: AT,
  kind: 'setCellValue',
  cell: { tableId: 't1', cellId: 'c1', rowId: 'r1', columnId: 'k1' },
  presence: 'existing',
  from: { type: 'number', value: '1' },
  to: { type: 'number', value: '2' },
};
const workbook = {
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: WORKBOOK_SCHEMA_VERSION,
  revision: 7,
  tables: [],
};
const branch = {
  id: 'br1',
  workbookId: 'wb1',
  authorId: 'u1',
  baseRevision: 7,
  status: 'open',
  createdAt: AT,
  updatedAt: AT,
};
const change = {
  branchId: 'br1',
  seq: 1,
  operation,
  authorId: 'u1',
  baseRevision: 7,
  createdAt: AT,
};
const snapshot = {
  id: 'sn1',
  workbookId: 'wb1',
  name: 'Before the sale',
  revision: 7,
  workbook,
  createdBy: 'u1',
  createdAt: AT,
};

describe('Revision', () => {
  it('is a non-negative integer', () => {
    expect(Revision.safeParse(0).success).toBe(true);
    expect(Revision.safeParse(-1).success).toBe(false);
    expect(Revision.safeParse(1.5).success).toBe(false);
  });
});

describe('Branch', () => {
  it('has the five statuses of the approval flow', () => {
    expect(BranchStatus.options).toEqual([
      'open',
      'submitted',
      'approved',
      'rejected',
      'discarded',
    ]);
  });

  it('parses a draft and refuses unknown statuses and fields', () => {
    expect(Branch.parse(branch)).toEqual(branch);
    expect(Branch.safeParse({ ...branch, status: 'merged' }).success).toBe(false);
    expect(Branch.safeParse({ ...branch, baseRevision: -1 }).success).toBe(false);
    expect(Branch.safeParse({ ...branch, workbook }).success).toBe(false);
    expect(Branch.safeParse(without(branch, 'authorId')).success).toBe(false);
  });
});

describe('Change', () => {
  it('is an Operation with its author and base revision', () => {
    expect(Change.parse(change)).toEqual(change);
    expect(Change.safeParse({ ...change, seq: 0 }).success).toBe(false);
    expect(Change.safeParse({ ...change, operation: { ...operation, kind: 'eval' } }).success).toBe(
      false,
    );
    expect(Change.safeParse(without(change, 'baseRevision')).success).toBe(false);
  });
});

describe('Snapshot', () => {
  it('holds a full workbook under a name', () => {
    expect(Snapshot.parse(snapshot)).toEqual(snapshot);
    expect(Snapshot.safeParse({ ...snapshot, createdBy: null }).success).toBe(true);
    expect(Snapshot.safeParse({ ...snapshot, name: '' }).success).toBe(false);
  });

  it('must be a copy of its own workbook at its own revision', () => {
    expect(Snapshot.safeParse({ ...snapshot, workbookId: 'wb2' }).success).toBe(false);
    expect(Snapshot.safeParse({ ...snapshot, revision: 8 }).success).toBe(false);
  });

  it('lists without the copy', () => {
    const summary = without(snapshot, 'workbook');
    expect(SnapshotSummary.parse(summary)).toEqual(summary);
    expect(SnapshotSummary.safeParse(snapshot).success).toBe(false);
  });
});

describe('OperationLogEntry', () => {
  it('records an operation applied to main with its revision and author', () => {
    const entry = {
      workbookId: 'wb1',
      revision: 8,
      seq: 0,
      operation,
      authorId: 'u1',
      appliedAt: AT,
    };
    expect(OperationLogEntry.parse(entry)).toEqual(entry);
    expect(OperationLogEntry.safeParse({ ...entry, authorId: null }).success).toBe(true);
    // Revision 0 is the created workbook: no operation produces it.
    expect(OperationLogEntry.safeParse({ ...entry, revision: 0 }).success).toBe(false);
    expect(OperationLogEntry.safeParse({ ...entry, seq: -1 }).success).toBe(false);
  });
});

describe('draft fields of the workbook API', () => {
  it('lets the workbook detail say it shows a draft over main', () => {
    const draft = { branchId: 'br1', baseRevision: 7, changes: 3, skipped: ['op9'] };
    expect(DraftOverlayInfo.parse(draft)).toEqual(draft);
    expect(WorkbookDetail.parse({ workbook, draft })).toEqual({ workbook, draft });
    expect(WorkbookDetail.parse({ workbook })).toEqual({ workbook });
  });

  it('lets an operations result name the draft it was stored on', () => {
    const result = { revision: 7, values: [], errors: [], pending: [], draftId: 'br1' };
    expect(WorkbookOperationsResult.parse(result)).toEqual(result);
    expect(WorkbookOperationsResult.safeParse({ ...result, draftId: '' }).success).toBe(false);
  });
});
