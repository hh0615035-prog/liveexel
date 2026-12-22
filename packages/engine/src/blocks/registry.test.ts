import {
  AggregateConfig,
  ClockConfig,
  ConvertConfig,
  IfEmptyConfig,
  LogicConfig,
  MathConfig,
  SchemaNode,
  SwitchConfig,
  type CellValue,
  type NodeId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { accepts, type BlockOutcome } from './define.js';
import { blockKinds, blockRegistry, evaluateBlock, getBlock, prepareBlock } from './registry.js';
import {
  NODE_ID,
  NOW,
  array,
  bool,
  date,
  empty,
  errorOf,
  money,
  num,
  run,
  text,
  valueOf,
  type Inputs,
} from './test-kit.js';

/** One valid evaluation per block and operator: [kind, config, inputs]. */
const samples: readonly (readonly [string, Record<string, unknown>, Inputs])[] = [
  ...['and', 'or'].map(
    (op) => ['logic', { op }, { left: bool(true), right: bool(false) }] as const,
  ),
  ['logic', { op: 'not' }, { value: bool(true) }],
  ['logic', { op: 'if' }, { condition: bool(true), then: num('1'), else: text('x') }],
  ...['eq', 'neq', 'lt', 'lte', 'gt', 'gte'].map(
    (op) => ['logic', { op }, { left: num('1'), right: num('2') }] as const,
  ),
  ['switch', { cases: [num('1')] }, { value: num('1'), case0: text('one'), default: text('d') }],
  ...['add', 'subtract', 'divide', 'modulo', 'min', 'max'].map(
    (op) => ['math', { op }, { left: money('7'), right: money('2') }] as const,
  ),
  ['math', { op: 'multiply' }, { left: money('7'), right: num('2') }],
  ['math', { op: 'divide' }, { left: money('7'), right: num('2') }],
  ...['add', 'subtract', 'multiply', 'divide', 'modulo', 'min', 'max'].map(
    (op) => ['math', { op }, { left: num('7'), right: num('2') }] as const,
  ),
  ['math', { op: 'power' }, { base: num('2'), exponent: num('3') }],
  ...['abs', 'round', 'floor', 'ceil'].map(
    (op) => ['math', { op }, { value: money('-1.5') }] as const,
  ),
  ...['sum', 'average'].map(
    (op) => ['math', { op }, { values: array(num('1'), num('2')) }] as const,
  ),
  ...['sum', 'average', 'count', 'min', 'max'].map(
    (op) => ['aggregate', { op }, { values: array(money('1'), money('2')) }] as const,
  ),
  ['convert', { to: 'number' }, { value: text('1') }],
  ['convert', { to: 'text' }, { value: num('1') }],
  ['convert', { to: 'boolean' }, { value: text('true') }],
  ['convert', { to: 'datetime' }, { value: text('2026-01-01') }],
  ['convert', { to: 'currency', currency: 'USD' }, { value: num('1') }],
  ['convert', { to: 'json' }, { value: text('[1]') }],
  ['ifEmpty', {}, { value: empty, fallback: num('0') }],
  ['clock', {}, {}],
];

const prepared = (kind: string, config: unknown) => {
  const result = prepareBlock({ id: NODE_ID, kind, config });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.block;
};

describe('block registry', () => {
  it('registers exactly the engine blocks, each a node kind of contracts', () => {
    expect([...blockKinds].sort()).toEqual(
      ['aggregate', 'clock', 'convert', 'ifEmpty', 'logic', 'math', 'switch'].sort(),
    );
    for (const kind of blockKinds) {
      const node = {
        id: 'n',
        kind,
        kindVersion: 1,
        inputs: [],
        outputs: [],
        config: { op: 'add' },
      };
      // The kind exists in contracts (a wrong config fails on config, never on the kind).
      const issues = SchemaNode.safeParse(node).error?.issues ?? [];
      expect(issues.every((issue) => issue.path[0] !== 'kind')).toBe(true);
    }
  });

  it('uses the config schemas from contracts', () => {
    expect(blockRegistry.get('logic')?.configSchema).toBe(LogicConfig);
    expect(blockRegistry.get('switch')?.configSchema).toBe(SwitchConfig);
    expect(blockRegistry.get('math')?.configSchema).toBe(MathConfig);
    expect(blockRegistry.get('aggregate')?.configSchema).toBe(AggregateConfig);
    expect(blockRegistry.get('convert')?.configSchema).toBe(ConvertConfig);
    expect(blockRegistry.get('ifEmpty')?.configSchema).toBe(IfEmptyConfig);
    expect(blockRegistry.get('clock')?.configSchema).toBe(ClockConfig);
  });

  it.each(['httpGet', 'constant', 'eval', '__proto__', 'toString'])(
    'has no block for %s',
    (kind) => {
      expect(getBlock(kind)).toBeUndefined();
      expect(errorOf(run(kind, {}))).toEqual({
        code: 'InvalidConfig',
        nodeId: NODE_ID,
        path: ['kind'],
        reason: 'unknownKind',
      });
    },
  );

  it('covers every operator of every block in the samples', () => {
    const operatorOf = (config: Record<string, unknown>): string => {
      const operator = config['op'] ?? config['to'];
      return typeof operator === 'string' ? operator : '';
    };
    const covered = new Set(samples.map(([kind, config]) => `${kind}.${operatorOf(config)}`));
    for (const op of LogicConfig.shape.op.options) expect(covered).toContain(`logic.${op}`);
    for (const op of MathConfig.shape.op.options) expect(covered).toContain(`math.${op}`);
    for (const op of AggregateConfig.shape.op.options) expect(covered).toContain(`aggregate.${op}`);
    for (const to of ConvertConfig.shape.to.options.filter((t) => t !== 'array')) {
      expect(covered).toContain(`convert.${to}`);
    }
  });

  it.each(samples)('%s %j produces outputs of its declared port types', (kind, config, inputs) => {
    const block = prepared(kind, config);
    const outcome = block.evaluate(inputs, { now: NOW });
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
    expect(Object.keys(outcome.outputs)).toEqual(block.outputs.map((port) => port.key));
    for (const port of block.outputs) {
      const value = outcome.outputs[port.key] ?? empty;
      expect(value.type === 'empty' || accepts(port.types, value.type)).toBe(true);
    }
  });

  it.each(samples.filter(([kind]) => kind !== 'ifEmpty' && kind !== 'clock'))(
    '%s %j: an Empty input gives Empty outputs',
    (kind, config, inputs) => {
      const block = prepared(kind, config);
      for (const port of block.inputs) {
        const outcome = block.evaluate({ ...inputs, [port.key]: empty }, { now: NOW });
        expect(outcome).toEqual({
          ok: true,
          outputs: Object.fromEntries(block.outputs.map((output) => [output.key, empty])),
        });
        // A missing input is the same as an Empty one.
        const missing = Object.fromEntries(
          Object.entries(inputs).filter(([key]) => key !== port.key),
        );
        expect(block.evaluate(missing, { now: NOW })).toEqual(outcome);
      }
    },
  );

  it.each(samples)('%s %j is pure: same result twice, inputs untouched', (kind, config, inputs) => {
    const snapshot = structuredClone(inputs);
    const first: BlockOutcome = run(kind, config, inputs);
    const second: BlockOutcome = run(kind, config, inputs);
    expect(second).toEqual(first);
    expect(inputs).toEqual(snapshot);
  });

  it('carries the node id in every error', () => {
    const nodeId = 'node_42' as NodeId;
    const outcome = evaluateBlock(
      { id: nodeId, kind: 'math', config: { op: 'divide' } },
      { left: num('1'), right: num('0') },
      { now: NOW },
    );
    expect(errorOf(outcome)).toEqual({ code: 'DivisionByZero', nodeId, port: 'right' });
  });

  it('ignores inputs on ports the block does not have', () => {
    expect(valueOf(run('logic', { op: 'not' }, { value: bool(true), extra: num('1') }))).toEqual(
      bool(false),
    );
  });
});

describe('ifEmpty', () => {
  it.each([
    [empty, num('0'), num('0')],
    [num('5'), num('0'), num('5')],
    [text(''), text('fallback'), text('')],
    [num('0'), text('fallback'), num('0')],
    [empty, empty, empty],
    [money('1'), empty, money('1')],
  ] as const)(
    'ifEmpty(%j, %j) = %j',
    (value: CellValue, fallback: CellValue, expected: CellValue) => {
      expect(valueOf(run('ifEmpty', {}, { value, fallback }))).toEqual(expected);
    },
  );

  it('treats a missing value input as Empty', () => {
    expect(valueOf(run('ifEmpty', {}, { fallback: num('1') }))).toEqual(num('1'));
  });
});

describe('clock', () => {
  it('returns the time the caller supplied, never the system time', () => {
    const at = (now: string) =>
      evaluateBlock({ id: NODE_ID, kind: 'clock', config: {} }, {}, { now });
    expect(valueOf(at('2000-01-01T00:00:00Z'))).toEqual(date('2000-01-01T00:00:00Z'));
    expect(valueOf(at('2099-12-31T23:59:59.999Z'))).toEqual(date('2099-12-31T23:59:59.999Z'));
    expect(prepared('clock', {}).inputs).toEqual([]);
  });

  it('rejects a supplied time that is not a UTC date-time', () => {
    const outcome = evaluateBlock(
      { id: NODE_ID, kind: 'clock', config: {} },
      {},
      { now: '2026-12-22 10:00' },
    );
    expect(errorOf(outcome)).toEqual({
      code: 'InvalidValue',
      nodeId: NODE_ID,
      port: 'value',
      reason: 'invalidClock',
    });
  });

  it('has no config', () => {
    expect(errorOf(run('clock', { source: 'system' }))).toMatchObject({
      code: 'InvalidConfig',
      reason: 'schema',
    });
  });
});
