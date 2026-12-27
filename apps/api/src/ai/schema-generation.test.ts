import {
  AiSchemaProblem,
  GenerateSchemaRequest,
  maxAiProblemPathChars,
  type CellSchema,
  type Workbook,
} from '@livetables/contracts';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import {
  checkCandidate,
  parseAnswerJson,
  referableCells,
  targetSiteOf,
  type TargetSite,
} from './schema-generation.js';

const AT = '2026-01-01T00:00:00.000Z';
/** The empty Quantity cell of the Order table's fourth row: no cell is stored there. */
const REQUEST = GenerateSchemaRequest.parse({
  tableId: 'order',
  rowId: 'order-r4',
  columnId: 'order-quantity',
  description: 'Twice the quantity of row 3',
});

/** The request with another position. */
const requestAt = (change: Record<string, string>) =>
  GenerateSchemaRequest.parse({ ...REQUEST, ...change });

const node = (id: string, kind: string, config: unknown) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config,
});
const ref = (id: string, cellId: string) =>
  node(id, 'cellRef', { ref: { kind: 'cell', id: cellId, label: cellId } });
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
/** `source` times 2. */
const doubled = (source: unknown, extraEdges: unknown[] = []) => ({
  schemaVersion: 1,
  nodes: [
    source,
    node('two', 'constant', { value: { type: 'number', value: '2' } }),
    node('times', 'math', { op: 'multiply' }),
  ],
  edges: [
    edge('q', 'value', 'times', 'left'),
    edge('two', 'value', 'times', 'right'),
    ...extraEdges,
  ],
});

const siteOf = (workbook: Workbook = SEED_WORKBOOK, request = REQUEST): TargetSite => {
  const site = targetSiteOf(workbook, request);
  if (site === null) throw new Error('no target');
  return site;
};

const check = (answer: unknown, truncated = false, request = REQUEST) =>
  checkCandidate(
    typeof answer === 'string' ? answer : JSON.stringify(answer),
    truncated,
    SEED_WORKBOOK,
    request,
    siteOf(SEED_WORKBOOK, request),
    AT,
  );

const problemsOf = (result: ReturnType<typeof check>) => {
  if (result.ok) throw new Error('expected problems');
  for (const { problem } of result.diagnosed) AiSchemaProblem.parse(problem);
  return result.diagnosed.map(({ problem }) => problem);
};

describe('targetSiteOf and referableCells', () => {
  it('describes the target by names and type, and finds a stored cell and its schema', () => {
    expect(siteOf().target).toEqual({
      table: 'Order',
      column: 'Quantity',
      columnType: 'number',
      row: 'row 4',
      hasSchema: false,
    });
    expect(siteOf().cellId).toBeUndefined();
    const total = siteOf(SEED_WORKBOOK, requestAt({ columnId: 'order-total' }));
    expect(total.cellId).toBe('order-total-4');
    expect(total.target.hasSchema).toBe(true);
    expect(total.currentSchema?.nodes.length).toBeGreaterThan(0);
  });

  it('is null for a table, row or column that does not exist', () => {
    for (const change of [{ tableId: 'gone' }, { rowId: 'gone' }, { columnId: 'prices-item' }]) {
      expect(targetSiteOf(SEED_WORKBOOK, requestAt(change))).toBeNull();
    }
  });

  it('lists other stored cells with IDs, labels and types, never values or the target', () => {
    const site = siteOf(SEED_WORKBOOK, requestAt({ columnId: 'order-total' }));
    const cells = referableCells(SEED_WORKBOOK, site);
    expect(cells[0]).toEqual({ id: 'order-item-1', label: 'Order.Item, row 1', type: 'text' });
    expect(cells.map((cell) => cell.id)).not.toContain('order-total-4');
    expect(cells.map((cell) => cell.id)).toContain('prices-unit-2');
    const text = JSON.stringify(cells);
    for (const value of ['Coffee', 'Tea', 'Cake', '3.5', '2.75']) expect(text).not.toContain(value);
  });
});

describe('parseAnswerJson', () => {
  it('reads plain JSON and a fenced block, and nothing else', () => {
    expect(parseAnswerJson(' {"a":1} ')).toEqual({ value: { a: 1 } });
    expect(parseAnswerJson('```json\n{"a":1}\n```')).toEqual({ value: { a: 1 } });
    expect(parseAnswerJson('```\n[1]\n```')).toEqual({ value: [1] });
    expect(parseAnswerJson('Here is the schema: {"a":1}')).toBeUndefined();
    expect(parseAnswerJson('{"a":')).toBeUndefined();
  });
});

describe('checkCandidate', () => {
  it('passes a schema that reads an existing number cell into math', () => {
    const result = check(doubled(ref('q', 'order-quantity-3')));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.schema.nodes.map((n) => n.id)).toEqual(['q', 'two', 'times']);
  });

  it('reports text that is not JSON, and a cut answer as truncated', () => {
    expect(problemsOf(check('I would use a math node.'))).toEqual([
      { stage: 'json', code: 'notJson' },
    ]);
    expect(problemsOf(check('{"schemaVersion":1,"nodes":[', true))).toEqual([
      { stage: 'json', code: 'truncated' },
    ]);
  });

  it('reports contract problems with a safe path and the issue code', () => {
    const problems = problemsOf(check({ schemaVersion: 2, nodes: [], edges: [], extra: 1 }));
    expect(problems).toContainEqual({
      stage: 'contract',
      code: 'invalidSchema',
      path: 'schemaVersion',
      detail: 'invalid_value',
    });
    expect(problems.every((p) => p.stage === 'contract')).toBe(true);
    const odd = problemsOf(check({ schemaVersion: 1, nodes: [{ 'bad key <x>': 1 }], edges: [] }));
    for (const problem of odd) {
      expect(problem.path ?? '').toMatch(/^[A-Za-z0-9_.?/-]*$/);
      expect((problem.path ?? '').length).toBeLessThanOrEqual(maxAiProblemPathChars);
    }
  });

  it('refuses an empty schema', () => {
    expect(problemsOf(check({ schemaVersion: 1, nodes: [], edges: [] }))).toEqual([
      { stage: 'contract', code: 'emptySchema' },
    ]);
  });

  it('reports a type mismatch with both nodes and the types, and hints the model', () => {
    const result = check(doubled(ref('q', 'order-item-1')));
    expect(problemsOf(result)).toEqual([
      {
        stage: 'engine',
        code: 'typeMismatch',
        nodeIds: ['q', 'times'],
        detail: expect.stringMatching(/^text>/) as unknown,
      },
    ]);
    if (!result.ok) expect(result.diagnosed[0]?.hint).toContain('accepts only');
  });

  it('reports a node cycle and an unknown port with the ports the node has', () => {
    const cyclic = check({
      schemaVersion: 1,
      nodes: [node('a', 'math', { op: 'add' }), node('b', 'math', { op: 'add' })],
      edges: [edge('a', 'value', 'b', 'left'), edge('b', 'value', 'a', 'left')],
    });
    expect(problemsOf(cyclic).map((p) => p.code)).toContain('nodeCycle');
    const port = check({
      schemaVersion: 1,
      nodes: [ref('q', 'order-quantity-3'), node('times', 'math', { op: 'multiply' })],
      edges: [edge('q', 'value', 'times', 'factor')],
    });
    expect(problemsOf(port)).toContainEqual({
      stage: 'engine',
      code: 'invalidStructure',
      nodeIds: ['times'],
      detail: 'unknownPort:factor',
    });
    if (!port.ok) {
      expect(port.diagnosed.find((d) => d.problem.code === 'invalidStructure')?.hint).toContain(
        'input ports [left, right]',
      );
    }
  });

  it('reports a reference to a cell that does not exist', () => {
    expect(problemsOf(check(doubled(ref('q', 'no-such-cell'))))).toContainEqual({
      stage: 'engine',
      code: 'brokenReference',
      nodeIds: ['q'],
      detail: 'cell',
    });
  });

  it('reports cells that would read each other in a loop', () => {
    // Order's line total 1 reads quantity 1: making quantity 1 read line total 1 closes a loop.
    const request = requestAt({ rowId: 'order-r1' });
    const looped: unknown = {
      schemaVersion: 1,
      nodes: [ref('t', 'order-total-1')],
      edges: [],
    };
    expect(problemsOf(check(looped, false, request))).toContainEqual({
      stage: 'engine',
      code: 'cellCycle',
    });
  });

  it('checks the whole schema, not only what changed against the stored one', () => {
    const request = requestAt({ columnId: 'order-total' });
    const stored = siteOf(SEED_WORKBOOK, request).currentSchema as CellSchema;
    const broken = { ...stored, edges: [...stored.edges, edge('ghost', 'value', 'x', 'left')] };
    expect(problemsOf(check(broken, false, request)).map((p) => p.code)).toContain(
      'invalidStructure',
    );
  });
});
