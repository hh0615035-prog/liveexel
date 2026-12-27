// Repository rules checked without a database: a recording fake stands in for PostgreSQL. The
// real queries run against PostgreSQL in db.integration.test.ts.
import {
  AbuseReportId,
  BranchId,
  CellId,
  Operation,
  SnapshotId,
  maxChangesPerDraft,
  maxHistoryRevisionsListed,
  maxRollbackLogEntries,
  maxSnapshotsPerWorkbook,
  IdempotencyKey,
  PublicLinkId,
  abuseReportsToDisableLink,
  maxPublicLinksPerWorkbook,
  InvitationId,
  invitationsPerWorkspacePerDay,
  maxLogEntriesPerPage,
  maxAiAnswerChars,
  maxNameLength,
  maxRequestLogPathLength,
  NotificationId,
  SecretRef,
  TableId,
  UserId,
  WebhookId,
  WorkbookId,
  WorkspaceId,
  maxWebhookTokensPerCell,
  type Cell,
  type Role,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../actor.js';
import type { Database, Queryable } from '../db/database.js';
import type { SqlQuery } from '../db/sql.js';
import { SEED_WORKBOOK } from '../seed.js';
import { createAiRepository, usageDayOf } from './ai.js';
import { createAiChatRepository } from './ai-chat.js';
import { createAuthRepository } from './auth.js';
import { createBranchRepository } from './branches.js';
import { createCellHistoryRepository } from './cell-history.js';
import { createEmailUnsubscribeRepository } from './email-unsubscribe.js';
import { createIdempotencyRepository } from './idempotency.js';
import { createInvitationDeliveryRepository } from './invitation-delivery.js';
import { createInvitationRepository } from './invitations.js';
import { createNotificationDeliveryRepository, messageHash } from './notification-delivery.js';
import { createNotificationRepository } from './notifications.js';
import { createOperationLogRepository } from './operations-log.js';
import { createPublicLinkRepository } from './public-links.js';
import { createProductEventRepository } from './product-events.js';
import { createPublicViewRepository } from './public-view.js';
import { pageSize } from './page.js';
import { createRequestLogRepository, hostAndPath } from './request-log.js';
import { createSecretRepository } from './secrets.js';
import { createSecurityLogRepository } from './security-log.js';
import { createSnapshotRepository } from './snapshots.js';
import { createWebhookDeliveryRepository } from './webhook-delivery.js';
import { createWebhookRepository } from './webhooks.js';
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
/** What a successful write returns, with the columns any RETURNING clause asks for. */
const RETURNED = {
  id: 'returned',
  schema_version: 1,
  values_version: 0,
  bumped: 0,
  name: 'S',
  key_version: 1,
  created_at: new Date(0),
  updated_at: new Date(0),
  last_used_at: null,
  workbook_id: 'wb',
  table_id: 't',
  cell_id: 'c',
  revoked_at: null,
  expires_at: null,
  disabled_at: null,
  reports: 0,
  sample: false,
};
/** Pretends every write succeeded (RETURNING gives a row); reads find nothing. */
const writesSucceed = (statement: SqlQuery) =>
  statement.text.includes('RETURNING') ? [RETURNED] : [];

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

const invitation = {
  id: InvitationId.parse('inv'),
  email: 'Ben@Example.com',
  role: 'member' as const,
  locale: 'en' as const,
};

const publicLink = {
  id: PublicLinkId.parse('pl'),
  workbookId: cell.workbookId,
  tableId: cell.tableId,
  expiresAt: new Date('2027-01-01T00:00:00Z'),
  tokenHash: hash,
};

/** A user's operation (the repositories store it as it is; they never apply it). */
const operation = Operation.parse({
  id: 'op1',
  at: '2026-12-26T10:00:00Z',
  kind: 'setCellValue',
  cell: { tableId: 't', cellId: 'c', rowId: 'r', columnId: 'k' },
  presence: 'existing',
  from: { type: 'number', value: '1' },
  to: { type: 'number', value: '2' },
});

const draftInput = {
  newBranchId: BranchId.parse('br-new'),
  baseRevision: 3,
  expectedChanges: 2,
  operations: [operation],
};

/** A draft row as the database returns it. */
const BRANCH_ROW = {
  id: 'br1',
  workbook_id: 'wb',
  author_id: 'user-under-test',
  base_revision: 3,
  status: 'open',
  created_at: new Date(0),
  updated_at: new Date(1000),
};

/** Runs every repository method once as `who`, against a fake database. */
const callEveryMethod = async (who: Actor) => {
  const { db, statements } = fakeDatabase(writesSucceed);
  const workbooks = createWorkbookRepository(db);
  const next = edited;
  await workbooks.listWorkbooks(who);
  await workbooks.createWorkbook(who, SEED_WORKBOOK);
  await workbooks.loadWorkbook(who, SEED_WORKBOOK.id);
  await workbooks.loadWorkbookState(who, SEED_WORKBOOK.id);
  await workbooks.loadWorkbookValues(who, SEED_WORKBOOK.id, 0);
  await workbooks.saveWorkbookParts(who, SEED_WORKBOOK, next).catch(() => undefined);
  await workbooks
    .saveWorkbookParts(who, SEED_WORKBOOK, next, { operations: [operation] })
    .catch(() => undefined);
  await workbooks.deleteWorkbook(who, SEED_WORKBOOK.id);
  const workspaces = createWorkspaceRepository(db);
  await workspaces.getCurrentUser(who);
  await workspaces.getWorkspace(who);
  await workspaces.listMembers(who);
  await workspaces.changeMemberRole(who, UserId.parse('other-user'), 'viewer');
  await workspaces.setMemberBlocked(who, UserId.parse('other-user'), true);
  const history = createCellHistoryRepository(db);
  await history.recordCellValue(who, cell, { type: 'number', value: '1' });
  await history.listCellHistory(who, cell);
  const secrets = createSecretRepository(db);
  await secrets.putSecret(who, { id: SecretRef.parse('s'), name: 'S', sealed });
  await secrets.getSealedSecret(who, SecretRef.parse('s'));
  await secrets.listSecrets(who);
  await secrets.createSecret(who, { id: SecretRef.parse('s2'), name: 'S2', sealed });
  await secrets.replaceSecretValue(who, SecretRef.parse('s'), sealed);
  await secrets.deleteSecret(who, SecretRef.parse('s2'));
  await secrets.getSecretInfo(who, SecretRef.parse('s'));
  await secrets.markSecretUsed(who, SecretRef.parse('s'));
  await secrets.missingSecretRefs(who, [SecretRef.parse('s'), SecretRef.parse('gone')]);
  const requests = createRequestLogRepository(db);
  await requests.logRequest(who, { method: 'get', url: 'https://api.example.com/x?token=1' });
  await requests.listRequests(who);
  const security = createSecurityLogRepository(db);
  await security.logSecurityEvent(who, 'access.denied', { reason: 'test' });
  await security.listSecurityEvents(who);
  const idempotency = createIdempotencyRepository(db);
  await idempotency.claimIdempotencyKey(who, key, hash);
  await idempotency.completeIdempotencyKey(who, key, { status: 200, body: {} });
  await idempotency.releaseIdempotencyKey(who, key);
  const webhooks = createWebhookRepository(db);
  await webhooks.createWebhookToken(who, {
    id: WebhookId.parse('wh'),
    workbookId: cell.workbookId,
    cellId: cell.cellId,
    tokenHash: hash,
  });
  await webhooks.listWebhookTokens(who, cell.workbookId, cell.cellId);
  await webhooks.revokeWebhookToken(who, cell.workbookId, cell.cellId, WebhookId.parse('wh'));
  const notifications = createNotificationRepository(db);
  // Reads find no rows here, so the unread count cannot be parsed; the statements still ran.
  await notifications.listNotifications(who).catch(() => undefined);
  await notifications.markNotificationRead(who, NotificationId.parse('n'));
  await notifications.markAllNotificationsRead(who);
  await notifications.getEmailSettings(who);
  await notifications.setEmailSettings(who, { enabled: false, locale: 'ru' });
  const invitations = createInvitationRepository(db);
  await invitations.createInvitation(who, invitation);
  await invitations.listInvitations(who);
  await invitations.revokeInvitation(who, invitation.id);
  await invitations.acceptInvitation(who, hash);
  const links = createPublicLinkRepository(db);
  await links.createPublicLink(who, publicLink);
  await links.listPublicLinks(who, cell.workbookId);
  await links.revokePublicLink(who, cell.workbookId, publicLink.id);
  const drafts = createBranchRepository(db);
  await drafts.loadOpenDraft(who, cell.workbookId);
  await drafts.appendDraftChanges({ ...who, role: 'member' }, cell.workbookId, draftInput);
  const snapshots = createSnapshotRepository(db);
  await snapshots.createSnapshot(who, {
    id: SnapshotId.parse('sn'),
    workbookId: cell.workbookId,
    name: 'Before',
  });
  await snapshots.listSnapshots(who, cell.workbookId);
  await snapshots.loadSnapshot(who, cell.workbookId, SnapshotId.parse('sn'));
  const log = createOperationLogRepository(db);
  await log.listOperationLog(who, cell.workbookId);
  await log.loadOperationsSince(who, cell.workbookId, 0);
  await log.loadRollbackOperations(who, cell.workbookId, 0, 2);
  await log.listRevisionHistory(who, cell.workbookId, 5);
  const ai = createAiRepository(db);
  await ai.getAiSettings(who);
  await ai.setAiSettings(who, { includeSampleValues: true });
  await ai.getAiUsage(who, '2026-12-27');
  const chat = createAiChatRepository(db);
  // Appending and deleting are covered in 'AI chat history' (their rows need their own answers).
  await chat.listCellChat(who, cell);
  const events = createProductEventRepository(db);
  await events.recordProductEvent(who, 'signup');
  await events.recordProductEvent(who, 'first_schema_saved', cell.workbookId);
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
        'WITH u AS',
        'INSERT INTO operations_log',
        'INSERT INTO product_events',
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
    expect(await workbooks.deleteWorkbook(viewer, SEED_WORKBOOK.id)).toEqual({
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
    const secrets = createSecretRepository(db);
    const s = SecretRef.parse('s');
    expect(await secrets.createSecret(viewer, { id: s, name: 'S', sealed })).toEqual({
      status: 'forbidden',
    });
    expect(await secrets.replaceSecretValue(viewer, s, sealed)).toEqual({ status: 'forbidden' });
    expect(await secrets.deleteSecret(actor('member'), s)).toEqual({ status: 'forbidden' });
    expect(await secrets.missingSecretRefs(viewer, [])).toEqual([]);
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
    expect(await createWorkbookRepository(db).deleteWorkbook(member, SEED_WORKBOOK.id)).toEqual({
      status: 'forbidden',
    });
    expect(await createRequestLogRepository(db).listRequests(member)).toEqual([]);
    expect(await createSecurityLogRepository(db).listSecurityEvents(member)).toEqual([]);
    const workspaces = createWorkspaceRepository(db);
    const other = UserId.parse('other-user');
    expect(await workspaces.changeMemberRole(member, other, 'admin')).toEqual({
      status: 'forbidden',
    });
    expect(await workspaces.setMemberBlocked(member, other, true)).toEqual({
      status: 'forbidden',
    });
    expect(await workspaces.setMemberBlocked(actor('admin'), actor('admin').userId, true)).toEqual({
      status: 'self',
    });
    expect(statements).toEqual([]);
  });
});

describe('auth repository', () => {
  const sessionHash = 'e'.repeat(64);
  const identity = {
    userId: UserId.parse('new-user'),
    email: 'New.User@Example.COM',
    displayName: 'x'.repeat(500),
    personalWorkspaceId: WorkspaceId.parse('new-workspace'),
  };
  /** A database where the user is new and then has one membership. */
  const newUser = (statement: SqlQuery): readonly unknown[] => {
    if (statement.text.includes('INSERT INTO users')) return [{ id: identity.userId }];
    if (statement.text.includes('FROM members m')) {
      return [{ workspace_id: identity.personalWorkspaceId, role: 'admin', blocked: false }];
    }
    return [];
  };

  it('creates user, personal workspace and admin membership, all as values', async () => {
    const { db, statements } = fakeDatabase(newUser);
    expect(await createAuthRepository(db).signIn(identity)).toEqual({
      status: 'signed_in',
      actor: { userId: identity.userId, workspaceId: identity.personalWorkspaceId, role: 'admin' },
      firstLogin: true,
    });
    const kinds = statements.map((s) => /^\s*(\w+ \w+ \w+|SELECT)/.exec(s.text)?.[1]);
    expect(kinds).toEqual([
      'INSERT INTO users',
      'INSERT INTO workspaces',
      'INSERT INTO members',
      'SELECT',
    ]);
    const values = statements.flatMap((s) => s.values);
    expect(values).toContain('new.user@example.com');
    expect(values).not.toContain(identity.email);
    // Names are cut to the contracts limit.
    expect(values).toContain('x'.repeat(maxNameLength));
    for (const statement of statements) {
      expect(statement.text).not.toMatch(/new-user|new-workspace|example/i);
    }
  });

  it('reports an email address taken by another account', async () => {
    const taken = Object.assign(new Error('duplicate'), {
      code: '23505',
      constraint: 'users_email_key',
    });
    const { db } = fakeDatabase(() => {
      throw taken;
    });
    expect(await createAuthRepository(db).signIn(identity)).toEqual({ status: 'email_taken' });
    const other = Object.assign(new Error('other'), { code: '23505', constraint: 'other' });
    const { db: failing } = fakeDatabase(() => {
      throw other;
    });
    await expect(createAuthRepository(failing).signIn(identity)).rejects.toBe(other);
  });

  it('refuses anything but a 64-digit hex hash without querying', async () => {
    const { db, statements } = fakeDatabase();
    const auth = createAuthRepository(db);
    const admin = actor('admin');
    await expect(auth.createSession('raw-token', admin, 60)).rejects.toThrow();
    await expect(auth.createSession(sessionHash.toUpperCase(), admin, 60)).rejects.toThrow();
    expect(await auth.findSession(`${sessionHash}0`)).toBeNull();
    expect(await auth.findSession("' OR 1=1 --")).toBeNull();
    await auth.deleteSession('raw-token');
    expect(statements).toEqual([]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a session lifetime of %d seconds',
    async (seconds) => {
      const { db, statements } = fakeDatabase();
      await expect(
        createAuthRepository(db).createSession(sessionHash, actor('admin'), seconds),
      ).rejects.toThrow(RangeError);
      expect(statements).toEqual([]);
    },
  );

  it('creates a session only through the membership, with values as parameters', async () => {
    const { db, statements } = fakeDatabase(writesSucceed);
    expect(await createAuthRepository(db).createSession(sessionHash, actor('viewer'), 60)).toBe(
      true,
    );
    const insert = statements.find((s) => s.text.includes('INSERT INTO sessions'));
    expect(insert?.text).toContain('FROM members m');
    expect(insert?.text).toContain('m.blocked_at IS NULL');
    expect(insert?.values).toEqual(
      expect.arrayContaining([sessionHash, 'workspace-under-test', 'user-under-test', 60]),
    );
    const { db: none } = fakeDatabase();
    expect(await createAuthRepository(none).createSession(sessionHash, actor('viewer'), 60)).toBe(
      false,
    );
  });

  it('reports active and blocked sessions from the stored row', async () => {
    const row = { user_id: 'u', workspace_id: 'w', role: 'member', blocked: false };
    const { db } = fakeDatabase(() => [row]);
    expect(await createAuthRepository(db).findSession(sessionHash)).toEqual({
      status: 'active',
      actor: { userId: 'u', workspaceId: 'w', role: 'member' },
    });
    const { db: blocked } = fakeDatabase(() => [{ ...row, blocked: true }]);
    expect(await createAuthRepository(blocked).findSession(sessionHash)).toEqual({
      status: 'blocked',
      userId: 'u',
      workspaceId: 'w',
    });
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

describe('webhook tokens', () => {
  const input = {
    id: WebhookId.parse('wh'),
    workbookId: cell.workbookId,
    cellId: cell.cellId,
    tokenHash: hash,
  };
  /** Answers the create path: no token with this id, the live cell, `active` tokens, insert. */
  const createAnswers = (active: number) => (statement: SqlQuery) => {
    if (statement.text.includes('FROM cell_schemas cs')) return [{ table_id: 't' }];
    if (statement.text.includes('count(*)')) return [{ active }];
    return statement.text.includes('RETURNING') ? [RETURNED] : [];
  };

  it('creates a token for a live cell, checking membership in every statement', async () => {
    const { db, statements } = fakeDatabase(createAnswers(0));
    const result = await createWebhookRepository(db).createWebhookToken(actor('admin'), input);
    expect(result).toMatchObject({ status: 'created', webhook: { id: 'returned', cellId: 'c' } });
    expect(statements.map((s) => /^\s*(\w+ \w+)/.exec(s.text)?.[1])).toEqual([
      'SELECT wt',
      'SELECT cs',
      'SELECT count',
      'INSERT INTO',
    ]);
    for (const statement of statements) {
      expect(statement.text).toContain('FROM members m');
      expect(statement.text).not.toContain(hash);
      expect(statement.values).toContain('workspace-under-test');
    }
  });

  it(`refuses a token past maxWebhookTokensPerCell (${String(maxWebhookTokensPerCell)})`, async () => {
    const { db, statements } = fakeDatabase(createAnswers(maxWebhookTokensPerCell));
    expect(await createWebhookRepository(db).createWebhookToken(actor('admin'), input)).toEqual({
      status: 'too_many',
    });
    expect(statements.some((s) => s.text.includes('INSERT'))).toBe(false);
  });

  it('reports a cell without a schema, and lets only admins create and revoke', async () => {
    const { db, statements } = fakeDatabase();
    const webhooks = createWebhookRepository(db);
    expect(await webhooks.createWebhookToken(actor('admin'), input)).toEqual({
      status: 'not_found',
    });
    statements.length = 0;
    for (const role of ['member', 'viewer'] as const) {
      expect(await webhooks.createWebhookToken(actor(role), input)).toEqual({
        status: 'forbidden',
      });
      expect(
        await webhooks.revokeWebhookToken(actor(role), cell.workbookId, cell.cellId, input.id),
      ).toEqual({ status: 'forbidden' });
    }
    expect(statements).toEqual([]);
  });

  it('refuses anything but a 64-digit hex hash without querying', async () => {
    const { db, statements } = fakeDatabase();
    await expect(
      createWebhookRepository(db).createWebhookToken(actor('admin'), {
        ...input,
        tokenHash: 'raw-token',
      }),
    ).rejects.toThrow(TypeError);
    const delivery = createWebhookDeliveryRepository(db);
    expect(await delivery.deliverWebhook('raw-token', 'e', new Date(0))).toEqual({
      status: 'not_found',
    });
    expect(await delivery.deliverWebhook(hash.toUpperCase(), 'e', new Date(0))).toEqual({
      status: 'not_found',
    });
    expect(statements).toEqual([]);
  });
});

describe('webhook delivery', () => {
  const tokenRow = (settings: unknown, hasSchema = true) => ({
    workspace_id: 'ws',
    id: 'wh',
    workbook_id: 'wb',
    table_id: 't',
    cell_id: 'c',
    has_schema: hasSchema,
    settings,
  });
  const allowing = {
    paused: false,
    triggerOnDependencyChange: true,
    webhookTrigger: true,
    historyEnabled: false,
  };
  const delivered = async (row: unknown, eventIsNew = true) => {
    const { db, statements } = fakeDatabase((statement) => {
      if (statement.text.includes('FROM webhook_tokens wt')) return row === null ? [] : [row];
      if (statement.text.includes('INSERT INTO webhook_events'))
        return eventIsNew ? [{ accepted: 1 }] : [];
      return [];
    });
    const at = new Date('2026-12-26T10:00:00Z');
    const result = await createWebhookDeliveryRepository(db).deliverWebhook(hash, 'evt-1', at);
    return { result, statements };
  };

  it('requests a run of the cell and notes when the token was used', async () => {
    const { result, statements } = await delivered(tokenRow(allowing));
    expect(result).toEqual({ status: 'queued' });
    expect(statements.map((s) => /^\s*(\w+ \w+)/.exec(s.text)?.[1])).toEqual([
      'SELECT wt',
      'INSERT INTO',
      'UPDATE cell_schemas',
      'UPDATE webhook_tokens',
    ]);
    for (const statement of statements) {
      expect(statement.text).not.toContain(hash);
      expect(statement.text).not.toContain('evt-1');
    }
  });

  it('runs nothing for a repeated event key', async () => {
    const { result, statements } = await delivered(tokenRow(allowing), false);
    expect(result).toEqual({ status: 'duplicate' });
    expect(statements.some((s) => /^\s*UPDATE/.test(s.text))).toBe(false);
  });

  it.each([
    ['settings without webhook runs', tokenRow({ ...allowing, webhookTrigger: false })],
    ['no settings', tokenRow(null)],
    ['a cell without a schema', tokenRow(allowing, false)],
  ])('refuses %s', async (_name, row) => {
    const { result, statements } = await delivered(row);
    expect(result).toEqual({ status: 'trigger_off' });
    expect(statements).toHaveLength(1);
  });

  it('reports an unknown or revoked token', async () => {
    expect((await delivered(null)).result).toEqual({ status: 'not_found' });
  });
});

describe('notification delivery', () => {
  const at = new Date('2026-12-26T10:00:00Z');
  const input = {
    workspaceId: WorkspaceId.parse('ws'),
    workbookId: cell.workbookId,
    cellId: cell.cellId,
    at,
    requests: [
      {
        channel: 'email' as const,
        message: 'Private message text',
        recipients: ['recipient-user'],
        emailAllowed: true,
      },
    ],
  };

  it('creates nothing for a workbook that is gone, after one statement', async () => {
    const { db, statements } = fakeDatabase();
    expect(await createNotificationDeliveryRepository(db).recordNotifications(input)).toEqual({
      status: 'gone',
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toContain('FOR UPDATE OF w');
  });

  it('skips recipients who are not members, and keeps values out of the statement text', async () => {
    const { db, statements } = fakeDatabase((statement) => {
      if (statement.text.includes('FROM workspaces w')) return [{ paused: false }];
      if (statement.text.includes('count(*) AS n')) return [{ n: 0 }];
      return [];
    });
    const result = await createNotificationDeliveryRepository(db).recordNotifications(input);
    expect(result).toEqual({
      status: 'recorded',
      created: 0,
      emails: 0,
      skipped: { notMember: 1, duplicate: 0, userCap: 0, workspaceCap: 0 },
    });
    expect(statements.some((s) => /INSERT INTO/.test(s.text))).toBe(false);
    for (const statement of statements) {
      expect(statement.text).not.toContain('Private message text');
      expect(statement.text).not.toContain('recipient-user');
    }
  });

  it('refuses a malformed unsubscribe token hash before any query', async () => {
    const { db, statements } = fakeDatabase();
    await expect(
      createNotificationDeliveryRepository(db).claimNextEmail(at, 'not-a-hash'),
    ).rejects.toThrow(TypeError);
    expect(await createEmailUnsubscribeRepository(db).unsubscribeEmail('A'.repeat(64))).toEqual({
      status: 'not_found',
    });
    expect(statements).toEqual([]);
  });

  it('hashes the same message of the same cell and channel to the same value', () => {
    const one = messageHash('wb', 'c', 'email', 'Hello');
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(messageHash('wb', 'c', 'email', 'Hello')).toBe(one);
    expect(messageHash('wb', 'c', 'inApp', 'Hello')).not.toBe(one);
    expect(messageHash('wb', 'c2', 'email', 'Hello')).not.toBe(one);
    expect(messageHash('wb', 'c', 'email', 'Hello!')).not.toBe(one);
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

describe('invitation repository', () => {
  const infoRow = {
    id: 'inv',
    email: 'ben@example.com',
    role: 'member',
    status: 'pending',
    email_status: 'pending',
    created_at: new Date(0),
    expires_at: new Date(1),
  };
  /** Answers the workspace lock, the counts and the insert of createInvitation. */
  const creating =
    (count: number) =>
    (statement: SqlQuery): readonly unknown[] => {
      if (statement.text.includes('FROM workspaces w')) return [{ id: 'workspace-under-test' }];
      if (statement.text.includes('count(*)')) return [{ n: count }];
      if (statement.text.includes('RETURNING')) return [infoRow];
      return [];
    };

  it('lets only admins invite, list and revoke, without touching the database', async () => {
    const { db, statements } = fakeDatabase();
    const invitations = createInvitationRepository(db);
    for (const role of ['member', 'viewer'] as const) {
      expect(await invitations.createInvitation(actor(role), invitation)).toEqual({
        status: 'forbidden',
      });
      expect(await invitations.listInvitations(actor(role))).toEqual([]);
      expect(await invitations.revokeInvitation(actor(role), invitation.id)).toEqual({
        status: 'forbidden',
      });
    }
    expect(await invitations.acceptInvitation(actor('viewer'), 'not-a-hash')).toEqual({
      status: 'not_found',
    });
    expect(statements).toEqual([]);
  });

  it('creates an invitation with a lowercase address, every statement checking the admin', async () => {
    const { db, statements } = fakeDatabase(creating(0));
    const result = await createInvitationRepository(db).createInvitation(
      actor('admin'),
      invitation,
    );
    expect(result).toMatchObject({
      status: 'created',
      invitation: { id: 'inv', status: 'pending' },
    });
    expect(statements.length).toBeGreaterThanOrEqual(4);
    for (const statement of statements) {
      expect(statement.text).toContain('FROM members m');
      expect(statement.values).toContain('workspace-under-test');
      expect(statement.text.toLowerCase()).not.toContain('ben@example.com');
    }
    expect(statements.flatMap((s) => s.values)).toContain('ben@example.com');
    expect(statements.flatMap((s) => s.values)).not.toContain('Ben@Example.com');
  });

  it('refuses an invitation past the daily cap', async () => {
    const { db, statements } = fakeDatabase(creating(invitationsPerWorkspacePerDay));
    expect(
      await createInvitationRepository(db).createInvitation(actor('admin'), invitation),
    ).toEqual({ status: 'daily_cap' });
    expect(statements.some((s) => s.text.includes('INSERT'))).toBe(false);
  });

  const acceptRow = {
    workspace_id: 'invited-workspace',
    id: 'inv',
    email: 'ben@example.com',
    role: 'viewer',
    accepted_by: null,
    accepted: false,
    revoked: false,
    expired: false,
    account_email: 'ben@example.com',
    member_role: null,
    member_blocked: null,
  };
  const accepting =
    (row: Record<string, unknown>) =>
    (statement: SqlQuery): readonly unknown[] => {
      if (statement.text.includes('JOIN users u ON')) return [row];
      if (statement.text.includes('RETURNING')) return [{ role: 'viewer' }];
      return [];
    };

  it.each([
    ['another address', { account_email: 'eve@example.com' }, 'wrong_account'],
    ['expired', { expired: true }, 'expired'],
    ['revoked', { revoked: true }, 'not_found'],
    ['accepted by someone else', { accepted: true, accepted_by: 'eve' }, 'not_found'],
    ['blocked member', { member_role: 'member', member_blocked: true }, 'blocked'],
  ])('refuses to accept: %s', async (_case, change, status) => {
    const { db, statements } = fakeDatabase(accepting({ ...acceptRow, ...change }));
    expect(await createInvitationRepository(db).acceptInvitation(actor('admin'), hash)).toEqual({
      status,
    });
    expect(statements.some((s) => /^\s*(INSERT|UPDATE)/.test(s.text))).toBe(false);
  });

  it('adds the account to the invited workspace with the invited role', async () => {
    const { db, statements } = fakeDatabase(accepting(acceptRow));
    expect(await createInvitationRepository(db).acceptInvitation(actor('viewer'), hash)).toEqual({
      status: 'accepted',
      actor: { userId: 'user-under-test', workspaceId: 'invited-workspace', role: 'viewer' },
      invitationId: 'inv',
      again: false,
    });
    for (const statement of statements) {
      // The account must still be a member of the workspace its session works in.
      expect(statement.text).toContain('FROM members m');
      expect(statement.values).toContain('workspace-under-test');
      expect(statement.text).not.toContain(hash);
    }
    expect(statements.map((s) => /^\s*(\w+(?: \w+ \w+)?)\b/.exec(s.text)?.[1])).toEqual([
      'SELECT',
      'INSERT INTO members',
      'UPDATE invitations i',
    ]);
  });

  it('keeps the role of an existing member and answers a retry the same', async () => {
    const member = { ...acceptRow, member_role: 'admin', member_blocked: false };
    const { db } = fakeDatabase(accepting(member));
    expect(
      await createInvitationRepository(db).acceptInvitation(actor('viewer'), hash),
    ).toMatchObject({ status: 'accepted', actor: { role: 'admin' }, again: false });
    const retry = fakeDatabase(
      accepting({ ...member, accepted: true, accepted_by: 'user-under-test' }),
    );
    expect(
      await createInvitationRepository(retry.db).acceptInvitation(actor('viewer'), hash),
    ).toMatchObject({ status: 'accepted', actor: { role: 'admin' }, again: true });
    expect(retry.statements).toHaveLength(1);
  });

  it('refuses a token hash that is not 64 hex digits when claiming an email', async () => {
    const { db, statements } = fakeDatabase();
    await expect(
      createInvitationDeliveryRepository(db).claimNextInvitationEmail(new Date(0), 'x'),
    ).rejects.toThrow(TypeError);
    expect(statements).toEqual([]);
  });
});

describe('public links', () => {
  /** Answers the create path: no link with this id, the workbook, its table, `links`, insert. */
  const createAnswers =
    (links: number, table = true) =>
    (statement: SqlQuery) => {
      if (statement.text.includes('FROM workbooks w')) return [{ id: 'wb' }];
      if (statement.text.includes('FROM tables t')) return table ? [{ id: 't' }] : [];
      if (statement.text.includes('AS links')) return [{ links }];
      return statement.text.includes('RETURNING') ? [RETURNED] : [];
    };

  it('creates a link to a table, checking the admin in every statement', async () => {
    const { db, statements } = fakeDatabase(createAnswers(0));
    const result = await createPublicLinkRepository(db).createPublicLink(
      actor('admin'),
      publicLink,
    );
    expect(result).toMatchObject({
      status: 'created',
      link: { id: 'returned', workbookId: 'wb', tableId: 't', reports: 0, expiresAt: null },
    });
    expect(statements.map((s) => /^\s*(\w+ \w+)/.exec(s.text)?.[1])).toEqual([
      'SELECT pl',
      'SELECT w',
      'SELECT t',
      'SELECT count',
      'INSERT INTO',
    ]);
    for (const statement of statements) {
      expect(statement.text).toContain('FROM members m');
      expect(statement.text).not.toContain(hash);
      expect(statement.values).toContain('workspace-under-test');
    }
    const insert = statements.at(-1);
    expect(insert?.values).toEqual(expect.arrayContaining([hash, publicLink.expiresAt]));
  });

  it('makes a whole-workbook link without looking for a table', async () => {
    const { db, statements } = fakeDatabase(createAnswers(0));
    await createPublicLinkRepository(db).createPublicLink(actor('admin'), {
      ...publicLink,
      tableId: null,
      expiresAt: null,
    });
    expect(statements.some((s) => s.text.includes('FROM tables t'))).toBe(false);
  });

  it('refuses a table the workbook does not have', async () => {
    const { db, statements } = fakeDatabase(createAnswers(0, false));
    expect(
      await createPublicLinkRepository(db).createPublicLink(actor('admin'), publicLink),
    ).toEqual({ status: 'not_found' });
    expect(statements.some((s) => s.text.includes('INSERT'))).toBe(false);
  });

  it(`refuses a link past maxPublicLinksPerWorkbook (${String(maxPublicLinksPerWorkbook)})`, async () => {
    const { db, statements } = fakeDatabase(createAnswers(maxPublicLinksPerWorkbook));
    expect(
      await createPublicLinkRepository(db).createPublicLink(actor('admin'), publicLink),
    ).toEqual({ status: 'too_many' });
    expect(statements.some((s) => s.text.includes('INSERT'))).toBe(false);
  });

  it('lets only admins create and revoke, before any query; anyone lists', async () => {
    const { db, statements } = fakeDatabase();
    const links = createPublicLinkRepository(db);
    for (const role of ['member', 'viewer'] as const) {
      expect(await links.createPublicLink(actor(role), publicLink)).toEqual({
        status: 'forbidden',
      });
      expect(await links.revokePublicLink(actor(role), cell.workbookId, publicLink.id)).toEqual({
        status: 'forbidden',
      });
    }
    expect(statements).toEqual([]);
    expect(await links.listPublicLinks(actor('viewer'), cell.workbookId)).toEqual([]);
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toContain('pl.revoked_at IS NULL');
    expect(statements[0]?.text).toContain('FROM members m');
  });

  it('refuses anything but a 64-digit hex hash', async () => {
    const { db, statements } = fakeDatabase();
    await expect(
      createPublicLinkRepository(db).createPublicLink(actor('admin'), {
        ...publicLink,
        tokenHash: 'raw-link',
      }),
    ).rejects.toThrow(TypeError);
    expect(statements).toEqual([]);
  });
});

describe('public view', () => {
  const at = new Date('2026-12-26T10:00:00Z');
  const target = {
    workspace_id: 'ws',
    id: 'pl',
    workbook_id: 'wb',
    table_id: null,
    revision: 3,
    values_version: 7,
  };
  const report = {
    id: AbuseReportId.parse('ar'),
    reason: 'scam' as const,
    details: 'Fake prices',
    reporterHash: 'b'.repeat(64),
  };
  /** The active link `row` (none when null), `reports` reports after the insert. */
  const answers =
    (row: unknown, reports = 1, disables = true) =>
    (statement: SqlQuery) => {
      if (statement.text.includes('SELECT pl.workspace_id, pl.id'))
        return row === null ? [] : [row];
      if (statement.text.includes('AS reports')) return [{ reports }];
      if (statement.text.includes('UPDATE public_links')) return disables ? [{ id: 'pl' }] : [];
      return [];
    };

  it('finds an active link by its hash only, without the hash in the statement text', async () => {
    const { db, statements } = fakeDatabase(answers(target));
    expect(await createPublicViewRepository(db).findPublicLink(hash, at)).toEqual({
      workspaceId: 'ws',
      linkId: 'pl',
      workbookId: 'wb',
      tableId: null,
      revision: 3,
      valuesVersion: 7,
    });
    expect(statements).toHaveLength(1);
    const [statement] = statements;
    expect(statement?.text).not.toContain(hash);
    expect(statement?.values).toEqual(expect.arrayContaining([hash, at]));
    for (const rule of [
      'pl.revoked_at IS NULL',
      'pl.disabled_at IS NULL',
      'pl.expires_at > ',
      'w.deleted_at IS NULL',
    ]) {
      expect(statement?.text).toContain(rule);
    }
  });

  it('loads the workbook only with the link in every statement', async () => {
    const { db, statements } = fakeDatabase(answers(target));
    // The fake finds no workbook header, so nothing is assembled.
    expect(await createPublicViewRepository(db).loadPublicWorkbook(hash, at)).toBeNull();
    expect(statements.length).toBeGreaterThan(1);
    for (const statement of statements) {
      expect(statement.values).toContain(hash);
      expect(statement.text).toContain('pl.revoked_at IS NULL');
      expect(statement.text).not.toContain('FROM members m');
    }
  });

  it('answers an unknown hash, or a malformed one without querying', async () => {
    const { db, statements } = fakeDatabase(answers(null));
    const view = createPublicViewRepository(db);
    expect(await view.findPublicLink('raw-link', at)).toBeNull();
    expect(await view.loadPublicWorkbook(hash.toUpperCase(), at)).toBeNull();
    expect(await view.reportPublicLink('raw-link', at, report)).toEqual({ status: 'not_found' });
    expect(statements).toEqual([]);
    expect(await view.findPublicLink(hash, at)).toBeNull();
    expect(await view.reportPublicLink(hash, at, report)).toEqual({ status: 'not_found' });
    expect(statements.some((s) => s.text.includes('INSERT'))).toBe(false);
  });

  it('stores a report once per visitor and keeps the link below the limit', async () => {
    const { db, statements } = fakeDatabase(answers(target, abuseReportsToDisableLink - 1));
    expect(await createPublicViewRepository(db).reportPublicLink(hash, at, report)).toEqual({
      status: 'received',
      disabled: false,
    });
    expect(statements.map((s) => /^\s*(\w+ \w+)/.exec(s.text)?.[1])).toEqual([
      'SELECT pl',
      'INSERT INTO',
      'SELECT count',
    ]);
    expect(statements[0]?.text).toContain('FOR UPDATE OF pl');
    expect(statements[1]?.text).toContain('ON CONFLICT (workspace_id, link_id, reporter_hash)');
    for (const statement of statements) {
      expect(statement.text).not.toContain('Fake prices');
      expect(statement.text).not.toContain(report.reporterHash);
    }
  });

  it(`disables the link at abuseReportsToDisableLink (${String(abuseReportsToDisableLink)}) reports and logs it`, async () => {
    const { db, statements } = fakeDatabase(answers(target, abuseReportsToDisableLink));
    expect(await createPublicViewRepository(db).reportPublicLink(hash, at, report)).toEqual({
      status: 'received',
      disabled: true,
    });
    const log = statements.at(-1);
    expect(log?.text).toContain('INSERT INTO security_log');
    expect(log?.values).toContain('ws');
    expect(log?.text).toContain("'public_link.disabled'");
    expect(log?.values.some((v) => typeof v === 'string' && v.includes('"link":"pl"'))).toBe(true);
    expect(JSON.stringify(log?.values)).not.toContain(report.reporterHash);
  });

  it('logs nothing when the link was disabled already', async () => {
    const { db, statements } = fakeDatabase(answers(target, abuseReportsToDisableLink + 1, false));
    expect(await createPublicViewRepository(db).reportPublicLink(hash, at, report)).toEqual({
      status: 'received',
      disabled: false,
    });
    expect(statements.some((s) => s.text.includes('security_log'))).toBe(false);
  });

  it('refuses a malformed reporter hash', async () => {
    const { db } = fakeDatabase(answers(target));
    await expect(
      createPublicViewRepository(db).reportPublicLink(hash, at, {
        ...report,
        reporterHash: '127.0.0.1',
      }),
    ).rejects.toThrow(TypeError);
  });
});

describe('operations log', () => {
  const { db } = fakeDatabase();
  const workbooks = createWorkbookRepository(db);

  it('logs operations only with a new revision', async () => {
    await expect(
      workbooks.saveWorkbookParts(actor('admin'), SEED_WORKBOOK, SEED_WORKBOOK, {
        operations: [operation],
      }),
    ).rejects.toThrow(RangeError);
  });

  it('appends the batch in the save, as the new revision, by the actor', async () => {
    const { db: recording, statements } = fakeDatabase(writesSucceed);
    const next = { ...edited, revision: SEED_WORKBOOK.revision + 1 };
    const saved = await createWorkbookRepository(recording).saveWorkbookParts(
      actor('admin'),
      SEED_WORKBOOK,
      next,
      { operations: [operation] },
    );
    expect(saved).toMatchObject({ status: 'saved', revision: next.revision });
    const log = statements.find((s) => s.text.includes('INSERT INTO operations_log'));
    expect(log?.text).toContain('FROM members m');
    expect(log?.values).toEqual(
      expect.arrayContaining([
        'workspace-under-test',
        SEED_WORKBOOK.id,
        next.revision,
        'user-under-test',
        JSON.stringify([operation]),
      ]),
    );
    // The log is written last, after the parts, in the same transaction.
    expect(statements.at(-1)).toBe(log);
  });

  it('logs nothing for a save without operations (such as a worker value update)', async () => {
    const { db: recording, statements } = fakeDatabase(writesSucceed);
    await createWorkbookRepository(recording).saveWorkbookParts(
      actor('admin'),
      SEED_WORKBOOK,
      edited,
    );
    expect(statements.some((s) => s.text.includes('operations_log'))).toBe(false);
  });

  it('reads entries of the actor workspace with the contract', async () => {
    const { db: answering, statements } = fakeDatabase(() => [
      {
        workbook_id: 'wb',
        revision: 4,
        seq: 0,
        operation,
        author_id: null,
        author_name: null,
        branch_id: null,
        branch_name: null,
        rollback_revision: 2,
        rollback_snapshot_id: null,
        rollback_snapshot_name: null,
        applied_at: new Date(0),
      },
    ]);
    const entries = await createOperationLogRepository(answering).listOperationLog(
      actor('viewer'),
      cell.workbookId,
      3,
    );
    expect(entries).toEqual([
      {
        workbookId: 'wb',
        revision: 4,
        seq: 0,
        operation,
        authorId: null,
        authorName: null,
        branchId: null,
        branchName: null,
        rollbackRevision: 2,
        rollbackSnapshotId: null,
        rollbackSnapshotName: null,
        appliedAt: new Date(0).toISOString(),
      },
    ]);
    expect(statements[0]?.values).toEqual(expect.arrayContaining(['workspace-under-test', 3]));
  });

  it('merges a draft only with operations', async () => {
    await expect(
      workbooks.saveWorkbookParts(actor('admin'), SEED_WORKBOOK, edited, {
        merge: { branchId: BranchId.parse('br1'), note: null },
      }),
    ).rejects.toThrow(RangeError);
  });

  it('writes nothing when the merged draft is no longer submitted', async () => {
    const { db: recording, statements } = fakeDatabase();
    const saved = await createWorkbookRepository(recording).saveWorkbookParts(
      actor('admin'),
      SEED_WORKBOOK,
      edited,
      { operations: [operation], merge: { branchId: BranchId.parse('br1'), note: 'ok' } },
    );
    expect(saved).toEqual({ status: 'draft_changed' });
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toContain("b.status = 'submitted'");
    expect(statements[0]?.text).toContain('FOR UPDATE OF b');
  });

  it('logs a merged batch with the draft author and branch, and approves the draft', async () => {
    const { db: recording, statements } = fakeDatabase((statement) =>
      statement.text.includes('FOR UPDATE OF b')
        ? [{ author_id: 'author-1', name: 'Price fixes' }]
        : writesSucceed(statement),
    );
    const saved = await createWorkbookRepository(recording).saveWorkbookParts(
      actor('admin'),
      SEED_WORKBOOK,
      edited,
      { operations: [operation], merge: { branchId: BranchId.parse('br1'), note: 'ok' } },
    );
    expect(saved).toMatchObject({ status: 'saved', revision: edited.revision });
    const log = statements.find((s) => s.text.includes('INSERT INTO operations_log'));
    expect(log?.text).toContain('display_name');
    expect(log?.values).toEqual(expect.arrayContaining(['author-1', 'br1', 'Price fixes']));
    const approved = statements.at(-1);
    expect(approved?.text).toContain("status = 'approved'");
    expect(approved?.values).toEqual(expect.arrayContaining(['ok', edited.revision, 'br1']));
  });

  it('rolls back only with operations and never as a merge', async () => {
    const rollback = { revision: 3, snapshotId: null, snapshotName: null };
    await expect(
      workbooks.saveWorkbookParts(actor('admin'), SEED_WORKBOOK, edited, { rollback }),
    ).rejects.toThrow(RangeError);
    await expect(
      workbooks.saveWorkbookParts(actor('admin'), SEED_WORKBOOK, edited, {
        operations: [operation],
        rollback,
        merge: { branchId: BranchId.parse('br1'), note: null },
      }),
    ).rejects.toThrow(RangeError);
  });

  it('logs a rollback with what it restored, by the admin', async () => {
    const { db: recording, statements } = fakeDatabase(writesSucceed);
    const saved = await createWorkbookRepository(recording).saveWorkbookParts(
      actor('admin'),
      SEED_WORKBOOK,
      edited,
      {
        operations: [operation],
        rollback: { revision: 3, snapshotId: SnapshotId.parse('sn1'), snapshotName: 'Before' },
      },
    );
    expect(saved).toMatchObject({ status: 'saved' });
    const log = statements.find((s) => s.text.includes('INSERT INTO operations_log'));
    expect(log?.text).toContain('rollback_snapshot_name');
    expect(log?.values).toEqual(
      expect.arrayContaining(['user-under-test', 3, 'sn1', 'Before', null]),
    );
  });

  it('loads what a rollback undoes only when every revision in between is logged', async () => {
    const answering = (revisions: number, rows: number) =>
      createOperationLogRepository(
        fakeDatabase((statement) =>
          statement.text.includes('AS revisions')
            ? [{ revisions }]
            : Array.from({ length: rows }, () => ({ operation })),
        ).db,
      );
    const viewer = actor('viewer');
    expect(await answering(2, 3).loadRollbackOperations(viewer, cell.workbookId, 4, 6)).toEqual({
      status: 'listed',
      operations: [operation, operation, operation],
    });
    expect(await answering(1, 3).loadRollbackOperations(viewer, cell.workbookId, 4, 6)).toEqual({
      status: 'incomplete',
    });
    expect(
      await answering(2, maxRollbackLogEntries + 1).loadRollbackOperations(
        viewer,
        cell.workbookId,
        4,
        6,
      ),
    ).toEqual({ status: 'too_many' });
    const { db: silent, statements } = fakeDatabase();
    expect(
      await createOperationLogRepository(silent).loadRollbackOperations(
        viewer,
        cell.workbookId,
        6,
        6,
      ),
    ).toEqual({ status: 'listed', operations: [] });
    expect(statements).toEqual([]);
  });

  it('summarizes revisions newest first, kinds in contract order, a page at a time', async () => {
    const row = (revision: number) => ({
      revision,
      applied_at: new Date(0),
      operations: '3',
      author_id: 'user-1',
      author_name: 'Ann',
      branch_id: revision === 9 ? 'br1' : null,
      branch_name: revision === 9 ? 'Price fixes' : null,
      rollback_revision: revision === 8 ? 2 : null,
      rollback_snapshot_id: revision === 8 ? 'sn1' : null,
      rollback_snapshot_name: revision === 8 ? 'Before' : null,
      kinds: [
        { kind: 'renameTable', count: '1' },
        { kind: 'setCellValue', count: 2 },
      ],
    });
    const { db: answering, statements } = fakeDatabase(() => [row(9), row(8)]);
    const history = await createOperationLogRepository(answering).listRevisionHistory(
      actor('viewer'),
      cell.workbookId,
      10,
    );
    expect(history.nextBefore).toBeNull();
    expect(history.revisions[0]).toEqual({
      revision: 9,
      appliedAt: new Date(0).toISOString(),
      authorId: 'user-1',
      authorName: 'Ann',
      branchId: 'br1',
      branchName: 'Price fixes',
      operations: 3,
      kinds: [
        { kind: 'setCellValue', count: 2 },
        { kind: 'renameTable', count: 1 },
      ],
      rollback: null,
    });
    expect(history.revisions[1]?.rollback).toEqual({
      revision: 2,
      snapshotId: 'sn1',
      snapshotName: 'Before',
    });
    expect(statements[0]?.values).toEqual(
      expect.arrayContaining([10, maxHistoryRevisionsListed + 1]),
    );

    const full = Array.from({ length: maxHistoryRevisionsListed + 1 }, (_, i) => row(100 - i));
    const paged = await createOperationLogRepository(
      fakeDatabase(() => full).db,
    ).listRevisionHistory(actor('viewer'), cell.workbookId, null);
    expect(paged.revisions).toHaveLength(maxHistoryRevisionsListed);
    expect(paged.nextBefore).toBe(100 - maxHistoryRevisionsListed + 1);
  });
});

describe('draft review role checks', () => {
  const br = BranchId.parse('br1');

  it('lets only members submit and only admins list, load and reject, before any query', async () => {
    const { db, statements } = fakeDatabase();
    const drafts = createBranchRepository(db);
    for (const role of ['admin', 'viewer'] as const) {
      expect(await drafts.submitDraft(actor(role), cell.workbookId, 'Mine')).toEqual({
        status: 'forbidden',
      });
    }
    for (const role of ['member', 'viewer'] as const) {
      expect(await drafts.listSubmittedDrafts(actor(role), cell.workbookId)).toEqual([]);
      expect(await drafts.loadSubmittedDraft(actor(role), cell.workbookId, br)).toBeNull();
      expect(await drafts.rejectDraft(actor(role), cell.workbookId, br, null)).toEqual({
        status: 'forbidden',
      });
    }
    expect(statements).toEqual([]);
  });

  it('tells a missing draft from one decided meanwhile', async () => {
    const decided = fakeDatabase((statement) =>
      statement.text.includes('AS ok') ? [{ id: 'br1', status: 'approved', ok: true }] : [],
    );
    expect(
      await createBranchRepository(decided.db).rejectDraft(
        actor('admin'),
        cell.workbookId,
        br,
        null,
      ),
    ).toEqual({ status: 'not_submitted' });
    const missing = fakeDatabase();
    expect(
      await createBranchRepository(missing.db).rejectDraft(
        actor('admin'),
        cell.workbookId,
        br,
        'n',
      ),
    ).toEqual({ status: 'not_found' });
  });

  it('submits nothing without an open draft', async () => {
    const { db } = fakeDatabase((statement) => {
      if (statement.text.includes('FROM workbooks w')) return [{ id: 'wb' }];
      if (statement.text.includes('AS ok')) return [{ ok: true }];
      return [];
    });
    expect(
      await createBranchRepository(db).submitDraft(actor('member'), cell.workbookId, 'Mine'),
    ).toEqual({
      status: 'no_draft',
    });
  });

  it('refuses a second submitted draft of the same author', async () => {
    const { db, statements } = fakeDatabase((statement) => {
      if (statement.text.includes('FROM workbooks w')) return [{ id: 'wb' }];
      if (statement.text.includes('FOR UPDATE OF b'))
        return [
          { id: 'br1', status: 'submitted' },
          { id: 'br2', status: 'open' },
        ];
      return [];
    });
    expect(
      await createBranchRepository(db).submitDraft(actor('member'), cell.workbookId, 'Mine'),
    ).toEqual({
      status: 'already_submitted',
    });
    expect(statements.some((s) => s.text.includes('UPDATE branches'))).toBe(false);
  });
});

describe('drafts', () => {
  /** Answers an append: main at `revision`, the open draft, `changes` Changes stored. */
  const appendAnswers =
    ({ revision = 3, ok = true, changes = 2, branch = true } = {}) =>
    (statement: SqlQuery) => {
      if (statement.text.includes('AS ok FROM workbooks w')) return [{ revision, ok }];
      if (statement.text.includes('INSERT INTO branches')) return [];
      if (statement.text.includes('FOR UPDATE OF b')) return branch ? [BRANCH_ROW] : [];
      if (statement.text.includes('AS changes')) return [{ changes }];
      if (statement.text.includes('INSERT INTO branch_changes')) return [{ seq: changes + 1 }];
      if (statement.text.includes('UPDATE branches b')) return [BRANCH_ROW];
      return [];
    };
  const member = actor('member');

  it('stores a member operations on their open draft, creating it when needed', async () => {
    const { db, statements } = fakeDatabase(appendAnswers());
    const result = await createBranchRepository(db).appendDraftChanges(
      member,
      cell.workbookId,
      draftInput,
    );
    expect(result).toEqual({
      status: 'appended',
      changes: 3,
      branch: {
        id: 'br1',
        workbookId: 'wb',
        authorId: 'user-under-test',
        baseRevision: 3,
        status: 'open',
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(1000).toISOString(),
      },
    });
    expect(statements.map((s) => /^\s*(\S+ \S+ \S+)/.exec(s.text)?.[1])).toEqual([
      'SELECT w.revision, EXISTS',
      'INSERT INTO branches',
      'SELECT b.id, b.workbook_id,',
      'SELECT count(*) AS',
      'INSERT INTO branch_changes',
      'UPDATE branches b',
    ]);
    for (const statement of statements) {
      expect(statement.text).toContain('FROM members m');
      expect(statement.values).toContain('workspace-under-test');
      expect(statement.text).not.toContain('op1');
    }
    // Main's row is held, the draft's row locked; the operations travel as one JSON parameter.
    expect(statements[0]?.text).toContain('FOR SHARE OF w');
    const insert = statements[4];
    expect(insert?.values).toEqual(
      expect.arrayContaining([JSON.stringify([operation]), 'user-under-test', 3, 2]),
    );
    expect(statements[1]?.values).toContain('br-new');
  });

  it('refuses when main moved, the draft changed, or it would get too many changes', async () => {
    const append = (answers: Parameters<typeof appendAnswers>[0]) =>
      createBranchRepository(fakeDatabase(appendAnswers(answers)).db).appendDraftChanges(
        member,
        cell.workbookId,
        draftInput,
      );
    expect(await append({ revision: 4 })).toEqual({ status: 'conflict', revision: 4 });
    expect(await append({ changes: 5 })).toEqual({ status: 'draft_changed', changes: 5 });
    const full = await createBranchRepository(
      fakeDatabase(appendAnswers({ changes: maxChangesPerDraft })).db,
    ).appendDraftChanges(member, cell.workbookId, {
      ...draftInput,
      expectedChanges: maxChangesPerDraft,
    });
    expect(full).toEqual({ status: 'too_many', max: maxChangesPerDraft });
    expect(await append({ ok: false })).toEqual({ status: 'forbidden' });
    expect(await append({ branch: false })).toEqual({ status: 'forbidden' });
  });

  it('does not find a workbook of another workspace or a deleted one', async () => {
    const { db } = fakeDatabase();
    expect(
      await createBranchRepository(db).appendDraftChanges(member, cell.workbookId, draftInput),
    ).toEqual({ status: 'not_found' });
  });

  it('never stores drafts of admins or viewers, without touching the database', async () => {
    const { db, statements } = fakeDatabase(appendAnswers());
    const drafts = createBranchRepository(db);
    for (const role of ['admin', 'viewer'] as const) {
      expect(await drafts.appendDraftChanges(actor(role), cell.workbookId, draftInput)).toEqual({
        status: 'forbidden',
      });
    }
    expect(statements).toEqual([]);
    await expect(
      drafts.appendDraftChanges(member, cell.workbookId, { ...draftInput, operations: [] }),
    ).rejects.toThrow(RangeError);
  });

  it('reads only the actor own open draft, with its changes in order', async () => {
    const { db, statements } = fakeDatabase((statement) => {
      if (statement.text.includes('FROM branches b')) return [BRANCH_ROW];
      return [
        {
          branch_id: 'br1',
          seq: 1,
          operation,
          author_id: 'user-under-test',
          base_revision: 3,
          created_at: new Date(0),
        },
      ];
    });
    const draft = await createBranchRepository(db).loadOpenDraft(member, cell.workbookId);
    expect(draft?.branch.id).toBe('br1');
    expect(draft?.changes).toEqual([
      {
        branchId: 'br1',
        seq: 1,
        operation,
        authorId: 'user-under-test',
        baseRevision: 3,
        createdAt: new Date(0).toISOString(),
      },
    ]);
    expect(statements[0]?.text).toContain("b.status = 'open'");
    expect(statements[0]?.values).toEqual(
      expect.arrayContaining(['workspace-under-test', 'user-under-test', 'wb']),
    );
    expect(
      await createBranchRepository(fakeDatabase().db).loadOpenDraft(member, cell.workbookId),
    ).toBeNull();
  });
});

describe('snapshots', () => {
  const input = { id: SnapshotId.parse('sn'), workbookId: cell.workbookId, name: 'Before' };

  it('lets admins and members take snapshots, never viewers', async () => {
    const { db, statements } = fakeDatabase();
    const snapshots = createSnapshotRepository(db);
    expect(await snapshots.createSnapshot(actor('viewer'), input)).toEqual({
      status: 'forbidden',
    });
    expect(statements).toEqual([]);
    for (const role of ['admin', 'member'] as const) {
      // The fake finds no workbook: the request got as far as the database.
      expect(await snapshots.createSnapshot(actor(role), input)).toEqual({ status: 'not_found' });
    }
    expect(statements[0]?.values).toEqual(expect.arrayContaining([['admin', 'member']]));
  });

  it('refuses a demoted writer, an unknown workbook, a used name and one snapshot too many', async () => {
    const answers =
      (writer: boolean, snapshots: number, sameName = 0) =>
      (statement: SqlQuery): unknown[] => {
        if (statement.text.includes('AS writer FROM workbooks w')) return [{ writer }];
        if (statement.text.includes('AS snapshots')) {
          return [{ snapshots, same_name: sameName }];
        }
        return [];
      };
    const take = (writer: boolean, count: number, sameName = 0) =>
      createSnapshotRepository(fakeDatabase(answers(writer, count, sameName)).db).createSnapshot(
        actor('member'),
        input,
      );
    expect(await take(false, 0)).toEqual({ status: 'forbidden' });
    expect(await take(true, maxSnapshotsPerWorkbook)).toEqual({
      status: 'too_many',
      max: maxSnapshotsPerWorkbook,
    });
    expect(await take(true, 3, 1)).toEqual({ status: 'name_taken' });
    // The workbook's parts are not found by the fake: nothing to copy.
    expect(await take(true, 0)).toEqual({ status: 'not_found' });
    expect(
      await createSnapshotRepository(fakeDatabase().db).createSnapshot(actor('admin'), input),
    ).toEqual({ status: 'not_found' });
  });

  it('lists and reads snapshots of the actor workspace only', async () => {
    const { db, statements } = fakeDatabase();
    const snapshots = createSnapshotRepository(db);
    expect(await snapshots.listSnapshots(actor('viewer'), cell.workbookId)).toEqual([]);
    expect(await snapshots.loadSnapshot(actor('viewer'), cell.workbookId, input.id)).toBeNull();
    for (const statement of statements) {
      expect(statement.text).toContain('FROM members m');
      expect(statement.text).toContain('w.deleted_at IS NULL');
      expect(statement.values).toContain('workspace-under-test');
    }
  });
});

describe('AI chat history', () => {
  const at = new Date('2026-12-27T10:00:00.000Z');
  const schema = { schemaVersion: 1 as const, nodes: [], edges: [] };
  const row = (id: number, role: string, fixes: unknown = []) => ({
    id: String(id),
    role,
    content: role === 'user' ? 'Why?' : 'Because.',
    fixes,
    created_at: at,
  });

  it('stores questions and answers with the actor and the cell as values, oldest first', async () => {
    const { db, statements } = fakeDatabase((statement) =>
      statement.text.includes('INSERT INTO ai_chat_messages')
        ? [row(8, 'assistant', [{ summary: 'Fix it', schema }]), row(7, 'user')]
        : [],
    );
    const stored = await createAiChatRepository(db).appendCellChat(actor('viewer'), cell, [
      { role: 'user', text: 'Why?', fixes: [] },
      { role: 'assistant', text: 'Because.', fixes: [{ summary: 'Fix it', schema }] },
    ]);
    expect(stored?.map((m) => [m.id, m.role, m.fixes.length])).toEqual([
      [7, 'user', 0],
      [8, 'assistant', 1],
    ]);
    expect(stored?.[0]?.createdAt).toBe('2026-12-27T10:00:00.000Z');
    // The insert, then the trim to the newest messages, both membership-checked.
    expect(statements.map((s) => /^\s*(\w+ \w+ \w+)/.exec(s.text)?.[1])).toEqual([
      'INSERT INTO ai_chat_messages',
      'DELETE FROM ai_chat_messages',
    ]);
    for (const statement of statements) {
      expect(statement.text).toContain('FROM members m');
      expect(statement.text).not.toContain('Why?');
      expect(statement.values).toEqual(expect.arrayContaining(['user-under-test', 'c']));
    }
  });

  it('stores nothing for a cell without a schema or another workspace', async () => {
    const { db, statements } = fakeDatabase();
    expect(
      await createAiChatRepository(db).appendCellChat(actor('admin'), cell, [
        { role: 'user', text: 'Why?', fixes: [] },
      ]),
    ).toBeNull();
    // No trim without an insert.
    expect(statements).toHaveLength(1);
  });

  it('refuses a message that breaks the contracts before any query', async () => {
    const { db, statements } = fakeDatabase();
    const chat = createAiChatRepository(db);
    await expect(
      chat.appendCellChat(actor('admin'), cell, [
        { role: 'assistant', text: 'x', fixes: [{ summary: '', schema }] },
      ]),
    ).rejects.toThrow();
    await expect(
      chat.appendCellChat(actor('admin'), cell, [
        { role: 'assistant', text: 'x'.repeat(maxAiAnswerChars + 1), fixes: [] },
      ]),
    ).rejects.toThrow();
    expect(statements).toEqual([]);
  });

  it('lists and deletes only the actor own messages', async () => {
    const { db, statements } = fakeDatabase((statement) =>
      statement.text.includes('count(*)') ? [{ deleted: '3' }] : [row(1, 'user')],
    );
    const chat = createAiChatRepository(db);
    expect((await chat.listCellChat(actor('member'), cell)).map((m) => m.text)).toEqual(['Why?']);
    expect(await chat.deleteCellChat(actor('member'), cell)).toBe(3);
    for (const statement of statements) {
      expect(statement.text).toContain('c.user_id = $');
      expect(statement.values).toContain('user-under-test');
    }
  });
});

describe('AI settings and usage', () => {
  const day = '2026-12-27';

  it('lets only admins change the AI settings, without touching the database otherwise', async () => {
    const { db, statements } = fakeDatabase(writesSucceed);
    const ai = createAiRepository(db);
    for (const role of ['member', 'viewer'] as const) {
      expect(await ai.setAiSettings(actor(role), { includeSampleValues: true })).toEqual({
        status: 'forbidden',
      });
    }
    expect(statements).toEqual([]);
    expect(await ai.setAiSettings(actor('admin'), { includeSampleValues: false })).toEqual({
      status: 'saved',
      settings: { includeSampleValues: false },
    });
    expect(statements[0]?.values).toEqual(expect.arrayContaining([['admin']]));
  });

  it('refuses an admin the database no longer knows as one', async () => {
    const { db } = fakeDatabase();
    expect(
      await createAiRepository(db).setAiSettings(actor('admin'), { includeSampleValues: true }),
    ).toEqual({ status: 'forbidden' });
    expect(await createAiRepository(db).getAiSettings(actor('admin'))).toBeNull();
  });

  it('reads zero usage when there is none, and numbers from bigint text', async () => {
    expect(await createAiRepository(fakeDatabase().db).getAiUsage(actor('viewer'), day)).toEqual({
      input: 0,
      output: 0,
    });
    const { db } = fakeDatabase(() => [{ input_tokens: '12', output_tokens: '7' }]);
    expect(await createAiRepository(db).getAiUsage(actor('viewer'), day)).toEqual({
      input: 12,
      output: 7,
    });
  });

  it('adds every call to the service total and to the member, in one transaction', async () => {
    const { db, statements } = fakeDatabase();
    await createAiRepository(db).recordAiUsage(actor('viewer'), day, { input: 30, output: 12 });
    expect(statements).toHaveLength(2);
    const [total, member] = statements;
    expect(total?.text).toContain('INSERT INTO ai_daily_usage');
    expect(total?.values).toEqual([day, 42]);
    expect(member?.text).toContain('INSERT INTO ai_usage');
    expect(member?.text).toContain('FROM members m');
    expect(member?.values).toEqual(
      expect.arrayContaining(['workspace-under-test', 'user-under-test', day, 30, 12]),
    );
  });

  it('refuses token counts that are not whole non-negative numbers, and bad days', async () => {
    const { db, statements } = fakeDatabase();
    const ai = createAiRepository(db);
    await expect(ai.recordAiUsage(actor('admin'), day, { input: -1, output: 0 })).rejects.toThrow();
    await expect(
      ai.recordAiUsage(actor('admin'), day, { input: 1.5, output: 0 }),
    ).rejects.toThrow();
    await expect(
      ai.recordAiUsage(actor('admin'), '2026-13-01', { input: 1, output: 0 }),
    ).rejects.toThrow();
    await expect(ai.serviceAiTokens("2026-12-27'; DROP TABLE x")).rejects.toThrow();
    expect(statements).toEqual([]);
  });

  it('reads the service total of a day (zero when none)', async () => {
    expect(await createAiRepository(fakeDatabase().db).serviceAiTokens(day)).toBe(0);
    const { db } = fakeDatabase(() => [{ tokens: '1000' }]);
    expect(await createAiRepository(db).serviceAiTokens(day)).toBe(1000);
  });

  it('names the UTC day of a moment', () => {
    expect(usageDayOf(Date.UTC(2026, 11, 27, 23, 59, 59))).toBe('2026-12-27');
    expect(usageDayOf(Date.UTC(2026, 11, 28, 0, 0, 0))).toBe('2026-12-28');
  });
});
