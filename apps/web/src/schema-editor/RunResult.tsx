// What a run of the draft gives (Ctrl+Enter): the edited cell's value, why it fails, and the
// other cells it would change. A preview only: nothing is applied.
import type { CellValue, Workbook } from '@livetables/contracts';
import { useId } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { errorMessageKey } from '../evaluation/view.js';
import { cellLabelOf } from '../table/describe.js';
import type { RunOutcome } from './run.js';

const PROBLEMS: Readonly<Record<Exclude<RunOutcome['kind'], 'result'>, MessageKey>> = {
  nothing: 'schema.run.nothing',
  gone: 'schema.gone',
  cycle: 'schema.run.cycle',
  rejected: 'schema.run.rejected',
};

export interface RunResultProps {
  readonly outcome: RunOutcome;
  readonly workbook: Workbook;
  /** The edited cell, in words. */
  readonly cell: string;
  /** A value as its cell shows it (undefined: the edited cell). */
  readonly show: (value: CellValue, cellId: string | undefined) => string;
}

export function RunResult({ outcome, workbook, cell, show }: RunResultProps) {
  const { t } = useI18n();
  const titleId = useId();
  const shown = (value: CellValue, cellId: string | undefined) =>
    value.type === 'empty' ? t('schema.run.emptyValue') : show(value, cellId);
  return (
    <section className="schema-run" aria-labelledby={titleId}>
      <h3 id={titleId} className="schema-panel__title">
        {t('schema.run.title')}
      </h3>
      <p className="schema-panel__note">{t('schema.run.preview')}</p>
      {outcome.kind === 'result' ? (
        <>
          <p className="schema-run__value">
            {t('schema.run.value', { cell, value: shown(outcome.value, undefined) })}
          </p>
          {outcome.errors.length === 0 ? null : (
            <>
              <p className="schema-run__failed">
                <strong>{t('diagnostic.severity.error')}</strong> {t('schema.run.failed')}
              </p>
              <ul className="schema-run__errors">
                {outcome.errors.map((code) => (
                  <li key={code}>{t(errorMessageKey(code))}</li>
                ))}
              </ul>
            </>
          )}
          {outcome.pending ? <p className="schema-panel__note">{t('schema.run.pending')}</p> : null}
          {outcome.others.length === 0 ? null : (
            <>
              <p>{t('schema.run.others')}</p>
              <ul className="schema-run__others">
                {outcome.others.map((other) => (
                  <li key={other.cellId}>
                    {t('schema.run.other', {
                      cell: cellLabelOf(workbook, other.cellId, t),
                      value: shown(other.value, other.cellId),
                    })}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="schema-run__value">{t(PROBLEMS[outcome.kind])}</p>
      )}
    </section>
  );
}
