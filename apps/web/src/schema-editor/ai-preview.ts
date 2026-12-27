// The preview of a schema written by the AI assistant (P46): what it changes against the schema
// the editor shows (a visual diff of the nodes and the counts of the engine's schema summary),
// and the translated problems of a generation that failed. Pure: the panel renders it.
import {
  GenerateSchemaRequest,
  maxAiQuestionChars,
  type AiSchemaProblem,
  type AiSchemaProblemCode,
  type AiSchemaProblemStage,
  type CellSchema,
  type GeneratedSchema,
  type SchemaNode,
  type Workbook,
} from '@livetables/contracts';
import {
  analyzeChange,
  summarizeSchemaChange,
  type ChangeAnalysis,
  type SchemaChangeSummary,
} from '@livetables/engine';
import type { ApiResult } from '../api/client.js';
import type { ApiFailure } from '../api/failure.js';
import type { CellPosition } from '../canvas/flow.js';
import type { MessageKey } from '../i18n/translate.js';
import { applyPlan, type ApplyPlan } from './apply.js';
import { PREVIEW_MAKER } from './run.js';

export type NodeChange = 'added' | 'removed' | 'changed' | 'same';

export interface NodeDiffEntry {
  readonly node: SchemaNode;
  readonly change: NodeChange;
}

export interface SchemaDiff {
  /** The proposal's own nodes in order, then the nodes it drops (bodies are in the counts). */
  readonly nodes: readonly NodeDiffEntry[];
  /** Counts over every node and edge, bodies included. */
  readonly summary: SchemaChangeSummary;
}

const sameNode = (a: SchemaNode, b: SchemaNode): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What `after` changes against `before` (null: the cell has no schema yet). */
export const schemaDiffOf = (before: CellSchema | null, after: CellSchema): SchemaDiff => {
  const old = new Map((before?.nodes ?? []).map((node) => [node.id, node]));
  const kept = new Set(after.nodes.map((node) => node.id));
  const nodes: NodeDiffEntry[] = after.nodes.map((node) => {
    const earlier = old.get(node.id);
    const change: NodeChange =
      earlier === undefined ? 'added' : sameNode(earlier, node) ? 'same' : 'changed';
    return { node, change };
  });
  for (const node of before?.nodes ?? []) {
    if (!kept.has(node.id)) nodes.push({ node, change: 'removed' });
  }
  return { nodes, summary: summarizeSchemaChange(before, after) };
};

export const NODE_CHANGE_LABELS: Readonly<Record<NodeChange, MessageKey>> = {
  added: 'ai.schema.change.added',
  removed: 'ai.schema.change.removed',
  changed: 'ai.schema.change.changed',
  same: 'ai.schema.change.same',
};

export const PROBLEM_STAGE_LABELS: Readonly<Record<AiSchemaProblemStage, MessageKey>> = {
  json: 'ai.schema.stage.json',
  contract: 'ai.schema.stage.contract',
  engine: 'ai.schema.stage.engine',
};

export const PROBLEM_LABELS: Readonly<Record<AiSchemaProblemCode, MessageKey>> = {
  notJson: 'ai.schema.problem.notJson',
  truncated: 'ai.schema.problem.truncated',
  invalidSchema: 'ai.schema.problem.invalidSchema',
  emptySchema: 'ai.schema.problem.emptySchema',
  invalidStructure: 'ai.schema.problem.invalidStructure',
  invalidConfig: 'ai.schema.problem.invalidConfig',
  unknownBlock: 'ai.schema.problem.unknownBlock',
  recursiveBlock: 'ai.schema.problem.recursiveBlock',
  unsupportedNode: 'ai.schema.problem.unsupportedNode',
  nodeCycle: 'ai.schema.problem.nodeCycle',
  typeMismatch: 'ai.schema.problem.typeMismatch',
  tooDeep: 'ai.schema.problem.tooDeep',
  brokenReference: 'ai.schema.problem.brokenReference',
  cellCycle: 'ai.schema.problem.cellCycle',
  rejected: 'ai.schema.problem.rejected',
};

/** Where a generation stands in the panel. */
export type AiSchemaState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'proposed'; readonly schema: CellSchema; readonly attempts: number }
  | {
      readonly kind: 'failed';
      readonly problems: readonly AiSchemaProblem[];
      readonly lastAttempt: string;
      readonly attempts: number;
    }
  | { readonly kind: 'error'; readonly error: ApiFailure };

/** The request for the cell at `position`; undefined for an empty or too long description. */
export const generationRequestOf = (
  position: CellPosition,
  description: string,
): GenerateSchemaRequest | undefined => {
  const trimmed = description.trim();
  if (trimmed === '' || trimmed.length > maxAiQuestionChars) return undefined;
  const request = GenerateSchemaRequest.safeParse({
    tableId: position.tableId,
    rowId: position.rowId,
    columnId: position.columnId,
    description: trimmed,
  });
  return request.success ? request.data : undefined;
};

/**
 * What the panel shows for the server's answer. A checked schema becomes a proposal: it is
 * never applied here, only when the member confirms it.
 */
export const stateOfAnswer = (answer: ApiResult<GeneratedSchema>): AiSchemaState => {
  if (!answer.ok) return { kind: 'error', error: answer.error };
  const data = answer.data;
  return data.status === 'ok'
    ? { kind: 'proposed', schema: data.schema, attempts: data.attempts }
    : {
        kind: 'failed',
        problems: data.problems,
        lastAttempt: data.lastAttempt,
        attempts: data.attempts,
      };
};

export interface AiPreview {
  /** The setCellSchema operation applying the proposal would be (or why there is none). */
  readonly plan: ApplyPlan;
  readonly diff: SchemaDiff;
  /** analyzeChange of that operation; undefined when there is no operation. */
  readonly analysis: ChangeAnalysis | undefined;
  /** Whether confirming may apply it: the analysis has no error (or nothing changes). */
  readonly canApply: boolean;
}

/** The preview of a proposal against what the editor shows (`current`) and the workbook. */
export const previewOf = (
  workbook: Workbook,
  position: CellPosition,
  current: CellSchema | null,
  proposed: CellSchema,
): AiPreview => {
  const plan = applyPlan(workbook, position, proposed, PREVIEW_MAKER);
  const analysis = plan.kind === 'operation' ? analyzeChange(workbook, plan.operation) : undefined;
  return {
    plan,
    diff: schemaDiffOf(current, proposed),
    analysis,
    canApply: plan.kind === 'unchanged' || analysis?.canApply === true,
  };
};
