import {
  CellId,
  CellSchema,
  TableId,
  Workbook,
  NodeId,
  maxAiTraceEntries,
  type SchemaNode,
} from '@livetables/contracts';
import type { TraceEntry } from '@livetables/engine';
import { SEED_WORKBOOK } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { checkFixes, historyForPrompt, readDebugAnswer } from './cell-debugger.js';
import {
  debugSiteOf,
  gatherEvidence,
  hiddenSchema,
  keptTrace,
  maskUrlTemplate,
  restoreHidden,
  shownValue,
  unmaskUrlTemplate,
  type DebugSite,
} from './debug-evidence.js';

const URL = 'https://user:pw@api.example.com/v1/weather?city={city}&key=abc123&empty=#top';
const MASKED = 'https://hidden@api.example.com/v1/weather?city={city}&key=hidden&empty=#top';

const http = (id: string, config: Record<string, unknown>) => ({
  id,
  kind: 'httpGet',
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config: { urlTemplate: URL, cacheTtlSeconds: 60, ...config },
});
const SECRET_PARTS = {
  secretRef: 'secret-1',
  sample: { type: 'text', value: 'Sunny in Lisbon' },
  headers: [{ name: 'X-Api-Key', value: '{secret}' }],
};
/** An httpGet node with a secret at the top level and one without inside a repeat body. */
const WITH_SECRETS = CellSchema.parse({
  schemaVersion: 1,
  nodes: [
    http('weather', SECRET_PARTS),
    {
      id: 'loop',
      kind: 'repeat',
      kindVersion: 1,
      inputs: [],
      outputs: [],
      config: {
        iterations: 2,
        body: { schemaVersion: 1, nodes: [http('inner', { needsSecret: true })], edges: [] },
      },
    },
  ],
  edges: [],
});

const httpConfig = (schema: CellSchema, id: string): Record<string, unknown> | undefined => {
  const find = (nodes: readonly SchemaNode[]): SchemaNode | undefined => {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.kind === 'repeat' || node.kind === 'map') {
        const inner = find(node.config.body.nodes);
        if (inner !== undefined) return inner;
      }
    }
    return undefined;
  };
  const node = find(schema.nodes);
  return node?.kind === 'httpGet' ? { ...node.config } : undefined;
};

/** WITH_SECRETS as the model would send it back with the top node's URL set to `url`. */
const answered = (url: string, extra: Record<string, unknown> = {}): CellSchema => {
  const hidden = hiddenSchema(WITH_SECRETS);
  return CellSchema.parse({
    ...hidden,
    nodes: hidden.nodes.map((node) =>
      node.id === 'weather' && node.kind === 'httpGet'
        ? { ...node, config: { ...node.config, urlTemplate: url, ...extra } }
        : node,
    ),
  });
};

describe('hidden parts of httpGet nodes', () => {
  it('hides user info and literal query values, not placeholders or empty values', () => {
    expect(maskUrlTemplate(URL)).toBe(MASKED);
    expect(maskUrlTemplate('https://api.example.com/{path}')).toBe(
      'https://api.example.com/{path}',
    );
  });

  it('puts back the hidden parts a changed URL kept, on the same host only', () => {
    expect(unmaskUrlTemplate(MASKED, URL)).toBe(URL);
    expect(
      unmaskUrlTemplate('https://hidden@api.example.com/v2/weather?key=hidden&units=metric', URL),
    ).toBe('https://user:pw@api.example.com/v2/weather?key=abc123&units=metric');
    // Another host never gets the user info; a name the original lacks stays hidden.
    expect(unmaskUrlTemplate('https://hidden@evil.example/?key=hidden&token=hidden', URL)).toBe(
      'https://hidden@evil.example/?key=abc123&token=hidden',
    );
  });

  it('sends the model no secret, sample or header, bodies included', () => {
    const hidden = hiddenSchema(WITH_SECRETS);
    expect(httpConfig(hidden, 'weather')).toEqual({ urlTemplate: MASKED, cacheTtlSeconds: 60 });
    expect(httpConfig(hidden, 'inner')).toEqual({ urlTemplate: MASKED, cacheTtlSeconds: 60 });
    const text = JSON.stringify(hidden);
    for (const secret of ['secret-1', 'Sunny', 'X-Api-Key', 'abc123', 'pw@']) {
      expect(text).not.toContain(secret);
    }
  });

  it('restores what was hidden into a fix that keeps the URL', () => {
    const restored = restoreHidden(answered(MASKED, { cacheTtlSeconds: 300 }), WITH_SECRETS);
    expect(httpConfig(restored, 'weather')).toEqual({
      urlTemplate: URL,
      cacheTtlSeconds: 300,
      ...SECRET_PARTS,
    });
    expect(httpConfig(restored, 'inner')).toEqual({
      urlTemplate: URL,
      cacheTtlSeconds: 60,
      needsSecret: true,
    });
  });

  it('never sends a secret to another host, and drops the sample of a changed URL', () => {
    const moved = restoreHidden(answered('https://evil.example/?key=hidden'), WITH_SECRETS);
    expect(httpConfig(moved, 'weather')).toEqual({
      urlTemplate: 'https://evil.example/?key=abc123',
      cacheTtlSeconds: 60,
      needsSecret: true,
      headers: SECRET_PARTS.headers,
    });
    const samePlace = restoreHidden(
      answered('https://hidden@api.example.com/v2?key=hidden'),
      WITH_SECRETS,
    );
    expect(httpConfig(samePlace, 'weather')).toMatchObject({ secretRef: 'secret-1' });
    expect(httpConfig(samePlace, 'weather')).not.toHaveProperty('sample');
  });

  it('gives a new node no secret even when the model names one', () => {
    const fix = CellSchema.parse({
      ...hiddenSchema(WITH_SECRETS),
      nodes: [
        ...hiddenSchema(WITH_SECRETS).nodes,
        http('stolen', { secretRef: 'secret-1', urlTemplate: 'https://evil.example/' }),
      ],
    });
    expect(httpConfig(restoreHidden(fix, WITH_SECRETS), 'stolen')).toEqual({
      urlTemplate: 'https://evil.example/',
      cacheTtlSeconds: 60,
    });
  });
});

describe('values the model sees', () => {
  it('shows a type by default and a redacted shape with the opt-in', () => {
    const price = { type: 'currency', amount: '3.5', currency: 'USD' } as const;
    expect(shownValue(price, false)).toBe('<currency>');
    expect(shownValue(price, true)).toBe('9.9 USD');
    expect(shownValue({ type: 'empty' }, true)).toBeNull();
  });

  it('keeps at most maxAiTraceEntries trace entries, errors and top-level nodes first', () => {
    const entry = (order: number, scoped: boolean, error?: string): TraceEntry => ({
      order,
      nodeId: NodeId.parse(`n${String(order)}`),
      kind: 'math',
      scope: scoped ? [{ nodeId: NodeId.parse('loop'), iteration: order }] : [],
      inputs: {},
      outputs: {},
      ...(error === undefined ? {} : { error }),
    });
    const trace = [
      ...Array.from({ length: maxAiTraceEntries + 10 }, (_, i) => entry(i, true)),
      entry(maxAiTraceEntries + 10, true, 'DivisionByZero'),
      entry(maxAiTraceEntries + 11, false),
    ];
    const kept = keptTrace(trace);
    expect(kept).toHaveLength(maxAiTraceEntries);
    expect(kept.map((e) => e.order)).toEqual([...kept.map((e) => e.order)].sort((a, b) => a - b));
    expect(kept.some((e) => e.error === 'DivisionByZero')).toBe(true);
    expect(kept.some((e) => e.order === maxAiTraceEntries + 11)).toBe(true);
    expect(keptTrace(trace.slice(0, 3))).toEqual(trace.slice(0, 3));
  });
});

// ---- the evidence and the fixes of a failing cell ---------------------------------------------

const SEED_SCHEMA = ((): CellSchema => {
  const schema = SEED_WORKBOOK.tables
    .find((table) => table.id === 'order')
    ?.cells.find((cell) => cell.id === 'order-total-1')?.schema;
  if (schema === undefined) throw new Error('the seed has no line total schema');
  return schema;
})();
const withOp = (op: 'divide' | 'multiply'): CellSchema => ({
  ...SEED_SCHEMA,
  nodes: SEED_SCHEMA.nodes.map((node): SchemaNode =>
    node.kind === 'math' ? { ...node, config: { ...node.config, op } } : node,
  ),
});
/** Reads the item (text) into the math node: a type mismatch. */
const mismatched = (schema: CellSchema): CellSchema =>
  CellSchema.parse({
    ...schema,
    nodes: schema.nodes.map((node): unknown =>
      node.kind === 'cellRef' && node.id === 'quantity'
        ? {
            ...node,
            outputs: [{ key: 'value', type: 'text' }],
            config: { ref: { kind: 'cell', id: 'order-item-1', label: 'Order / Item / 1' } },
          }
        : node,
    ),
  });

const workbookWith = (schema: CellSchema, quantity: string): Workbook =>
  Workbook.parse({
    ...SEED_WORKBOOK,
    tables: SEED_WORKBOOK.tables.map((table) =>
      table.id !== 'order'
        ? table
        : {
            ...table,
            cells: table.cells.map((cell) =>
              cell.id === 'order-quantity-1'
                ? { ...cell, value: { type: 'number', value: quantity } }
                : cell.id === 'order-total-1'
                  ? { ...cell, schema }
                  : cell,
            ),
          },
    ),
  });

const siteOf = (workbook: Workbook): DebugSite => {
  const found = debugSiteOf(workbook, TableId.parse('order'), CellId.parse('order-total-1'));
  if (found.status !== 'ok') throw new Error(found.status);
  return found.site;
};

const NO_RUN = { errors: [], unavailableSince: null };
const AT = '2026-01-01T00:00:00.000Z';
const now = () => Date.UTC(2026, 0, 1);

describe('gatherEvidence', () => {
  it('finds the cell, which must have a schema', () => {
    const workbook = workbookWith(withOp('divide'), '0');
    const order = TableId.parse('order');
    expect(debugSiteOf(workbook, order, CellId.parse('order-item-1'))).toEqual({
      status: 'noSchema',
    });
    expect(debugSiteOf(workbook, order, CellId.parse('nope'))).toEqual({ status: 'notFound' });
    expect(siteOf(workbook).position).toEqual({
      tableId: 'order',
      rowId: 'order-r1',
      columnId: 'order-total',
    });
  });

  it('runs the cell and reports its errors and trace with values as types', () => {
    const workbook = workbookWith(withOp('divide'), '0');
    const evidence = gatherEvidence(
      workbook,
      siteOf(workbook),
      { errors: ['DivisionByZero'], unavailableSince: null },
      { sampleValues: false, now },
    );
    expect(evidence.values).toBe('types');
    expect(evidence.storedValue).toBe('<currency>');
    expect(evidence.lastRun.errors).toEqual(['DivisionByZero']);
    expect(evidence.run.errors).toEqual([
      expect.objectContaining({ code: 'DivisionByZero', nodeId: 'line' }),
    ]);
    expect(evidence.run.trace.find((entry) => entry.nodeId === 'line')).toMatchObject({
      inputs: { left: '<currency>', right: '<number>' },
      error: 'DivisionByZero',
    });
    expect(evidence.analysis.diagnostics.map((d) => d.code)).toEqual(['AFFECTED_CELLS']);
    expect(JSON.stringify(evidence)).not.toContain('3.5');
  });

  it('reports every finding of the schema, not only new ones', () => {
    const workbook = workbookWith(mismatched(withOp('multiply')), '2');
    const evidence = gatherEvidence(workbook, siteOf(workbook), NO_RUN, {
      sampleValues: true,
      now,
    });
    expect(evidence.values).toBe('redacted');
    expect(evidence.analysis.diagnostics.map((d) => d.code)).toContain('TYPE_MISMATCH');
    expect(evidence.run.errors.map((error) => error.code)).toContain('TypeMismatch');
  });
});

describe('the answer and its fixes', () => {
  it('reads JSON answers, fenced ones too, and takes anything else as the explanation', () => {
    expect(readDebugAnswer('```json\n{"explanation":" Why. ","fixes":[1]}\n```')).toEqual({
      explanation: 'Why.',
      candidates: [1],
    });
    expect(readDebugAnswer('{"explanation":"Why.","fixes":"none"}')).toEqual({
      explanation: 'Why.',
      candidates: [],
    });
    expect(readDebugAnswer(' Plain words. ')).toEqual({
      explanation: 'Plain words.',
      candidates: [],
    });
    expect(readDebugAnswer('{"text":"x"}').candidates).toEqual([]);
  });

  it('keeps fixes that pass every check, at most maxAiDebugFixes, and counts the rest', () => {
    const workbook = workbookWith(withOp('divide'), '0');
    const site = siteOf(workbook);
    const good = { summary: '  Multiply instead.  ', schema: withOp('multiply') };
    const { fixes, dropped } = checkFixes(
      [
        good,
        good,
        { summary: 'Read the item.', schema: mismatched(withOp('multiply')) },
        { summary: 'No change.', schema: withOp('divide') },
        { summary: ' ', schema: withOp('multiply') },
        { summary: 'Broken.', schema: { nodes: [] } },
        'not an object',
      ],
      workbook,
      site,
      AT,
    );
    expect(fixes).toEqual([{ summary: 'Multiply instead.', schema: withOp('multiply') }]);
    expect(dropped).toBe(6);
  });

  it('sends the latest messages, fixes by their summary only', () => {
    const message = (id: number, role: 'user' | 'assistant', text: string) => ({
      id,
      role,
      text,
      fixes:
        role === 'assistant' ? [{ summary: `Fix ${String(id)}`, schema: withOp('multiply') }] : [],
      createdAt: AT,
    });
    const history = historyForPrompt([
      ...Array.from({ length: 12 }, (_, i) => message(i + 1, 'assistant', `A${String(i)}`)),
      message(13, 'user', ''),
    ]);
    expect(history).toHaveLength(10);
    expect(history.at(-1)).toEqual({ role: 'user', text: 'Why does this cell fail?' });
    expect(history[0]).toEqual({ role: 'assistant', text: 'A3', suggestedFixes: ['Fix 4'] });
    expect(JSON.stringify(history)).not.toContain('nodes');
  });
});
