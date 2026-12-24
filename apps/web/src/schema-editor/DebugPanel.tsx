// Stepping through a debug run: previous, next, or straight to a block; the current step's inputs
// and outputs; and the external requests of the run (samples used, requests with no sample, and
// what notify blocks would send, which is never sent).
import type { CellValue, NodeKind } from '@livetables/contracts';
import type { TraceEntry } from '@livetables/engine';
import { useId } from 'react';
import { errorMessageKey } from '../evaluation/view.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { Translate } from '../i18n/translate.js';
import { Button } from '../ui/Button.js';
import { SelectField } from '../ui/Field.js';
import { clampStep, nodesInTrace, shownNodeOf, stepOfNode, type DebugRun } from './debug.js';
import { KIND_LABELS } from './describe.js';

const isNodeKind = (kind: string): kind is NodeKind => Object.hasOwn(KIND_LABELS, kind);

/** A block's kind in words; an unknown kind shows as it is. */
export const kindText = (kind: string, t: Translate): string =>
  isNodeKind(kind) ? t(KIND_LABELS[kind]) : kind;

const CHANNELS = {
  inApp: 'schema.debug.channel.inApp',
  email: 'schema.debug.channel.email',
} as const;

export interface DebugPanelProps {
  readonly debug: DebugRun;
  /** The step shown (an index into the trace). */
  readonly step: number;
  readonly onStep: (step: number) => void;
  readonly show: (value: CellValue) => string;
}

function Ports({
  title,
  values,
  show,
}: {
  readonly title: string;
  readonly values: Readonly<Record<string, CellValue>>;
  readonly show: (value: CellValue) => string;
}) {
  const { t } = useI18n();
  const ports = Object.entries(values);
  return (
    <div className="schema-debug__ports">
      <p className="schema-debug__ports-title">{title}</p>
      {ports.length === 0 ? (
        <p className="schema-panel__note">{t('schema.debug.none')}</p>
      ) : (
        <dl>
          {ports.map(([port, value]) => (
            <div key={port} className="schema-debug__port">
              <dt>{port}</dt>
              <dd>{value.type === 'empty' ? t('schema.run.emptyValue') : show(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function StepDetails({
  entry,
  show,
}: {
  readonly entry: TraceEntry;
  readonly show: (value: CellValue) => string;
}) {
  const { t } = useI18n();
  const frame = entry.scope[0];
  return (
    <div className="schema-debug__step">
      <p className="schema-debug__block">
        {t('schema.debug.block', { kind: kindText(entry.kind, t), id: entry.nodeId })}
        {frame === undefined
          ? null
          : ` ${t('schema.debug.inIteration', { node: frame.nodeId, iteration: frame.iteration + 1 })}`}
      </p>
      <div className="schema-debug__values">
        <Ports title={t('schema.debug.inputs')} values={entry.inputs} show={show} />
        <Ports title={t('schema.debug.outputs')} values={entry.outputs} show={show} />
      </div>
      {entry.error === undefined ? null : (
        <p className="schema-debug__error">
          <strong>{t('diagnostic.severity.error')}</strong> {t(errorMessageKey(entry.error))}
        </p>
      )}
    </div>
  );
}

export function DebugPanel({ debug, step, onStep, show }: DebugPanelProps) {
  const { t } = useI18n();
  const titleId = useId();
  const { trace } = debug;
  const at = clampStep(trace, step);
  const entry = trace[at];
  const blocks: readonly string[] = nodesInTrace(trace);
  const shown: string = entry === undefined ? '' : shownNodeOf(entry);
  return (
    <section className="schema-debug" aria-labelledby={titleId}>
      <h3 id={titleId} className="schema-panel__title">
        {t('schema.debug.title')}
      </h3>
      {entry === undefined ? (
        <p className="schema-panel__note">{t('schema.debug.noTrace')}</p>
      ) : (
        <>
          <div className="schema-debug__controls" role="group" aria-label={t('schema.debug.steps')}>
            <Button
              disabled={at === 0}
              onClick={() => {
                onStep(at - 1);
              }}
            >
              {t('schema.debug.previous')}
            </Button>
            <p className="schema-debug__position" aria-live="polite">
              {t('schema.debug.position', { step: at + 1, total: trace.length })}
            </p>
            <Button
              disabled={at === trace.length - 1}
              onClick={() => {
                onStep(at + 1);
              }}
            >
              {t('schema.debug.next')}
            </Button>
            <SelectField
              label={t('schema.debug.jump')}
              value={blocks.includes(shown) ? shown : ''}
              options={[
                ...(blocks.includes(shown) ? [] : [{ value: '', label: t('schema.debug.inBody') }]),
                ...blocks.map((id) => ({ value: id, label: id })),
              ]}
              onChange={(nodeId) => {
                const target = stepOfNode(trace, nodeId);
                if (target !== -1) onStep(target);
              }}
            />
          </div>
          <StepDetails entry={entry} show={show} />
        </>
      )}
      {debug.sampled.length + debug.missing.length + debug.notify.length === 0 ? null : (
        <>
          <p className="schema-debug__ports-title">{t('schema.debug.requests')}</p>
          <ul className="schema-debug__requests">
            {debug.sampled.map((request) => (
              <li key={`sample-${request.nodeId}`}>
                {t('schema.debug.sampled', { node: request.nodeId, url: request.url })}
              </li>
            ))}
            {debug.missing.map((request) => (
              <li key={`missing-${request.nodeId}`}>
                {t('schema.debug.noSample', { node: request.nodeId, url: request.url })}
              </li>
            ))}
            {debug.notify.map((request) => (
              <li key={`notify-${request.nodeId}`}>
                {t('schema.debug.notify', {
                  node: request.nodeId,
                  channel: t(CHANNELS[request.channel]),
                  recipients: request.recipients.join(', '),
                  message: request.message,
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
