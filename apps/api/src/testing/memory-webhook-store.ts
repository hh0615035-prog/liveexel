// Test support only (excluded from the build): an in-memory WebhookStore with the same rules as
// the server-core repositories (workspace ownership, admin-only create and revoke, live cells
// only, at most maxWebhookTokensPerCell active tokens per cell, deduplication of event keys for
// webhookDedupeHours), which packages/server-core/src/db.integration.test.ts checks against
// PostgreSQL. Membership and blocking are left to the session guard here.
import {
  maxWebhookTokensPerCell,
  webhookDedupeHours,
  type CellId,
  type TableId,
  type WorkbookId,
} from '@livetables/contracts';
import { ADMIN_ROLES, hasRole, type Actor, type WebhookTokenInfo } from '@livetables/server-core';
import type { WebhookStore } from '../webhooks/store.js';
import type { StoredWorkbook } from './memory-workbook-store.js';

interface StoredToken {
  readonly workspaceId: string;
  readonly tokenHash: string;
  info: WebhookTokenInfo;
}

const HOUR_MILLIS = 3_600_000;

/** `peek` reads a stored workbook of the memory workbook store (deleted or not). */
export const createMemoryWebhookStore = (
  now: () => number,
  peek: (id: WorkbookId) => StoredWorkbook | undefined,
) => {
  const tokens: StoredToken[] = [];
  /** Last time each `<token id> <event key>` was accepted. */
  const events = new Map<string, number>();

  /** The live cell of a workbook of the actor's workspace that is not deleted. */
  const liveCell = (
    workspaceId: string,
    workbookId: WorkbookId,
    cellId: CellId,
  ): { tableId: TableId; webhookTrigger: boolean } | null => {
    const stored = peek(workbookId);
    if (stored === undefined || stored.deleted || stored.workbook.workspaceId !== workspaceId) {
      return null;
    }
    for (const table of stored.workbook.tables) {
      const cell = table.cells.find((c) => c.id === cellId && c.schema !== undefined);
      if (cell !== undefined) {
        return { tableId: table.id, webhookTrigger: cell.settings?.webhookTrigger === true };
      }
    }
    return null;
  };

  const inWorkspace = (actor: Actor) => (t: StoredToken) => t.workspaceId === actor.workspaceId;

  const store: WebhookStore = {
    createWebhookToken: (actor, input) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const existing = tokens.filter(inWorkspace(actor)).find((t) => t.info.id === input.id);
      if (existing !== undefined) {
        return Promise.resolve({ status: 'id_taken', webhook: { ...existing.info } });
      }
      const cell = liveCell(actor.workspaceId, input.workbookId, input.cellId);
      if (cell === null) return Promise.resolve({ status: 'not_found' });
      const active = tokens.filter(
        (t) =>
          inWorkspace(actor)(t) &&
          t.info.workbookId === input.workbookId &&
          t.info.cellId === input.cellId &&
          t.info.revokedAt === null,
      );
      if (active.length >= maxWebhookTokensPerCell) return Promise.resolve({ status: 'too_many' });
      const info: WebhookTokenInfo = {
        id: input.id,
        workbookId: input.workbookId,
        tableId: cell.tableId,
        cellId: input.cellId,
        createdAt: new Date(now()),
        lastUsedAt: null,
        revokedAt: null,
      };
      tokens.push({ workspaceId: actor.workspaceId, tokenHash: input.tokenHash, info });
      return Promise.resolve({ status: 'created', webhook: { ...info } });
    },

    listWebhookTokens: (actor, workbookId, cellId) => {
      const stored = peek(workbookId);
      if (stored === undefined || stored.deleted) return Promise.resolve([]);
      return Promise.resolve(
        tokens
          .filter(
            (t) =>
              inWorkspace(actor)(t) &&
              t.info.workbookId === workbookId &&
              t.info.cellId === cellId &&
              t.info.revokedAt === null,
          )
          .map((t) => ({ ...t.info })),
      );
    },

    revokeWebhookToken: (actor, workbookId, cellId, id) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const token = tokens
        .filter(inWorkspace(actor))
        .find(
          (t) => t.info.id === id && t.info.workbookId === workbookId && t.info.cellId === cellId,
        );
      if (token === undefined) return Promise.resolve({ status: 'not_found' });
      token.info = { ...token.info, revokedAt: token.info.revokedAt ?? new Date(now()) };
      return Promise.resolve({ status: 'revoked', webhook: { ...token.info } });
    },

    deliverWebhook: (tokenHash, eventKey, at) => {
      const token = tokens.find((t) => t.tokenHash === tokenHash && t.info.revokedAt === null);
      if (token === undefined) return Promise.resolve({ status: 'not_found' });
      const stored = peek(token.info.workbookId);
      if (stored === undefined || stored.deleted) return Promise.resolve({ status: 'not_found' });
      const cell = liveCell(token.workspaceId, token.info.workbookId, token.info.cellId);
      if (cell === null || !cell.webhookTrigger) return Promise.resolve({ status: 'trigger_off' });
      const key = `${token.info.id} ${eventKey}`;
      const seen = events.get(key);
      if (seen !== undefined && at.getTime() - seen < webhookDedupeHours * HOUR_MILLIS) {
        return Promise.resolve({ status: 'duplicate' });
      }
      events.set(key, at.getTime());
      const state = stored.cells.get(token.info.cellId);
      if (state !== undefined) state.runRequested = true;
      token.info = { ...token.info, lastUsedAt: at };
      return Promise.resolve({ status: 'queued' });
    },
  };

  return {
    store,
    /** Every token as stored, revoked ones too (for assertions). */
    tokens: () => tokens.map((t) => ({ tokenHash: t.tokenHash, info: { ...t.info } })),
  };
};
