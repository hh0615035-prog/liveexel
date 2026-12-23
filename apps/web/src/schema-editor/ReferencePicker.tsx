// Picks the cell a block reads or targets: by table, field (column) and row, or the cell selected
// in the table beside the editor. It stores a stable-ID cell reference, shown as Table.Field.
import type { CellId, CellReference, PortType } from '@livetables/contracts';
import { useId, useState } from 'react';
import type { CellPosition } from '../canvas/flow.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { Button } from '../ui/Button.js';
import { SelectField } from '../ui/Field.js';
import { useWorkbook } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';
import { pickAt, referenceText, startPosition, withTable } from './reference.js';

const PROBLEMS: Readonly<Record<'empty' | 'own' | 'gone', MessageKey>> = {
  empty: 'schema.reference.empty',
  own: 'schema.reference.own',
  gone: 'schema.reference.missing',
};

export interface ReferencePickerProps {
  /** The cell the block points at now. */
  readonly value: CellReference;
  /** The cell whose schema is edited: a block cannot point at it. */
  readonly edited: CellId | undefined;
  /** The cell selected in the table beside the editor, if any. */
  readonly selectedCell: CellPosition | undefined;
  readonly onPick: (ref: CellReference, type: PortType) => void;
}

export function ReferencePicker({ value, edited, selectedCell, onPick }: ReferencePickerProps) {
  const { t } = useI18n();
  const workbook = useWorkbook(selectWorkbook);
  const titleId = useId();
  const errorId = useId();
  const [state, setState] = useState(() => ({
    seen: value.id,
    position: startPosition(workbook, value),
    problem: undefined as MessageKey | undefined,
  }));
  // Another cell picked elsewhere (or undone): start again from it.
  if (state.seen !== value.id) {
    setState({ seen: value.id, position: startPosition(workbook, value), problem: undefined });
  }

  const pick = (position: CellPosition) => {
    const result = pickAt(workbook, position, edited, t);
    if (result.ok) {
      setState({ seen: result.ref.id, position, problem: undefined });
      onPick(result.ref, result.type);
    } else {
      setState({ ...state, position, problem: PROBLEMS[result.problem] });
    }
  };

  const { position, problem } = state;
  const table = workbook.tables.find((candidate) => candidate.id === position?.tableId);
  return (
    <fieldset
      className="schema-reference"
      aria-labelledby={titleId}
      {...(problem === undefined ? {} : { 'aria-describedby': errorId })}
    >
      <legend id={titleId}>{t('schema.inspector.cell')}</legend>
      <p className="schema-reference__current">
        {t('schema.reference.current', { cell: referenceText(workbook, value, t) })}
      </p>
      {position === undefined || table === undefined ? null : (
        <>
          <SelectField
            label={t('schema.reference.table')}
            value={table.id}
            options={workbook.tables.map((candidate) => ({
              value: candidate.id,
              label: candidate.name,
            }))}
            onChange={(tableId) => {
              pick(withTable(workbook, position, tableId));
            }}
          />
          <SelectField
            label={t('schema.reference.field')}
            value={position.columnId}
            options={table.columns.map((column) => ({ value: column.id, label: column.name }))}
            onChange={(columnId) => {
              pick({ ...position, columnId });
            }}
          />
          <SelectField
            label={t('schema.reference.row')}
            value={position.rowId}
            options={table.rows.map((row, index) => ({
              value: row.id,
              label: row.name ?? t('schema.reference.rowNumber', { number: index + 1 }),
            }))}
            onChange={(rowId) => {
              pick({ ...position, rowId });
            }}
          />
        </>
      )}
      {selectedCell === undefined ? null : (
        <Button
          onClick={() => {
            pick(selectedCell);
          }}
        >
          {t('schema.reference.useSelected')}
        </Button>
      )}
      {problem === undefined ? null : (
        <p id={errorId} className="field__error">
          {t(problem)}
        </p>
      )}
    </fieldset>
  );
}
