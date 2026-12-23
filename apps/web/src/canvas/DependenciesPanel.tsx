// The links of the selected cell in words: the cells it uses (incoming) and the cells that use it
// (outgoing). Each linked cell is a button: Enter (or a click) goes to that cell.
import type { CellId, Workbook } from '@livetables/contracts';
import type { WorkbookGraph } from '@livetables/engine';
import { useId } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import {
  cellIdAt,
  linksOfCell,
  positionLabel,
  referenceLabel,
  type CellPlace,
  type CellPosition,
} from './flow.js';

export interface DependenciesPanelProps {
  readonly workbook: Workbook;
  readonly graph: WorkbookGraph | undefined;
  readonly places: ReadonlyMap<CellId, CellPlace>;
  /** The selected cell; undefined before one is picked. */
  readonly selected: CellPosition | undefined;
  readonly onJump: (place: CellPlace) => void;
}

function LinkList({
  heading,
  empty,
  cells,
  workbook,
  places,
  onJump,
}: {
  readonly heading: string;
  readonly empty: MessageKey;
  readonly cells: readonly CellId[];
  readonly workbook: Workbook;
  readonly places: ReadonlyMap<CellId, CellPlace>;
  readonly onJump: (place: CellPlace) => void;
}) {
  const { t } = useI18n();
  const headingId = useId();
  return (
    <section className="dependencies__group" aria-labelledby={headingId}>
      <h3 id={headingId} className="dependencies__heading">
        {heading}
      </h3>
      {cells.length === 0 ? (
        <p className="dependencies__empty">{t(empty)}</p>
      ) : (
        <ul className="dependencies__list">
          {cells.map((cellId) => {
            const place = places.get(cellId);
            const label = referenceLabel(workbook, places, cellId, t);
            return (
              <li key={cellId}>
                {place === undefined ? (
                  <span className="dependencies__broken">{label}</span>
                ) : (
                  <button
                    type="button"
                    className="dependencies__link"
                    onClick={() => {
                      onJump(place);
                    }}
                  >
                    {label}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function DependenciesPanel({
  workbook,
  graph,
  places,
  selected,
  onJump,
}: DependenciesPanelProps) {
  const { t } = useI18n();
  const titleId = useId();
  const label = selected === undefined ? undefined : positionLabel(workbook, selected, t);
  const links = linksOfCell(
    graph,
    selected === undefined ? undefined : cellIdAt(workbook, selected),
  );
  return (
    <aside className="dependencies" aria-labelledby={titleId}>
      <h2 id={titleId} className="dependencies__title">
        {t('dependencies.title')}
      </h2>
      {label === undefined ? (
        <p className="dependencies__empty">{t('dependencies.none')}</p>
      ) : (
        <>
          <p className="dependencies__cell">{t('dependencies.selected', { cell: label })}</p>
          <LinkList
            heading={t('dependencies.incoming', { count: links.incoming.length })}
            empty="dependencies.noIncoming"
            cells={links.incoming}
            workbook={workbook}
            places={places}
            onJump={onJump}
          />
          <LinkList
            heading={t('dependencies.outgoing', { count: links.outgoing.length })}
            empty="dependencies.noOutgoing"
            cells={links.outgoing}
            workbook={workbook}
            places={places}
            onJump={onJump}
          />
          {links.incoming.length + links.outgoing.length > 0 ? (
            <p className="dependencies__hint">{t('dependencies.hint')}</p>
          ) : null}
        </>
      )}
    </aside>
  );
}
