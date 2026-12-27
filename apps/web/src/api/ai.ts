// The API's AI routes used by the web app (apps/api/src/ai/routes.ts): schema generation (P46)
// and the debugger of a failing cell with its chat (P47). The server runs the model and checks
// its schemas; nothing here is applied: the schema editor previews a schema or a suggested fix
// and applies it only when the member confirms.
import {
  CellDebugChat,
  DebugCellAnswer,
  DeletedCellChat,
  GeneratedSchema,
  type CellId,
  type DebugCellRequest,
  type GenerateSchemaRequest,
  type IdempotencyKey,
  type TableId,
  type WorkbookId,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

/** A cell with a schema, as the debugger's routes name it. */
export interface DebuggedCell {
  readonly workbookId: WorkbookId;
  readonly tableId: TableId;
  readonly cellId: CellId;
}

export interface AiApi {
  /** A cell schema written from a description, checked by the server; never applied. */
  readonly generateSchema: (
    workbookId: WorkbookId,
    request: GenerateSchemaRequest,
    key?: IdempotencyKey,
  ) => Promise<ApiResult<GeneratedSchema>>;
  /** Why the cell fails, with checked fixes; the question and answer join the member's chat. */
  readonly debugCell: (
    cell: DebuggedCell,
    request: DebugCellRequest,
    key?: IdempotencyKey,
  ) => Promise<ApiResult<DebugCellAnswer>>;
  /** The member's own chat about the cell, oldest first. */
  readonly cellChat: (cell: DebuggedCell) => Promise<ApiResult<CellDebugChat>>;
  /** Deletes the member's own chat about the cell. */
  readonly deleteCellChat: (
    cell: DebuggedCell,
    key?: IdempotencyKey,
  ) => Promise<ApiResult<DeletedCellChat>>;
}

const cellPath = ({ workbookId, tableId, cellId }: DebuggedCell): string =>
  `/workbooks/${encodeURIComponent(workbookId)}/tables/${encodeURIComponent(tableId)}/cells/${encodeURIComponent(cellId)}/ai`;

export const aiApi = (client: ApiClient): AiApi => ({
  generateSchema: (workbookId, request, key) =>
    client.mutate(
      'POST',
      `/workbooks/${encodeURIComponent(workbookId)}/ai/schema`,
      GeneratedSchema,
      key === undefined ? { body: request } : { body: request, idempotencyKey: key },
    ),
  debugCell: (cell, request, key) =>
    client.mutate(
      'POST',
      `${cellPath(cell)}/debug`,
      DebugCellAnswer,
      key === undefined ? { body: request } : { body: request, idempotencyKey: key },
    ),
  cellChat: (cell) => client.get(`${cellPath(cell)}/chat`, CellDebugChat),
  deleteCellChat: (cell, key) =>
    client.mutate(
      'DELETE',
      `${cellPath(cell)}/chat`,
      DeletedCellChat,
      key === undefined ? {} : { idempotencyKey: key },
    ),
});
