// Test support only (excluded from the build): an in-memory AiStore with the same rules as the
// server-core AI repository (settings per workspace, changed by admins only; usage per member
// and UTC day; one service-wide total per day), which packages/server-core/src/db.integration.test.ts
// checks against PostgreSQL. Membership and blocking are left to the session guard here.
import { hasRole, ADMIN_ROLES, type AiTokens } from '@livetables/server-core';
import type { AiStore } from '../ai/store.js';

const memberDay = (workspaceId: string, userId: string, day: string) =>
  `${workspaceId}\u0000${userId}\u0000${day}`;

export const createMemoryAiStore = () => {
  const sampleValues = new Set<string>();
  const usage = new Map<string, AiTokens>();
  const totals = new Map<string, number>();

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
  };

  /** Sets the service total of `day`, as if other members had used the tokens. */
  const setServiceTokens = (day: string, tokens: number) => {
    totals.set(day, tokens);
  };

  return { store, setServiceTokens };
};
