// The AI debugger of a failing cell (P47). The model gets the cell's schema without its hidden
// parts and the evidence the server gathered (see debug-evidence.ts), never a raw value, and
// answers with a plain-language explanation and at most maxAiDebugFixes suggested fixes. Each
// fix is a complete schema that must pass the same checks as a generated schema (P46): the
// contracts' CellSchema, the engine's static check and analyzeChange. Fixes that fail, or change
// nothing, are left out. Nothing is applied here: the editor previews a fix and applies it only
// when the member confirms it, as a setCellSchema operation.
import {
  CellSchema,
  maxAiAnswerChars,
  maxAiChatMessagesInPrompt,
  maxAiDebugFixes,
  maxAiFixSummaryChars,
  type AiChatMessage,
  type AiFix,
  type AiTokenCount,
  type RequestId,
  type Workbook,
} from '@livetables/contracts';
import type { Actor } from '@livetables/server-core';
import { buildWorkbookContext } from './context.js';
import {
  gatherEvidence,
  hiddenSchema,
  restoreHidden,
  type DebugSite,
  type StoredRunState,
} from './debug-evidence.js';
import type { AiGateway } from './gateway.js';
import { debugCellPrompt } from './prompt.js';
import { checkSchemaValue, parseAnswerJson, referableCells } from './schema-generation.js';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The model's answer: an explanation and fix candidates, not checked yet. */
export interface DebugAnswerParts {
  readonly explanation: string;
  readonly candidates: readonly unknown[];
}

/**
 * Reads an answer: {"explanation", "fixes"} as JSON (a fenced block is accepted). Any other
 * answer is taken as the explanation, with no fixes. The explanation is cut to maxAiAnswerChars.
 */
export const readDebugAnswer = (text: string): DebugAnswerParts => {
  const parsed = parseAnswerJson(text);
  const value = parsed?.value;
  if (isRecord(value) && typeof value.explanation === 'string') {
    const fixes: unknown = value.fixes;
    return {
      explanation: value.explanation.trim().slice(0, maxAiAnswerChars),
      candidates: Array.isArray(fixes) ? fixes.map((fix: unknown) => fix) : [],
    };
  }
  return { explanation: text.trim().slice(0, maxAiAnswerChars), candidates: [] };
};

/** JSON with object keys sorted: equal for equal values, whatever the key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );

/**
 * The fixes that pass every check, in the model's order, at most maxAiDebugFixes; `dropped`
 * counts the others (invalid, failing a check, changing nothing, or a repeat of another).
 * `at` only stamps the operation analyzeChange checks; nothing is applied.
 */
export const checkFixes = (
  candidates: readonly unknown[],
  workbook: Workbook,
  site: DebugSite,
  at: string,
): { readonly fixes: AiFix[]; readonly dropped: number } => {
  const fixes: AiFix[] = [];
  const seen = new Set<string>([canonical(site.schema)]);
  for (const candidate of candidates) {
    if (fixes.length >= maxAiDebugFixes) break;
    if (!isRecord(candidate) || typeof candidate.summary !== 'string') continue;
    const summary = candidate.summary.trim().slice(0, maxAiFixSummaryChars).trim();
    const parsed = CellSchema.safeParse(candidate.schema);
    if (summary === '' || !parsed.success) continue;
    const restored = restoreHidden(parsed.data, site.schema);
    const key = canonical(restored);
    if (seen.has(key)) continue;
    const check = checkSchemaValue(restored, workbook, site.position, site, at);
    if (!check.ok) continue;
    seen.add(key);
    fixes.push({ summary, schema: check.schema });
  }
  return { fixes, dropped: candidates.length - fixes.length };
};

/** The question a message without one stands for (the model's history only; never shown). */
const DEFAULT_QUESTION = 'Why does this cell fail?';

/** The latest messages of the chat as the model sees them: fixes by their summary only. */
export const historyForPrompt = (messages: readonly AiChatMessage[]) =>
  messages.slice(-maxAiChatMessagesInPrompt).map((message) => ({
    role: message.role,
    text: message.role === 'user' && message.text === '' ? DEFAULT_QUESTION : message.text,
    ...(message.fixes.length === 0
      ? {}
      : { suggestedFixes: message.fixes.map((fix) => fix.summary) }),
  }));

export interface DebugCellInput {
  readonly gateway: AiGateway;
  readonly actor: Actor;
  readonly requestId: RequestId;
  readonly workbook: Workbook;
  readonly site: DebugSite;
  readonly lastRun: StoredRunState;
  /** The member's earlier messages about the cell, oldest first. */
  readonly history: readonly AiChatMessage[];
  readonly question?: string;
  /** The workspace opted in to redacted sample values. */
  readonly sampleValues: boolean;
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
}

export type DebugCellOutcome =
  | {
      readonly status: 'ok';
      readonly explanation: string;
      readonly fixes: readonly AiFix[];
      readonly droppedFixes: number;
      readonly truncated: boolean;
      readonly tokens: AiTokenCount;
    }
  | { readonly status: 'cap_reached' | 'refused' | 'unavailable' };

/** One call of the model about the cell; its fixes are checked, never applied. */
export const debugCell = async (input: DebugCellInput): Promise<DebugCellOutcome> => {
  const { workbook, site, sampleValues } = input;
  const evidence = gatherEvidence(workbook, site, input.lastRun, {
    sampleValues,
    now: input.now,
  });
  const prompt = debugCellPrompt({
    context: buildWorkbookContext(workbook, { sampleValues }),
    target: site.target,
    cells: referableCells(workbook, site),
    schema: hiddenSchema(site.schema),
    evidence,
    history: historyForPrompt(input.history),
    ...(input.question === undefined ? {} : { question: input.question }),
  });
  const result = await input.gateway.run(input.actor, 'debugCell', prompt, input.requestId);
  switch (result.status) {
    case 'cap_reached':
      return { status: 'cap_reached' };
    case 'refused':
      return { status: 'refused' };
    case 'failed':
      return { status: 'unavailable' };
    case 'ok': {
      const answer = readDebugAnswer(result.text);
      const at = new Date(input.now()).toISOString();
      const { fixes, dropped } = checkFixes(answer.candidates, workbook, site, at);
      return {
        status: 'ok',
        explanation: answer.explanation,
        fixes,
        droppedFixes: dropped,
        truncated: result.truncated,
        tokens: result.tokens,
      };
    }
  }
};
