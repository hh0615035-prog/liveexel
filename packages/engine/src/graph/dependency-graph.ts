// Dependency graph over stable IDs (cells of a workbook, nodes of a schema). Pure: no I/O, no
// clock, no randomness, no global state. Every result is deterministic: it depends only on the
// set of nodes and edges, never on their input order, and ties are broken by ID.
import { IdMinHeap, compareIds } from './min-heap.js';

export { compareIds } from './min-heap.js';

/**
 * A dependency between two nodes: `to` depends on `from` (a value flows from `from` to `to`),
 * so `from` comes first in topological order.
 */
export interface GraphEdge<Id extends string = string> {
  readonly from: Id;
  readonly to: Id;
}

/** An immutable, validated dependency graph. Build it with `createDependencyGraph`. */
export interface DependencyGraph<Id extends string = string> {
  /** Every node, sorted by ID. */
  readonly nodes: readonly Id[];
  /** Every distinct edge, sorted by `from`, then `to`. */
  readonly edges: readonly GraphEdge<Id>[];
  /** Direct dependents of each node (targets of its outgoing edges), sorted by ID. */
  readonly dependents: ReadonlyMap<Id, readonly Id[]>;
  /** Direct dependencies of each node (sources of its incoming edges), sorted by ID. */
  readonly dependencies: ReadonlyMap<Id, readonly Id[]>;
}

/** Why a graph could not be built. */
export type GraphBuildError<Id extends string = string> =
  | { readonly code: 'duplicateNode'; readonly id: Id }
  | { readonly code: 'unknownNode'; readonly id: Id; readonly edge: GraphEdge<Id> };

export type GraphBuildResult<Id extends string = string> =
  | { readonly ok: true; readonly graph: DependencyGraph<Id> }
  | { readonly ok: false; readonly errors: readonly GraphBuildError<Id>[] };

export type TopologicalSortResult<Id extends string = string> =
  | { readonly ok: true; readonly order: readonly Id[] }
  | { readonly ok: false; readonly cycle: readonly Id[] };

/** Thrown when a query names a node that is not in the graph (a programming error). */
export class UnknownNodeError extends Error {
  override readonly name = 'UnknownNodeError';
  readonly id: string;

  constructor(id: string) {
    super(`Node ${JSON.stringify(id)} is not in the graph`);
    this.id = id;
  }
}

const sortedIds = <Id extends string>(ids: Iterable<Id>): Id[] => [...ids].sort(compareIds);

/**
 * Builds a graph from nodes and edges. Duplicate edges are merged; a self-edge is kept (it is a
 * cycle of one node). Fails, listing every problem in input order, when a node ID repeats or an
 * edge names a node that is not in `nodes`.
 */
export const createDependencyGraph = <Id extends string>(
  nodes: readonly Id[],
  edges: readonly GraphEdge<Id>[],
): GraphBuildResult<Id> => {
  const errors: GraphBuildError<Id>[] = [];
  const dependentSets = new Map<Id, Set<Id>>();
  const dependencySets = new Map<Id, Set<Id>>();

  for (const id of nodes) {
    if (dependentSets.has(id)) {
      errors.push({ code: 'duplicateNode', id });
      continue;
    }
    dependentSets.set(id, new Set());
    dependencySets.set(id, new Set());
  }

  for (const edge of edges) {
    const fromDependents = dependentSets.get(edge.from);
    const toDependencies = dependencySets.get(edge.to);
    if (fromDependents === undefined) errors.push({ code: 'unknownNode', id: edge.from, edge });
    if (toDependencies === undefined && edge.to !== edge.from) {
      errors.push({ code: 'unknownNode', id: edge.to, edge });
    }
    if (fromDependents === undefined || toDependencies === undefined) continue;
    fromDependents.add(edge.to);
    toDependencies.add(edge.from);
  }

  if (errors.length > 0) return { ok: false, errors };

  const sortedNodes = sortedIds(dependentSets.keys());
  const dependents = new Map<Id, readonly Id[]>();
  const dependencies = new Map<Id, readonly Id[]>();
  const sortedEdges: GraphEdge<Id>[] = [];
  for (const id of sortedNodes) {
    const out = Object.freeze(sortedIds(dependentSets.get(id) ?? []));
    dependents.set(id, out);
    dependencies.set(id, Object.freeze(sortedIds(dependencySets.get(id) ?? [])));
    for (const to of out) sortedEdges.push(Object.freeze({ from: id, to }));
  }

  return {
    ok: true,
    graph: Object.freeze({
      nodes: Object.freeze(sortedNodes),
      edges: Object.freeze(sortedEdges),
      dependents,
      dependencies,
    }),
  };
};

const neighbours = <Id extends string>(
  adjacency: ReadonlyMap<Id, readonly Id[]>,
  id: Id,
): readonly Id[] => {
  const list = adjacency.get(id);
  if (list === undefined) throw new UnknownNodeError(id);
  return list;
};

/** Whether `id` is a node of `graph`. */
export const hasNode = <Id extends string>(graph: DependencyGraph<Id>, id: string): id is Id =>
  graph.dependents.has(id as Id);

/** Direct dependents of `id`, sorted by ID. Throws `UnknownNodeError` for an unknown node. */
export const directDependents = <Id extends string>(
  graph: DependencyGraph<Id>,
  id: Id,
): readonly Id[] => neighbours(graph.dependents, id);

/** Direct dependencies of `id`, sorted by ID. Throws `UnknownNodeError` for an unknown node. */
export const directDependencies = <Id extends string>(
  graph: DependencyGraph<Id>,
  id: Id,
): readonly Id[] => neighbours(graph.dependencies, id);

/**
 * Rotates a cycle (each ID depends on the one before it, the first on the last) so it starts at
 * its smallest ID, then closes it by repeating that ID at the end: `[a, b, c, a]`.
 */
const canonicalCycle = <Id extends string>(open: readonly Id[]): Id[] => {
  let start = 0;
  open.forEach((id, index) => {
    if (compareIds(id, open[start] as Id) < 0) start = index;
  });
  const rotated = [...open.slice(start), ...open.slice(0, start)];
  return [...rotated, rotated[0] as Id];
};

const UNVISITED = 0;
const ON_PATH = 1;
const DONE = 2;
type VisitState = typeof UNVISITED | typeof ON_PATH | typeof DONE;

/**
 * Finds one cycle, or returns `undefined` when the graph is acyclic. The cycle is the exact path
 * of dependencies, closed: `[a, b, c, a]` means b depends on a, c on b, and a on c. It starts and
 * ends at its smallest ID; a self-dependency is `[a, a]`. The same graph always yields the same
 * cycle: the search visits nodes and edges in ID order. Iterative, so deep graphs cannot
 * overflow the call stack.
 */
export const findCycle = <Id extends string>(
  graph: DependencyGraph<Id>,
): readonly Id[] | undefined => {
  const state = new Map<Id, VisitState>();
  for (const root of graph.nodes) {
    if ((state.get(root) ?? UNVISITED) !== UNVISITED) continue;

    const path: Id[] = [root];
    const nextEdge: number[] = [0];
    const pathIndex = new Map<Id, number>([[root, 0]]);
    state.set(root, ON_PATH);

    while (path.length > 0) {
      const depth = path.length - 1;
      const current = path[depth] as Id;
      const out = neighbours(graph.dependents, current);
      const edgeIndex = nextEdge[depth] ?? 0;

      if (edgeIndex >= out.length) {
        state.set(current, DONE);
        pathIndex.delete(current);
        path.pop();
        nextEdge.pop();
        continue;
      }

      nextEdge[depth] = edgeIndex + 1;
      const next = out[edgeIndex] as Id;
      const nextState = state.get(next) ?? UNVISITED;
      if (nextState === ON_PATH) {
        return canonicalCycle(path.slice(pathIndex.get(next) ?? 0));
      }
      if (nextState === UNVISITED) {
        state.set(next, ON_PATH);
        pathIndex.set(next, path.length);
        path.push(next);
        nextEdge.push(0);
      }
    }
  }
  return undefined;
};

/**
 * Orders the nodes so every node comes after all of its dependencies. Among nodes that are ready
 * at the same time, the smallest ID comes first, so the order is the lexicographically smallest
 * valid one and is stable across runs. Fails with the exact cycle (see `findCycle`) when the
 * graph is not a DAG. O((V + E) log V).
 */
export const topologicalSort = <Id extends string>(
  graph: DependencyGraph<Id>,
): TopologicalSortResult<Id> => {
  const remaining = new Map<Id, number>();
  const ready = new IdMinHeap<Id>();
  for (const id of graph.nodes) {
    const count = neighbours(graph.dependencies, id).length;
    remaining.set(id, count);
    if (count === 0) ready.push(id);
  }

  const order: Id[] = [];
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    order.push(id);
    for (const dependent of neighbours(graph.dependents, id)) {
      const left = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, left);
      if (left === 0) ready.push(dependent);
    }
  }

  if (order.length === graph.nodes.length) return { ok: true, order };
  const cycle = findCycle(graph);
  // Unreachable: nodes left unsorted always lie on or behind a cycle.
  if (cycle === undefined) throw new Error('topologicalSort: unsorted nodes but no cycle');
  return { ok: false, cycle };
};

const reachable = <Id extends string>(
  adjacency: ReadonlyMap<Id, readonly Id[]>,
  start: Id | readonly Id[],
): readonly Id[] => {
  const starts: readonly Id[] = typeof start === 'string' ? [start] : start;
  const startSet = new Set<Id>();
  for (const id of starts) {
    neighbours(adjacency, id);
    startSet.add(id);
  }

  const seen = new Set<Id>(startSet);
  const found: Id[] = [];
  const queue: Id[] = [...startSet];
  for (let head = 0; head < queue.length; head += 1) {
    for (const next of neighbours(adjacency, queue[head] as Id)) {
      if (seen.has(next)) continue;
      seen.add(next);
      found.push(next);
      queue.push(next);
    }
  }
  return found.sort(compareIds);
};

/**
 * Every node that depends on `start` directly or indirectly (what must recompute when `start`
 * changes), sorted by ID. Accepts one ID or several; the start nodes themselves are never in the
 * result, even on a cycle. Throws `UnknownNodeError` for an unknown node.
 */
export const transitiveDependents = <Id extends string>(
  graph: DependencyGraph<Id>,
  start: Id | readonly Id[],
): readonly Id[] => reachable(graph.dependents, start);

/**
 * Every node that `start` depends on directly or indirectly, sorted by ID. Accepts one ID or
 * several; the start nodes themselves are never in the result, even on a cycle. Throws
 * `UnknownNodeError` for an unknown node.
 */
export const transitiveDependencies = <Id extends string>(
  graph: DependencyGraph<Id>,
  start: Id | readonly Id[],
): readonly Id[] => reachable(graph.dependencies, start);
