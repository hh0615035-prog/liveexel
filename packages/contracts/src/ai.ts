// The AI gateway's request and response shapes (P45). The gateway runs on the server only: the
// provider key, the prompt and the model never reach the client. Answers are plain text shown to
// the member; nothing a model writes is executed or applied. A generated cell schema (P46) is
// data checked against CellSchema and the engine: the member previews it and applies it only by
// confirming, as a setCellSchema operation.
import { z } from 'zod';
import { CellSchema } from './cell-schema.js';
import { ColumnId, NodeId, RowId, TableId } from './ids.js';
import { UtcDateTime } from './values.js';
import {
  maxAiAnswerChars,
  maxAiChatMessagesPerCell,
  maxAiDebugFixes,
  maxAiFixSummaryChars,
  maxAiProblemNodes,
  maxAiProblemPathChars,
  maxAiQuestionChars,
  maxAiSchemaProblems,
  maxAiSchemaRepairs,
} from './limits.js';

/** The tasks the gateway runs; each has its own model in the API's task configuration. */
export const AI_TASKS = ['explainWorkbook', 'generateSchema', 'debugCell'] as const;
export const AiTask = z.enum(AI_TASKS);
export type AiTask = z.infer<typeof AiTask>;

/**
 * A workspace's AI settings (admins change them). By default the model sees metadata and schema
 * only (names, types, structure), never cell values; `includeSampleValues` adds a few redacted
 * sample values per column (their shape, not their content).
 */
export const AiSettings = z.object({ includeSampleValues: z.boolean() }).strict();
export type AiSettings = z.infer<typeof AiSettings>;

/** Body of PUT /ai/settings (admins only). */
export const UpdateAiSettingsRequest = AiSettings;
export type UpdateAiSettingsRequest = z.infer<typeof UpdateAiSettingsRequest>;

/** Tokens counted from the provider's usage data. */
export const AiTokenCount = z.object({ input: z.int().min(0), output: z.int().min(0) }).strict();
export type AiTokenCount = z.infer<typeof AiTokenCount>;

/** Answer of GET /ai/usage. */
export const AiUsage = z
  .object({
    settings: AiSettings,
    /** The member's own tokens in this workspace on the current UTC day. */
    today: AiTokenCount,
    /** False once the service's daily token cap is reached: every AI call is refused until midnight UTC. */
    available: z.boolean(),
  })
  .strict();
export type AiUsage = z.infer<typeof AiUsage>;

/** Body of POST /workbooks/:id/ai/explain: a question about the workbook's structure. */
export const AskWorkbookRequest = z
  .object({ question: z.string().trim().min(1).max(maxAiQuestionChars) })
  .strict();
export type AskWorkbookRequest = z.infer<typeof AskWorkbookRequest>;

/** The model's answer: plain text, never markup, code to run or changes to apply. */
export const AiAnswer = z
  .object({
    text: z.string().max(maxAiAnswerChars),
    /** The answer was longer than maxAiAnswerChars, or the model stopped at its token limit. */
    truncated: z.boolean(),
    /** Tokens this call used (counted against the member and the service's daily cap). */
    tokens: AiTokenCount,
  })
  .strict();
export type AiAnswer = z.infer<typeof AiAnswer>;

/**
 * Body of POST /workbooks/:id/ai/schema: a description, in the member's words, of what a cell
 * should compute. The cell is given by its position, since no cell may be stored there yet.
 */
export const GenerateSchemaRequest = z
  .object({
    tableId: TableId,
    rowId: RowId,
    columnId: ColumnId,
    description: z.string().trim().min(1).max(maxAiQuestionChars),
  })
  .strict();
export type GenerateSchemaRequest = z.infer<typeof GenerateSchemaRequest>;

/** Which check of the pipeline found a problem: reading the JSON, the contracts, the engine. */
export const AI_SCHEMA_PROBLEM_STAGES = ['json', 'contract', 'engine'] as const;
export const AiSchemaProblemStage = z.enum(AI_SCHEMA_PROBLEM_STAGES);
export type AiSchemaProblemStage = z.infer<typeof AiSchemaProblemStage>;

/** What is wrong with a generated schema. */
export const AI_SCHEMA_PROBLEM_CODES = [
  /** json: the answer holds no JSON object. */
  'notJson',
  /** json: the answer was cut before its end. */
  'truncated',
  /** contract: the JSON is not a valid CellSchema. */
  'invalidSchema',
  /** contract: the schema has no nodes (it would only remove the cell's schema). */
  'emptySchema',
  /** engine: unknown nodes or ports, duplicate IDs or inputs, a node out of place. */
  'invalidStructure',
  /** engine: a node's configuration cannot run. */
  'invalidConfig',
  /** engine: a customBlock node uses a block (version) the workbook does not have. */
  'unknownBlock',
  /** engine: custom blocks that use themselves. */
  'recursiveBlock',
  /** engine: a node kind the engine cannot run. */
  'unsupportedNode',
  /** engine: nodes that depend on each other in a loop. */
  'nodeCycle',
  /** engine: an edge whose output can only produce types its input does not accept. */
  'typeMismatch',
  /** engine: repeat / map bodies nested deeper than maxDepth. */
  'tooDeep',
  /** engine: a reference to a cell that does not exist. */
  'brokenReference',
  /** engine: cells would depend on each other in a loop through this one. */
  'cellCycle',
  /** engine: the workbook refuses the change. */
  'rejected',
] as const;
export const AiSchemaProblemCode = z.enum(AI_SCHEMA_PROBLEM_CODES);
export type AiSchemaProblemCode = z.infer<typeof AiSchemaProblemCode>;

/**
 * One problem of a generated schema. Fixed codes and machine tokens only: no text the model
 * wrote is shown as a message, and the client translates each code.
 */
export const AiSchemaProblem = z
  .object({
    stage: AiSchemaProblemStage,
    code: AiSchemaProblemCode,
    /** Where: a path into the schema ("nodes.2.config.op") or a body path ("loop/inner"). */
    path: z
      .string()
      .max(maxAiProblemPathChars)
      .regex(/^[A-Za-z0-9_.?/-]*$/)
      .optional(),
    /** The nodes involved (a cycle's nodes, an edge's two ends). */
    nodeIds: z.array(NodeId).min(1).max(maxAiProblemNodes).optional(),
    /** A machine token: the check's own reason ("unknownPort"), or "number>text" for types. */
    detail: z
      .string()
      .regex(/^[A-Za-z0-9_.:>,|-]{1,120}$/)
      .optional(),
  })
  .strict();
export type AiSchemaProblem = z.infer<typeof AiSchemaProblem>;

const AiSchemaAttempts = z
  .int()
  .min(1)
  .max(maxAiSchemaRepairs + 1);

/**
 * Answer of POST /workbooks/:id/ai/schema. Never applied by the server: `ok` is a schema that
 * passed every check, for the member to preview and confirm; `failed` lists the problems of the
 * last attempt (after up to maxAiSchemaRepairs automatic repairs) and its text, shown read-only.
 */
export const GeneratedSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('ok'),
      schema: CellSchema,
      /** Model calls made: 1, plus one per automatic repair. */
      attempts: AiSchemaAttempts,
      /** Tokens of every call together. */
      tokens: AiTokenCount,
    })
    .strict(),
  z
    .object({
      status: z.literal('failed'),
      problems: z.array(AiSchemaProblem).min(1).max(maxAiSchemaProblems),
      /** The last attempt as the model wrote it: shown as read-only text, never parsed by the client. */
      lastAttempt: z.string().max(maxAiAnswerChars),
      attempts: AiSchemaAttempts,
      tokens: AiTokenCount,
    })
    .strict(),
]);
export type GeneratedSchema = z.infer<typeof GeneratedSchema>;

/** A fix the AI debugger suggests (P47): a complete schema for the cell, previewed, never applied. */
export const AiFix = z
  .object({
    /** What the fix changes, in plain words written by the model (shown as text). */
    summary: z.string().trim().min(1).max(maxAiFixSummaryChars),
    schema: CellSchema,
  })
  .strict();
export type AiFix = z.infer<typeof AiFix>;

/** Who wrote a chat message: the member, or the AI assistant. */
export const AiChatRole = z.enum(['user', 'assistant']);
export type AiChatRole = z.infer<typeof AiChatRole>;

/** One message of a cell's debugging chat (P47). The text is plain text, never markup. */
export const AiChatMessage = z
  .object({
    id: z.int().min(1),
    role: AiChatRole,
    text: z.string().max(maxAiAnswerChars),
    /** Suggested fixes (assistant messages only), each checked by the server before it is kept. */
    fixes: z.array(AiFix).max(maxAiDebugFixes),
    createdAt: UtcDateTime,
  })
  .strict();
export type AiChatMessage = z.infer<typeof AiChatMessage>;

/** Answer of GET …/cells/:cellId/ai/chat: the member's own messages about the cell, oldest first. */
export const CellDebugChat = z
  .object({ messages: z.array(AiChatMessage).max(maxAiChatMessagesPerCell) })
  .strict();
export type CellDebugChat = z.infer<typeof CellDebugChat>;

/**
 * Body of POST …/cells/:cellId/ai/debug: a question about the failing cell. Without one, the
 * assistant explains why the cell fails. The evidence (the run's trace, its errors and the
 * analyzeChange diagnostics) is gathered by the server, never sent by the client.
 */
export const DebugCellRequest = z
  .object({ question: z.string().trim().min(1).max(maxAiQuestionChars).optional() })
  .strict();
export type DebugCellRequest = z.infer<typeof DebugCellRequest>;

/** Answer of POST …/cells/:cellId/ai/debug: the stored question and answer. Nothing is applied. */
export const DebugCellAnswer = z
  .object({
    question: AiChatMessage,
    answer: AiChatMessage,
    /** Fixes the model suggested that failed the server's checks and were left out. */
    droppedFixes: z.int().min(0),
    /** The answer was cut, or the model stopped at its token limit. */
    truncated: z.boolean(),
    tokens: AiTokenCount,
  })
  .strict();
export type DebugCellAnswer = z.infer<typeof DebugCellAnswer>;

/** Answer of DELETE …/cells/:cellId/ai/chat: how many of the member's messages were deleted. */
export const DeletedCellChat = z.object({ deleted: z.int().min(0) }).strict();
export type DeletedCellChat = z.infer<typeof DeletedCellChat>;
