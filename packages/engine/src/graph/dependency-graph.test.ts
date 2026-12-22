import { describe, expect, it } from 'vitest';
import {
  UnknownNodeError,
  compareIds,
  createDependencyGraph,
  directDependencies,
  directDependents,
  findCycle,
  hasNode,
  topologicalSort,
  transitiveDependencies,
  transitiveDependents,
  type DependencyGraph,
  type GraphEdge,
} from './dependency-graph.js';

type Pair = readonly [from: string, to: string];

const edgesOf = (pairs: readonly Pair[]): GraphEdge[] => pairs.map(([from, to]) => ({ from, to }));

/** Builds a graph that must be valid. */
const graphOf = (nodes: readonly string[], pairs: readonly Pair[] = []): DependencyGraph => {
  const result = createDependencyGraph(nodes, edgesOf(pairs));
  if (!result.ok) throw new Error(`invalid test graph: ${JSON.stringify(result.errors)}`);
  return result.graph;
};

/** Deterministic pseudo-random numbers for generated test graphs (no Math.random). */
const seededRandom = (seed: number) => {
  let state = seed >>> 0;
  return (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
};

const shuffled = <T>(items: readonly T[], random: () => number): T[] => {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
};

interface RandomGraph {
  readonly nodes: string[];
  readonly pairs: Pair[];
}

/** Random graph; with `acyclic`, edges only go from a lower to a higher index. */
const randomGraph = (random: () => number, size: number, density: number, acyclic: boolean) => {
  // Two-digit IDs keep string order equal to numeric order; shuffled so ID order != index order.
  const ids = shuffled(
    Array.from({ length: size }, (_, i) => `n${String(i).padStart(2, '0')}`),
    random,
  );
  const pairs: Pair[] = [];
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j < size; j += 1) {
      if (acyclic && j <= i) continue;
      if (random() < density) pairs.push([ids[i] as string, ids[j] as string]);
    }
  }
  return { nodes: ids, pairs } satisfies RandomGraph;
};

/** Every permutation of `items` (small inputs only). */
const permutations = (items: readonly string[]): string[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );

const respectsEdges = (order: readonly string[], pairs: readonly Pair[]): boolean => {
  const position = new Map(order.map((id, index) => [id, index]));
  return pairs.every(([from, to]) => (position.get(from) ?? -1) < (position.get(to) ?? -1));
};

/** Reachability by brute force (Floyd–Warshall style closure). */
const closure = (nodes: readonly string[], pairs: readonly Pair[]) => {
  const reach = new Map(nodes.map((id) => [id, new Set<string>()]));
  for (const [from, to] of pairs) reach.get(from)?.add(to);
  for (const k of nodes) {
    for (const i of nodes) {
      if (reach.get(i)?.has(k)) for (const j of reach.get(k) ?? []) reach.get(i)?.add(j);
    }
  }
  return reach;
};

/** Checks that `cycle` is a real, simple, closed, canonical cycle of the graph. */
const expectValidCycle = (cycle: readonly string[], pairs: readonly Pair[]) => {
  const edgeSet = new Set(pairs.map(([from, to]) => `${from}->${to}`));
  expect(cycle.length).toBeGreaterThanOrEqual(2);
  expect(cycle[0]).toBe(cycle[cycle.length - 1]);
  const open = cycle.slice(0, -1);
  expect(new Set(open).size).toBe(open.length);
  expect(open[0]).toBe([...open].sort(compareIds)[0]);
  for (let i = 0; i + 1 < cycle.length; i += 1) {
    expect(edgeSet.has(`${String(cycle[i])}->${String(cycle[i + 1])}`)).toBe(true);
  }
};

describe('createDependencyGraph', () => {
  it('sorts nodes, merges duplicate edges and lists direct neighbours by ID', () => {
    const graph = graphOf(
      ['c', 'a', 'b'],
      [
        ['a', 'c'],
        ['a', 'b'],
        ['a', 'c'],
        ['b', 'c'],
      ],
    );
    expect(graph.nodes).toEqual(['a', 'b', 'c']);
    expect(graph.edges).toEqual(
      edgesOf([
        ['a', 'b'],
        ['a', 'c'],
        ['b', 'c'],
      ]),
    );
    expect(directDependents(graph, 'a')).toEqual(['b', 'c']);
    expect(directDependencies(graph, 'c')).toEqual(['a', 'b']);
    expect(directDependencies(graph, 'a')).toEqual([]);
    expect(hasNode(graph, 'b')).toBe(true);
    expect(hasNode(graph, 'z')).toBe(false);
  });

  it('accepts an empty graph', () => {
    const graph = graphOf([]);
    expect(graph.nodes).toEqual([]);
    expect(topologicalSort(graph)).toEqual({ ok: true, order: [] });
    expect(findCycle(graph)).toBeUndefined();
  });

  it('lists every problem in input order', () => {
    const result = createDependencyGraph(
      ['a', 'b', 'a', 'b'],
      edgesOf([
        ['a', 'x'],
        ['y', 'b'],
        ['z', 'z'],
        ['a', 'b'],
      ]),
    );
    expect(result).toEqual({
      ok: false,
      errors: [
        { code: 'duplicateNode', id: 'a' },
        { code: 'duplicateNode', id: 'b' },
        { code: 'unknownNode', id: 'x', edge: { from: 'a', to: 'x' } },
        { code: 'unknownNode', id: 'y', edge: { from: 'y', to: 'b' } },
        { code: 'unknownNode', id: 'z', edge: { from: 'z', to: 'z' } },
      ],
    });
  });

  it('returns frozen data and does not keep references to the input', () => {
    const nodes = ['b', 'a'];
    const edges = edgesOf([['a', 'b']]);
    const result = createDependencyGraph(nodes, edges);
    if (!result.ok) throw new Error('expected a valid graph');
    const { graph } = result;
    nodes.push('c');
    (edges[0] as { from: string }).from = 'b';
    expect(graph.nodes).toEqual(['a', 'b']);
    expect(graph.edges).toEqual(edgesOf([['a', 'b']]));
    expect(Object.isFrozen(graph)).toBe(true);
    expect(Object.isFrozen(graph.nodes)).toBe(true);
    expect(Object.isFrozen(graph.edges[0])).toBe(true);
    expect(Object.isFrozen(directDependents(graph, 'a'))).toBe(true);
  });

  it('keeps branded ID types', () => {
    type CellKey = string & { readonly __brand: 'CellKey' };
    const a = 'a' as CellKey;
    const b = 'b' as CellKey;
    const result = createDependencyGraph<CellKey>([a, b], [{ from: a, to: b }]);
    if (!result.ok) throw new Error('expected a valid graph');
    const sorted = topologicalSort(result.graph);
    const order: readonly CellKey[] = sorted.ok ? sorted.order : [];
    expect(order).toEqual([a, b]);
    expect(transitiveDependents(result.graph, a)).toEqual([b]);
  });
});

describe('topologicalSort', () => {
  const cases: readonly (readonly [
    name: string,
    nodes: string[],
    pairs: Pair[],
    order: string[],
  ])[] = [
    ['no edges: plain ID order', ['c', 'a', 'b'], [], ['a', 'b', 'c']],
    [
      'a chain against ID order',
      ['a', 'b', 'c'],
      [
        ['c', 'b'],
        ['b', 'a'],
      ],
      ['c', 'b', 'a'],
    ],
    [
      'ties broken by the smallest ready ID',
      ['a', 'b', 'c', 'd', 'e'],
      [
        ['e', 'a'],
        ['d', 'b'],
      ],
      ['c', 'd', 'b', 'e', 'a'],
    ],
    [
      'diamond',
      ['top', 'left', 'right', 'bottom'],
      [
        ['top', 'left'],
        ['top', 'right'],
        ['left', 'bottom'],
        ['right', 'bottom'],
      ],
      ['top', 'left', 'right', 'bottom'],
    ],
    [
      'code unit order, not locale order',
      ['b', 'B', 'a', 'A', '10', '9'],
      [],
      ['10', '9', 'A', 'B', 'a', 'b'],
    ],
  ];

  it.each(cases)('%s', (_name, nodes, pairs, order) => {
    expect(topologicalSort(graphOf(nodes, pairs))).toEqual({ ok: true, order });
  });

  it('fails with the exact cycle', () => {
    const graph = graphOf(
      ['a', 'b', 'c', 'd', 'e'],
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['d', 'b'],
        ['d', 'e'],
      ],
    );
    expect(topologicalSort(graph)).toEqual({ ok: false, cycle: ['b', 'c', 'd', 'b'] });
  });

  it('is the lexicographically smallest valid order (checked by brute force)', () => {
    const random = seededRandom(7);
    for (let round = 0; round < 60; round += 1) {
      const { nodes, pairs } = randomGraph(random, 1 + (round % 6), 0.35, true);
      const best = permutations([...nodes].sort(compareIds)).find((order) =>
        respectsEdges(order, pairs),
      );
      expect(topologicalSort(graphOf(nodes, pairs))).toEqual({ ok: true, order: best });
    }
  });

  it('does not depend on input order', () => {
    const random = seededRandom(11);
    for (let round = 0; round < 40; round += 1) {
      const { nodes, pairs } = randomGraph(random, 12, 0.2, round % 2 === 0);
      const expected = topologicalSort(graphOf(nodes, pairs));
      const again = topologicalSort(graphOf(shuffled(nodes, random), shuffled(pairs, random)));
      expect(again).toEqual(expected);
    }
  });

  it('handles long chains without deep recursion', () => {
    const size = 50_000;
    const nodes = Array.from({ length: size }, (_, i) => `n${String(i).padStart(6, '0')}`);
    const pairs: Pair[] = nodes.slice(1).map((id, i) => [nodes[i] as string, id]);
    const graph = graphOf(nodes, pairs);
    const result = topologicalSort(graph);
    expect(result.ok && result.order).toEqual(nodes);
    expect(findCycle(graph)).toBeUndefined();
    expect(transitiveDependents(graph, nodes[0] as string)).toHaveLength(size - 1);

    const looped = graphOf(nodes, [...pairs, [nodes[size - 1] as string, nodes[0] as string]]);
    expect(findCycle(looped)).toEqual([...nodes, nodes[0]]);
  });
});

describe('findCycle', () => {
  const cases: readonly (readonly [
    name: string,
    nodes: string[],
    pairs: Pair[],
    cycle: string[] | undefined,
  ])[] = [
    [
      'acyclic',
      ['a', 'b', 'c'],
      [
        ['a', 'b'],
        ['a', 'c'],
        ['b', 'c'],
      ],
      undefined,
    ],
    [
      'self-dependency',
      ['a', 'b'],
      [
        ['a', 'b'],
        ['b', 'b'],
      ],
      ['b', 'b'],
    ],
    [
      'two nodes',
      ['a', 'b'],
      [
        ['a', 'b'],
        ['b', 'a'],
      ],
      ['a', 'b', 'a'],
    ],
    [
      'rotated to start at the smallest ID, direction kept',
      ['x', 'y', 'z', 'm'],
      [
        ['m', 'z'],
        ['z', 'x'],
        ['x', 'y'],
        ['y', 'z'],
      ],
      ['x', 'y', 'z', 'x'],
    ],
    [
      'first cycle in ID order of the search',
      ['a', 'b', 'c', 'd'],
      [
        ['c', 'd'],
        ['d', 'c'],
        ['a', 'b'],
        ['b', 'a'],
      ],
      ['a', 'b', 'a'],
    ],
    [
      'cycle behind an acyclic prefix',
      ['a', 'b', 'c', 'd'],
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['d', 'c'],
      ],
      ['c', 'd', 'c'],
    ],
  ];

  it.each(cases)('%s', (_name, nodes, pairs, cycle) => {
    expect(findCycle(graphOf(nodes, pairs))).toEqual(cycle);
  });

  it('finds a real cycle exactly when the graph is not a DAG (random graphs)', () => {
    const random = seededRandom(23);
    for (let round = 0; round < 200; round += 1) {
      const { nodes, pairs } = randomGraph(random, 2 + (round % 9), 0.18, false);
      const reach = closure(nodes, pairs);
      const hasCycle = nodes.some((id) => reach.get(id)?.has(id));
      const graph = graphOf(nodes, pairs);
      const cycle = findCycle(graph);
      const sorted = topologicalSort(graph);

      expect(cycle !== undefined).toBe(hasCycle);
      expect(sorted.ok).toBe(!hasCycle);
      if (cycle !== undefined) expectValidCycle(cycle, pairs);
      if (!sorted.ok) expect(sorted.cycle).toEqual(cycle);
      if (sorted.ok) expect(respectsEdges(sorted.order, pairs)).toBe(true);
    }
  });
});

describe('transitive dependents and dependencies', () => {
  //   a → b → d
  //   a → c → d → e      f (isolated)
  const graph = graphOf(
    ['a', 'b', 'c', 'd', 'e', 'f'],
    [
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'd'],
      ['c', 'd'],
      ['d', 'e'],
    ],
  );

  it.each([
    ['a', ['b', 'c', 'd', 'e']],
    ['c', ['d', 'e']],
    ['e', []],
    ['f', []],
  ] as const)('dependents of %s', (id, expected) => {
    expect(transitiveDependents(graph, id)).toEqual(expected);
  });

  it.each([
    ['e', ['a', 'b', 'c', 'd']],
    ['d', ['a', 'b', 'c']],
    ['a', []],
    ['f', []],
  ] as const)('dependencies of %s', (id, expected) => {
    expect(transitiveDependencies(graph, id)).toEqual(expected);
  });

  it('accepts several start nodes and never returns a start node', () => {
    expect(transitiveDependents(graph, ['b', 'c'])).toEqual(['d', 'e']);
    expect(transitiveDependents(graph, ['a', 'd'])).toEqual(['b', 'c', 'e']);
    expect(transitiveDependencies(graph, ['b', 'e'])).toEqual(['a', 'c', 'd']);
    expect(transitiveDependents(graph, [])).toEqual([]);
  });

  it('terminates on cycles and excludes the start node', () => {
    const cyclic = graphOf(
      ['a', 'b', 'c'],
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'a'],
      ],
    );
    expect(transitiveDependents(cyclic, 'a')).toEqual(['b', 'c']);
    expect(transitiveDependencies(cyclic, 'a')).toEqual(['b', 'c']);
  });

  it('matches brute-force reachability (random graphs)', () => {
    const random = seededRandom(31);
    for (let round = 0; round < 100; round += 1) {
      const { nodes, pairs } = randomGraph(random, 2 + (round % 10), 0.2, round % 3 !== 0);
      const reach = closure(nodes, pairs);
      const graph = graphOf(nodes, pairs);
      for (const id of nodes) {
        const down = [...(reach.get(id) ?? [])].filter((other) => other !== id).sort(compareIds);
        const up = nodes
          .filter((other) => other !== id && reach.get(other)?.has(id))
          .sort(compareIds);
        expect(transitiveDependents(graph, id)).toEqual(down);
        expect(transitiveDependencies(graph, id)).toEqual(up);
      }
    }
  });

  it('throws UnknownNodeError for a node that is not in the graph', () => {
    expect(() => transitiveDependents(graph, 'zz')).toThrow(UnknownNodeError);
    expect(() => transitiveDependencies(graph, ['a', 'zz'])).toThrow(UnknownNodeError);
    expect(() => directDependents(graph, 'zz')).toThrow(UnknownNodeError);
    expect(() => directDependencies(graph, 'zz')).toThrow('"zz"');
  });
});
