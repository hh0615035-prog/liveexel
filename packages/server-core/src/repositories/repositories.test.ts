// Repository rules checked without a database: a recording fake stands in for PostgreSQL. The
// real queries run against PostgreSQL in db.integration.test.ts.
import {
  CellId,
  IdempotencyKey,
  maxLogEntriesPerPage,
  maxRequestLogPathLength,
  SecretRef,
  TableId,
  UserId,
  WorkbookId,
  WorkspaceId,
  type Cell,
  type Role,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import type { SqlQuery } from '../db/sql.js';
import { SEED_WORKBOOK } from '../seed.js';
import { createCellHistoryRepository } from './cell-history.js';
import { createIdempotencyRepository } from './idempotency.js';
import { pageSize } from './page.js';
import { createRequestLogRepository, hostAndPath } from './request-log.js';
import { createSecretRepository } from './secrets.js';
import { createSecurityLogRepository } from './security-log.js';
import { createWorkbookRepository } from './workbooks.js';
import { createWorkspaceRepository } from './workspaces.js';

/** A database that records every statement and answers with `answer` (default: no rows). */
const fakeDatabase = (answer: (statement: SqlQuery) => readonly unknown[] = () => []) => {
  const statements: SqlQuery[] = [];
  const queryable: Queryable = {
    query: (statement) => {
      statements.push(statement);
      return Promise.resolve(answer(statement));
    },
  };
  const db: Database = {
    ...queryable,
    transaction: (work) => work(queryable),
    close: () => Promise.resolve(),
  };
  return { db, statements };
};

const actor = (role: Role): Actor => ({
  userId: UserId.parse('user-under-test'),
  workspaceId: WorkspaceId.parse('workspace-under-test'),
  role,
});

const cell = {
  workbookId: WorkbookId.parse('wb'),
  tableId: TableId.parse('t'),
  cellId: CellId.parse('c'),
};
const key = IdempotencyKey.parse('key-0123456789abcdef');
const hash = 'a'.repeat(64);
const sealed = {
  keyVersion: 1,
  iv: new Uint8Array(12),
  ciphertext: new Uint8Array([1]),
  authTag: new Uint8Array(16),
};
/** Pretends every write succeeded (RETURNING gives a row); reads find nothing. */
const writesSucceed = (statement: SqlQuery) =>
  statement.text.includes('RETURNING') ? [{ id: 'returned' }] : [];

/** The seed workbook renamed, with one schema and one column of values removed. */
const edited = {
  ...SEED_WORKBOOK,
  name: 'Renamed',
  revision: SEED_WORKBOOK.revision + 1,
  tables: SEED_WORKBOOK.tables.map((table) => ({
    ...table,
    cells: table.cells
      .filter((c) => c.columnId !== 'prices-unit')
      .map((c) => {
        if (c.id !== 'order-total-4') return c;
        const rest: Cell = { ...c };
        delete rest.schema;
        return rest;
      }),
  })),
};

/** Runs every repository method once as `who`, against a fake database. */
const callEveryMethod = async (who: Actor) => {
  const { db, statements } = fakeDatabase(writesSucceed);
  const workbooks = createWorkbookRepository(db);
  const next = edited;
  await workbooks.listWorkbooks(who);
  await workbooks.createWorkbook(who, SEED_WORKBOOK);
  await workbooks.loadWorkbook(who, SEED_WORKBOOK.id);
  await workbooks.saveWorkbookParts(who, SEED_WORKBOOK, next).catch(() => undefined);
  const workspaces = createWorkspaceRepository(db);
  await workspaces.getCurrentUser(who);
  await workspaces.getWorkspace(who);
  await workspaces.listMembers(who);
  const history = createCellHistoryRepository(db);
  await history.recordCellValue(who, cell, { type: 'number', value: '1' });
  await history.listCellHistory(who, cell);
  const secrets = createSecretRepository(db);
  await secrets.putSecret(who, { id: SecretRef.parse('s'), name: 'S', sealed });
  await secrets.getSealedSecret(who, SecretRef.parse('s'));
  await secrets.listSecrets(who);
  const requests = createRequestLogRepository(db);
  await requests.logRequest(who, { method: 'get', url: 'https://api.example.com/x?token=1' });
  await requests.listRequests(who);
  const security = createSecurityLogRepository(db);
  await security.logSecurityEvent(who, 'access.denied', { reason: 'test' });
  await security.listSecurityEvents(who);
  const idempotency = createIdempotencyRepository(db);
  await idempotency.claimIdempotencyKey(who, key, hash);
  await idempotency.completeIdempotencyKey(who, key, { status: 200, body: {} });
  return statements;
};

describe('every repository statement', () => {
  it('checks the actor membership in the database, inside the statement', async () => {
    const statements = await callEveryMethod(actor('admin'));
    const kinds = statements.map((s) => /^\s*(\w+ \w+ \w+)/.exec(s.text)?.[1]);
    // Part writes are covered too: inserts for the new workbook, deletes and upserts on save.
    expect(kinds).toEqual(
      expect.arrayContaining([
        'INSERT INTO tables',
        'INSERT INTO value_chunks',
        'INSERT INTO cell_schemas',
        'DELETE FROM value_chunks',
        'DELETE FROM cell_schemas',
        'UPDATE workbooks w',
      ]),
    );
    for (const statement of statements) {
      // Statements that write parts run after the membership-checked header update, in the same
      // transaction, and are limited to the actor's workspace like every other statement.
      const writesParts = /^\s*(INSERT INTO|DELETE FROM) (tables|value_chunks|cell_schemas)\b/.test(
        statement.text,
      );
      if (!writesParts) expect(statement.text).toContain('FROM members m');
      expect(statement.values).toContain('workspace-under-test');
    }
  });

  it('never puts the actor or other values into the statement text', async () => {
    const statements = await callEveryMethod(actor('admin'));
    for (const statement of statements) {
      expect(statement.text).not.toContain('user-under-test');
      expect(statement.text).not.toContain('workspace-under-test');
      expect(statement.text).not.toContain('api.example.com');
      expect(statement.text).not.toContain(key);
      expect(statement.text).not.toContain(SEED_WORKBOOK.name);
      // Every placeholder has a value and every value a placeholder.
      const numbers = [...statement.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      expect(numbers.length === 0 ? 0 : Math.max(...numbers)).toBe(statement.values.length);
    }
  });

  it('never stores the query string of a logged request', async () => {
    const statements = await callEveryMethod(actor('admin'));
    const values = statements.flatMap((s) => s.values).map((v) => JSON.stringify(v));
    expect(values.some((v) => v.includes('token'))).toBe(false);
  });
});

describe('role checks before any query', () => {
  it('refuses writes by viewers without touching the database', async () => {
    const { db, statements } = fakeDatabase();
    const viewer = actor('viewer');
    const next = { ...SEED_WORKBOOK, revision: 1 };
    const workbooks = createWorkbookRepository(db);
    expect(await workbooks.createWorkbook(viewer, SEED_WORKBOOK)).toEqual({ status: 'forbidden' });
    expect(await workbooks.saveWorkbookParts(viewer, SEED_WORKBOOK, next)).toEqual({
      status: 'forbidden',
    });
    expect(
      await createCellHistoryRepository(db).recordCellValue(viewer, cell, {
        type: 'empty',
      }),
    ).toEqual({ status: 'forbidden' });
    expect(
      await createSecretRepository(db).putSecret(viewer, {
        id: SecretRef.parse('s'),
        name: 'S',
        sealed,
      }),
    ).toEqual({ status: 'forbidden' });
    expect(statements).toEqual([]);
  });

  it('lets only admins change the main workbook, secrets, and read the logs', async () => {
    const { db, statements } = fakeDatabase();
    const member = actor('member');
    const next = { ...SEED_WORKBOOK, revision: 1 };
    expect(await createWorkbookRepository(db).createWorkbook(member, SEED_WORKBOOK)).toEqual({
      status: 'forbidden',
    });
    expect(
      await createWorkbookRepository(db).saveWorkbookParts(member, SEED_WORKBOOK, next),
    ).toEqual({ status: 'forbidden' });
    expect(await createRequestLogRepository(db).listRequests(member)).toEqual([]);
    expect(await createSecurityLogRepository(db).listSecurityEvents(member)).toEqual([]);
    expect(statements).toEqual([]);
  });
});

describe('saveWorkbookParts arguments', () => {
  const { db } = fakeDatabase();
  const workbooks = createWorkbookRepository(db);

  it('refuses two different workbooks', async () => {
    const other = { ...SEED_WORKBOOK, id: WorkbookId.parse('other') };
    await expect(workbooks.saveWorkbookParts(actor('admin'), SEED_WORKBOOK, other)).rejects.toThrow(
      RangeError,
    );
  });

  it.each([-1, 2])('refuses a revision step of %i', async (step) => {
    const previous = { ...SEED_WORKBOOK, revision: 5 };
    const next = { ...SEED_WORKBOOK, revision: 5 + step };
    await expect(workbooks.saveWorkbookParts(actor('admin'), previous, next)).rejects.toThrow(
      RangeError,
    );
  });
});

describe('hostAndPath', () => {
  it('keeps host (with port) and path only', () => {
    expect(hostAndPath('https://user:pass@API.example.com:8443/v1/items?token=abc#frag')).toEqual({
      host: 'api.example.com:8443',
      path: '/v1/items',
    });
    expect(hostAndPath(new URL('http://[::1]:3000'))).toEqual({ host: '[::1]:3000', path: '/' });
  });

  it('cuts very long paths', () => {
    const { path } = hostAndPath(`https://example.com/${'a'.repeat(maxRequestLogPathLength * 2)}`);
    expect(path).toHaveLength(maxRequestLogPathLength);
  });

  it('refuses non-http URLs and relative ones', () => {
    expect(() => hostAndPath('ftp://example.com/file')).toThrow(TypeError);
    expect(() => hostAndPath('javascript:alert(1)')).toThrow(TypeError);
    expect(() => hostAndPath('/relative')).toThrow(TypeError);
  });
});

describe('logRequest input', () => {
  it('refuses an invalid method', async () => {
    const { db, statements } = fakeDatabase();
    await expect(
      createRequestLogRepository(db).logRequest(actor('admin'), {
        method: 'GET /x',
        url: 'https://example.com',
      }),
    ).rejects.toThrow(TypeError);
    expect(statements).toEqual([]);
  });
});

describe('pageSize', () => {
  it('clamps to 1..maxLogEntriesPerPage', () => {
    expect(pageSize()).toBe(maxLogEntriesPerPage);
    expect(pageSize(10)).toBe(10);
    expect(pageSize(10.7)).toBe(10);
    expect(pageSize(0)).toBe(1);
    expect(pageSize(-5)).toBe(1);
    expect(pageSize(1e9)).toBe(maxLogEntriesPerPage);
    expect(pageSize(Number.NaN)).toBe(1);
  });
});
