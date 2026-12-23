import type { CellValue } from '@livetables/contracts';
import { useCallback, useState } from 'react';
import { Grid } from '../grid/Grid.js';
import { SAMPLE_COLUMNS, SAMPLE_ROWS, sampleValueAt } from '../grid/sample-grid.js';
import type { CellEdit } from '../grid/types.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { ROW_HEIGHT_PX, type Density } from '../preferences.js';

const keyOf = (rowId: string, columnId: string) => `${rowId}\u0000${columnId}`;

/**
 * The grid with the 100,000-cell sample. Edits are kept in this page's state only, standing in
 * for the caller that will turn them into workbook operations.
 */
export function GridDemo({ density }: { readonly density: Density }) {
  const { t, locale } = useI18n();
  const [edited, setEdited] = useState<ReadonlyMap<string, CellValue>>(() => new Map());
  const valueAt = useCallback(
    (rowId: string, columnId: string): CellValue =>
      edited.get(keyOf(rowId, columnId)) ?? sampleValueAt(rowId, columnId),
    [edited],
  );
  const onEdit = useCallback((edits: readonly CellEdit[]) => {
    setEdited((previous) => {
      const next = new Map(previous);
      for (const edit of edits) next.set(keyOf(edit.rowId, edit.columnId), edit.value);
      return next;
    });
  }, []);
  const format = new Intl.NumberFormat(locale);
  return (
    <>
      <p>
        {t('design.grid.description', {
          rows: format.format(SAMPLE_ROWS.length),
          columns: format.format(SAMPLE_COLUMNS.length),
          cells: format.format(SAMPLE_ROWS.length * SAMPLE_COLUMNS.length),
        })}
      </p>
      <div className="design__grid">
        <Grid
          label={t('design.grid.label')}
          columns={SAMPLE_COLUMNS}
          rows={SAMPLE_ROWS}
          valueAt={valueAt}
          onEdit={onEdit}
          rowHeight={ROW_HEIGHT_PX[density]}
        />
      </div>
    </>
  );
}
