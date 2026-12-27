// Natural language to cell schema (P46). The pipeline: the model writes a schema as JSON; the JSON
// is read, validated with the contracts' CellSchema, and checked statically by the engine (types,
// cycles, structure, nesting limits) and against the workbook (analyzeChange of the setCellSchema
// operation it would be: references, cell cycles, the operation's own rules). When a check fails,
// its problems go back to the model as data for at most maxAiSchemaRepairs repair attempts.
// Nothing is applied here: a schema that passes is returned for the member to preview and
// confirm in the editor; otherwise the last attempt's problems and text are returned, read-only.
import {
  CellSchema,
  Operation,
  maxAiProblemNodes,
  maxAiProblemPathChars,
  maxAiReferableCells,
  maxAiSchemaProblems,
  maxAiSchemaRepairs,
  maxDepth,
  maxNameLength,
  type AiSchemaProblem,
  type AiTokenCount,
  type CellId,
  type ColumnType,
  type GenerateSchemaRequest,
  type GeneratedSchema,
  type NodeId,
  type RequestId,
  type SchemaNode,
  type Table,
  type Workbook,
} from '@livetables/contracts';
import {
  analyzeChange,
  nodePorts,
  staticSchemaCheck,
  type ChangeDiagnostic,
  type EvaluationError,
  type StaticSchemaCheck,
} from '@livetables/engine';
import type { Actor } from '@livetables/server-core';
import { buildWorkbookContext } from './context.js';
import type { AiGateway } from './gateway.js';
import { generateSchemaPrompt } from './prompt.js';

/** The cell a schema is written for, as the model sees it (names and type only). */
export interface SchemaTarget {
  readonly table: string;
  readonly column: string;
  readonly columnType: ColumnType;
  readonly row: string;
  /** Whether the cell has a schema now (the new one replaces it; its content is not sent). */
  readonly hasSchema: boolean;
}

/** An existing cell a schema may read: its ID, a label and its column's type, never its value. */
export interface ReferableCell {
  readonly id: CellId;
  readonly label: string;
  readonly type: ColumnType;
}

/** Where a request points in a workbook: the table, the stored cell (if any) and the target. */
export interface TargetSite {
  readonly table: Table;
  readonly cellId: CellId | undefined;
  readonly currentSchema: CellSchema | null;
  readonly target: SchemaTarget;
}

const rowLabel = (table: Table, index: number): string =>
  table.rows[index]?.name ?? `row ${String(index + 1)}`;

/** The request's cell in `workbook`; null when its table, row or column does not exist. */
export const targetSiteOf = (
  workbook: Workbook,
  request: Pick<GenerateSchemaRequest, 'tableId' | 'rowId' | 'columnId'>,
): TargetSite | null => {
  const table = workbook.tables.find((candidate) => candidate.id === request.tableId);
  const rowIndex = table?.rows.findIndex((row) => row.id === request.rowId) ?? -1;
  const column = table?.columns.find((candidate) => candidate.id === request.columnId);
  if (table === undefined || column === undefined || rowIndex === -1) return null;
  const cell = table.cells.find(
    (candidate) => candidate.rowId === request.rowId && candidate.columnId === request.columnId,
  );
  return {
    table,
    cellId: cell?.id,
    currentSchema: cell?.schema ?? null,
    target: {
      table: table.name,
      column: column.name,
      columnType: column.type,
      row: rowLabel(table, rowIndex),
      hasSchema: cell?.schema !== undefined,
    },
  };
};

/** A label as the editor writes one, "Table.Field, row N", cut to a reference label's length. */
const labelOf = (table: Table, column: string, rowIndex: number): string => {
  const label = `${table.name}.${column}, row ${String(rowIndex + 1)}`;
  return label.length > maxNameLength ? `${label.slice(0, maxNameLength - 1)}…` : label;
};

/**
 * Existing cells a schema may read (cellRef needs a stored cell's ID), the target's table first,
 * at most maxAiReferableCells. The target cell itself is left out.
 */
export const referableCells = (workbook: Workbook, site: TargetSite): ReferableCell[] => {
  const tables = [site.table, ...workbook.tables.filter((table) => table !== site.table)];
  const cells: ReferableCell[] = [];
  for (const table of tables) {
    const rows = new Map(table.rows.map((row, index) => [row.id, index]));
    const columns = new Map(table.columns.map((column) => [column.id, column]));
    for (const cell of table.cells) {
      if (cells.length >= maxAiReferableCells) return cells;
      const rowIndex = rows.get(cell.rowId);
      const column = columns.get(cell.columnId);
      if (cell.id === site.cellId || rowIndex === undefined || column === undefined) continue;
      cells.push({ id: cell.id, label: labelOf(table, column.name, rowIndex), type: column.type });
    }
  }
  return cells;
};

/** A problem for the member, and a hint (English, from the checks) only the model sees. */
export interface Diagnosed {
  readonly problem: AiSchemaProblem;
  readonly hint?: string;
}

export type CandidateCheck =
  | { readonly ok: true; readonly schema: CellSchema }
  | { readonly ok: false; readonly diagnosed: readonly Diagnosed[] };

const FENCED = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;

/** The JSON value of an answer (a fenced code block is accepted); undefined when it is none. */
export const parseAnswerJson = (text: string): { readonly value: unknown } | undefined => {
  const trimmed = text.trim();
  const body = FENCED.exec(trimmed)?.[1] ?? trimmed;
  try {
    return { value: JSON.parse(body) as unknown };
  } catch {
    return undefined;
  }
};

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

/** A path as problem text: safe segments only (others read "?"), within maxAiProblemPathChars. */
const pathText = (parts: readonly PropertyKey[], separator: '.' | '/'): string | undefined => {
  if (parts.length === 0) return undefined;
  const text = parts
    .map((part) =>
      typeof part === 'number'
        ? String(part)
        : typeof part === 'string' && SEGMENT.test(part)
          ? part
          : '?',
    )
    .join(separator);
  return text.slice(0, maxAiProblemPathChars);
};

const DETAIL = /^[A-Za-z0-9_.:>,|-]{1,120}$/;
const detailOf = (text: string): { detail?: string } => (DETAIL.test(text) ? { detail: text } : {});

const nodesOf = (ids: readonly NodeId[]): { nodeIds?: NodeId[] } =>
  ids.length === 0 ? {} : { nodeIds: ids.slice(0, maxAiProblemNodes) };

/** The node `nodeId` in the body at `path` of `schema`. */
const findNode = (
  schema: CellSchema,
  path: readonly NodeId[],
  nodeId: NodeId,
): SchemaNode | undefined => {
  let current: CellSchema | undefined = schema;
  for (const step of path) {
    const holder: SchemaNode | undefined = current.nodes.find((node) => node.id === step);
    current = holder?.kind === 'repeat' || holder?.kind === 'map' ? holder.config.body : undefined;
    if (current === undefined) return undefined;
  }
  return current.nodes.find((node) => node.id === nodeId);
};

const portsHint = (node: SchemaNode | undefined): string | undefined => {
  if (node === undefined) return undefined;
  const ports = nodePorts(node);
  return `node "${node.id}" (${node.kind}) has input ports [${ports.inputs.join(', ')}] and output ports [${ports.outputs.join(', ')}]`;
};

/** One structural error of the engine's compile, as a problem. */
const errorProblem = (
  schema: CellSchema,
  path: readonly NodeId[],
  error: EvaluationError,
): Diagnosed => {
  const where = pathText(path, '/');
  const base = { stage: 'engine' as const, ...(where === undefined ? {} : { path: where }) };
  switch (error.code) {
    case 'InvalidSchema': {
      const node = error.nodeId === undefined ? undefined : findNode(schema, path, error.nodeId);
      const hint =
        error.reason === 'unknownPort' || error.reason === 'duplicateInput'
          ? portsHint(node)
          : undefined;
      return {
        problem: {
          ...base,
          code: 'invalidStructure',
          ...nodesOf(error.nodeId === undefined ? [] : [error.nodeId]),
          ...detailOf(error.port === undefined ? error.reason : `${error.reason}:${error.port}`),
        },
        ...(hint === undefined ? {} : { hint }),
      };
    }
    case 'InvalidConfig':
      return {
        problem: {
          ...base,
          code: 'invalidConfig',
          nodeIds: [error.nodeId],
          ...detailOf(error.reason),
        },
        hint: `the config of node "${error.nodeId}" is invalid at ${JSON.stringify(error.path)}: ${error.reason}`,
      };
    case 'UnknownBlock':
      return {
        problem: { ...base, code: 'unknownBlock', nodeIds: [error.nodeId] },
        hint: 'use only custom blocks the workbook has, or none',
      };
    case 'RecursiveBlock':
      return { problem: { ...base, code: 'recursiveBlock', nodeIds: [error.nodeId] } };
    case 'UnsupportedNode':
      return {
        problem: {
          ...base,
          code: 'unsupportedNode',
          nodeIds: [error.nodeId],
          ...detailOf(error.kind),
        },
      };
    default:
      return { problem: { ...base, code: 'invalidStructure', ...detailOf(error.code) } };
  }
};

/** The engine's static check (types, cycles, structure, nesting) as problems. */
export const staticProblems = (schema: CellSchema, check: StaticSchemaCheck): Diagnosed[] => {
  const found: Diagnosed[] = check.errors.map(({ path, error }) =>
    errorProblem(schema, path, error),
  );
  for (const { path, cycle } of check.cycles) {
    const where = pathText(path, '/');
    found.push({
      problem: {
        stage: 'engine',
        code: 'nodeCycle',
        ...(where === undefined ? {} : { path: where }),
        ...nodesOf(cycle),
      },
      hint: `the edges make a loop through nodes ${cycle.join(' -> ')}`,
    });
  }
  for (const mismatch of check.mismatches) {
    const where = pathText(mismatch.path, '/');
    const { from, to, produced, accepted, suggestion } = mismatch;
    found.push({
      problem: {
        stage: 'engine',
        code: 'typeMismatch',
        ...(where === undefined ? {} : { path: where }),
        nodeIds: [from.nodeId, to.nodeId],
        ...detailOf(`${produced.join('|')}>${accepted.join('|')}`),
      },
      hint: `output "${from.port}" of node "${from.nodeId}" produces ${produced.join(' or ')}, but input "${to.port}" of node "${to.nodeId}" accepts only ${accepted.join(' or ')}${suggestion === undefined ? '' : `; a convert node to ${suggestion.to} in between fixes it`}`,
    });
  }
  if (check.tooDeep) {
    found.push({
      problem: {
        stage: 'engine',
        code: 'tooDeep',
        detail: `${String(check.depth)}>${String(maxDepth)}`,
      },
      hint: `repeat and map bodies may be nested at most ${String(maxDepth)} deep`,
    });
  }
  return found;
};

/** What analyzeChange says against applying the schema to the workbook, as problems. */
export const workbookProblems = (diagnostics: readonly ChangeDiagnostic[]): Diagnosed[] =>
  diagnostics.flatMap((diagnostic): Diagnosed[] => {
    switch (diagnostic.code) {
      case 'OPERATION_REJECTED':
        return [
          {
            problem: { stage: 'engine', code: 'rejected', ...detailOf(diagnostic.error.code) },
          },
        ];
      case 'INVALID_WORKBOOK':
        return [{ problem: { stage: 'engine', code: 'rejected', detail: 'invalidWorkbook' } }];
      case 'WORKBOOK_CYCLE':
        return [
          {
            problem: { stage: 'engine', code: 'cellCycle' },
            hint: 'the cells read each other in a loop through the target cell; never read the target cell or cells computed from it',
          },
        ];
      case 'BROKEN_REFERENCE':
        return [
          {
            problem: {
              stage: 'engine',
              code: 'brokenReference',
              nodeIds: [diagnostic.nodeId],
              ...detailOf(diagnostic.missing),
            },
            hint: `node "${diagnostic.nodeId}" refers to a cell that does not exist; use only IDs from the "cells" data block`,
          },
        ];
      // Cycles and type mismatches come from the static check (all of them, not only new ones);
      // lost values and affected cells are shown in the preview, not repaired.
      case 'SCHEMA_CYCLE':
      case 'TYPE_MISMATCH':
      case 'LAST_GOOD_VALUE_LOST':
      case 'AFFECTED_CELLS':
        return [];
    }
  });

/** An ID for the target cell when none is stored there, unused in the workbook. */
const newCellId = (workbook: Workbook): string => {
  const used = new Set<string>(
    workbook.tables.flatMap((table) => table.cells.map((cell) => cell.id)),
  );
  let candidate = 'ai-preview-cell';
  for (let n = 2; used.has(candidate); n += 1) candidate = `ai-preview-cell-${String(n)}`;
  return candidate;
};

/** The cell a schema is checked for: its table, row and column. */
export type CellPosition = Pick<GenerateSchemaRequest, 'tableId' | 'rowId' | 'columnId'>;

/**
 * Checks one answer of the model: JSON, then CellSchema, then the engine. `at` only stamps the
 * operation analyzeChange checks; the operation is never applied.
 */
export const checkCandidate = (
  text: string,
  truncated: boolean,
  workbook: Workbook,
  request: CellPosition,
  site: TargetSite,
  at: string,
): CandidateCheck => {
  const parsed = parseAnswerJson(text);
  if (parsed === undefined) {
    return {
      ok: false,
      diagnosed: [
        truncated
          ? {
              problem: { stage: 'json', code: 'truncated' },
              hint: 'the answer was cut off; write a smaller schema',
            }
          : {
              problem: { stage: 'json', code: 'notJson' },
              hint: 'answer with one JSON object only, without any other text',
            },
      ],
    };
  }
  return checkSchemaValue(parsed.value, workbook, request, site, at);
};

/**
 * Checks a value meant as the cell's schema: CellSchema, then the engine's static check, then
 * analyzeChange of the setCellSchema operation it would be (never applied; `at` stamps it).
 */
export const checkSchemaValue = (
  value: unknown,
  workbook: Workbook,
  request: CellPosition,
  site: TargetSite,
  at: string,
): CandidateCheck => {
  const contract = CellSchema.safeParse(value);
  if (!contract.success) {
    return {
      ok: false,
      diagnosed: contract.error.issues.map((issue) => {
        const where = pathText(issue.path, '.');
        return {
          problem: {
            stage: 'contract',
            code: 'invalidSchema',
            ...(where === undefined ? {} : { path: where }),
            ...detailOf(issue.code),
          },
          hint: issue.message,
        };
      }),
    };
  }
  const schema = contract.data;
  if (schema.nodes.length === 0) {
    return {
      ok: false,
      diagnosed: [
        {
          problem: { stage: 'contract', code: 'emptySchema' },
          hint: 'the schema needs at least one node',
        },
      ],
    };
  }
  const found = staticProblems(schema, staticSchemaCheck(workbook, schema));
  const operation = Operation.parse({
    id: 'ai-schema-check',
    at,
    kind: 'setCellSchema',
    cell: {
      tableId: request.tableId,
      cellId: site.cellId ?? newCellId(workbook),
      rowId: request.rowId,
      columnId: request.columnId,
    },
    presence: site.cellId === undefined ? 'create' : 'existing',
    from: site.currentSchema,
    to: schema,
  });
  found.push(...workbookProblems(analyzeChange(workbook, operation).diagnostics));
  return found.length === 0 ? { ok: true, schema } : { ok: false, diagnosed: found };
};

export interface GenerateSchemaInput {
  readonly gateway: AiGateway;
  readonly actor: Actor;
  readonly requestId: RequestId;
  readonly workbook: Workbook;
  readonly request: GenerateSchemaRequest;
  readonly site: TargetSite;
  /** The workspace opted in to redacted sample values. */
  readonly sampleValues: boolean;
  /** Now, as an ISO date-time (stamps the operation that is checked, never applied). */
  readonly at: string;
}

/** Why no schema came back: the gateway stopped (no answer, or the daily cap). */
export type GenerationStopped = { readonly status: 'cap_reached' | 'refused' | 'unavailable' };

const add = (a: AiTokenCount, b: AiTokenCount): AiTokenCount => ({
  input: a.input + b.input,
  output: a.output + b.output,
});

/**
 * Runs the pipeline: one attempt and at most maxAiSchemaRepairs repairs, each fed the previous
 * attempt and its problems. Returns the first schema that passes every check, or the last
 * attempt's problems; never applies anything.
 */
export const generateSchema = async (
  input: GenerateSchemaInput,
): Promise<GeneratedSchema | GenerationStopped> => {
  const { gateway, workbook, request, site } = input;
  const context = buildWorkbookContext(workbook, { sampleValues: input.sampleValues });
  const cells = referableCells(workbook, site);
  let tokens: AiTokenCount = { input: 0, output: 0 };
  let repair: { attempt: string; problems: readonly unknown[] } | undefined;
  let last: { text: string; diagnosed: readonly Diagnosed[] } | undefined;
  const calls = maxAiSchemaRepairs + 1;
  for (let attempt = 1; attempt <= calls; attempt += 1) {
    const result = await gateway.run(
      input.actor,
      'generateSchema',
      generateSchemaPrompt(context, site.target, cells, request.description, repair),
      input.requestId,
    );
    if (result.status === 'cap_reached') return { status: 'cap_reached' };
    tokens = add(tokens, result.tokens);
    if (result.status === 'refused') return { status: 'refused' };
    if (result.status === 'failed') return { status: 'unavailable' };
    const check = checkCandidate(result.text, result.truncated, workbook, request, site, input.at);
    if (check.ok) return { status: 'ok', schema: check.schema, attempts: attempt, tokens };
    const diagnosed = check.diagnosed.slice(0, maxAiSchemaProblems);
    last = { text: result.text, diagnosed };
    repair = {
      attempt: result.text,
      problems: diagnosed.map(({ problem, hint }) =>
        hint === undefined ? problem : { ...problem, hint },
      ),
    };
  }
  return {
    status: 'failed',
    problems: (last?.diagnosed ?? []).map(({ problem }) => problem),
    lastAttempt: last?.text ?? '',
    attempts: calls,
    tokens,
  };
};
