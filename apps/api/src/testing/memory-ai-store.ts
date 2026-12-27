// Test support only (excluded from the build): an in-memory AiStore with the same rules as the
// server-core AI repository (settings per workspace, changed by admins only; usage per member
// and UTC day; one service-wide total per day; debugging chats per member and cell, the newest
// maxAiChatMessagesPerCell kept), which packages/server-core/src/db.integration.test.ts checks
// against PostgreSQL. Membership, blocking and whether the cell has a schema are left to the
// session guard and the routes here.
import {
  AiChatMessage,
  maxAiChatMessagesPerCell,
  type AiChatMessage as ChatMessage,
} from '@livetables/contracts';
import {
  hasRole,
  ADMIN_ROLES,
  type Actor,
  type AiTokens,
  type CellAddress,
} from '@livetables/server-core';
import type { AiStore } from '../ai/store.js';

const memberDay = (workspaceId: string, userId: string, day: string) =>
  `${workspaceId}\u0000${userId}\u0000${day}`;

const chatKey = (actor: Actor, cell: CellAddress) =>
  [actor.workspaceId, actor.userId, cell.workbookId, cell.tableId, cell.cellId].join('\u0000');

/** The moment every stored message gets (tests compare whole messages). */
const CREATED_AT = '2026-01-01T00:00:00.000Z';

export const createMemoryAiStore = () => {
  const sampleValues = new Set<string>();
  const usage = new Map<string, AiTokens>();
  const totals = new Map<string, number>();
  const chats = new Map<string, ChatMessage[]>();
  let nextMessageId = 1;

  const store: AiStore = {
    getAiSettings: (actor) =>
      Promise.resolve({ includeSampleValues: sampleValues.has(actor.workspaceId) }),
    setAiSettings: (actor, settings) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      if (settings.includeSampleValues) sampleValues.add(actor.workspaceId);
      else sampleValues.delete(actor.workspaceId);
      return Promise.resolve({ status: 'saved', settings: { ...settings } });
    },
    getAiUsage: (actor, day) =>
      Promise.resolve(
        usage.get(memberDay(actor.workspaceId, actor.userId, day)) ?? { input: 0, output: 0 },
      ),
    recordAiUsage: (actor, day, tokens) => {
      if (
        !Number.isSafeInteger(tokens.input) ||
        !Number.isSafeInteger(tokens.output) ||
        tokens.input < 0 ||
        tokens.output < 0
      ) {
        return Promise.reject(new RangeError('token counts must be whole numbers'));
      }
      totals.set(day, (totals.get(day) ?? 0) + tokens.input + tokens.output);
      const key = memberDay(actor.workspaceId, actor.userId, day);
      const before = usage.get(key) ?? { input: 0, output: 0 };
      usage.set(key, { input: before.input + tokens.input, output: before.output + tokens.output });
      return Promise.resolve();
    },
    serviceAiTokens: (day) => Promise.resolve(totals.get(day) ?? 0),
    listCellChat: (actor, cell) => Promise.resolve([...(chats.get(chatKey(actor, cell)) ?? [])]),
    appendCellChat: (actor, cell, messages) => {
      const added = messages.map((message) =>
        AiChatMessage.parse({ ...message, id: nextMessageId++, createdAt: CREATED_AT }),
      );
      const key = chatKey(actor, cell);
      chats.set(key, [...(chats.get(key) ?? []), ...added].slice(-maxAiChatMessagesPerCell));
      return Promise.resolve(added);
    },
    deleteCellChat: (actor, cell) => {
      const key = chatKey(actor, cell);
      const deleted = chats.get(key)?.length ?? 0;
      chats.delete(key);
      return Promise.resolve(deleted);
    },
  };

  /** Sets the service total of `day`, as if other members had used the tokens. */
  const setServiceTokens = (day: string, tokens: number) => {
    totals.set(day, tokens);
  };

  return { store, setServiceTokens };
};
