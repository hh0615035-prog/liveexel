import {
  CELL_SCHEMA_VERSION,
  CellSchema,
  maxNotifyMessageLength,
  maxRepeatIterations,
  maxSteps,
  type CellValue,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { collectExternalRequests, defaultEvaluationLimits, evaluateSchema } from './evaluate.js';
import type { EvaluationLimits, EvaluationResult, SchemaInputs } from './types.js';

// ---- fixtures ----------------------------------------------------------------------------

const NOW = '2026-12-22T10:00:00Z';
const num = (value: string): CellValue => ({ type: 'number', value });
const text = (value: string): CellValue => ({ type: 'text', value });
const empty: CellValue = { type: 'empty' };
const array = (...items: CellValue[]): CellValue => ({ type: 'array', items });

type Ports = readonly string[];
const node = (id: string, kind: string, config: unknown, inputs: Ports = []) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: inputs.map((key) => ({ key, type: 'any' })),
  outputs: [],
  config,
});
const constant = (id: string, value: CellValue) => node(id, 'constant', { value });
const cellRef = (id: string, cellId: string) =>
  node(id, 'cellRef', { ref: { kind: 'cell', id: cellId, label: cellId } });
const math = (id: string, op: string) => node(id, 'math', { op });
const bodyInput = (id: string, source: string) => node(id, 'bodyInput', { source });
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
/** A schema checked by contracts, so fixtures are always valid data. */
const schemaOf = (nodes: unknown[], edges: unknown[] = []): CellSchema =>
  CellSchema.parse({ schemaVersion: CELL_SCHEMA_VERSION, nodes, edges });

/** A clock that advances `tick` ms per reading. */
const clockOf = (tick = 0) => {
  let now = 1_000;
  return () => (now += tick);
};
const limits = (overrides: Partial<EvaluationLimits> = {}): EvaluationLimits => ({
  ...defaultEvaluationLimits(clockOf()),
  ...overrides,
});
const inputsOf = (cells: Record<string, CellValue> = {}): SchemaInputs => ({ cells, now: NOW });

const evaluate = (
  schema: CellSchema,
  cells: Record<string, CellValue> = {},
  external: Record<string, CellValue> = {},
  overrides: Partial<EvaluationLimits> = {},
): EvaluationResult => evaluateSchema(schema, inputsOf(cells), external, limits(overrides));

/** a + b over two cells. */
const sumOfCells = schemaOf(
  [cellRef('a', 'A1'), cellRef('b', 'B1'), math('sum', 'add')],
  [edge('a', 'value', 'sum', 'left'), edge('b', 'value', 'sum', 'right')],
);

// ---- tests --------------------------------------------------------------------------------

describe('evaluateSchema: values and trace', () => {
  it('computes a value from referenced cells', () => {
    const result = evaluate(sumOfCells, { A1: num('1.5'), B1: num('2') });
    expect(result.value).toEqual(num('3.5'));
    expect(result.errors).toEqual([]);
    expect(result.externalRequests).toEqual([]);
    expect(result.budgetUsed).toEqual({ steps: 3, depth: 0, millis: 0, repeatIterations: 0 });
  });

  it('reads a cell the host did not supply as Empty (and Empty propagates)', () => {
    expect(evaluate(sumOfCells, { A1: num('1') }).value).toEqual(empty);
  });

  it.each(['toString', 'constructor', '__proto__'])(
    'reads only cells the host supplied, even one named %s',
    (cellId) => {
      expect(evaluate(schemaOf([cellRef('c', cellId)])).value).toEqual(empty);
    },
  );

  it('traces every node with its inputs, outputs and order (ties broken by ID)', () => {
    const { trace } = evaluate(sumOfCells, { A1: num('1'), B1: num('2') });
    expect(trace).toEqual([
      {
        order: 0,
        nodeId: 'a',
        kind: 'cellRef',
        scope: [],
        inputs: {},
        outputs: { value: num('1') },
      },
      {
        order: 1,
        nodeId: 'b',
        kind: 'cellRef',
        scope: [],
        inputs: {},
        outputs: { value: num('2') },
      },
      {
        order: 2,
        nodeId: 'sum',
        kind: 'math',
        scope: [],
        inputs: { left: num('1'), right: num('2') },
        outputs: { value: num('3') },
      },
    ]);
  });

  it('takes the value of the last sink in evaluation order', () => {
    const schema = schemaOf([
      constant('z', num('1')),
      constant('y', num('2')),
      node('note', 'comment', { text: 'x' }),
    ]);
    const result = evaluate(schema);
    expect(result.value).toEqual(num('1'));
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(['y', 'z']);
  });

  it('has no value without a node that outputs one', () => {
    expect(evaluate(schemaOf([])).value).toEqual(empty);
    expect(evaluate(schemaOf([node('note', 'comment', { text: 'only a note' })])).value).toEqual(
      empty,
    );
  });

  it('feeds the clock block with the time the host supplied', () => {
    const result = evaluate(schemaOf([node('now', 'clock', {})]));
    expect(result.value).toEqual({ type: 'datetime', value: NOW });
  });

  it('is pure: same arguments, same result; arguments untouched', () => {
    const cells = { A1: num('1'), B1: num('2') };
    const snapshot = structuredClone(cells);
    const first = evaluate(sumOfCells, cells);
    expect(evaluate(sumOfCells, cells)).toEqual(first);
    expect(cells).toEqual(snapshot);
  });
});

describe('evaluateSchema: errors', () => {
  it('reports a block error with node and port, and empties what depends on it', () => {
    const schema = schemaOf(
      [
        constant('one', num('1')),
        constant('zero', num('0')),
        math('div', 'divide'),
        math('abs', 'abs'),
      ],
      [
        edge('one', 'value', 'div', 'left'),
        edge('zero', 'value', 'div', 'right'),
        edge('div', 'value', 'abs', 'value'),
      ],
    );
    const result = evaluate(schema);
    expect(result.errors).toEqual([
      { code: 'DivisionByZero', nodeId: 'div', port: 'right', scope: [] },
    ]);
    expect(result.value).toEqual(empty);
    expect(result.trace.find((entry) => entry.nodeId === 'div')).toMatchObject({
      error: 'DivisionByZero',
      outputs: { value: empty },
    });
  });

  it('reports the exact cycle and runs nothing', () => {
    const schema = schemaOf(
      [math('a', 'abs'), math('b', 'abs'), math('c', 'abs')],
      [
        edge('a', 'value', 'b', 'value'),
        edge('b', 'value', 'c', 'value'),
        edge('c', 'value', 'a', 'value'),
      ],
    );
    const result = evaluate(schema);
    expect(result.errors).toEqual([
      { code: 'CycleDetected', cycle: ['a', 'b', 'c', 'a'], scope: [] },
    ]);
    expect(result.trace).toEqual([]);
    expect(result.value).toEqual(empty);
  });

  it.each([
    [
      'an edge from an unknown node',
      schemaOf([math('m', 'abs')], [edge('ghost', 'value', 'm', 'value')]),
      { reason: 'unknownNode', nodeId: 'ghost' },
    ],
    [
      'an edge to a port the block does not have',
      schemaOf([constant('c', num('1')), math('m', 'abs')], [edge('c', 'value', 'm', 'left')]),
      { reason: 'unknownPort', nodeId: 'm', port: 'left' },
    ],
    [
      'an edge from a port the node does not have',
      schemaOf([constant('c', num('1')), math('m', 'abs')], [edge('c', 'other', 'm', 'value')]),
      { reason: 'unknownPort', nodeId: 'c', port: 'other' },
    ],
    [
      'two edges into one input',
      schemaOf(
        [constant('c', num('1')), constant('d', num('2')), math('m', 'abs')],
        [edge('c', 'value', 'm', 'value'), edge('d', 'value', 'm', 'value')],
      ),
      { reason: 'duplicateInput', nodeId: 'm', port: 'value' },
    ],
    [
      'a repeated node ID',
      schemaOf([constant('c', num('1')), constant('c', num('2'))]),
      { reason: 'duplicateNode', nodeId: 'c' },
    ],
    [
      'a body input at the top level',
      schemaOf([bodyInput('i', 'index')]),
      { reason: 'bodyInputOutsideBody', nodeId: 'i' },
    ],
  ])('rejects %s', (_name, schema, expected) => {
    const result = evaluate(schema);
    expect(result.errors).toEqual([{ code: 'InvalidSchema', scope: [], ...expected }]);
    expect(result.trace).toEqual([]);
    expect(result.value).toEqual(empty);
  });

  it('reports a node with a bad config and runs the rest', () => {
    const schema = schemaOf(
      [math('bad', 'add'), constant('ok', num('5'))].map((n) =>
        n.id === 'bad' ? { ...n, config: { op: 'add', decimals: 2 } } : n,
      ),
    );
    const result = evaluate(schema);
    expect(result.errors).toEqual([
      {
        code: 'InvalidConfig',
        nodeId: 'bad',
        path: ['decimals'],
        reason: 'roundingOptionsOnlyForRound',
        scope: [],
      },
    ]);
    expect(result.value).toEqual(num('5'));
  });

  it('reports a custom block the workbook does not have', () => {
    const result = evaluate(schemaOf([node('cb', 'customBlock', { blockId: 'blk_1' })]));
    expect(result.errors).toEqual([
      { code: 'UnknownBlock', nodeId: 'cb', blockId: 'blk_1', version: 1, scope: [] },
    ]);
  });

  it('never throws, whatever it is given', () => {
    const cases: (() => EvaluationResult)[] = [
      () => evaluateSchema(null as unknown as CellSchema, inputsOf(), {}, limits()),
      () =>
        evaluateSchema({ schemaVersion: 99 } as unknown as CellSchema, inputsOf(), {}, limits()),
      () =>
        evaluateSchema(
          sumOfCells,
          { cells: { A1: { type: 'number', value: 'NaN' } } } as unknown as SchemaInputs,
          {},
          limits(),
        ),
      () =>
        evaluateSchema(
          sumOfCells,
          inputsOf(),
          { x: { type: 'bogus' } } as unknown as Record<string, CellValue>,
          limits(),
        ),
      () => evaluateSchema(sumOfCells, null as unknown as SchemaInputs, {}, limits()),
      () =>
        evaluateSchema(
          sumOfCells,
          inputsOf(),
          {},
          {
            ...limits(),
            clock: () => {
              throw new Error('clock broke');
            },
          },
        ),
    ];
    for (const run of cases) {
      const result = run();
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.value).toEqual(empty);
    }
    expect(cases[1]?.().errors[0]).toMatchObject({ code: 'InvalidSchema', reason: 'schema' });
    expect(cases[2]?.().errors[0]).toMatchObject({
      code: 'InvalidSchema',
      reason: 'invalidInput',
      path: ['cells', 'A1'],
    });
    expect(cases[3]?.().errors[0]).toMatchObject({
      code: 'InvalidSchema',
      reason: 'invalidExternal',
      path: ['x'],
    });
    expect(cases[5]?.().errors[0]).toEqual({ code: 'InternalError', scope: [] });
  });
});

describe('repeat and map', () => {
  /** Compound growth: previous × 1.1, starting from the `initial` input. */
  const growth = (iterations: number) =>
    schemaOf(
      [
        constant('start', num('100')),
        node('loop', 'repeat', {
          iterations,
          body: {
            schemaVersion: CELL_SCHEMA_VERSION,
            nodes: [
              bodyInput('prev', 'previous'),
              constant('rate', num('1.1')),
              math('times', 'multiply'),
            ],
            edges: [
              edge('prev', 'value', 'times', 'left'),
              edge('rate', 'value', 'times', 'right'),
            ],
          },
        }),
      ],
      [edge('start', 'value', 'loop', 'initial')],
    );

  it('repeat runs its body with the previous value and returns the last one', () => {
    const result = evaluate(growth(3));
    expect(result.value).toEqual(num('133.1'));
    const loop = result.trace.find((entry) => entry.nodeId === 'loop');
    expect(loop?.outputs['values']).toEqual(array(num('110'), num('121'), num('133.1')));
    expect(result.budgetUsed).toMatchObject({ steps: 2 + 3 * 3, depth: 1, repeatIterations: 3 });
  });

  it('traces body nodes with their scope', () => {
    const { trace } = evaluate(growth(2));
    const bodyTimes = trace.filter((entry) => entry.nodeId === 'times');
    expect(bodyTimes.map((entry) => entry.scope)).toEqual([
      [{ nodeId: 'loop', iteration: 0 }],
      [{ nodeId: 'loop', iteration: 1 }],
    ]);
    expect(trace.map((entry) => entry.order)).toEqual(trace.map((_, index) => index));
    // The repeat node is traced after its body ran.
    expect(trace.at(-1)?.nodeId).toBe('loop');
  });

  it('repeat exposes the 0-based index', () => {
    const schema = schemaOf([
      node('loop', 'repeat', {
        iterations: 4,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [bodyInput('i', 'index')], edges: [] },
      }),
    ]);
    const loop = evaluate(schema).trace.find((entry) => entry.nodeId === 'loop');
    expect(loop?.outputs['values']).toEqual(array(num('0'), num('1'), num('2'), num('3')));
  });

  /** Doubles every item of cell A1 and adds its index. */
  const doubled = schemaOf(
    [
      cellRef('col', 'A1'),
      node('each', 'map', {
        body: {
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [
            bodyInput('item', 'item'),
            bodyInput('i', 'index'),
            constant('two', num('2')),
            math('times', 'multiply'),
            math('plus', 'add'),
          ],
          edges: [
            edge('item', 'value', 'times', 'left'),
            edge('two', 'value', 'times', 'right'),
            edge('times', 'value', 'plus', 'left'),
            edge('i', 'value', 'plus', 'right'),
          ],
        },
      }),
    ],
    [edge('col', 'value', 'each', 'array')],
  );

  it('map runs its body per item, in order', () => {
    const result = evaluate(doubled, { A1: array(num('1'), num('5'), num('0.5')) });
    expect(result.value).toEqual(array(num('2'), num('11'), num('3')));
    expect(result.budgetUsed.repeatIterations).toBe(3);
  });

  it('map over an empty array, Empty, or a non-array', () => {
    expect(evaluate(doubled, { A1: array() }).value).toEqual(array());
    expect(evaluate(doubled).value).toEqual(empty);
    expect(evaluate(doubled, { A1: num('1') }).errors).toEqual([
      {
        code: 'TypeMismatch',
        nodeId: 'each',
        port: 'array',
        expected: ['array'],
        actual: 'number',
        scope: [],
      },
    ]);
  });

  it('a body error names its scope and empties that iteration only', () => {
    const result = evaluate(doubled, { A1: array(num('1'), text('x'), num('3')) });
    expect(result.value).toEqual(array(num('2'), empty, num('8')));
    expect(result.errors).toEqual([
      {
        code: 'TypeMismatch',
        nodeId: 'times',
        port: 'left',
        expected: ['number', 'currency'],
        actual: 'text',
        scope: [{ nodeId: 'each', iteration: 1 }],
      },
    ]);
  });

  it('nests bodies and tracks the depth', () => {
    const inner = {
      schemaVersion: CELL_SCHEMA_VERSION,
      nodes: [bodyInput('i', 'index')],
      edges: [],
    };
    const schema = schemaOf([
      node('outer', 'repeat', {
        iterations: 2,
        body: {
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [node('inner', 'repeat', { iterations: 3, body: inner })],
          edges: [],
        },
      }),
    ]);
    const result = evaluate(schema);
    expect(result.value).toEqual(num('2'));
    expect(result.budgetUsed).toMatchObject({ depth: 2, steps: 1 + 2 * (1 + 3) });
    expect(result.trace.find((entry) => entry.nodeId === 'i')?.scope).toEqual([
      { nodeId: 'outer', iteration: 0 },
      { nodeId: 'inner', iteration: 0 },
    ]);
  });

  it('rejects external blocks inside a body', () => {
    const schema = schemaOf([
      node('loop', 'repeat', {
        iterations: 2,
        body: {
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [node('ping', 'notify', { channel: 'inApp', message: 'hi', recipients: ['m1'] })],
          edges: [],
        },
      }),
    ]);
    const result = evaluate(schema);
    expect(result.errors).toEqual([
      {
        code: 'InvalidSchema',
        reason: 'externalInBody',
        nodeId: 'ping',
        scope: [{ nodeId: 'loop', iteration: 0 }],
      },
    ]);
    expect(result.externalRequests).toEqual([]);
  });
});

describe('budgets', () => {
  const deep = (levels: number): unknown => {
    let body: unknown = {
      schemaVersion: CELL_SCHEMA_VERSION,
      nodes: [constant('leaf', num('1'))],
      edges: [],
    };
    for (let level = 0; level < levels; level += 1) {
      body = {
        schemaVersion: CELL_SCHEMA_VERSION,
        nodes: [node(`r${String(level)}`, 'repeat', { iterations: 1, body })],
        edges: [],
      };
    }
    return body;
  };

  it('stops at the step limit with BUDGET_EXCEEDED and no requests', () => {
    const schema = schemaOf([
      // 'alert' sorts before 'loop', so its request is collected before the stop.
      node('alert', 'notify', { channel: 'inApp', message: 'hi', recipients: ['m1'] }),
      node('loop', 'repeat', {
        iterations: 50,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [bodyInput('i', 'index')], edges: [] },
      }),
    ]);
    expect(evaluate(schema).externalRequests).toHaveLength(1);
    const result = evaluate(schema, {}, {}, { maxSteps: 10 });
    // Steps: alert 1, loop 2, body iterations 0..7 are 3..10; iteration 8 is step 11.
    expect(result.errors).toEqual([
      {
        code: 'BUDGET_EXCEEDED',
        limit: 'steps',
        max: 10,
        used: 11,
        nodeId: 'i',
        scope: [{ nodeId: 'loop', iteration: 8 }],
      },
    ]);
    expect(result.value).toEqual(empty);
    expect(result.externalRequests).toEqual([]);
    expect(result.budgetUsed.steps).toBe(10);
    // The unfinished repeat node is not traced.
    expect(result.trace.map((entry) => entry.nodeId)).toEqual([
      'alert',
      ...Array<string>(8).fill('i'),
    ]);
  });

  it('stops at the depth limit before running anything', () => {
    const result = evaluateSchema(
      CellSchema.parse(deep(3)),
      inputsOf(),
      {},
      limits({ maxDepth: 2 }),
    );
    expect(result.errors).toEqual([
      { code: 'BUDGET_EXCEEDED', limit: 'depth', max: 2, used: 3, scope: [] },
    ]);
    expect(result.trace).toEqual([]);
    expect(
      evaluateSchema(CellSchema.parse(deep(2)), inputsOf(), {}, limits({ maxDepth: 2 })).value,
    ).toEqual(num('1'));
  });

  it('rejects absurdly deep schemas without overflowing the stack', () => {
    const result = evaluateSchema(deep(20_000) as CellSchema, inputsOf(), {}, limits());
    expect(result.errors[0]).toMatchObject({
      code: 'BUDGET_EXCEEDED',
      limit: 'depth',
      used: 20_000,
    });
  });

  it('stops at the time limit, measured by the injected clock', () => {
    const schema = schemaOf([
      node('loop', 'repeat', {
        iterations: 100,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [bodyInput('i', 'index')], edges: [] },
      }),
    ]);
    const result = evaluateSchema(
      schema,
      inputsOf(),
      {},
      { ...defaultEvaluationLimits(clockOf(10)), maxMillis: 50 },
    );
    // Exactly 50 ms is still within budget; the stop comes at the next reading.
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'BUDGET_EXCEEDED', limit: 'millis', max: 50, used: 60 }),
    ]);
    expect(result.value).toEqual(empty);
  });

  it('stops repeat and map above the iteration limit', () => {
    const repeat = schemaOf([
      node('loop', 'repeat', {
        iterations: 6,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [bodyInput('i', 'index')], edges: [] },
      }),
    ]);
    expect(evaluate(repeat, {}, {}, { maxRepeatIterations: 5 }).errors).toEqual([
      {
        code: 'BUDGET_EXCEEDED',
        limit: 'repeatIterations',
        max: 5,
        used: 6,
        nodeId: 'loop',
        scope: [],
      },
    ]);
    const five = array(num('1'), num('2'), num('3'), num('4'), num('5'), num('6'));
    expect(
      evaluate(doubledFor(), { A1: five }, {}, { maxRepeatIterations: 5 }).errors[0],
    ).toMatchObject({
      limit: 'repeatIterations',
      used: 6,
      nodeId: 'each',
    });
  });

  it('a caller can lower limits but never raise them above contracts', () => {
    const inner = {
      schemaVersion: CELL_SCHEMA_VERSION,
      nodes: [bodyInput('i', 'index')],
      edges: [],
    };
    const huge = schemaOf([
      node('outer', 'repeat', {
        iterations: maxRepeatIterations,
        body: {
          schemaVersion: CELL_SCHEMA_VERSION,
          nodes: [node('inner', 'repeat', { iterations: maxRepeatIterations, body: inner })],
          edges: [],
        },
      }),
    ]);
    const result = evaluate(
      huge,
      {},
      {},
      { maxSteps: Number.MAX_SAFE_INTEGER, maxRepeatIterations: 1e9 },
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'BUDGET_EXCEEDED', limit: 'steps', max: maxSteps }),
    ]);
    expect(result.budgetUsed.steps).toBe(maxSteps);
  });
});

/** The map schema of the repeat/map tests, rebuilt for the budget tests. */
function doubledFor(): CellSchema {
  return schemaOf(
    [
      cellRef('col', 'A1'),
      node('each', 'map', {
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [bodyInput('item', 'item')], edges: [] },
      }),
    ],
    [edge('col', 'value', 'each', 'array')],
  );
}

describe('external blocks', () => {
  const weather = schemaOf(
    [
      cellRef('city', 'A1'),
      node(
        'get',
        'httpGet',
        {
          urlTemplate: 'https://api.example.com/weather?q={city}&units=metric',
          secretRef: 'sec_weather',
          cacheTtlSeconds: 600,
        },
        ['city'],
      ),
    ],
    [edge('city', 'value', 'get', 'city')],
  );

  it('turns httpGet into a request with the filled, URL-encoded template', () => {
    expect(collectExternalRequests(weather, inputsOf({ A1: text('São Paulo & Rio/?') }))).toEqual([
      {
        kind: 'httpGet',
        nodeId: 'get',
        url: 'https://api.example.com/weather?q=S%C3%A3o%20Paulo%20%26%20Rio%2F%3F&units=metric',
        cacheTtlSeconds: 600,
        secretRef: 'sec_weather',
      },
    ]);
  });

  it('passes the custom headers as written; the server fills in the secret', () => {
    const withHeaders = schemaOf([
      node('get', 'httpGet', {
        urlTemplate: 'https://api.example.com/rates',
        secretRef: 'sec_rates',
        cacheTtlSeconds: 60,
        headers: [{ name: 'X-Api-Key', value: '{secret}' }],
      }),
    ]);
    expect(collectExternalRequests(withHeaders, inputsOf())).toEqual([
      {
        kind: 'httpGet',
        nodeId: 'get',
        url: 'https://api.example.com/rates',
        cacheTtlSeconds: 60,
        secretRef: 'sec_rates',
        headers: [{ name: 'X-Api-Key', value: '{secret}' }],
      },
    ]);
  });

  it('uses the result the host supplies on the next call', () => {
    const result = evaluate(
      weather,
      { A1: text('Oslo') },
      { get: { type: 'json', value: { temp: -3 } } },
    );
    expect(result.value).toEqual({ type: 'json', value: { temp: -3 } });
    expect(result.externalRequests).toEqual([]);
  });

  it('asks for nothing while an input is Empty', () => {
    expect(collectExternalRequests(weather, inputsOf())).toEqual([]);
  });

  it('works in rounds when one request needs the result of another', () => {
    const chained = schemaOf(
      [
        node('first', 'httpGet', { urlTemplate: 'https://a.example.com/id', cacheTtlSeconds: 0 }),
        node(
          'second',
          'httpGet',
          { urlTemplate: 'https://b.example.com/items/{id}', cacheTtlSeconds: 0 },
          ['id'],
        ),
      ],
      [edge('first', 'value', 'second', 'id')],
    );
    const round1 = collectExternalRequests(chained, inputsOf());
    expect(round1.map((request) => request.nodeId)).toEqual(['first']);
    const round2 = evaluate(chained, {}, { first: text('42') });
    expect(round2.externalRequests).toEqual([
      {
        kind: 'httpGet',
        nodeId: 'second',
        url: 'https://b.example.com/items/42',
        cacheTtlSeconds: 0,
      },
    ]);
    const round3 = evaluate(chained, {}, { first: text('42'), second: num('7') });
    expect(round3.value).toEqual(num('7'));
    expect(round3.externalRequests).toEqual([]);
  });

  it.each([
    [
      'a placeholder without an input port',
      'https://api.example.com/{missing}',
      [],
      'unknownPlaceholder',
    ],
    ['a placeholder in the host', 'https://{host}.example.com/x', ['host'], 'placeholderInOrigin'],
    ['a placeholder as the host', 'https://{host}/x', ['host'], 'placeholderInOrigin'],
    ['userinfo trickery', 'https://api.example.com@{host}/x', ['host'], 'placeholderInOrigin'],
  ])('rejects %s', (_name, urlTemplate, ports, reason) => {
    const result = evaluate(
      schemaOf([node('get', 'httpGet', { urlTemplate, cacheTtlSeconds: 0 }, ports)]),
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'InvalidConfig', nodeId: 'get', reason }),
    ]);
    expect(result.externalRequests).toEqual([]);
  });

  const alert = (message: string) =>
    schemaOf(
      [
        cellRef('price', 'A1'),
        node('tell', 'notify', { channel: 'email', message, recipients: ['m1', 'm2'] }, ['price']),
      ],
      [edge('price', 'value', 'tell', 'price')],
    );

  it('returns notify requests with the filled message', () => {
    const result = evaluate(alert('Price is now {price}'), {
      A1: { type: 'currency', amount: '12.50', currency: 'EUR' },
    });
    expect(result.externalRequests).toEqual([
      {
        kind: 'notify',
        nodeId: 'tell',
        channel: 'email',
        message: 'Price is now 12.5 EUR',
        recipients: ['m1', 'm2'],
      },
    ]);
    expect(
      collectExternalRequests(alert('Price is now {price}'), inputsOf({ A1: num('3') })),
    ).toEqual([expect.objectContaining({ kind: 'notify', message: 'Price is now 3' })]);
  });

  it('sends no notification while an input is Empty, or when the message gets too long', () => {
    expect(evaluate(alert('Price {price}')).externalRequests).toEqual([]);
    const result = evaluate(alert('Price {price}'), { A1: text('x'.repeat(300)) });
    expect(result.externalRequests).toEqual([]);
    expect(result.errors).toEqual([
      { code: 'InvalidValue', nodeId: 'tell', port: 'message', reason: 'tooLong', scope: [] },
    ]);
  });

  it('allows a message of exactly the maximum length', () => {
    const fits = 'x'.repeat(maxNotifyMessageLength - 'Price '.length);
    expect(evaluate(alert('Price {price}'), { A1: text(fits) }).externalRequests).toHaveLength(1);
    expect(evaluate(alert('Price {price}'), { A1: text(`${fits}x`) }).externalRequests).toEqual([]);
  });

  it('looks up results by own node ID only', () => {
    const schema = schemaOf([
      node('constructor', 'httpGet', {
        urlTemplate: 'https://a.example.com/x',
        cacheTtlSeconds: 0,
      }),
    ]);
    expect(collectExternalRequests(schema, inputsOf())).toEqual([
      expect.objectContaining({ nodeId: 'constructor' }),
    ]);
  });

  it('never executes code found in templates or values', () => {
    const marker = '__livetablesInjected';
    const schema = schemaOf(
      [
        cellRef('payload', 'A1'),
        node(
          'tell',
          'notify',
          {
            channel: 'inApp',
            message: `\${globalThis.${marker}=1} {payload} {{payload}}`,
            recipients: ['m1'],
          },
          ['payload'],
        ),
      ],
      [edge('payload', 'value', 'tell', 'payload')],
    );
    const payload = `{payload}\${process.exit(1)}<script>alert(1)</script>`;
    const result = evaluate(schema, { A1: text(payload) });
    expect(result.externalRequests).toEqual([
      expect.objectContaining({ message: `\${globalThis.${marker}=1} ${payload} {${payload}}` }),
    ]);
    expect(marker in globalThis).toBe(false);
  });
});

describe('effects', () => {
  const target = { kind: 'cell', id: 'T1', label: 'Total 1' };
  const styled = (inputs: Ports, config: Record<string, unknown> = {}) =>
    node('paint', 'setStyle', { target, style: { bold: true }, ...config }, inputs);

  it('declares effects without applying them', () => {
    const schema = schemaOf(
      [cellRef('a', 'A1'), node('send', 'sendToCell', { target, priority: 3 }), styled([])],
      [edge('a', 'value', 'send', 'value')],
    );
    const result = evaluate(schema, { A1: num('7') });
    expect(result.effects).toEqual([
      { kind: 'setStyle', target: 'T1', priority: 0, sourceNodeId: 'paint', style: { bold: true } },
      { kind: 'sendToCell', target: 'T1', priority: 3, sourceNodeId: 'send', value: num('7') },
    ]);
    // The cellRef feeds the effect, so it is not a sink: this schema has no value.
    expect(result.value).toEqual(empty);
  });

  it('sends nothing while the value is Empty', () => {
    const schema = schemaOf(
      [cellRef('a', 'A1'), node('send', 'sendToCell', { target })],
      [edge('a', 'value', 'send', 'value')],
    );
    expect(evaluate(schema).effects).toEqual([]);
  });

  it('sendToCell has exactly one input, value', () => {
    const schema = schemaOf(
      [constant('c', num('1')), node('send', 'sendToCell', { target }, ['when'])],
      [edge('c', 'value', 'send', 'when')],
    );
    expect(evaluate(schema).errors).toEqual([
      { code: 'InvalidSchema', reason: 'unknownPort', nodeId: 'send', port: 'when', scope: [] },
    ]);
  });

  it.each([
    [{ type: 'boolean', value: true }, 1],
    [num('0'), 1],
    [text(''), 1],
    [{ type: 'boolean', value: false }, 0],
    [empty, 0],
  ] as const)('setStyle with condition %j applies %i time(s)', (condition, times) => {
    const schema = schemaOf(
      [constant('c', condition), styled(['when'])],
      [edge('c', 'value', 'paint', 'when')],
    );
    expect(evaluate(schema).effects).toHaveLength(times);
  });

  it('declares no effects when the run stops', () => {
    const schema = schemaOf([
      styled([]),
      node('loop', 'repeat', {
        iterations: 50,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [bodyInput('i', 'index')], edges: [] },
      }),
    ]);
    expect(evaluate(schema).effects).toHaveLength(1);
    expect(evaluate(schema, {}, {}, { maxSteps: 5 }).effects).toEqual([]);
  });

  it.each([
    ['setStyle', { target, style: {} }],
    ['sendToCell', { target }],
  ])('rejects %s inside a body', (kind, config) => {
    const schema = schemaOf([
      node('loop', 'repeat', {
        iterations: 2,
        body: { schemaVersion: CELL_SCHEMA_VERSION, nodes: [node('fx', kind, config)], edges: [] },
      }),
    ]);
    const result = evaluate(schema);
    expect(result.errors).toEqual([
      {
        code: 'InvalidSchema',
        reason: 'effectInBody',
        nodeId: 'fx',
        scope: [{ nodeId: 'loop', iteration: 0 }],
      },
    ]);
    expect(result.effects).toEqual([]);
  });
});
