import type { CellId } from '@livetables/contracts';
import { useEffect, useId, useMemo, useRef } from 'react';
import { useStore } from 'zustand';
import { cellPlaces, referenceLabel } from '../canvas/flow.js';
import { useEvaluation } from '../evaluation/EvaluationProvider.js';
import { errorMessageKey, type TerminalEntry } from '../evaluation/view.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { IconButton } from '../ui/IconButton.js';
import { ChevronIcon } from '../ui/icons.js';
import { EmptyState } from '../ui/states.js';
import { useOptionalWorkbookStore } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';
import type { WorkbookStore } from '../workbook/store.js';

export interface TerminalPanelProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  /** Selects a cell on the canvas (an entry was activated). */
  readonly onSelectCell?: (cellId: CellId) => void;
  /** The time zone entries are shown in. Absent: the system's. */
  readonly timeZone?: string;
}

/** The entries, oldest first: each names its cell and selects it when activated. */
function EntryList({
  store,
  entries,
  onSelectCell,
  timeZone,
}: {
  readonly store: WorkbookStore;
  readonly entries: readonly TerminalEntry[];
  readonly onSelectCell: ((cellId: CellId) => void) | undefined;
  readonly timeZone: string | undefined;
}) {
  const { t, locale } = useI18n();
  const workbook = useStore(store, selectWorkbook);
  const places = useMemo(() => cellPlaces(workbook), [workbook]);
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        timeStyle: 'medium',
        ...(timeZone === undefined ? {} : { timeZone }),
      }),
    [locale, timeZone],
  );
  return (
    <ol className="terminal__entries">
      {entries.map((entry) => {
        const cell = referenceLabel(workbook, places, entry.cellId, t);
        const message = t(errorMessageKey(entry.code));
        return (
          <li key={entry.id}>
            <button
              type="button"
              className="terminal__entry"
              aria-label={t('terminal.entry', {
                time: time.format(entry.at),
                cell,
                code: entry.code,
                message,
              })}
              onClick={() => {
                onSelectCell?.(entry.cellId);
              }}
            >
              <time className="terminal__time" dateTime={new Date(entry.at).toISOString()}>
                {time.format(entry.at)}
              </time>
              <span className="terminal__cell">{cell}</span>
              <code className="terminal__code">{entry.code}</code>
              <span className="terminal__message">{message}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The bottom terminal panel: cell errors, newest at the bottom (activating one selects its cell).
 * Its header stays visible when collapsed; the toggle says whether the body is expanded.
 */
export function TerminalPanel({ open, onToggle, onSelectCell, timeZone }: TerminalPanelProps) {
  const { t } = useI18n();
  const titleId = useId();
  const bodyId = useId();
  const store = useOptionalWorkbookStore();
  const { entries } = useEvaluation();
  const bodyRef = useRef<HTMLDivElement>(null);
  const newest = entries.at(-1)?.id;

  // Keeps the newest entry in view.
  useEffect(() => {
    const body = bodyRef.current;
    if (body !== null && newest !== undefined) body.scrollTop = body.scrollHeight;
  }, [newest]);

  return (
    <section className="terminal" aria-labelledby={titleId}>
      <div className="terminal__header">
        <h2 className="terminal__title" id={titleId}>
          {t('terminal.title')}
        </h2>
        <IconButton
          label={t(open ? 'terminal.hide' : 'terminal.show')}
          icon={<ChevronIcon direction={open ? 'down' : 'up'} />}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        />
      </div>
      <div className="terminal__body" id={bodyId} role="log" hidden={!open} ref={bodyRef}>
        {store === undefined || entries.length === 0 ? (
          <EmptyState message="terminal.empty" />
        ) : (
          <EntryList
            store={store}
            entries={entries}
            onSelectCell={onSelectCell}
            timeZone={timeZone}
          />
        )}
      </div>
    </section>
  );
}
