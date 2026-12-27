// "Debug with AI" in the schema editor (P47), for a cell with a saved schema. The member asks
// why the cell fails (or anything about it); the server gathers the evidence itself (the run's
// trace and errors, the last run's error codes, the change analysis; no raw values), asks the
// model, checks its suggested fixes and stores the question and answer in the member's own
// chat about the cell. A fix shows as a preview (a visual diff and analyzeChange's diagnostics)
// and is applied only when the member confirms it, as a setCellSchema operation. The member can
// delete the chat. Shown only with a server.
import {
  maxAiQuestionChars,
  type CellId,
  type CellSchema,
  type CellValue,
  type TableId,
  type Workbook,
} from '@livetables/contracts';
import { useEffect, useMemo, useState } from 'react';
import type { AiApi } from '../api/ai.js';
import type { CellPosition } from '../canvas/flow.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { DiagnosticList } from '../table/TableDialogs.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextAreaField } from '../ui/Field.js';
import { DiffView, useAiApi } from './AiSchemaPanel.js';
import {
  ROLE_LABELS,
  debugRequestOf,
  fixAt,
  messageText,
  withAnswer,
  type DebugAskState,
  type DebugChatState,
  type OpenFix,
} from './ai-debug.js';
import { previewOf } from './ai-preview.js';

export interface AiDebugPanelProps {
  readonly workbook: Workbook;
  readonly position: CellPosition;
  /** The stored cell (it has a saved schema) and its table. */
  readonly tableId: TableId;
  readonly cellId: CellId;
  /** The schema the editor shows now (the draft, or the stored one): what a preview compares. */
  readonly current: CellSchema | null;
  /** Whether the editor holds an unsaved draft (applying a fix replaces it). */
  readonly dirty: boolean;
  readonly show: (value: CellValue) => string;
  /** Applies a confirmed fix as a setCellSchema operation; true when it was applied. */
  readonly onApply: (schema: CellSchema) => boolean;
  /** Overrides the provider (tests). */
  readonly api?: AiApi | undefined;
  /** The starting states (tests); the chat is loaded from the server otherwise. */
  readonly initialChat?: DebugChatState;
  readonly initialAsk?: DebugAskState;
  readonly initialOpen?: OpenFix;
  readonly initialConfirming?: boolean;
}

export function AiDebugPanel({
  workbook,
  position,
  tableId,
  cellId,
  current,
  dirty,
  show,
  onApply,
  api,
  initialChat,
  initialAsk = { kind: 'idle' },
  initialOpen,
  initialConfirming = false,
}: AiDebugPanelProps) {
  const { t } = useI18n();
  const provided = useAiApi();
  const ai = api ?? provided;
  const [chat, setChat] = useState<DebugChatState>(initialChat ?? { kind: 'loading' });
  const [ask, setAsk] = useState<DebugAskState>(initialAsk);
  const [question, setQuestion] = useState('');
  const [open, setOpen] = useState<OpenFix | undefined>(initialOpen);
  const [confirming, setConfirming] = useState(initialConfirming);
  const [deleteError, setDeleteError] = useState<unknown>(undefined);
  const [note, setNote] = useState('');

  const workbookId = workbook.id;
  const cell = useMemo(() => ({ workbookId, tableId, cellId }), [workbookId, tableId, cellId]);
  const loadsChat = initialChat === undefined;

  useEffect(() => {
    if (ai === undefined || !loadsChat) return undefined;
    let live = true;
    void ai.cellChat(cell).then((result) => {
      if (!live) return;
      setChat(
        result.ok
          ? { kind: 'ready', messages: result.data.messages }
          : { kind: 'error', error: result.error },
      );
    });
    return () => {
      live = false;
    };
  }, [ai, cell, loadsChat]);

  const messages = chat.kind === 'ready' ? chat.messages : [];
  const fix = fixAt(messages, open);
  const fixSchema = fix?.schema;
  const preview = useMemo(
    () => (fixSchema === undefined ? undefined : previewOf(workbook, position, current, fixSchema)),
    [workbook, position, current, fixSchema],
  );

  if (ai === undefined) return null;

  const request = debugRequestOf(question);
  const tooLong = question.trim().length > maxAiQuestionChars;

  const send = () => {
    if (request === undefined) return;
    setAsk({ kind: 'running' });
    setNote('');
    // The answer only ever joins the chat: a fix waits for the member's confirmation.
    void ai.debugCell(cell, request).then((result) => {
      if (!result.ok) {
        setAsk({ kind: 'error', error: result.error });
        return;
      }
      setChat((previous) => ({
        kind: 'ready',
        messages: withAnswer(previous.kind === 'ready' ? previous.messages : [], result.data),
      }));
      setAsk({
        kind: 'answered',
        droppedFixes: result.data.droppedFixes,
        truncated: result.data.truncated,
      });
      setQuestion('');
    });
  };

  const remove = () => {
    setDeleteError(undefined);
    void ai.deleteCellChat(cell).then((result) => {
      if (!result.ok) {
        setDeleteError(result.error);
        return;
      }
      setConfirming(false);
      setOpen(undefined);
      setAsk({ kind: 'idle' });
      setChat({ kind: 'ready', messages: [] });
      setNote(t('ai.debug.deleted'));
    });
  };

  const confirmFix = () => {
    if (fixSchema === undefined) return;
    if (onApply(fixSchema)) setOpen(undefined);
  };

  const previewBlock = () => {
    if (preview === undefined) return null;
    return (
      <div className="ai-debug__preview">
        <DiffView diff={preview.diff} workbook={workbook} show={show} />
        {preview.plan.kind === 'gone' ? (
          <p className="schema-editor__warning">{t('schema.gone')}</p>
        ) : null}
        {preview.plan.kind === 'unchanged' ? <p>{t('ai.debug.unchanged')}</p> : null}
        {preview.analysis === undefined ? null : (
          <DiagnosticList analysis={preview.analysis} workbook={workbook} show={show} />
        )}
        {dirty ? <p className="schema-editor__warning">{t('ai.schema.replacesDraft')}</p> : null}
        <div className="ai-schema__actions">
          <Button variant="primary" disabled={!preview.canApply} onClick={confirmFix}>
            {t('ai.debug.apply')}
          </Button>
          <Button
            onClick={() => {
              setOpen(undefined);
            }}
          >
            {t('ai.debug.closePreview')}
          </Button>
        </div>
      </div>
    );
  };

  const chatBlock = () => {
    switch (chat.kind) {
      case 'loading':
        return <p role="status">{t('ai.debug.loading')}</p>;
      case 'error':
        return <ErrorMessage error={chat.error} />;
      case 'ready':
        if (chat.messages.length === 0) return <p>{t('ai.debug.empty')}</p>;
        return (
          <ol className="ai-debug__messages" aria-label={t('ai.debug.messagesLabel')}>
            {chat.messages.map((message) => (
              <li
                key={message.id}
                className={`ai-debug__message ai-debug__message--${message.role}`}
              >
                <span className="ai-debug__role">{t(ROLE_LABELS[message.role])}</span>
                <p className="ai-debug__text">{messageText(message, t)}</p>
                {message.fixes.length === 0 ? null : (
                  <ul className="ai-debug__fixes" aria-label={t('ai.debug.fixes')}>
                    {message.fixes.map((suggested, index) => {
                      const shown = open?.messageId === message.id && open.index === index;
                      return (
                        <li key={index} className="ai-debug__fix">
                          <span>{suggested.summary}</span>{' '}
                          {shown ? (
                            previewBlock()
                          ) : (
                            <Button
                              onClick={() => {
                                setOpen({ messageId: message.id, index });
                              }}
                            >
                              {t('ai.debug.preview')}
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        );
    }
  };

  const askBlock = () => {
    switch (ask.kind) {
      case 'idle':
        return null;
      case 'running':
        return <p role="status">{t('ai.debug.running')}</p>;
      case 'error':
        return <ErrorMessage error={ask.error} />;
      case 'answered':
        return (
          <>
            {ask.droppedFixes === 0 ? null : (
              <p>{t('ai.debug.dropped', { count: ask.droppedFixes })}</p>
            )}
            {ask.truncated ? <p>{t('ai.debug.truncated')}</p> : null}
          </>
        );
    }
  };

  const hasMessages = messages.length > 0;

  return (
    <section className="ai-debug" aria-label={t('ai.debug.title')}>
      <h3 className="ai-schema__title">{t('ai.debug.title')}</h3>
      <p className="ai-schema__note">{t('ai.debug.note')}</p>
      <div aria-live="polite">{chatBlock()}</div>
      <TextAreaField
        label={t('ai.debug.question')}
        value={question}
        onChange={setQuestion}
        rows={2}
        spellCheck
        error={tooLong ? t('ai.schema.tooLong', { max: maxAiQuestionChars }) : undefined}
      />
      <div className="ai-schema__actions">
        <Button disabled={request === undefined || ask.kind === 'running'} onClick={send}>
          {t('ai.debug.ask')}
        </Button>
        {confirming ? null : (
          <Button
            disabled={!hasMessages}
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t('ai.debug.delete')}
          </Button>
        )}
      </div>
      {confirming ? (
        <div className="ai-debug__confirm" role="group" aria-label={t('ai.debug.delete')}>
          <p>{t('ai.debug.deleteConfirm')}</p>
          <div className="ai-schema__actions">
            <Button variant="primary" onClick={remove}>
              {t('ai.debug.deleteYes')}
            </Button>
            <Button
              onClick={() => {
                setConfirming(false);
              }}
            >
              {t('ai.debug.deleteNo')}
            </Button>
          </div>
          {deleteError === undefined ? null : <ErrorMessage error={deleteError} />}
        </div>
      ) : null}
      <div aria-live="polite">
        {askBlock()}
        {note === '' ? null : <p>{note}</p>}
      </div>
    </section>
  );
}
