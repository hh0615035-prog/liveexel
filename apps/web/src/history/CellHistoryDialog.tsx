// The past values of a live cell with history on (P44): Cells menu → Past values… lists the
// values cell_history recorded for it, newest first, with when each was recorded. Old values are
// thinned out and then removed by the worker's daily clean-up (cellHistory* in limits.ts).
import {
  type Cell,
  cellHistoryDownsampleAfterDays,
  cellHistoryDownsampleMinutes,
  cellHistoryRetentionDays,
  type CellHistoryEntry,
  type CellId,
  type CellValue,
  type TableId,
  type WorkbookId,
} from '@livetables/contracts';
import { createContext, useContext, useEffect, useState } from 'react';
import type { HistoryApi } from '../api/history.js';
import { formatDateTime, localeRulesOf } from '../grid/locale-format.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { Dialog } from '../ui/Dialog.js';
import { EmptyState, ErrorState, LoadingState, type ScreenState } from '../ui/states.js';

const HistoryApiContext = createContext<HistoryApi | undefined>(undefined);

/** Makes the API's history routes available to the tables (the past values of a cell). */
export const HistoryApiProvider = HistoryApiContext.Provider;

/** The history routes, or undefined without a server. */
export const useHistoryApi = (): HistoryApi | undefined => useContext(HistoryApiContext);

/** Whether the server records a cell's past values: a live cell with history on. */
export const recordsPastValues = (cell: Cell | undefined): boolean =>
  cell?.schema !== undefined && cell.settings?.historyEnabled === true;

export interface CellHistoryViewProps {
  readonly cellName: string;
  /** A value as the cell shows it (its column's format, the user's language). */
  readonly show: (value: CellValue) => string;
  readonly state: ScreenState<readonly CellHistoryEntry[]>;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}

/** The past values from their state (rendered without effects, so it is tested statically). */
export function CellHistoryList({
  show,
  state,
  onRetry,
}: Pick<CellHistoryViewProps, 'show' | 'state' | 'onRetry'>) {
  const { t, locale } = useI18n();
  const rules = localeRulesOf(locale);
  return (
    <>
      {state.status === 'loading' ? <LoadingState message="cellHistory.loading" /> : null}
      {state.status === 'error' ? <ErrorState error={state.error} onRetry={onRetry} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? (
        <EmptyState message="cellHistory.empty" />
      ) : null}
      {state.status === 'ready' && state.data.length > 0 ? (
        <table className="cell-history">
          <thead>
            <tr>
              <th scope="col">{t('cellHistory.value')}</th>
              <th scope="col">{t('cellHistory.recordedAt')}</th>
            </tr>
          </thead>
          <tbody>
            {state.data.map((entry, index) => (
              <tr key={`${entry.recordedAt}-${String(index)}`}>
                <td>
                  {entry.value.type === 'empty' ? t('review.value.empty') : show(entry.value)}
                </td>
                <td>{formatDateTime(rules, entry.recordedAt, 'datetime')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}

/** The dialog around the past values. */
export function CellHistoryView({ cellName, show, state, onRetry, onClose }: CellHistoryViewProps) {
  const { t } = useI18n();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('cellHistory.title', { cell: cellName })}
      description={t('cellHistory.description', {
        after: cellHistoryDownsampleAfterDays,
        minutes: cellHistoryDownsampleMinutes,
        retention: cellHistoryRetentionDays,
      })}
      closeLabel={t('settings.close')}
    >
      <CellHistoryList show={show} state={state} onRetry={onRetry} />
    </Dialog>
  );
}

export interface CellHistoryDialogProps {
  readonly api: HistoryApi;
  readonly workbookId: WorkbookId;
  readonly tableId: TableId;
  readonly cellId: CellId;
  readonly cellName: string;
  readonly show: (value: CellValue) => string;
  readonly onClose: () => void;
}

export function CellHistoryDialog({
  api,
  workbookId,
  tableId,
  cellId,
  cellName,
  show,
  onClose,
}: CellHistoryDialogProps) {
  const [state, setState] = useState<ScreenState<readonly CellHistoryEntry[]>>({
    status: 'loading',
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void api.cellHistory(workbookId, tableId, cellId).then((result) => {
      if (!current) return;
      setState(
        result.ok
          ? { status: 'ready', data: result.data.entries }
          : { status: 'error', error: result.error },
      );
    });
    return () => {
      current = false;
    };
  }, [api, workbookId, tableId, cellId, attempt]);
  return (
    <CellHistoryView
      cellName={cellName}
      show={show}
      state={state}
      onRetry={() => {
        setState({ status: 'loading' });
        setAttempt((n) => n + 1);
      }}
      onClose={onClose}
    />
  );
}
