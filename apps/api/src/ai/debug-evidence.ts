// What the AI debugger (P47) knows about a failing cell, gathered on the server: one run of the
// cell's stored schema by the engine (its trace, errors and the requests it made), the error
// codes of the cell's last run, and analyzeChange's diagnostics of the schema. The client never
// sends any of it. No raw value leaves the server (AGENTS.md invariant 14): by default a value is
// only its type ("<number>"); with the workspace's opt-in setting, its redacted shape. The schema
// goes to the model without what could hold a secret or a value: an httpGet node's secretRef,
// recorded sample, header values and URL query values (and user info) are left out or hidden,
// and put back into each suggested fix on the server.
import {
  Operation,
  maxAiTraceEntries,
  type CellId,
  type CellSchema,
  type CellValue,
  type NodeId,
  type SchemaNode,
  type TableId,
  type UtcDateTime,
  type Workbook,
} from '@livetables/contracts';
import {
  analyzeChange,
  applyOperation,
  defaultEvaluationLimits,
  evaluateSchema,
  linksOf,
  type BudgetUsed,
  type ChangeDiagnostic,
  type EvaluationError,
  type ExternalRequest,
  type TraceEntry,
} from '@livetables/engine';
import { redactSample } from './context.js';
import { targetSiteOf, type CellPosition, type TargetSite } from './schema-generation.js';

// ---- the cell ---------------------------------------------------------------------------------

/** A stored cell with a schema, where the debugger looks. */
export interface DebugSite extends TargetSite {
  readonly cellId: CellId;
  readonly schema: CellSchema;
  readonly position: CellPosition;
  readonly value: CellValue;
}

export type DebugSiteResult =
  | { readonly status: 'notFound' }
  | { readonly status: 'noSchema' }
  | { readonly status: 'ok'; readonly site: DebugSite };

/** The stored cell `cellId` of table `tableId`, which must have a schema to be debugged. */
export const debugSiteOf = (
  workbook: Workbook,
  tableId: TableId,
  cellId: CellId,
): DebugSiteResult => {
  const table = workbook.tables.find((candidate) => candidate.id === tableId);
  const cell = table?.cells.find((candidate) => candidate.id === cellId);
  if (cell === undefined) return { status: 'notFound' };
  if (cell.schema === undefined) return { status: 'noSchema' };
  const position: CellPosition = { tableId, rowId: cell.rowId, columnId: cell.columnId };
  const site = targetSiteOf(workbook, position);
  if (site === null) return { status: 'notFound' };
  return {
    status: 'ok',
    site: { ...site, cellId, schema: cell.schema, position, value: cell.value },
  };
};

// ---- values -----------------------------------------------------------------------------------

/** A value as the model may see it: its type by default, its redacted shape with the opt-in. */
export const shownValue = (value: CellValue, sampleValues: boolean): string | null => {
  if (value.type === 'empty') return null;
  return sampleValues ? redactSample(value) : `<${value.type}>`;
};

const shownValues = (
  values: Readonly<Record<string, CellValue>>,
  sampleValues: boolean,
): Record<string, string | null> =>
  Object.fromEntries(
    Object.entries(values).map(([port, value]) => [port, shownValue(value, sampleValues)]),
  );

// ---- the schema without hidden parts ----------------------------------------------------------

/** What replaces a hidden URL query value or user info. */
export const HIDDEN = 'hidden';

const PLACEHOLDER_ONLY = /^\{[^{}]*\}$/;

interface UrlParts {
  readonly userInfo: string | undefined;
  readonly host: string;
  readonly path: string;
  readonly query: readonly string[] | undefined;
  readonly fragment: string | undefined;
}

const URL_PARTS = /^https:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/;

const partsOf = (template: string): UrlParts | undefined => {
  const match = URL_PARTS.exec(template);
  if (match === null) return undefined;
  const authority = match[1] ?? '';
  const at = authority.lastIndexOf('@');
  return {
    userInfo: at === -1 ? undefined : authority.slice(0, at),
    host: at === -1 ? authority : authority.slice(at + 1),
    path: match[2] ?? '',
    query: match[3] === undefined ? undefined : match[3].split('&'),
    fragment: match[4],
  };
};

const urlOf = (parts: UrlParts): string =>
  `https://${parts.userInfo === undefined ? '' : `${parts.userInfo}@`}${parts.host}${parts.path}${
    parts.query === undefined ? '' : `?${parts.query.join('&')}`
  }${parts.fragment === undefined ? '' : `#${parts.fragment}`}`;

const paramName = (param: string): string => {
  const eq = param.indexOf('=');
  return eq === -1 ? param : param.slice(0, eq);
};

/** A query parameter with its value hidden, unless the value is empty or only a placeholder. */
const maskParam = (param: string): string => {
  const eq = param.indexOf('=');
  if (eq === -1) return param;
  const value = param.slice(eq + 1);
  return value === '' || PLACEHOLDER_ONLY.test(value)
    ? param
    : `${param.slice(0, eq + 1)}${HIDDEN}`;
};

/** A URL template with its user info and literal query values hidden (they may hold API keys). */
export const maskUrlTemplate = (template: string): string => {
  const parts = partsOf(template);
  if (parts === undefined) return template;
  return urlOf({
    ...parts,
    userInfo: parts.userInfo === undefined ? undefined : HIDDEN,
    query: parts.query?.map(maskParam),
  });
};

/**
 * A fix's URL template with the hidden parts it kept put back from the original: query values
 * that still read "hidden" under a name the original has, and user info on the same host.
 */
export const unmaskUrlTemplate = (template: string, original: string): string => {
  if (template === maskUrlTemplate(original)) return original;
  const parts = partsOf(template);
  const before = partsOf(original);
  if (parts === undefined || before === undefined) return template;
  const originalParams = new Map((before.query ?? []).map((param) => [paramName(param), param]));
  const sameHost = parts.host.toLowerCase() === before.host.toLowerCase();
  return urlOf({
    ...parts,
    userInfo: parts.userInfo === HIDDEN && sameHost ? before.userInfo : parts.userInfo,
    query: parts.query?.map((param) =>
      param === `${paramName(param)}=${HIDDEN}`
        ? (originalParams.get(paramName(param)) ?? param)
        : param,
    ),
  });
};

const hostOf = (template: string): string | undefined => partsOf(template)?.host.toLowerCase();

type HttpGetNode = Extract<SchemaNode, { kind: 'httpGet' }>;
type HttpGetConfig = HttpGetNode['config'];

/** `schema` with `change` applied to every node, bodies of repeat and map nodes included. */
const mapNodes = (
  schema: CellSchema,
  change: (node: SchemaNode, path: readonly NodeId[]) => SchemaNode,
  path: readonly NodeId[] = [],
): CellSchema => ({
  ...schema,
  nodes: schema.nodes.map((node): SchemaNode => {
    const changed = change(node, path);
    if (changed.kind === 'repeat') {
      const body = mapNodes(changed.config.body, change, [...path, changed.id]);
      return { ...changed, config: { ...changed.config, body } };
    }
    if (changed.kind === 'map') {
      const body = mapNodes(changed.config.body, change, [...path, changed.id]);
      return { ...changed, config: { ...changed.config, body } };
    }
    return changed;
  }),
});

const placeKey = (path: readonly NodeId[], id: NodeId): string => [...path, id].join('\u0000');

/** The httpGet configs of a schema, bodies included, by body path and node ID. */
const httpConfigsOf = (schema: CellSchema): Map<string, HttpGetConfig> => {
  const configs = new Map<string, HttpGetConfig>();
  mapNodes(schema, (node, path) => {
    if (node.kind === 'httpGet') configs.set(placeKey(path, node.id), node.config);
    return node;
  });
  return configs;
};

/** The schema as the model sees it: httpGet nodes without secretRef, sample and headers. */
export const hiddenSchema = (schema: CellSchema): CellSchema =>
  mapNodes(schema, (node) =>
    node.kind === 'httpGet'
      ? {
          ...node,
          config: {
            urlTemplate: maskUrlTemplate(node.config.urlTemplate),
            cacheTtlSeconds: node.config.cacheTtlSeconds,
          },
        }
      : node,
  );

/**
 * A suggested fix with what hiddenSchema left out put back from the original schema, by body
 * path and node ID. The model can never choose a secret: an httpGet node that is new gets none,
 * and one whose URL now goes to another host loses it (needsSecret: the member picks it again).
 * A recorded sample stays only while the URL is unchanged.
 */
export const restoreHidden = (fix: CellSchema, original: CellSchema): CellSchema => {
  const originals = httpConfigsOf(original);
  return mapNodes(fix, (node, path) => {
    if (node.kind !== 'httpGet') return node;
    const before = originals.get(placeKey(path, node.id));
    if (before === undefined) {
      const config: HttpGetConfig = {
        urlTemplate: node.config.urlTemplate,
        cacheTtlSeconds: node.config.cacheTtlSeconds,
      };
      return { ...node, config };
    }
    const urlTemplate = unmaskUrlTemplate(node.config.urlTemplate, before.urlTemplate);
    const sameHost = hostOf(urlTemplate) === hostOf(before.urlTemplate);
    const keepsSecret = before.secretRef !== undefined && sameHost;
    const needsSecret =
      before.needsSecret === true || (before.secretRef !== undefined && !sameHost);
    const config: HttpGetConfig = {
      urlTemplate,
      cacheTtlSeconds: node.config.cacheTtlSeconds,
      ...(keepsSecret ? { secretRef: before.secretRef } : {}),
      ...(needsSecret ? { needsSecret: true as const } : {}),
      ...(before.sample !== undefined && urlTemplate === before.urlTemplate
        ? { sample: before.sample }
        : {}),
      ...(before.headers !== undefined && (keepsSecret || needsSecret)
        ? { headers: before.headers }
        : {}),
    };
    return { ...node, config };
  });
};

/** What hiddenSchema left out of an httpGet node, so the model knows it is there. */
export interface HttpBlockNote {
  readonly nodeId: NodeId;
  /** The repeat / map nodes the node is in; empty at the top level. */
  readonly path: readonly NodeId[];
  readonly hasSecret: boolean;
  readonly needsSecret: boolean;
  readonly headerCount: number;
  readonly hasRecordedSample: boolean;
  readonly hiddenUrlParts: boolean;
}

const httpNotesOf = (schema: CellSchema): HttpBlockNote[] => {
  const notes: HttpBlockNote[] = [];
  mapNodes(schema, (node, path) => {
    if (node.kind === 'httpGet') {
      notes.push({
        nodeId: node.id,
        path,
        hasSecret: node.config.secretRef !== undefined,
        needsSecret: node.config.needsSecret === true,
        headerCount: node.config.headers?.length ?? 0,
        hasRecordedSample: node.config.sample !== undefined,
        hiddenUrlParts: maskUrlTemplate(node.config.urlTemplate) !== node.config.urlTemplate,
      });
    }
    return node;
  });
  return notes;
};

// ---- the evidence -----------------------------------------------------------------------------

/** The stored state of the cell's last run (cell_schemas): error codes only. */
export interface StoredRunState {
  readonly errors: readonly string[];
  readonly unavailableSince: string | null;
}

export interface TraceEvidence {
  readonly order: number;
  readonly nodeId: NodeId;
  readonly kind: string;
  readonly scope: TraceEntry['scope'];
  readonly inputs: Readonly<Record<string, string | null>>;
  readonly outputs: Readonly<Record<string, string | null>>;
  readonly error?: string;
}

/** A diagnostic of analyzeChange as the model sees it (lost values redacted, errors by code). */
export type DiagnosticEvidence =
  | Exclude<
      ChangeDiagnostic,
      { code: 'OPERATION_REJECTED' | 'INVALID_WORKBOOK' | 'LAST_GOOD_VALUE_LOST' }
    >
  | {
      readonly severity: 'error';
      readonly code: 'OPERATION_REJECTED' | 'INVALID_WORKBOOK';
      readonly error: string;
    }
  | {
      readonly severity: 'warning';
      readonly code: 'LAST_GOOD_VALUE_LOST';
      readonly cellId: CellId;
      readonly reason: 'deleted' | 'overwritten';
      readonly value: string | null;
    };

export interface DebugEvidence {
  readonly values: 'types' | 'redacted';
  /** The cell's stored value. */
  readonly storedValue: string | null;
  /** The cell's last run on the server. */
  readonly lastRun: StoredRunState;
  /** One run of the schema now, with the current values of the cells it reads. */
  readonly run: {
    readonly value: string | null;
    readonly errors: readonly EvaluationError[];
    readonly trace: readonly TraceEvidence[];
    /** Trace entries left out past maxAiTraceEntries. */
    readonly omittedTraceEntries: number;
    /** httpGet nodes whose recorded sample answered their request. */
    readonly answeredBySample: readonly NodeId[];
    /** httpGet nodes without a recorded sample: the run waits for their result. */
    readonly waitingFor: readonly NodeId[];
    /** notify nodes that would send (nothing is sent). */
    readonly wouldNotify: readonly NodeId[];
    readonly budgetUsed: BudgetUsed;
  };
  /** analyzeChange of setting this schema on the cell (as if the cell had none). */
  readonly analysis: {
    readonly canApply: boolean;
    readonly diagnostics: readonly DiagnosticEvidence[];
  };
  readonly httpBlocks: readonly HttpBlockNote[];
}

type HttpRequest = Extract<ExternalRequest, { kind: 'httpGet' }>;
const isHttp = (request: ExternalRequest): request is HttpRequest => request.kind === 'httpGet';

/** Runs `schema` like the editor's debugger: recorded samples answer httpGet requests. */
const runOnce = (workbook: Workbook, schema: CellSchema, now: () => number) => {
  const values = new Map(
    workbook.tables.flatMap((table) => table.cells.map((cell) => [cell.id, cell.value])),
  );
  const cells: Record<string, CellValue> = {};
  for (const { ref } of linksOf(schema).reads) {
    const value = values.get(ref.id);
    if (value !== undefined) cells[ref.id] = value;
  }
  const at: UtcDateTime = new Date(now()).toISOString();
  const inputs = { cells, now: at, blocks: workbook.customBlocks ?? [] };
  const limits = defaultEvaluationLimits(now);
  const samples = new Map<string, CellValue>();
  for (const node of schema.nodes) {
    if (node.kind === 'httpGet' && node.config.sample !== undefined) {
      samples.set(node.id, node.config.sample);
    }
  }
  const external: Record<string, CellValue> = {};
  const answered: NodeId[] = [];
  let result = evaluateSchema(schema, inputs, external, limits);
  for (let round = 0; round < samples.size; round += 1) {
    const fresh = result.externalRequests.filter(isHttp).flatMap((request) => {
      const sample = samples.get(request.nodeId);
      return sample === undefined ? [] : [{ nodeId: request.nodeId, sample }];
    });
    if (fresh.length === 0) break;
    for (const { nodeId, sample } of fresh) {
      external[nodeId] = sample;
      answered.push(nodeId);
    }
    result = evaluateSchema(schema, inputs, external, limits);
  }
  return { result, answered };
};

/**
 * At most maxAiTraceEntries entries, in run order: those with an error first, then top-level
 * nodes, then body iterations, so a long repeat never hides where the run failed.
 */
export const keptTrace = (trace: readonly TraceEntry[]): TraceEntry[] => {
  if (trace.length <= maxAiTraceEntries) return [...trace];
  const rank = (entry: TraceEntry): number =>
    entry.error !== undefined ? 0 : entry.scope.length === 0 ? 1 : 2;
  const kept = new Set(
    [...trace].sort((a, b) => rank(a) - rank(b) || a.order - b.order).slice(0, maxAiTraceEntries),
  );
  return trace.filter((entry) => kept.has(entry));
};

const diagnosticEvidence = (
  diagnostic: ChangeDiagnostic,
  sampleValues: boolean,
): DiagnosticEvidence => {
  switch (diagnostic.code) {
    case 'OPERATION_REJECTED':
      return { severity: 'error', code: diagnostic.code, error: diagnostic.error.code };
    case 'INVALID_WORKBOOK':
      return { severity: 'error', code: diagnostic.code, error: diagnostic.error.code };
    case 'LAST_GOOD_VALUE_LOST':
      return { ...diagnostic, value: shownValue(diagnostic.value, sampleValues) };
    default:
      return diagnostic;
  }
};

/**
 * analyzeChange of the cell's schema: the schema is taken off the cell, then the operation that
 * sets it again is analyzed, so every finding of the schema shows (not only new ones). Neither
 * operation is ever applied to the stored workbook.
 */
const analysisOf = (workbook: Workbook, site: DebugSite, at: string) => {
  const cell = { ...site.position, cellId: site.cellId };
  const removal = Operation.parse({
    id: 'ai-debug-remove',
    at,
    kind: 'setCellSchema',
    cell,
    presence: 'existing',
    from: site.schema,
    to: null,
  });
  const without = applyOperation(workbook, removal);
  if (!without.ok) {
    return analyzeChange(workbook, removal);
  }
  const setting = Operation.parse({
    id: 'ai-debug-check',
    at,
    kind: 'setCellSchema',
    cell,
    presence: 'existing',
    from: null,
    to: site.schema,
  });
  return analyzeChange(without.workbook, setting);
};

export interface EvidenceOptions {
  /** The workspace opted in to redacted sample values. */
  readonly sampleValues: boolean;
  /** Clock, epoch milliseconds (the run's time and budget). */
  readonly now: () => number;
}

/** Gathers the evidence of a failing cell. Pure apart from the clock; changes nothing. */
export const gatherEvidence = (
  workbook: Workbook,
  site: DebugSite,
  lastRun: StoredRunState,
  options: EvidenceOptions,
): DebugEvidence => {
  const { sampleValues } = options;
  const { result, answered } = runOnce(workbook, site.schema, options.now);
  const trace = keptTrace(result.trace);
  const analysis = analysisOf(workbook, site, new Date(options.now()).toISOString());
  return {
    values: sampleValues ? 'redacted' : 'types',
    storedValue: shownValue(site.value, sampleValues),
    lastRun: { errors: [...lastRun.errors], unavailableSince: lastRun.unavailableSince },
    run: {
      value: shownValue(result.value, sampleValues),
      errors: result.errors,
      trace: trace.map((entry) => ({
        order: entry.order,
        nodeId: entry.nodeId,
        kind: entry.kind,
        scope: entry.scope,
        inputs: shownValues(entry.inputs, sampleValues),
        outputs: shownValues(entry.outputs, sampleValues),
        ...(entry.error === undefined ? {} : { error: entry.error }),
      })),
      omittedTraceEntries: result.trace.length - trace.length,
      answeredBySample: answered,
      waitingFor: result.externalRequests.filter(isHttp).map((request) => request.nodeId),
      wouldNotify: result.externalRequests
        .filter((request) => request.kind === 'notify')
        .map((request) => request.nodeId),
      budgetUsed: result.budgetUsed,
    },
    analysis: {
      canApply: analysis.canApply,
      diagnostics: analysis.diagnostics.map((d) => diagnosticEvidence(d, sampleValues)),
    },
    httpBlocks: httpNotesOf(site.schema),
  };
};
