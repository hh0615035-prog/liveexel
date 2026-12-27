// Product events (P48): the API records five moments of a workspace's journey in product_events
// (packages/server-core). Server-side only: no cookies, no third-party analytics, no IP address.
// Recording is best effort: a failure goes to error tracking and never fails the request.
import type {
  Cell,
  CellSchema,
  Operation,
  ProductEvent,
  Workbook,
  WorkbookId,
} from '@livetables/contracts';
import {
  createProductEventRepository,
  type Actor,
  type Database,
  type ErrorTracker,
} from '@livetables/server-core';
import type { Context } from 'hono';
import type { AppEnv } from '../app-env.js';

export interface ProductEventStore {
  /**
   * Records `event` for the actor (and a live workbook of their workspace). True when recorded
   * now; false when a "first_*" event or the user's "signup" was recorded before.
   */
  recordProductEvent(
    actor: Actor,
    event: ProductEvent,
    workbookId?: WorkbookId | null,
  ): Promise<boolean>;
}

export const createPostgresProductEventStore = (db: Database): ProductEventStore =>
  createProductEventRepository(db);

/** Whether the schema (or a repeat or map body inside it) fetches from the web. */
const fetchesFromWeb = (schema: CellSchema): boolean =>
  schema.nodes.some(
    (node) =>
      node.kind === 'httpGet' ||
      ((node.kind === 'repeat' || node.kind === 'map') && fetchesFromWeb(node.config.body)),
  );

/**
 * A live cell: a schema that runs by itself, without anyone editing the workbook. It fetches
 * from the web (httpGet), runs on a schedule, or is triggered by a webhook.
 */
export const isLiveCell = (cell: Cell): boolean =>
  cell.schema !== undefined &&
  (fetchesFromWeb(cell.schema) ||
    cell.settings?.schedule !== undefined ||
    cell.settings?.webhookTrigger === true);

const someCell = (workbook: Workbook, test: (cell: Cell) => boolean): boolean =>
  workbook.tables.some((table) => table.cells.some(test));

/** The events of a workbook just created (an imported workbook may bring schemas along). */
export const createdWorkbookEvents = (workbook: Workbook): ProductEvent[] => [
  'workbook_created',
  ...(someCell(workbook, (cell) => cell.schema !== undefined)
    ? (['first_schema_saved'] as const)
    : []),
  ...(someCell(workbook, isLiveCell) ? (['first_live_cell'] as const) : []),
];

/**
 * The events of a saved batch: first_schema_saved when it sets a schema (on main or on a
 * member's draft), first_live_cell when it sets a schema or settings and `main` (the saved main
 * workbook; null for a draft, whose cells do not run) has a live cell.
 */
export const savedBatchEvents = (
  operations: readonly Operation[],
  main: Workbook | null,
): ProductEvent[] => {
  const setsSchema = operations.some((op) => op.kind === 'setCellSchema' && op.to !== null);
  const setsSettings = operations.some((op) => op.kind === 'setCellSettings' && op.to !== null);
  return [
    ...(setsSchema ? (['first_schema_saved'] as const) : []),
    ...((setsSchema || setsSettings) && main !== null && someCell(main, isLiveCell)
      ? (['first_live_cell'] as const)
      : []),
  ];
};

export interface ProductEvents {
  /** Records the events in order; never throws (failures go to error tracking). */
  record(
    c: Context<AppEnv>,
    actor: Actor,
    events: readonly ProductEvent[],
    workbookId?: WorkbookId,
  ): Promise<void>;
}

export const createProductEvents = (
  store: ProductEventStore,
  errors: ErrorTracker,
): ProductEvents => ({
  record: async (c, actor, events, workbookId) => {
    for (const event of events) {
      try {
        await store.recordProductEvent(actor, event, workbookId ?? null);
      } catch (error) {
        errors.capture(error, 'api', {
          requestId: c.get('requestId'),
          operation: 'record product event',
          extra: { event },
        });
      }
    }
  },
});
