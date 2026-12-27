// The API's AI routes used by the web app (apps/api/src/ai/routes.ts): schema generation (P46).
// The server runs the model, checks its schema and repairs it; nothing here is applied: the
// schema editor previews the answer and applies it only when the member confirms.
import {
  GeneratedSchema,
  type GenerateSchemaRequest,
  type IdempotencyKey,
  type WorkbookId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface AiApi {
  /** A cell schema written from a description, checked by the server; never applied. */
  readonly generateSchema: (
    workbookId: WorkbookId,
    request: GenerateSchemaRequest,
    key?: IdempotencyKey,
  ) => Promise<ApiResult<GeneratedSchema>>;
}

export const aiApi = (client: ApiClient): AiApi => ({
  generateSchema: (workbookId, request, key) =>
    client.mutate(
      'POST',
      `/workbooks/${encodeURIComponent(workbookId)}/ai/schema`,
      GeneratedSchema,
      key === undefined ? { body: request } : { body: request, idempotencyKey: key },
    ),
});
