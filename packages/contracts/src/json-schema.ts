import { z } from 'zod';
import { CellSchema, Edge, Port, SchemaNode } from './cell-schema.js';
import { CustomBlock } from './custom-block.js';
import { Branch, Change, OperationLogEntry, Snapshot } from './drafts.js';
import { Effect } from './effect.js';
import { ErrorCode, ErrorEnvelope } from './envelope.js';
import { IdempotencyKey } from './idempotency.js';
import {
  BranchId,
  CellId,
  ColumnId,
  CustomBlockId,
  MemberId,
  NodeId,
  OperationId,
  RequestId,
  RowId,
  SecretRef,
  SnapshotId,
  TableId,
  WorkbookId,
  WorkspaceId,
} from './ids.js';
import { Reference } from './reference.js';
import { Role } from './role.js';
import { CellSettings } from './settings.js';
import { CellStyle } from './style.js';
import { CellValue } from './values.js';
import { Operation } from './operation.js';
import { DraftSummary, MergeConflict, MergeResolution } from './review.js';
import { RevisionSummary, RollbackRequest } from './history.js';
import {
  AiAnswer,
  AiChatMessage,
  AiFix,
  AiSchemaProblem,
  CellDebugChat,
  DebugCellAnswer,
  DebugCellRequest,
  DeletedCellChat,
  AiUsage,
  AskWorkbookRequest,
  GenerateSchemaRequest,
  GeneratedSchema,
  UpdateAiSettingsRequest,
} from './ai.js';
import {
  ClientErrorReceipt,
  ClientErrorReport,
  HealthReport,
  ServiceStatus,
} from './observability.js';
import { Cell, Column, MergedRange, Row, Table, Workbook } from './workbook.js';

/**
 * JSON Schema (draft 2020-12) for every contract, generated from the zod schemas so the two
 * never drift apart. Checks that JSON Schema cannot express (such as "is a known IANA time
 * zone") exist only in the zod schemas.
 */
export const jsonSchemas = {
  WorkspaceId: z.toJSONSchema(WorkspaceId),
  WorkbookId: z.toJSONSchema(WorkbookId),
  TableId: z.toJSONSchema(TableId),
  ColumnId: z.toJSONSchema(ColumnId),
  RowId: z.toJSONSchema(RowId),
  CellId: z.toJSONSchema(CellId),
  NodeId: z.toJSONSchema(NodeId),
  SecretRef: z.toJSONSchema(SecretRef),
  MemberId: z.toJSONSchema(MemberId),
  CustomBlockId: z.toJSONSchema(CustomBlockId),
  OperationId: z.toJSONSchema(OperationId),
  Workbook: z.toJSONSchema(Workbook),
  Table: z.toJSONSchema(Table),
  Column: z.toJSONSchema(Column),
  Row: z.toJSONSchema(Row),
  Cell: z.toJSONSchema(Cell),
  MergedRange: z.toJSONSchema(MergedRange),
  Operation: z.toJSONSchema(Operation),
  CellValue: z.toJSONSchema(CellValue),
  CellStyle: z.toJSONSchema(CellStyle),
  CellSettings: z.toJSONSchema(CellSettings),
  CellSchema: z.toJSONSchema(CellSchema),
  SchemaNode: z.toJSONSchema(SchemaNode),
  CustomBlock: z.toJSONSchema(CustomBlock),
  Port: z.toJSONSchema(Port),
  Edge: z.toJSONSchema(Edge),
  Reference: z.toJSONSchema(Reference),
  Effect: z.toJSONSchema(Effect),
  Role: z.toJSONSchema(Role),
  RequestId: z.toJSONSchema(RequestId),
  ErrorCode: z.toJSONSchema(ErrorCode),
  ErrorEnvelope: z.toJSONSchema(ErrorEnvelope),
  IdempotencyKey: z.toJSONSchema(IdempotencyKey),
  BranchId: z.toJSONSchema(BranchId),
  SnapshotId: z.toJSONSchema(SnapshotId),
  Branch: z.toJSONSchema(Branch),
  Change: z.toJSONSchema(Change),
  Snapshot: z.toJSONSchema(Snapshot),
  OperationLogEntry: z.toJSONSchema(OperationLogEntry),
  DraftSummary: z.toJSONSchema(DraftSummary),
  MergeResolution: z.toJSONSchema(MergeResolution),
  MergeConflict: z.toJSONSchema(MergeConflict),
  RollbackRequest: z.toJSONSchema(RollbackRequest),
  RevisionSummary: z.toJSONSchema(RevisionSummary),
  UpdateAiSettingsRequest: z.toJSONSchema(UpdateAiSettingsRequest),
  AiUsage: z.toJSONSchema(AiUsage),
  AskWorkbookRequest: z.toJSONSchema(AskWorkbookRequest),
  AiAnswer: z.toJSONSchema(AiAnswer),
  GenerateSchemaRequest: z.toJSONSchema(GenerateSchemaRequest),
  AiSchemaProblem: z.toJSONSchema(AiSchemaProblem),
  GeneratedSchema: z.toJSONSchema(GeneratedSchema),
  AiFix: z.toJSONSchema(AiFix),
  AiChatMessage: z.toJSONSchema(AiChatMessage),
  CellDebugChat: z.toJSONSchema(CellDebugChat),
  DebugCellRequest: z.toJSONSchema(DebugCellRequest),
  DebugCellAnswer: z.toJSONSchema(DebugCellAnswer),
  DeletedCellChat: z.toJSONSchema(DeletedCellChat),
  ClientErrorReport: z.toJSONSchema(ClientErrorReport),
  ClientErrorReceipt: z.toJSONSchema(ClientErrorReceipt),
  ServiceStatus: z.toJSONSchema(ServiceStatus),
  HealthReport: z.toJSONSchema(HealthReport),
} as const;

export type JsonSchemaName = keyof typeof jsonSchemas;
