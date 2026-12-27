import type { AiTask } from '@livetables/contracts';

/** How hard the model thinks before it answers (Messages API `output_config.effort`). */
export type AiEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The provider settings of one AI task. Chosen on the server; a client can never pick them. */
export interface AiTaskConfig {
  /** Model ID at the provider. */
  readonly model: string;
  /** Most output tokens (thinking included) of one call; at most maxAiOutputTokens. */
  readonly maxOutputTokens: number;
  readonly effort: AiEffort;
}

/**
 * The model of each task. Change a task's model here (and only here): every call of the task
 * uses it, and the gateway logs which model ran.
 */
export const AI_TASK_CONFIG: Readonly<Record<AiTask, AiTaskConfig>> = {
  /** Questions about a workbook's structure: plain-text answers. */
  explainWorkbook: { model: 'claude-opus-5-5', maxOutputTokens: 16_000, effort: 'medium' },
  /** Cell schemas from a description (P46): one JSON object, checked and previewed. */
  generateSchema: { model: 'claude-opus-5-5', maxOutputTokens: 16_000, effort: 'medium' },
  /** A failing cell (P47): a plain-language explanation and fixes as JSON, checked and previewed. */
  debugCell: { model: 'claude-opus-5-5', maxOutputTokens: 16_000, effort: 'medium' },
};
