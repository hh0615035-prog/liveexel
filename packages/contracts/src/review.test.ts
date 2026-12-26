import { describe, expect, it } from 'vitest';
import { OperationLogEntry } from './drafts.js';
import { maxDraftNoteLength } from './limits.js';
import {
  ApproveDraftRequest,
  DraftDecision,
  DraftList,
  DraftReview,
  DraftSummary,
  MergeConflict,
  MergeResolution,
  MyDrafts,
  RejectDraftRequest,
  SubmitDraftRequest,
} from './review.js';
import { WorkbookDetail } from './workbook-api.js';
import { WORKBOOK_SCHEMA_VERSION } from './workbook.js';

const AT = '2026-12-26T10:00:00.000Z';

const summary = {
  branchId: 'br1',
  workbookId: 'wb1',
  name: 'New prices',
  authorId: 'u2',
  authorName: 'Bob',
  status: 'submitted',
  baseRevision: 3,
  changes: 2,
  createdAt: AT,
  submittedAt: AT,
  decidedAt: null,
  note: null,
  mergedRevision: null,
};
const workbook = {
  id: 'wb1',
  workspaceId: 'ws1',
  name: 'Shop',
  schemaVersion: WORKBOOK_SCHEMA_VERSION,
  revision: 4,
  tables: [],
};
const cell = {
  tableId: 't1',
  rowId: 'r1',
  columnId: 'k1',
  cellId: 'c1',
  tableName: 'Prices',
  columnName: 'Price',
  rowNumber: 1,
  rowName: null,
  mainValue: { type: 'number', value: '2' },
  draftValue: { type: 'number', value: '3' },
};
const conflict = {
  key: 'cell:t1:r1:k1',
  reason: 'changedOnMain',
  operations: ['op1'],
  tableId: 't1',
  tableName: 'Prices',
  cells: [cell],
  draftPossible: true,
  editable: true,
};

describe('DraftSummary', () => {
  it('accepts open, submitted and decided drafts', () => {
    expect(DraftSummary.parse(summary)).toEqual(summary);
    const open = { ...summary, name: null, status: 'open', submittedAt: null };
    expect(DraftSummary.safeParse(open).success).toBe(true);
    const approved = {
      ...summary,
      status: 'approved',
      decidedAt: AT,
      note: 'Thanks',
      mergedRevision: 4,
    };
    expect(DraftSummary.safeParse(approved).success).toBe(true);
  });

  it.each([
    ['an unknown status', { status: 'merged' }],
    ['a negative change count', { changes: -1 }],
    ['an empty name', { name: '' }],
    ['a merged revision of 0', { mergedRevision: 0 }],
    ['a note that is too long', { note: 'x'.repeat(maxDraftNoteLength + 1) }],
    ['an extra field', { secret: 'x' }],
  ])('refuses %s', (_label, change) => {
    expect(DraftSummary.safeParse({ ...summary, ...change }).success).toBe(false);
  });

  it('is listed by DraftList and MyDrafts', () => {
    expect(DraftList.parse({ drafts: [summary] }).drafts).toHaveLength(1);
    expect(MyDrafts.parse({ open: null, submitted: summary, lastDecision: null })).toEqual({
      open: null,
      submitted: summary,
      lastDecision: null,
    });
    expect(MyDrafts.safeParse({ open: null, submitted: summary }).success).toBe(false);
  });
});

describe('requests', () => {
  it('needs a name to submit', () => {
    expect(SubmitDraftRequest.safeParse({ name: 'Prices' }).success).toBe(true);
    expect(SubmitDraftRequest.safeParse({}).success).toBe(false);
    expect(SubmitDraftRequest.safeParse({ name: '' }).success).toBe(false);
  });

  it('takes an optional note to reject, up to the limit', () => {
    expect(RejectDraftRequest.safeParse({}).success).toBe(true);
    expect(RejectDraftRequest.safeParse({ note: 'Not now' }).success).toBe(true);
    expect(RejectDraftRequest.safeParse({ note: 'x'.repeat(maxDraftNoteLength + 1) }).success).toBe(
      false,
    );
  });

  it('approves with the reviewed revision and one resolution per conflict', () => {
    const request = {
      baseRevision: 4,
      resolutions: [
        { key: 'cell:t1:r1:k1', choice: 'main' },
        { key: 'cell:t1:r2:k1', choice: 'draft' },
        { key: 'cell:t1:r3:k1', choice: 'edit', value: { type: 'text', value: 'Tea' } },
      ],
      note: 'Merged',
    };
    expect(ApproveDraftRequest.parse(request)).toEqual(request);
    expect(ApproveDraftRequest.safeParse({ resolutions: [] }).success).toBe(false);
  });

  it.each([
    ['an unknown choice', { key: 'k', choice: 'both' }],
    ['an edit without a value', { key: 'k', choice: 'edit' }],
    ['a value with another choice', { key: 'k', choice: 'main', value: { type: 'empty' } }],
    ['an empty key', { key: '', choice: 'main' }],
  ])('refuses a resolution with %s', (_label, resolution) => {
    expect(MergeResolution.safeParse(resolution).success).toBe(false);
  });
});

describe('MergeConflict and DraftReview', () => {
  it('describes a conflict with its cells and what is possible', () => {
    expect(MergeConflict.parse(conflict)).toEqual(conflict);
    expect(MergeConflict.safeParse({ ...conflict, operations: [] }).success).toBe(false);
    expect(MergeConflict.safeParse({ ...conflict, reason: 'other' }).success).toBe(false);
    const block = { ...conflict, tableId: null, tableName: null, cells: [], editable: false };
    expect(MergeConflict.safeParse(block).success).toBe(true);
  });

  it('carries main, the cleanly merged view and the conflicts', () => {
    const review = { draft: summary, workbook, merged: workbook, conflicts: [conflict] };
    expect(DraftReview.parse(review).conflicts).toHaveLength(1);
    expect(DraftDecision.parse({ draft: summary, revision: 4 }).revision).toBe(4);
  });
});

describe('additive fields', () => {
  it('lets the workbook detail describe a submitted draft', () => {
    const info = { branchId: 'br1', baseRevision: 3, changes: 2, skipped: [] };
    expect(WorkbookDetail.parse({ workbook, submitted: info }).submitted).toEqual(info);
    expect(WorkbookDetail.parse({ workbook })).not.toHaveProperty('submitted');
  });

  it('keeps operations log entries from before P43 valid', () => {
    const entry = {
      workbookId: 'wb1',
      revision: 4,
      seq: 0,
      operation: {
        id: 'op1',
        at: AT,
        kind: 'renameTable',
        tableId: 't1',
        from: 'A',
        to: 'B',
      },
      authorId: 'u2',
      appliedAt: AT,
    };
    expect(OperationLogEntry.safeParse(entry).success).toBe(true);
    const merged = { ...entry, authorName: 'Bob', branchId: 'br1', branchName: 'New prices' };
    expect(OperationLogEntry.parse(merged)).toEqual(merged);
    const direct = { ...entry, authorName: 'Alice', branchId: null, branchName: null };
    expect(OperationLogEntry.safeParse(direct).success).toBe(true);
  });
});
