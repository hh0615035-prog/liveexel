// "Write with AI" in the schema editor (P46): the member describes what the cell should compute,
// the server writes a schema, checks it (contracts, engine) and repairs it at most twice. Nothing
// is applied automatically: a checked schema shows as a preview (a visual diff against the
// schema the editor shows, and analyzeChange's diagnostics of the setCellSchema operation it
// would be) and is applied only when the member confirms. When every attempt failed, the
// problems and the last attempt show as read-only text. Shown only with a server.
import {
  maxAiQuestionChars,
  type AiSchemaProblem,
  type CellSchema,
  type CellValue,
  type Workbook,
} from '@livetables/contracts';
import { createContext, useContext, useMemo, useState } from 'react';
import type { AiApi } from '../api/ai.js';
import { cellPlaces, referenceLabel, type CellPosition } from '../canvas/flow.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Translate } from '../i18n/translate.js';
import { DiagnosticList } from '../table/TableDialogs.js';
import { Button } from '../ui/Button.js';
import { ErrorMessage } from '../ui/ErrorMessage.js';
import { TextAreaField } from '../ui/Field.js';
import {
  NODE_CHANGE_LABELS,
  PROBLEM_LABELS,
  PROBLEM_STAGE_LABELS,
  generationRequestOf,
  previewOf,
  stateOfAnswer,
  type AiSchemaState,
  type SchemaDiff,
} from './ai-preview.js';
import { describeNode } from './describe.js';

const AiContext = createContext<AiApi | undefined>(undefined);

/** Makes the API's AI routes available to the schema editor. */
export const AiApiProvider = AiContext.Provider;

/** The AI routes, or undefined without a server. */
export const useAiApi = (): AiApi | undefined => useContext(AiContext);

export interface AiSchemaPanelProps {
  readonly workbook: Workbook;
  readonly position: CellPosition;
  /** The schema the editor shows now (the draft, or the stored one): what the preview compares. */
  readonly current: CellSchema | null;
  /** Whether the editor holds an unsaved draft (applying replaces it). */
  readonly dirty: boolean;
  readonly show: (value: CellValue) => string;
  /** Applies a confirmed schema as a setCellSchema operation; true when it was applied. */
  readonly onApply: (schema: CellSchema) => boolean;
  /** Overrides the provider (tests). */
  readonly api?: AiApi | undefined;
  /** The starting state (tests). */
  readonly initial?: AiSchemaState;
}

/** One problem in words: the check that found it, what it is, and where. */
const problemText = (problem: AiSchemaProblem, t: Translate): string =>
  `${t(PROBLEM_STAGE_LABELS[problem.stage])}: ${t(PROBLEM_LABELS[problem.code])}`;

function ProblemList({ problems }: { readonly problems: readonly AiSchemaProblem[] }) {
  const { t } = useI18n();
  return (
    <ul className="ai-schema__problems" aria-label={t('ai.schema.problemsLabel')}>
      {problems.map((problem, index) => (
        <li key={index} className="ai-schema__problem">
          {problemText(problem, t)}
          {problem.nodeIds === undefined ? null : (
            <> {t('ai.schema.problem.nodes', { nodes: problem.nodeIds.join(', ') })}</>
          )}
          {problem.path === undefined ? null : (
            <> {t('ai.schema.problem.path', { path: problem.path })}</>
          )}
          {problem.detail === undefined ? null : (
            <>
              {' '}
              <code>{problem.detail}</code>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The nodes a proposal adds, removes or changes, with the counts of its changes. */
export function DiffView({
  diff,
  workbook,
  show,
}: {
  readonly diff: SchemaDiff;
  readonly workbook: Workbook;
  readonly show: (value: CellValue) => string;
}) {
  const { t } = useI18n();
  const places = useMemo(() => cellPlaces(workbook), [workbook]);
  const cellLabel = (cellId: Parameters<typeof referenceLabel>[2]) =>
    referenceLabel(workbook, places, cellId, t);
  const { summary } = diff;
  return (
    <div className="ai-schema__diff">
      <p className="ai-schema__summary">
        {t('ai.schema.summary', {
          added: summary.nodesAdded,
          removed: summary.nodesRemoved,
          changed: summary.nodesChanged,
          edgesAdded: summary.edgesAdded,
          edgesRemoved: summary.edgesRemoved,
        })}
      </p>
      <ul className="ai-schema__nodes" aria-label={t('ai.schema.diffLabel')}>
        {diff.nodes.map(({ node, change }) => {
          const { label, summary: what } = describeNode(
            node,
            t,
            cellLabel,
            show,
            workbook.customBlocks ?? [],
          );
          return (
            <li
              key={`${change}-${node.id}`}
              className={`ai-schema__node ai-schema__node--${change}`}
            >
              <strong>{t(NODE_CHANGE_LABELS[change])}</strong> {label} <code>{node.id}</code> {what}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AiSchemaPanel({
  workbook,
  position,
  current,
  dirty,
  show,
  onApply,
  api,
  initial = { kind: 'idle' },
}: AiSchemaPanelProps) {
  const { t } = useI18n();
  const provided = useAiApi();
  const ai = api ?? provided;
  const [description, setDescription] = useState('');
  const [state, setState] = useState<AiSchemaState>(initial);

  const proposed = state.kind === 'proposed' ? state.schema : undefined;
  const preview = useMemo(
    () => (proposed === undefined ? undefined : previewOf(workbook, position, current, proposed)),
    [workbook, position, current, proposed],
  );

  if (ai === undefined) return null;

  const request = generationRequestOf(position, description);
  const tooLong = description.trim().length > maxAiQuestionChars;
  const generate = () => {
    if (request === undefined) return;
    setState({ kind: 'running' });
    // The answer only ever becomes a proposal: applying waits for the member's confirmation.
    void ai.generateSchema(workbook.id, request).then((answer) => {
      setState(stateOfAnswer(answer));
    });
  };

  const confirm = () => {
    if (proposed === undefined) return;
    if (onApply(proposed)) setState({ kind: 'idle' });
  };

  const body = () => {
    switch (state.kind) {
      case 'idle':
        return null;
      case 'running':
        return <p role="status">{t('ai.schema.running')}</p>;
      case 'error':
        return <ErrorMessage error={state.error} />;
      case 'failed':
        return (
          <div className="ai-schema__failed">
            <p>{t('ai.schema.failed', { attempts: state.attempts })}</p>
            <ProblemList problems={state.problems} />
            <label className="ai-schema__attempt">
              <span>{t('ai.schema.lastAttempt')}</span>
              <textarea readOnly rows={8} spellCheck={false} value={state.lastAttempt} />
            </label>
          </div>
        );
      case 'proposed': {
        if (preview === undefined) return null;
        return (
          <div className="ai-schema__preview">
            <p>{t('ai.schema.proposed', { attempts: state.attempts })}</p>
            <DiffView diff={preview.diff} workbook={workbook} show={show} />
            {preview.plan.kind === 'gone' ? (
              <p className="schema-editor__warning">{t('schema.gone')}</p>
            ) : null}
            {preview.plan.kind === 'unchanged' ? <p>{t('ai.schema.unchanged')}</p> : null}
            {preview.analysis === undefined ? null : (
              <DiagnosticList analysis={preview.analysis} workbook={workbook} show={show} />
            )}
            {dirty ? (
              <p className="schema-editor__warning">{t('ai.schema.replacesDraft')}</p>
            ) : null}
            <div className="ai-schema__actions">
              <Button variant="primary" disabled={!preview.canApply} onClick={confirm}>
                {t('ai.schema.apply')}
              </Button>
              <Button
                onClick={() => {
                  setState({ kind: 'idle' });
                }}
              >
                {t('ai.schema.discard')}
              </Button>
            </div>
          </div>
        );
      }
    }
  };

  return (
    <section className="ai-schema" aria-label={t('ai.schema.title')}>
      <h3 className="ai-schema__title">{t('ai.schema.title')}</h3>
      <p className="ai-schema__note">{t('ai.schema.note')}</p>
      <TextAreaField
        label={t('ai.schema.description')}
        value={description}
        onChange={setDescription}
        rows={3}
        spellCheck
        error={tooLong ? t('ai.schema.tooLong', { max: maxAiQuestionChars }) : undefined}
      />
      <Button disabled={request === undefined || state.kind === 'running'} onClick={generate}>
        {t('ai.schema.generate')}
      </Button>
      <div aria-live="polite">{body()}</div>
    </section>
  );
}
