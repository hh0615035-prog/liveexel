import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  CellId,
  ColumnId,
  CustomBlockId,
  MemberId,
  NodeId,
  OperationId,
  RequestId,
  RowId,
  SecretRef,
  TableId,
  UserId,
  WebhookId,
  NotificationId,
  InvitationId,
  PublicLinkId,
  AbuseReportId,
  BranchId,
  SnapshotId,
  WorkbookId,
  WorkspaceId,
  newId,
  type IdGenerator,
} from './ids.js';
import { maxIdLength } from './limits.js';

const idSchemas = {
  UserId,
  WorkspaceId,
  WorkbookId,
  TableId,
  ColumnId,
  RowId,
  CellId,
  NodeId,
  SecretRef,
  MemberId,
  CustomBlockId,
  RequestId,
  OperationId,
  WebhookId,
  NotificationId,
  InvitationId,
  PublicLinkId,
  AbuseReportId,
  BranchId,
  SnapshotId,
};

const counter = (prefix: string): IdGenerator => {
  let n = 0;
  return () => `${prefix}${String((n += 1))}`;
};

describe('stable IDs', () => {
  describe.each(Object.entries(idSchemas))('%s', (_name, schema) => {
    it.each([
      ['uuid', '3f2b8c1e-9a4d-4c2b-8f1e-2d3c4b5a6978'],
      ['nanoid-style', 'V1StGXR8_Z5jdHi6B-myT'],
      ['single character', 'a'],
      ['max length', 'x'.repeat(maxIdLength)],
    ])('accepts %s', (_case, value) => {
      expect(schema.safeParse(value).success).toBe(true);
    });

    it.each([
      ['empty', ''],
      ['too long', 'x'.repeat(maxIdLength + 1)],
      ['space', 'a b'],
      ['slash', 'a/b'],
      ['dot', 'a.b'],
      ['number', 42],
      ['null', null],
    ])('rejects %s', (_case, value) => {
      expect(schema.safeParse(value).success).toBe(false);
    });
  });

  it('keeps ID kinds apart at the type level', () => {
    expectTypeOf<WorkbookId>().not.toEqualTypeOf<TableId>();
    expectTypeOf<CellId>().not.toEqualTypeOf<NodeId>();
    expectTypeOf<string>().not.toExtend<CellId>();
    expectTypeOf<CellId>().toExtend<string>();
  });
});

describe('newId', () => {
  it('creates branded IDs from an injected generator, deterministically', () => {
    const generate = counter('cell');
    const first = newId(CellId, generate);
    const second = newId(CellId, generate);
    expect([first, second]).toEqual(['cell1', 'cell2']);
    expectTypeOf(first).toEqualTypeOf<CellId>();
  });

  it('rejects generator output that is not a valid ID', () => {
    expect(() => newId(TableId, () => 'not valid!')).toThrow();
    expect(() => newId(TableId, () => '')).toThrow();
  });
});
