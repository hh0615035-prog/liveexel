import { z } from 'zod';
import { CustomBlockId, MemberId, NodeId, SecretRef } from './ids.js';
import {
  maxNameLength,
  maxNodesPerSchema,
  maxNotifyMessageLength,
  maxRepeatIterations,
} from './limits.js';
import { CellReference } from './reference.js';
import { CellStyle } from './style.js';
import { CellValue, ValueKind } from './values.js';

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
export const LogicNode = z
  .object({
    ...nodeBase,
    kind: z.literal('logic'),
    config: z.object({ op: LogicOperator }).strict(),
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
]);
export const MathNode = z
  .object({
    ...nodeBase,
    kind: z.literal('math'),
    config: z.object({ op: MathOperator }).strict(),
  })
  .strict();

export const ConvertNode = z
  .object({
    ...nodeBase,
    kind: z.literal('convert'),
    config: z.object({ to: ValueKind.exclude(['empty']) }).strict(),
  })
  .strict();

/** Runs its body a fixed number of times (bounded by `maxRepeatIterations`). */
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

/** Runs its body once per item of an input array (bounded by `maxRepeatIterations`). */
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
      })
      .strict(),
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

/** Declares a style effect on another cell. */
export const SetStyleNode = z
  .object({
    ...nodeBase,
    kind: z.literal('setStyle'),
    config: z.object({ target: CellReference, style: CellStyle }).strict(),
  })
  .strict();

/** Declares an effect that sends this node's input value to another cell. */
export const SendToCellNode = z
  .object({
    ...nodeBase,
    kind: z.literal('sendToCell'),
    config: z.object({ target: CellReference }).strict(),
  })
  .strict();

/** Uses a saved custom block (reusable subgraph) by ID. */
export const CustomBlockNode = z
  .object({
    ...nodeBase,
    kind: z.literal('customBlock'),
    config: z.object({ blockId: CustomBlockId }).strict(),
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
  MathNode,
  ConvertNode,
  RepeatNode,
  MapNode,
  HttpGetNode,
  NotifyNode,
  SetStyleNode,
  SendToCellNode,
  CustomBlockNode,
  CommentNode,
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
