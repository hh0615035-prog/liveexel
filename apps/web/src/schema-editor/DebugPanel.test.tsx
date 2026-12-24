import { MemberId, NodeId, type CellValue } from '@livetables/contracts';
import type { TraceEntry } from '@livetables/engine';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { DebugPanel, kindText } from './DebugPanel.js';
import type { DebugRun } from './debug.js';

const t = (key: MessageKey, params?: Record<string, string | number>) =>
  translate('en', key, params);
const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

const number = (value: string): CellValue => ({ type: 'number', value });
const entry = (
  order: number,
  nodeId: string,
  kind: string,
  inputs: Readonly<Record<string, CellValue>>,
  outputs: Readonly<Record<string, CellValue>>,
  extra: { around?: string; error?: string } = {},
): TraceEntry => ({
  order,
  nodeId: NodeId.parse(nodeId),
  kind,
  scope: extra.around === undefined ? [] : [{ nodeId: NodeId.parse(extra.around), iteration: 1 }],
  inputs,
  outputs,
  ...(extra.error === undefined ? {} : { error: extra.error }),
});

const TRACE: readonly TraceEntry[] = [
  entry(0, 'price', 'constant', {}, { value: number('3') }),
  entry(1, 'line', 'math', { left: number('3'), right: { type: 'empty' } }, { value: number('6') }),
];

const run = (overrides: Partial<DebugRun> = {}): DebugRun => ({
  value: number('6'),
  errors: [],
  trace: TRACE,
  sampled: [],
  missing: [],
  notify: [],
  budgetUsed: { steps: 2, depth: 0, millis: 0, repeatIterations: 0 },
  ...overrides,
});

const render = (debug: DebugRun, step: number) =>
  renderToStaticMarkup(
    <I18nProvider locale="en">
      <TooltipProvider>
        <DebugPanel
          debug={debug}
          step={step}
          onStep={() => undefined}
          show={(value) => `shown:${value.type}`}
        />
      </TooltipProvider>
    </I18nProvider>,
  );

describe('DebugPanel', () => {
  it('is a labelled section with step controls in a named group', () => {
    const html = render(run(), 1);
    expect(html).toMatch(/<section class="schema-debug" aria-labelledby="([^"]+)"><h3 id="\1"/);
    expect(html).toContain(`>${t('schema.debug.title')}</h3>`);
    expect(html).toContain(
      `class="schema-debug__controls" role="group" aria-label="${t('schema.debug.steps')}"`,
    );
    expect(html).toContain(
      `<p class="schema-debug__position" aria-live="polite">${t('schema.debug.position', { step: 2, total: 2 })}</p>`,
    );
  });

  it('turns off Previous on the first step and Next on the last', () => {
    const first = render(run(), 0);
    expect(first).toMatch(new RegExp(`disabled=""[^>]*>${t('schema.debug.previous')}</button>`));
    expect(first).not.toMatch(new RegExp(`disabled=""[^>]*>${t('schema.debug.next')}</button>`));
    const last = render(run(), 1);
    expect(last).toMatch(new RegExp(`disabled=""[^>]*>${t('schema.debug.next')}</button>`));
    expect(last).not.toMatch(new RegExp(`disabled=""[^>]*>${t('schema.debug.previous')}</button>`));
    // A step past the end shows the last one.
    expect(render(run(), 9)).toContain(t('schema.debug.position', { step: 2, total: 2 }));
  });

  it('offers every block that ran to jump to, with the current one chosen', () => {
    const html = render(run(), 0);
    expect(html).toContain(`>${t('schema.debug.jump')}</label>`);
    expect(html).toContain('<option value="price" selected="">price</option>');
    expect(html).toContain('<option value="line">line</option>');
    expect(html).not.toContain(t('schema.debug.inBody'));
  });

  it('shows the step’s block, its inputs and its outputs', () => {
    const html = render(run(), 1);
    expect(html).toContain(
      escaped(t('schema.debug.block', { kind: t('schema.kind.math'), id: 'line' })),
    );
    expect(html).toContain(`>${t('schema.debug.inputs')}</p>`);
    expect(html).toContain('<dt>left</dt><dd>shown:number</dd>');
    expect(html).toContain(`<dt>right</dt><dd>${t('schema.run.emptyValue')}</dd>`);
    expect(html).toContain(`>${t('schema.debug.outputs')}</p>`);
    expect(html).toContain('<dt>value</dt><dd>shown:number</dd>');
    expect(render(run(), 0)).toContain(`>${t('schema.debug.none')}</p>`);
  });

  it('shows a step inside a repeat with its round, and the error it raised', () => {
    const inside = entry(0, 'inner', 'math', {}, {}, { around: 'loop', error: 'TypeMismatch' });
    const html = render(run({ trace: [inside, ...TRACE] }), 0);
    expect(html).toContain(escaped(t('schema.debug.inIteration', { node: 'loop', iteration: 2 })));
    expect(html).toContain(`<option value="" selected="">${t('schema.debug.inBody')}</option>`);
    expect(html).toContain(
      `<p class="schema-debug__error"><strong>${t('diagnostic.severity.error')}</strong> ${t('cellError.TypeMismatch')}</p>`,
    );
  });

  it('says when no block ran', () => {
    const html = render(run({ trace: [] }), 0);
    expect(html).toContain(t('schema.debug.noTrace'));
    expect(html).not.toContain('schema-debug__controls');
  });

  it('lists the samples used, the requests left open, and what notify would send', () => {
    const member = MemberId.parse('member-1');
    const html = render(
      run({
        sampled: [
          {
            kind: 'httpGet',
            nodeId: NodeId.parse('rate'),
            url: 'https://example.com/rate',
            cacheTtlSeconds: 60,
          },
        ],
        missing: [
          {
            kind: 'httpGet',
            nodeId: NodeId.parse('other'),
            url: 'https://example.com/other',
            cacheTtlSeconds: 60,
          },
        ],
        notify: [
          {
            kind: 'notify',
            nodeId: NodeId.parse('tell'),
            channel: 'email',
            message: 'Total is 6',
            recipients: [member, MemberId.parse('member-2')],
          },
        ],
      }),
      1,
    );
    expect(html).toContain(t('schema.debug.requests'));
    expect(html).toContain(
      `<li>${t('schema.debug.sampled', { node: 'rate', url: 'https://example.com/rate' })}</li>`,
    );
    expect(html).toContain(
      `<li>${t('schema.debug.noSample', { node: 'other', url: 'https://example.com/other' })}</li>`,
    );
    expect(html).toContain(
      `<li>${escaped(
        t('schema.debug.notify', {
          node: 'tell',
          channel: t('schema.debug.channel.email'),
          recipients: 'member-1, member-2',
          message: 'Total is 6',
        }),
      )}</li>`,
    );
    expect(render(run(), 1)).not.toContain(t('schema.debug.requests'));
  });

  it('names kinds in words, and shows an unknown kind as it is', () => {
    expect(kindText('math', t)).toBe(t('schema.kind.math'));
    expect(kindText('mystery', t)).toBe('mystery');
    expect(kindText('toString', t)).toBe('toString');
  });
});
