import {
  AiSchemaProblem,
  CellSchema,
  RequestId,
  maxAiQuestionChars,
  type GeneratedSchema,
} from '@livetables/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AiApi } from '../api/ai.js';
import type { ApiResult } from '../api/client.js';
import type { CellPosition } from '../canvas/flow.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { AiApiProvider, AiSchemaPanel, type AiSchemaPanelProps } from './AiSchemaPanel.js';
import {
  PROBLEM_LABELS,
  generationRequestOf,
  previewOf,
  schemaDiffOf,
  stateOfAnswer,
  type AiSchemaState,
} from './ai-preview.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const render = (content: ReactNode, locale: 'en' | 'ru' | 'es' = 'en') =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <TooltipProvider>{content}</TooltipProvider>
    </I18nProvider>,
  );
const leakedKeys = (html: string) =>
  Object.keys(MESSAGES.en).filter((key) => html.includes(`>${key}<`) || html.includes(`"${key}"`));
/** Text as renderToStaticMarkup escapes it. */
const escaped = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The empty Quantity cell of Order's fourth row, and the line total of its first row. */
const EMPTY_CELL: CellPosition = {
  tableId: 'order',
  rowId: 'order-r4',
  columnId: 'order-quantity',
};
const LINE_TOTAL: CellPosition = { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' };

const node = (id: string, kind: string, config: unknown) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: [],
  outputs: [],
  config,
});
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
/** Twice the quantity of `cellId`. */
const doubled = (cellId: string) =>
  CellSchema.parse({
    schemaVersion: 1,
    nodes: [
      node('q', 'cellRef', { ref: { kind: 'cell', id: cellId, label: 'Order.Quantity, row 3' } }),
      node('two', 'constant', { value: { type: 'number', value: '2' } }),
      node('times', 'math', { op: 'multiply' }),
    ],
    edges: [edge('q', 'value', 'times', 'left'), edge('two', 'value', 'times', 'right')],
  });
const PROPOSED = doubled('order-quantity-3');

const storedAt = (position: CellPosition) =>
  sampleWorkbook.tables
    .find((table) => table.id === position.tableId)
    ?.cells.find((cell) => cell.rowId === position.rowId && cell.columnId === position.columnId)
    ?.schema ?? null;

const never = () => new Promise<never>(() => undefined);
const neverApi: AiApi = {
  generateSchema: never,
  debugCell: never,
  cellChat: never,
  deleteCellChat: never,
};

const panel = (
  initial: AiSchemaState,
  props: Partial<AiSchemaPanelProps> = {},
  locale: 'en' | 'ru' | 'es' = 'en',
) =>
  render(
    <AiSchemaPanel
      workbook={sampleWorkbook}
      position={EMPTY_CELL}
      current={null}
      dirty={false}
      show={(value) => JSON.stringify(value)}
      onApply={() => {
        throw new Error('rendering never applies');
      }}
      api={neverApi}
      initial={initial}
      {...props}
    />,
    locale,
  );

const PROBLEMS: AiSchemaProblem[] = [
  AiSchemaProblem.parse({ stage: 'json', code: 'notJson' }),
  AiSchemaProblem.parse({
    stage: 'engine',
    code: 'typeMismatch',
    nodeIds: ['q', 'times'],
    detail: 'text>number',
    path: 'loop/inner',
  }),
];
const LAST_ATTEMPT = '{"nodes": "<script>alert(1)</script>"}';

describe('generationRequestOf', () => {
  it('asks for the cell at the position with the trimmed description', () => {
    expect(generationRequestOf(EMPTY_CELL, '  Twice row 3  ')).toEqual({
      ...EMPTY_CELL,
      description: 'Twice row 3',
    });
  });

  it('asks for nothing with an empty or too long description', () => {
    expect(generationRequestOf(EMPTY_CELL, '   ')).toBeUndefined();
    expect(generationRequestOf(EMPTY_CELL, 'a'.repeat(maxAiQuestionChars + 1))).toBeUndefined();
  });
});

describe('stateOfAnswer', () => {
  const ok = (data: GeneratedSchema): ApiResult<GeneratedSchema> => ({
    ok: true,
    data,
    requestId: RequestId.parse('req_1'),
  });

  it('turns a checked schema into a proposal, never an applied change', () => {
    expect(
      stateOfAnswer(
        ok({ status: 'ok', schema: PROPOSED, attempts: 2, tokens: { input: 1, output: 1 } }),
      ),
    ).toEqual({ kind: 'proposed', schema: PROPOSED, attempts: 2 });
  });

  it('keeps the problems and the last attempt of a failed generation', () => {
    expect(
      stateOfAnswer(
        ok({
          status: 'failed',
          problems: PROBLEMS,
          lastAttempt: LAST_ATTEMPT,
          attempts: 3,
          tokens: { input: 1, output: 1 },
        }),
      ),
    ).toEqual({ kind: 'failed', problems: PROBLEMS, lastAttempt: LAST_ATTEMPT, attempts: 3 });
  });

  it('shows an API failure as an error', () => {
    expect(stateOfAnswer({ ok: false, status: 0, error: { kind: 'network' } })).toEqual({
      kind: 'error',
      error: { kind: 'network' },
    });
  });
});

describe('schemaDiffOf', () => {
  it('marks every node of a new schema as added', () => {
    const diff = schemaDiffOf(null, PROPOSED);
    expect(diff.nodes.map((entry) => entry.change)).toEqual(['added', 'added', 'added']);
    expect(diff.summary).toEqual({
      nodesAdded: 3,
      nodesRemoved: 0,
      nodesChanged: 0,
      edgesAdded: 2,
      edgesRemoved: 0,
    });
  });

  it('marks kept, changed and removed nodes against the current schema', () => {
    const current = CellSchema.parse({
      ...PROPOSED,
      nodes: [
        PROPOSED.nodes[0],
        node('two', 'constant', { value: { type: 'number', value: '3' } }),
        node('old', 'math', { op: 'add' }),
      ],
      edges: [],
    });
    const diff = schemaDiffOf(current, PROPOSED);
    expect(diff.nodes.map(({ node: { id }, change }) => [id, change])).toEqual([
      ['q', 'same'],
      ['two', 'changed'],
      ['times', 'added'],
      ['old', 'removed'],
    ]);
    expect(diff.summary).toMatchObject({ nodesAdded: 1, nodesRemoved: 1, nodesChanged: 1 });
  });
});

describe('previewOf', () => {
  it('is a setCellSchema operation that creates the empty cell, analyzed and applicable', () => {
    const preview = previewOf(sampleWorkbook, EMPTY_CELL, null, PROPOSED);
    expect(preview.plan.kind).toBe('operation');
    if (preview.plan.kind === 'operation') {
      expect(preview.plan.operation).toMatchObject({
        kind: 'setCellSchema',
        presence: 'create',
        from: null,
        to: PROPOSED,
      });
    }
    expect(preview.analysis?.canApply).toBe(true);
    expect(preview.canApply).toBe(true);
  });

  it('cannot be applied when analyzeChange finds an error (cells in a loop)', () => {
    // Line total 1 reads quantity 1; making quantity 1 read line total 1 closes a loop.
    const loop = CellSchema.parse({
      schemaVersion: 1,
      nodes: [node('t', 'cellRef', { ref: { kind: 'cell', id: 'order-total-1', label: 'x' } })],
      edges: [],
    });
    const preview = previewOf(
      sampleWorkbook,
      { ...EMPTY_CELL, rowId: 'order-r1' },
      storedAt({ ...EMPTY_CELL, rowId: 'order-r1' }),
      loop,
    );
    expect(preview.analysis?.diagnostics.map((d) => d.code)).toContain('WORKBOOK_CYCLE');
    expect(preview.canApply).toBe(false);
  });

  it('applies nothing new when the proposal is the stored schema', () => {
    const stored = storedAt(LINE_TOTAL);
    if (stored === null) throw new Error('the line total has a schema');
    const preview = previewOf(sampleWorkbook, LINE_TOTAL, stored, stored);
    expect(preview.plan.kind).toBe('unchanged');
    expect(preview.analysis).toBeUndefined();
    expect(preview.canApply).toBe(true);
  });
});

describe('AiSchemaPanel', () => {
  it('shows nothing without a server', () => {
    expect(panel({ kind: 'idle' }, { api: undefined })).toBe('');
  });

  it('uses the provided AI routes', () => {
    const html = render(
      <AiApiProvider value={neverApi}>
        <AiSchemaPanel
          workbook={sampleWorkbook}
          position={EMPTY_CELL}
          current={null}
          dirty={false}
          show={String}
          onApply={() => false}
        />
      </AiApiProvider>,
    );
    expect(html).toContain(t('ai.schema.title'));
  });

  it('asks for a description; generating waits for one', () => {
    const html = panel({ kind: 'idle' });
    expect(html).toContain(t('ai.schema.note'));
    expect(html).toContain(t('ai.schema.description'));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Write schema<\/button>/);
  });

  it('previews a proposal with the diff, the diagnostics and an apply button', () => {
    const html = panel({ kind: 'proposed', schema: PROPOSED, attempts: 2 });
    expect(html).toContain(t('ai.schema.proposed', { attempts: 2 }));
    expect(html).toContain(
      t('ai.schema.summary', { added: 3, removed: 0, changed: 0, edgesAdded: 2, edgesRemoved: 0 }),
    );
    expect(html.match(/ai-schema__node--added/g)).toHaveLength(3);
    expect(html).toContain(t('diagnostic.listLabel'));
    expect(html).toMatch(/<button[^>]*>Apply schema<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Apply schema<\/button>/);
    expect(html).toContain(t('ai.schema.discard'));
    expect(html).not.toContain(t('ai.schema.replacesDraft'));
  });

  it('warns that applying replaces an unsaved draft', () => {
    const html = panel({ kind: 'proposed', schema: PROPOSED, attempts: 1 }, { dirty: true });
    expect(html).toContain(t('ai.schema.replacesDraft'));
  });

  it('disables apply when the diagnostics hold an error', () => {
    const loop = CellSchema.parse({
      schemaVersion: 1,
      nodes: [node('t', 'cellRef', { ref: { kind: 'cell', id: 'order-total-1', label: 'x' } })],
      edges: [],
    });
    const html = panel(
      { kind: 'proposed', schema: loop, attempts: 1 },
      { position: { ...EMPTY_CELL, rowId: 'order-r1' } },
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply schema<\/button>/);
  });

  it('shows the problems and the last attempt as read-only text', () => {
    const html = panel({
      kind: 'failed',
      problems: PROBLEMS,
      lastAttempt: LAST_ATTEMPT,
      attempts: 3,
    });
    expect(html).toContain(t('ai.schema.failed', { attempts: 3 }));
    expect(html).toContain(t(PROBLEM_LABELS.notJson));
    expect(html).toContain(t(PROBLEM_LABELS.typeMismatch));
    expect(html).toContain(t('ai.schema.problem.nodes', { nodes: 'q, times' }));
    expect(html).toContain('<code>text&gt;number</code>');
    expect(html).toMatch(/<textarea[^>]*readOnly=""/i);
    expect(html).toContain(escaped(LAST_ATTEMPT));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain(t('ai.schema.apply'));
  });

  it('shows an API failure as an error message', () => {
    const html = panel({ kind: 'error', error: { kind: 'network' } });
    expect(html).toContain('class="error-message"');
    expect(html).not.toContain(t('ai.schema.apply'));
  });

  it.each(['ru', 'es'] as const)('is fully translated in %s', (locale) => {
    for (const state of [
      { kind: 'idle' },
      { kind: 'running' },
      { kind: 'proposed', schema: PROPOSED, attempts: 1 },
      { kind: 'failed', problems: PROBLEMS, lastAttempt: LAST_ATTEMPT, attempts: 3 },
    ] as const) {
      const html = panel(state, { dirty: true }, locale);
      expect(leakedKeys(html)).toEqual([]);
      expect(html).not.toContain(t('ai.schema.title'));
    }
  });
});
