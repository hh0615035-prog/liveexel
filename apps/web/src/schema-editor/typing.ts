// Typed ports in the editor: what each port makes or accepts (the engine's own reading), and
// whether a connection fits. A connection whose types cannot meet is refused; when a convert block
// would fix it, the editor offers to insert one between the two ports.
import { SchemaNode, type CellSchema, type Edge, type Workbook } from '@livetables/contracts';
import {
  cellTypesOf,
  portConflict,
  schemaPortTypes,
  type PortConflict,
  type PortTypes,
  type SchemaPortTypes,
} from '@livetables/engine';
import type { Translate } from '../i18n/translate.js';
import { TYPE_LABELS } from '../table/describe.js';
import {
  addNode,
  connect,
  connectProblem,
  nextNodeId,
  withPorts,
  type ConnectProblem,
} from './graph.js';

/**
 * The port types of a schema in a workbook: cellRef nodes read their cell's column type, custom
 * block nodes the types their version declares.
 */
export const portTypesIn = (schema: CellSchema, workbook: Workbook): SchemaPortTypes =>
  schemaPortTypes(schema, cellTypesOf(workbook), workbook.customBlocks ?? []);

/** Port types in words: "Number or Currency", or "Any". */
export const portTypesLabel = (types: PortTypes, t: Translate, locale: string): string => {
  if (types === 'any' || types.length === 0) return t('schema.type.any');
  const names = types.map((kind) => t(TYPE_LABELS[kind]));
  return new Intl.ListFormat(locale, { type: 'disjunction' }).format(names);
};

/** Why a connection is refused: its structure, or types that cannot meet. */
export type Refusal =
  | { readonly kind: 'structure'; readonly problem: ConnectProblem }
  | { readonly kind: 'type'; readonly edge: Edge; readonly conflict: PortConflict };

export const connectionRefusal = (
  schema: CellSchema,
  edge: Edge,
  types: SchemaPortTypes,
): Refusal | undefined => {
  const problem = connectProblem(schema, edge);
  if (problem !== undefined) return { kind: 'structure', problem };
  const conflict = portConflict(types.output(edge.from), types.input(edge.to));
  return conflict === undefined ? undefined : { kind: 'type', edge, conflict };
};

/** The input's current types accept every type the output makes (or either is `any`). */
export const typesMeet = (schema: CellSchema, edge: Edge, types: SchemaPortTypes): boolean =>
  connectionRefusal(schema, edge, types)?.kind !== 'type';

/**
 * The schema with a convert block between an output and an input: the output feeds the convert
 * block, which feeds the input (replacing what fed it). A currency target is left without a code:
 * the block's form asks for one. Undefined when the schema is full or the ports are not there.
 */
export const insertConvert = (
  schema: CellSchema,
  edge: Edge,
  to: NonNullable<PortConflict['suggestion']>['to'],
): { readonly schema: CellSchema; readonly nodeId: string } | undefined => {
  if (connectProblem(schema, edge) !== undefined) return undefined;
  const nodeId = nextNodeId(schema, 'convert');
  const node = withPorts(
    SchemaNode.parse({
      id: nodeId,
      kind: 'convert',
      kindVersion: 1,
      // Declared ports: what the engine connects to while the block still needs its currency.
      inputs: [{ key: 'value', type: 'any' }],
      outputs: [{ key: 'value', type: to }],
      config: { to },
    }),
  );
  const added = addNode(schema, node);
  if (added === undefined) return undefined;
  const through = { nodeId: node.id, port: 'value' };
  const fed = connect(added, { from: edge.from, to: through });
  return { schema: connect(fed, { from: through, to: edge.to }), nodeId };
};
