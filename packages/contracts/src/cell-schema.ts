import { z } from 'zod';
import { HttpHeaders } from './http-headers.js';
import { CustomBlockId, MemberId, NodeId, SecretRef } from './ids.js';
import {
  maxNameLength,
  maxNodesPerSchema,
  maxNotifyMessageLength,
  maxRepeatIterations,
  maxRoundDecimals,
  maxSwitchCases,
} from './limits.js';
import { CellReference } from './reference.js';
import { CellStyle } from './style.js';
import { CellValue, CurrencyCode, ValueKind } from './values.js';

/** Data format version of a cell schema. Bump it only together with a migration. */
export const CELL_SCHEMA_VERSION = 1;

/** Type of a port: a value kind, or `any` for ports that accept every kind. */
export const PortType = z.union([ValueKind, z.literal('any')]);
export type PortType = z.infer<typeof PortType>;

/** Port key, unique within one node's inputs or outputs: "value", "left", "item". */
export const PortKey = z
  .string()
  .max(maxNameLength)
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/);

/** A typed input or output of a node. */
export const Port = z.object({ key: PortKey, type: PortType }).strict();
export type Port = z.infer<typeof Port>;

/** One end of an edge: a port of a node. */
export const PortRef = z.object({ nodeId: NodeId, port: PortKey }).strict();
export type PortRef = z.infer<typeof PortRef>;

/** Connects an output port to an input port. */
export const Edge = z.object({ from: PortRef, to: PortRef }).strict();
export type Edge = z.infer<typeof Edge>;

/** Version of a node kind's config format. Kinds are never deleted, only deprecated. */
export const KindVersion = z.int().min(1);

/** Fields every node has. */
const nodeBase = {
  id: NodeId,
  kindVersion: KindVersion,
  inputs: z.array(Port),
  outputs: z.array(Port),
};

export const ConstantNode = z
  .object({
    ...nodeBase,
    kind: z.literal('constant'),
    config: z.object({ value: CellValue }).strict(),
  })
  .strict();

export const CellRefNode = z
  .object({
    ...nodeBase,
    kind: z.literal('cellRef'),
    config: z.object({ ref: CellReference }).strict(),
  })
  .strict();

export const LogicOperator = z.enum([
  'and',
  'or',
  'not',
  'if',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
]);
export const LogicConfig = z.object({ op: LogicOperator }).strict();
export const LogicNode = z
  .object({
    ...nodeBase,
    kind: z.literal('logic'),
    config: LogicConfig,
  })
  .strict();

/**
 * Picks the input of the first case whose value equals the `value` input (same type and value),
 * or the `default` input. Case `i` is read from input port `case<i>` (`case0`, `case1`, …).
 */
export const SwitchConfig = z
  .object({ cases: z.array(CellValue).min(1).max(maxSwitchCases) })
  .strict();
export const SwitchNode = z
  .object({
    ...nodeBase,
    kind: z.literal('switch'),
    config: SwitchConfig,
  })
  .strict();

export const MathOperator = z.enum([
  'add',
  'subtract',
  'multiply',
  'divide',
  'modulo',
  'power',
  'min',
  'max',
  'abs',
  'round',
  'sum',
  'average',
  'floor',
  'ceil',
]);

/**
 * How `round` resolves a tie: half away from zero (2.5 → 3, -2.5 → -3, the default) or half to
 * even, also called banker's rounding (2.5 → 2, 3.5 → 4).
 */
export const RoundingMode = z.enum(['halfAwayFromZero', 'halfEven']);
export type RoundingMode = z.infer<typeof RoundingMode>;

/** `decimals` and `rounding` apply to `round` only (defaults: 0 decimals, halfAwayFromZero). */
export const MathConfig = z
  .object({
    op: MathOperator,
    decimals: z.int().min(0).max(maxRoundDecimals).optional(),
    rounding: RoundingMode.optional(),
  })
  .strict();
export const MathNode = z
  .object({
    ...nodeBase,
    kind: z.literal('math'),
    config: MathConfig,
  })
  .strict();

/** Aggregates over the items of an array input (a column): empty items are skipped. */
export const AggregateOperator = z.enum(['sum', 'average', 'count', 'min', 'max']);
export const AggregateConfig = z.object({ op: AggregateOperator }).strict();
export const AggregateNode = z
  .object({
    ...nodeBase,
    kind: z.literal('aggregate'),
    config: AggregateConfig,
  })
  .strict();

/** Explicit type conversion. `currency` is the target code, required when `to` is currency. */
export const ConvertConfig = z
  .object({ to: ValueKind.exclude(['empty']), currency: CurrencyCode.optional() })
  .strict();
export const ConvertNode = z
  .object({
    ...nodeBase,
    kind: z.literal('convert'),
    config: ConvertConfig,
  })
  .strict();

/** Passes its `value` input through, or its `fallback` input when `value` is empty. */
export const IfEmptyConfig = z.object({}).strict();
export const IfEmptyNode = z
  .object({
    ...nodeBase,
    kind: z.literal('ifEmpty'),
    config: IfEmptyConfig,
  })
  .strict();

/**
 * Input block holding the current time. Its value is supplied by the caller of the engine and
 * never read from the system clock, so runs stay deterministic and replayable.
 */
export const ClockConfig = z.object({}).strict();
export const ClockNode = z
  .object({
    ...nodeBase,
    kind: z.literal('clock'),
    config: ClockConfig,
  })
  .strict();

/**
 * Runs its body a fixed number of times (bounded by `maxRepeatIterations`). Input `initial` is
 * the first `previous` value; outputs `value` (the last iteration's body value) and `values` (all
 * of them, as an array).
 */
export const RepeatNode = z
  .object({
    ...nodeBase,
    kind: z.literal('repeat'),
    config: z
      .object({
        iterations: z.int().min(1).max(maxRepeatIterations),
        get body(): typeof CellSchema {
          return CellSchema;
        },
      })
      .strict(),
  })
  .strict();

/**
 * Runs its body once per item of its `array` input (bounded by `maxRepeatIterations`). Output
 * `value` is the array of the body values, in item order.
 */
export const MapNode = z
  .object({
    ...nodeBase,
    kind: z.literal('map'),
    config: z
      .object({
        get body(): typeof CellSchema {
          return CellSchema;
        },
      })
      .strict(),
  })
  .strict();

/**
 * Inside a repeat or map body only: reads the current iteration. `index` is the 0-based
 * iteration number, `item` the current array item (map), `previous` the body value of the
 * previous iteration (the repeat's `initial` input, or Empty, for the first one).
 */
export const BodyInputSource = z.enum(['index', 'item', 'previous']);
export const BodyInputConfig = z.object({ source: BodyInputSource }).strict();
export const BodyInputNode = z
  .object({
    ...nodeBase,
    kind: z.literal('bodyInput'),
    config: BodyInputConfig,
  })
  .strict();
/**
 * HTTP GET performed by the host, never by the engine. https only; placeholders such as
 * {query} in the template are filled from input ports.
 */
export const HttpGetNode = z
  .object({
    ...nodeBase,
    kind: z.literal('httpGet'),
    config: z
      .object({
        urlTemplate: z.string().startsWith('https://'),
        secretRef: SecretRef.optional(),
        cacheTtlSeconds: z.int().min(0),
        /** A recorded response value, used for previews and tests without calling the API. */
        sample: CellValue.optional(),
        /**
         * Set when a copy left the secretRef out (see stripSecretRefs): the block needs a secret
         * chosen again before it can call its API. Absent: nothing is missing.
         */
        needsSecret: z.literal(true).optional(),
        /**
         * Custom request headers, sent by the server's proxy. Only with a secret: a value may say
         * {secret}, which the proxy replaces with the secret's value on the server. Absent with
         * a secret: the proxy sends "Authorization: Bearer {secret}".
         */
        headers: HttpHeaders.optional(),
      })
      .strict()
      .refine(
        (config) =>
          config.headers === undefined ||
          config.headers.length === 0 ||
          config.secretRef !== undefined ||
          config.needsSecret === true,
        { message: 'Custom headers need a secret', path: ['headers'] },
      ),
  })
  .strict();

export const NotifyNode = z
  .object({
    ...nodeBase,
    kind: z.literal('notify'),
    config: z
      .object({
        channel: z.enum(['inApp', 'email']),
        message: z.string().min(1).max(maxNotifyMessageLength),
        recipients: z.array(MemberId).min(1),
      })
      .strict(),
  })
  .strict();

/**
 * Rank of an effect when several target the same cell property: the higher priority wins, ties
 * go to the lower node ID. Absent: 0.
 */
export const EffectPriority = z.int();

/**
 * Declares a style effect on a cell. It applies when every input is present (not Empty) and none
 * is the boolean false, so a condition can be wired to any input; without inputs it always applies.
 */
export const SetStyleNode = z
  .object({
    ...nodeBase,
    kind: z.literal('setStyle'),
    config: z
      .object({ target: CellReference, style: CellStyle, priority: EffectPriority.optional() })
      .strict(),
  })
  .strict();

/** Declares an effect that sends this node's `value` input (when not Empty) to another cell. */
export const SendToCellNode = z
  .object({
    ...nodeBase,
    kind: z.literal('sendToCell'),
    config: z.object({ target: CellReference, priority: EffectPriority.optional() }).strict(),
  })
  .strict();

/** A version of a custom block: 1, 2, 3… in the order they were saved. */
export const CustomBlockVersionNumber = z.int().min(1);

/**
 * Uses a saved custom block (reusable subgraph) by ID, at one version: a cell keeps the version
 * it uses until it is upgraded. Absent `version`: version 1 (nodes saved before versions).
 */
export const CustomBlockNode = z
  .object({
    ...nodeBase,
    kind: z.literal('customBlock'),
    config: z
      .object({ blockId: CustomBlockId, version: CustomBlockVersionNumber.optional() })
      .strict(),
  })
  .strict();

/** A note on the canvas. Has no effect on evaluation. */
export const CommentNode = z
  .object({
    ...nodeBase,
    kind: z.literal('comment'),
    config: z.object({ text: z.string() }).strict(),
  })
  .strict();

export const SchemaNode = z.discriminatedUnion('kind', [
  ConstantNode,
  CellRefNode,
  LogicNode,
  SwitchNode,
  MathNode,
  AggregateNode,
  ConvertNode,
  IfEmptyNode,
  ClockNode,
  RepeatNode,
  MapNode,
  HttpGetNode,
  NotifyNode,
  SetStyleNode,
  SendToCellNode,
  CustomBlockNode,
  CommentNode,
  BodyInputNode,
]);
export type SchemaNode = z.infer<typeof SchemaNode>;
export type NodeKind = SchemaNode['kind'];

/** The node graph inside a cell (or inside a repeat / map body) that computes a value. */
export const CellSchema = z
  .object({
    schemaVersion: z.literal(CELL_SCHEMA_VERSION),
    get nodes(): z.ZodArray<typeof SchemaNode> {
      return z.array(SchemaNode).max(maxNodesPerSchema);
    },
    edges: z.array(Edge),
  })
  .strict();
export type CellSchema = z.infer<typeof CellSchema>;
