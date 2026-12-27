import {
  AiChatMessage,
  CellId,
  CellSchema,
  RequestId,
  TableId,
  maxAiChatMessagesPerCell,
  maxAiQuestionChars,
  type SchemaNode,
} from '@livetables/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AiApi } from '../api/ai.js';
import type { CellPosition } from '../canvas/flow.js';
import { I18nProvider } from '../i18n/I18nProvider.js';
import { MESSAGES, translate, type MessageKey } from '../i18n/translate.js';
import { TooltipProvider } from '../ui/Tooltip.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { AiDebugPanel, type AiDebugPanelProps } from './AiDebugPanel.js';
import {
  debugRequestOf,
  fixAt,
  messageText,
  withAnswer,
  type DebugAskState,
  type DebugChatState,
} from './ai-debug.js';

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

/** The line total of Order's first row: a saved schema (price times quantity). */
const LINE_TOTAL: CellPosition = { tableId: 'order', rowId: 'order-r1', columnId: 'order-total' };
const STORED = ((): CellSchema => {
  const schema = sampleWorkbook.tables
    .find((table) => table.id === 'order')
    ?.cells.find((cell) => cell.id === 'order-total-1')?.schema;
  if (schema === undefined) throw new Error('the sample has no line total schema');
  return schema;
})();
/** A fix that divides instead of multiplying: one changed block. */
const DIVIDING: CellSchema = {
  ...STORED,
  nodes: STORED.nodes.map((node): SchemaNode =>
    node.kind === 'math' ? { ...node, config: { ...node.config, op: 'divide' } } : node,
  ),
};

const message = (id: number, role: 'user' | 'assistant', text: string, fixes = 0) =>
  AiChatMessage.parse({
    id,
    role,
    text,
    fixes: Array.from({ length: fixes }, (_, index) => ({
      summary: `Fix ${String(index + 1)}: divide instead.`,
      schema: DIVIDING,
    })),
    createdAt: '2026-01-01T00:00:00.000Z',
  });
const EXPLANATION = 'The quantity is <script>alert(1)</script> zero.';
const MESSAGES_SHOWN = [message(1, 'user', ''), message(2, 'assistant', EXPLANATION, 1)];

const never = () => new Promise<never>(() => undefined);
const neverApi: AiApi = {
  generateSchema: never,
  debugCell: never,
  cellChat: never,
  deleteCellChat: never,
};

const panel = (
  chat: DebugChatState,
  props: Partial<AiDebugPanelProps> = {},
  locale: 'en' | 'ru' | 'es' = 'en',
) =>
  render(
    <AiDebugPanel
      workbook={sampleWorkbook}
      position={LINE_TOTAL}
      tableId={TableId.parse('order')}
      cellId={CellId.parse('order-total-1')}
      current={STORED}
      dirty={false}
      show={(value) => JSON.stringify(value)}
      onApply={() => {
        throw new Error('rendering never applies');
      }}
      api={neverApi}
      initialChat={chat}
      {...props}
    />,
    locale,
  );

const READY: DebugChatState = { kind: 'ready', messages: MESSAGES_SHOWN };

describe('debugRequestOf', () => {
  it('asks without a question when it is blank, and with the trimmed question otherwise', () => {
    expect(debugRequestOf('   ')).toEqual({});
    expect(debugRequestOf('  Why zero?  ')).toEqual({ question: 'Why zero?' });
  });

  it('asks nothing with a question that is too long', () => {
    expect(debugRequestOf('a'.repeat(maxAiQuestionChars + 1))).toBeUndefined();
  });
});

describe('the chat', () => {
  it('adds a question and its answer, keeping the newest messages the server keeps', () => {
    const old = Array.from({ length: maxAiChatMessagesPerCell }, (_, i) =>
      message(i + 1, i % 2 === 0 ? 'user' : 'assistant', `m${String(i)}`),
    );
    const next = withAnswer(old, {
      question: message(100, 'user', 'Why?'),
      answer: message(101, 'assistant', 'Because.'),
      droppedFixes: 0,
      truncated: false,
      tokens: { input: 1, output: 1 },
    });
    expect(next).toHaveLength(maxAiChatMessagesPerCell);
    expect(next.slice(-2).map((m) => m.id)).toEqual([100, 101]);
    expect(next[0]?.id).toBe(3);
  });

  it('finds the open fix, and shows a blank question as the default one', () => {
    expect(fixAt(MESSAGES_SHOWN, { messageId: 2, index: 0 })?.schema).toEqual(DIVIDING);
    expect(fixAt(MESSAGES_SHOWN, { messageId: 2, index: 1 })).toBeUndefined();
    expect(fixAt(MESSAGES_SHOWN, { messageId: 9, index: 0 })).toBeUndefined();
    expect(fixAt(MESSAGES_SHOWN, undefined)).toBeUndefined();
    expect(messageText(message(1, 'user', ''), t)).toBe(t('ai.debug.defaultQuestion'));
    expect(messageText(message(1, 'user', 'Mine'), t)).toBe('Mine');
  });
});

describe('AiDebugPanel', () => {
  it('renders nothing without a server', () => {
    expect(panel(READY, { api: undefined })).toBe('');
  });

  it('shows loading and an empty chat, with delete turned off', () => {
    expect(panel({ kind: 'loading' })).toContain(t('ai.debug.loading'));
    const empty = panel({ kind: 'ready', messages: [] });
    expect(empty).toContain(t('ai.debug.empty'));
    expect(empty).toContain(escaped(t('ai.debug.note')));
    expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>Delete chat<\/button>/);
  });

  it('shows the messages as plain text, with each fix to preview', () => {
    const html = panel(READY);
    expect(html).toContain(t('ai.debug.defaultQuestion'));
    expect(html).toContain(escaped(EXPLANATION));
    expect(html).not.toContain('<script>');
    expect(html).toContain('Fix 1: divide instead.');
    expect(html).toContain(t('ai.debug.preview'));
    expect(html).not.toContain(t('ai.debug.apply'));
  });

  it('previews a fix with its diff and diagnostics, applied only on confirmation', () => {
    const html = panel(READY, { initialOpen: { messageId: 2, index: 0 } });
    expect(html).toContain(escaped(t('ai.schema.change.changed')));
    expect(html).toContain(
      t('ai.schema.summary', { added: 0, removed: 0, changed: 1, edgesAdded: 0, edgesRemoved: 0 }),
    );
    expect(html).toMatch(/<button[^>]*>Apply fix<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Apply fix<\/button>/);
    expect(html).toContain(t('ai.debug.closePreview'));
    expect(panel(READY, { initialOpen: { messageId: 2, index: 0 }, dirty: true })).toContain(
      t('ai.schema.replacesDraft'),
    );
  });

  it('says how many fixes were left out and when the answer was cut', () => {
    const answered: DebugAskState = { kind: 'answered', droppedFixes: 2, truncated: true };
    const html = panel(READY, { initialAsk: answered });
    expect(html).toContain(t('ai.debug.dropped', { count: 2 }));
    expect(html).toContain(t('ai.debug.truncated'));
    expect(panel(READY, { initialAsk: { kind: 'running' } })).toContain(t('ai.debug.running'));
  });

  it('shows errors and asks before deleting', () => {
    const error = {
      code: 'NOT_FOUND' as const,
      message: 'errors.ai.noSchema',
      requestId: RequestId.parse('req_1'),
    };
    expect(panel(READY, { initialAsk: { kind: 'error', error } })).toContain(
      escaped(t('errors.ai.noSchema')),
    );
    const confirm = panel(READY, { initialConfirming: true });
    expect(confirm).toContain(t('ai.debug.deleteConfirm'));
    expect(confirm).toContain(t('ai.debug.deleteYes'));
    expect(confirm).toContain(t('ai.debug.deleteNo'));
  });

  it('is translated in every locale', () => {
    for (const locale of ['en', 'ru', 'es'] as const) {
      for (const html of [
        panel({ kind: 'loading' }, {}, locale),
        panel({ kind: 'ready', messages: [] }, {}, locale),
        panel(READY, { initialOpen: { messageId: 2, index: 0 } }, locale),
        panel(
          READY,
          {
            initialAsk: { kind: 'answered', droppedFixes: 1, truncated: true },
            initialConfirming: true,
          },
          locale,
        ),
      ]) {
        expect(leakedKeys(html)).toEqual([]);
      }
    }
  });
});
