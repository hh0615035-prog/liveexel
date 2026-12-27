// The AI gateway's request and response shapes (P45). The gateway runs on the server only: the
// provider key, the prompt and the model never reach the client. Answers are plain text shown to
// the member; nothing a model writes is executed or applied.
import { z } from 'zod';
import { maxAiAnswerChars, maxAiQuestionChars } from './limits.js';

/** The tasks the gateway runs; each has its own model in the API's task configuration. */
export const AI_TASKS = ['explainWorkbook'] as const;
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
