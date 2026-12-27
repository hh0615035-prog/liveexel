import { describe, expect, it } from 'vitest';
import {
  ChangeHistory,
  CellValueHistory,
  CreateSnapshotRequest,
  HistoryBeforeParam,
  OPERATION_KINDS,
  RevisionSummary,
  RollbackRequest,
  RollbackResult,
} from './history.js';
import { maxCellHistoryEntriesListed, maxHistoryRevisionsListed } from './limits.js';
import { Operation } from './operation.js';

const REVISION = {
  revision: 3,
  appliedAt: '2026-12-27T10:00:00Z',
  authorId: 'u_mia',
  authorName: 'Mia',
  branchId: 'br_1',
  branchName: 'Price fixes',
  operations: 3,
  kinds: [
    { kind: 'setCellValue', count: 2 },
    { kind: 'addRow', count: 1 },
  ],
  rollback: null,
};

describe('OPERATION_KINDS', () => {
  it('lists every kind of the Operation union once, in its order', () => {
    const union = Operation.options.map((option) => option.shape.kind.value);
    expect([...OPERATION_KINDS]).toEqual(union);
  });
});

describe('snapshot and rollback requests', () => {
  it('takes a snapshot under a display name', () => {
    expect(CreateSnapshotRequest.safeParse({ name: 'Before Q4' }).success).toBe(true);
    for (const body of [{}, { name: '' }, { name: 'x'.repeat(201) }, { name: 'a', id: 's' }]) {
      expect(CreateSnapshotRequest.safeParse(body).success).toBe(false);
    }
  });

  it.each([
    [{ baseRevision: 4, target: { kind: 'snapshot', snapshotId: 'sn_1' } }, true],
    [{ baseRevision: 4, target: { kind: 'revision', revision: 0 } }, true],
    [{ baseRevision: 4, target: { kind: 'revision', revision: -1 } }, false],
    [{ baseRevision: 4, target: { kind: 'time', at: '2026-01-01T00:00:00Z' } }, false],
    [{ target: { kind: 'revision', revision: 1 } }, false],
    [{ baseRevision: 4, target: { kind: 'snapshot', snapshotId: 'a:b' } }, false],
  ])('reads rollback request %j: %s', (body, valid) => {
    expect(RollbackRequest.safeParse(body).success).toBe(valid);
  });

  it('answers with the new revision, the restored one and what it undid', () => {
    expect(RollbackResult.safeParse({ revision: 5, restoredRevision: 2, undone: 7 }).success).toBe(
      true,
    );
    expect(RollbackResult.safeParse({ revision: 5, restoredRevision: 2, undone: 0 }).success).toBe(
      false,
    );
  });
});

describe('change history', () => {
  it('describes a revision with author, draft, time and a summary by kind', () => {
    expect(RevisionSummary.parse(REVISION)).toEqual(REVISION);
    const rollback = {
      ...REVISION,
      branchId: null,
      branchName: null,
      rollback: { revision: 1, snapshotId: 'sn_1', snapshotName: 'Before' },
    };
    expect(RevisionSummary.safeParse(rollback).success).toBe(true);
    expect(RevisionSummary.safeParse({ ...REVISION, kinds: [] }).success).toBe(false);
    expect(
      RevisionSummary.safeParse({ ...REVISION, kinds: [{ kind: 'deleteEverything', count: 1 }] })
        .success,
    ).toBe(false);
  });

  it('lists at most one page of revisions', () => {
    const page = Array.from({ length: maxHistoryRevisionsListed + 1 }, () => REVISION);
    expect(ChangeHistory.safeParse({ revisions: page, nextBefore: null }).success).toBe(false);
    expect(ChangeHistory.safeParse({ revisions: [REVISION], nextBefore: 3 }).success).toBe(true);
  });

  it.each([
    ['7', 7],
    ['1', 1],
  ])('reads before=%s', (text, revision) => {
    expect(HistoryBeforeParam.parse(text)).toBe(revision);
  });

  it.each(['0', '-1', '01', 'x', '1.5', '12345678901'])('refuses before=%s', (text) => {
    expect(HistoryBeforeParam.safeParse(text).success).toBe(false);
  });

  it('lists past values of a cell, newest first, at most one page', () => {
    const entry = { value: { type: 'number', value: '1' }, recordedAt: '2026-12-27T10:00:00Z' };
    expect(
      CellValueHistory.safeParse({ tableId: 't', cellId: 'c', entries: [entry] }).success,
    ).toBe(true);
    const many = Array.from({ length: maxCellHistoryEntriesListed + 1 }, () => entry);
    expect(CellValueHistory.safeParse({ tableId: 't', cellId: 'c', entries: many }).success).toBe(
      false,
    );
  });
});
