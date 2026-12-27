// The AI debugger of a failing cell (P47), as the schema editor shows it: the member's own chat
// about the cell, a question, and the fixes the server checked. A fix is only ever previewed
// here (see previewOf); it changes the workbook only when the member confirms it. Pure: the
// panel renders it.
import {
  DebugCellRequest,
  maxAiChatMessagesPerCell,
  maxAiQuestionChars,
  type AiChatMessage,
  type AiFix,
  type DebugCellAnswer,
} from '@livetables/contracts';
import type { ApiFailure } from '../api/failure.js';
import type { MessageKey } from '../i18n/translate.js';

/** The chat as the panel has it. */
export type DebugChatState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly messages: readonly AiChatMessage[] }
  | { readonly kind: 'error'; readonly error: ApiFailure };

/** Asking, or what the last answer said beside its messages. */
export type DebugAskState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'answered'; readonly droppedFixes: number; readonly truncated: boolean }
  | { readonly kind: 'error'; readonly error: ApiFailure };

/** The fix shown as a preview: its message and its place in that message's fixes. */
export interface OpenFix {
  readonly messageId: number;
  readonly index: number;
}

/**
 * The request for `question`: without a question when it is blank (the server then explains why
 * the cell fails), undefined when it is too long.
 */
export const debugRequestOf = (question: string): DebugCellRequest | undefined => {
  const trimmed = question.trim();
  if (trimmed === '') return {};
  if (trimmed.length > maxAiQuestionChars) return undefined;
  const request = DebugCellRequest.safeParse({ question: trimmed });
  return request.success ? request.data : undefined;
};

/** The chat with a new question and its answer, keeping the newest the server keeps. */
export const withAnswer = (
  messages: readonly AiChatMessage[],
  answer: DebugCellAnswer,
): AiChatMessage[] =>
  [...messages, answer.question, answer.answer].slice(-maxAiChatMessagesPerCell);

/** The fix `open` points at, if its message is still in the chat. */
export const fixAt = (
  messages: readonly AiChatMessage[],
  open: OpenFix | undefined,
): AiFix | undefined =>
  open === undefined
    ? undefined
    : messages.find((message) => message.id === open.messageId)?.fixes[open.index];

export const ROLE_LABELS: Readonly<Record<AiChatMessage['role'], MessageKey>> = {
  user: 'ai.debug.you',
  assistant: 'ai.debug.assistant',
};

/** What a message shows: a question left blank asked why the cell fails. */
export const messageText = (message: AiChatMessage, t: (key: MessageKey) => string): string =>
  message.role === 'user' && message.text === '' ? t('ai.debug.defaultQuestion') : message.text;
