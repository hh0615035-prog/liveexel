// Public types of schema evaluation: what the host passes in and what it gets back.
import type {
  CellValue,
  CustomBlock,
  CustomBlockId,
  Effect,
  HttpHeaders,
  MemberId,
  NodeId,
  SecretRef,
  UtcDateTime,
} from '@livetables/contracts';
import type { BlockError } from '../blocks/errors.js';

/** What the host supplies about the world. Nothing else is read by the engine. */
export interface SchemaInputs {
  /** Values of the cells the schema references, by cell ID. A missing cell reads as Empty. */
  readonly cells: Readonly<Record<string, CellValue>>;
  /** The current time (the clock block's value), decided by the host. */
  readonly now: UtcDateTime;
  /** The workbook's custom blocks, which customBlock nodes expand into. Absent: none. */
  readonly blocks?: readonly CustomBlock[];
}

/** Results of external blocks (httpGet), keyed by node ID, from the host's previous round. */
export type ExternalResults = Readonly<Record<string, CellValue>>;

/**
 * Budget of one evaluation. Every value is capped at the constant of the same name in
 * contracts' limits.ts: a caller may lower a limit, never raise it.
 */
export interface EvaluationLimits {
  readonly maxSteps: number;
  readonly maxDepth: number;
  readonly maxMillis: number;
  readonly maxRepeatIterations: number;
  /** Milliseconds from any fixed origin. Injected: the engine never reads the system clock. */
  readonly clock: () => number;
}

/** Names of the limits, as reported in BUDGET_EXCEEDED. */
export type BudgetLimit = 'steps' | 'depth' | 'millis' | 'repeatIterations';

/** A request the host performs; the engine never performs it. */
export type ExternalRequest =
  | {
      readonly kind: 'httpGet';
      readonly nodeId: NodeId;
      /** The template with every placeholder filled (URL-encoded) from the node's inputs. */
      readonly url: string;
      readonly cacheTtlSeconds: number;
      readonly secretRef?: SecretRef;
      /** The block's custom headers, as written ({secret} is filled in by the server). */
      readonly headers?: HttpHeaders;
    }
  | {
      readonly kind: 'notify';
      readonly nodeId: NodeId;
      readonly channel: 'inApp' | 'email';
      /** The message with every placeholder filled from the node's inputs. */
      readonly message: string;
      readonly recipients: readonly MemberId[];
    };

/**
 * Where a node ran: the repeat / map nodes and iterations around it, and the customBlock nodes
 * it was expanded from (iteration 0). Empty at the top level.
 */
export interface ScopeFrame {
  readonly nodeId: NodeId;
  readonly iteration: number;
}
export type Scope = readonly ScopeFrame[];

/**
 * One evaluated node, in the order nodes finished: a repeat or map node follows
 * the body nodes it ran, which name it in their scope.
 */
export interface TraceEntry {
  /** 0-based finishing position in the whole run, body iterations included. */
  readonly order: number;
  readonly nodeId: NodeId;
  readonly kind: string;
  readonly scope: Scope;
  readonly inputs: Readonly<Record<string, CellValue>>;
  readonly outputs: Readonly<Record<string, CellValue>>;
  /** Code of the error this node raised, if any (details are in `errors`). */
  readonly error?: string;
}

export type InvalidSchemaReason =
  | 'schema'
  | 'invalidInput'
  | 'invalidExternal'
  | 'duplicateNode'
  | 'unknownNode'
  | 'unknownPort'
  | 'duplicateInput'
  | 'externalInBody'
  | 'effectInBody'
  | 'bodyInputOutsideBody'
  /** A custom block's body reads no cells: values come in through its inputs. */
  | 'cellRefInBlock';

export type EvaluationError =
  | (BlockError & { readonly scope: Scope })
  | {
      readonly code: 'BUDGET_EXCEEDED';
      readonly limit: BudgetLimit;
      /** The limit in force, and how much the run needed when it stopped. */
      readonly max: number;
      readonly used: number;
      readonly nodeId?: NodeId;
      readonly scope: Scope;
    }
  | {
      readonly code: 'CycleDetected';
      /** The exact cycle, closed: `[a, b, a]` (see findCycle). */
      readonly cycle: readonly NodeId[];
      readonly scope: Scope;
    }
  | {
      readonly code: 'InvalidSchema';
      readonly reason: InvalidSchemaReason;
      readonly nodeId?: NodeId;
      readonly port?: string;
      /** Path into the schema or the inputs, for reason `schema` / `invalidInput`. */
      readonly path?: readonly (string | number)[];
      readonly scope: Scope;
    }
  | {
      readonly code: 'UnsupportedNode';
      readonly nodeId: NodeId;
      readonly kind: string;
      readonly scope: Scope;
    }
  | {
      /** A customBlock node uses a block, or a version of it, that the workbook does not have. */
      readonly code: 'UnknownBlock';
      readonly nodeId: NodeId;
      readonly blockId: CustomBlockId;
      readonly version: number;
      readonly scope: Scope;
    }
  | {
      /** A custom block that uses itself, directly or through others: `[a, b, a]`. */
      readonly code: 'RecursiveBlock';
      readonly nodeId: NodeId;
      readonly cycle: readonly CustomBlockId[];
      readonly scope: Scope;
    }
  | { readonly code: 'InternalError'; readonly scope: Scope };

export interface BudgetUsed {
  readonly steps: number;
  /** Deepest body nesting reached (0: top level only). */
  readonly depth: number;
  /** Clock time the run took, by the injected clock. */
  readonly millis: number;
  /** Most iterations run by a single repeat / map node. */
  readonly repeatIterations: number;
}

export interface EvaluationResult {
  /** The schema's value (Empty when there is none or the run failed). */
  readonly value: CellValue;
  readonly trace: readonly TraceEntry[];
  readonly errors: readonly EvaluationError[];
  /**
   * Requests for the host: httpGet requests still without a result in `external`, and notify
   * requests. Empty when the run stopped on a budget or a schema error.
   */
  readonly externalRequests: readonly ExternalRequest[];
  /**
   * Effects the schema declares (setStyle, sendToCell), in evaluation order. Never applied here:
   * the workbook applies them in its final phase. Empty when the run stopped.
   */
  readonly effects: readonly Effect[];
  readonly budgetUsed: BudgetUsed;
}
