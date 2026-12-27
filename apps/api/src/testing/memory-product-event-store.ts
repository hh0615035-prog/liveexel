// Test support only (excluded from the build): product events in memory, with the database's
// once-only rules ("first_*" once per workspace, "signup" once per user).
import type { ProductEvent, WorkbookId } from '@livetables/contracts';
import type { Actor } from '@livetables/server-core';
import type { ProductEventStore } from '../observability/product-events.js';

export interface RecordedProductEvent {
  readonly workspaceId: string;
  readonly userId: string;
  readonly event: ProductEvent;
  readonly workbookId: WorkbookId | null;
}

export const createMemoryProductEventStore = () => {
  const events: RecordedProductEvent[] = [];
  /** While true, every call fails like an unreachable database. */
  const failing = { on: false };
  const store: ProductEventStore = {
    recordProductEvent: (actor: Actor, event, workbookId = null) => {
      if (failing.on) return Promise.reject(new Error('database unavailable'));
      const recordedBefore =
        event === 'signup'
          ? events.some((e) => e.event === 'signup' && e.userId === actor.userId)
          : event.startsWith('first_') &&
            events.some((e) => e.event === event && e.workspaceId === actor.workspaceId);
      if (recordedBefore) return Promise.resolve(false);
      events.push({ workspaceId: actor.workspaceId, userId: actor.userId, event, workbookId });
      return Promise.resolve(true);
    },
  };
  return { store, events, failing };
};
