// The API's webhook routes of a live cell (apps/api/src/webhooks/routes.ts, P37), typed by the
// contracts schemas. Creating a token is the only answer that carries its URL and signing key:
// the caller shows them once and keeps neither.
import {
  CreatedWebhook,
  RevokedWebhook,
  WebhookList,
  type CellId,
  type IdempotencyKey,
  type WebhookId,
  type WorkbookId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface WebhooksApi {
  /** The cell's active tokens: metadata only. NOT_FOUND `errors.webhook.disabled` when off. */
  readonly list: (workbookId: WorkbookId, cellId: CellId) => Promise<ApiResult<WebhookList>>;
  /**
   * A new token. A retry of the same create sends the same `key`; the server then refuses to
   * show the token again (CONFLICT `errors.webhook.shownOnce`).
   */
  readonly create: (
    workbookId: WorkbookId,
    cellId: CellId,
    key: IdempotencyKey,
  ) => Promise<ApiResult<CreatedWebhook>>;
  readonly revoke: (
    workbookId: WorkbookId,
    cellId: CellId,
    id: WebhookId,
  ) => Promise<ApiResult<RevokedWebhook>>;
  /** The absolute URL other servers send to, from a created token's path. */
  readonly hookUrl: (path: string) => string;
}

const cellPath = (workbookId: WorkbookId, cellId: CellId) =>
  `/workbooks/${encodeURIComponent(workbookId)}/cells/${encodeURIComponent(cellId)}/webhooks`;

export const webhooksApi = (client: ApiClient): WebhooksApi => ({
  list: (workbookId, cellId) => client.get(cellPath(workbookId, cellId), WebhookList),
  create: (workbookId, cellId, key) =>
    client.mutate('POST', cellPath(workbookId, cellId), CreatedWebhook, { idempotencyKey: key }),
  revoke: (workbookId, cellId, id) =>
    client.mutate(
      'DELETE',
      `${cellPath(workbookId, cellId)}/${encodeURIComponent(id)}`,
      RevokedWebhook,
    ),
  hookUrl: (path) => client.url(path),
});
