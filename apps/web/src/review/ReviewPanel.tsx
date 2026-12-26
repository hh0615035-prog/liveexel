// The review panel (P42): what changed between a base workbook and a draft of it, from the
// engine's diff, in groups (structure, content, style) with filters. Selecting an entry shows it
// on the canvas.
import type { Workbook } from '@livetables/contracts';
import { DIFF_CHANGES, DIFF_GROUPS, diffWorkbooks, type DiffEntry } from '@livetables/engine';
import { useMemo, useState } from 'react';
import { cellWordsOf } from '../grid/words.js';
import { useI18n } from '../i18n/I18nProvider.js';
import type { MessageKey } from '../i18n/translate.js';
import { Button } from '../ui/Button.js';
import { CheckboxField, SelectField } from '../ui/Field.js';
import { useWorkbook, useWorkbookStore } from '../workbook/WorkbookProvider.js';
import { selectWorkbook } from '../workbook/selectors.js';
import {
  DEFAULT_REVIEW_FILTER,
  GROUP_KEYS,
  REVIEW_PAGE_SIZE,
  changeLabel,
  entryText,
  filterEntries,
  reviewTargetOf,
  type ReviewFilter,
  type ReviewTarget,
} from './entries.js';

export interface ReviewPanelProps {
  readonly base: Workbook;
  readonly draft: Workbook;
  /** Shows an entry on the canvas. Absent: entries are not buttons. */
  readonly onLocate?: ((target: ReviewTarget) => void) | undefined;
  /** The filter at first (the default shows everything but computed values). */
  readonly initialFilter?: ReviewFilter;
  /** The line above the entries (default: changes since the workbook was opened). */
  readonly intro?: MessageKey;
  /** Shown when nothing changed. */
  readonly emptyMessage?: MessageKey;
}

const groupOf = (value: string): ReviewFilter['group'] =>
  DIFF_GROUPS.find((group) => group === value) ?? 'all';

function EntryItem({
  entry,
  onLocate,
}: {
  readonly entry: DiffEntry;
  readonly onLocate: ((target: ReviewTarget) => void) | undefined;
}) {
  const { t } = useI18n();
  const words = useMemo(() => cellWordsOf(t), [t]);
  const { title, detail } = entryText(entry, t, words);
  const target = reviewTargetOf(entry);
  return (
    <li className={`review__entry review__entry--${entry.change}`}>
      <span className="review__badge">{changeLabel(entry.change, t)}</span>
      {target === undefined || onLocate === undefined ? (
        <span className="review__title">{title}</span>
      ) : (
        <button
          type="button"
          className="review__locate"
          onClick={() => {
            onLocate(target);
          }}
        >
          {title}
        </button>
      )}
      {detail === '' ? null : <p className="review__detail">{detail}</p>}
    </li>
  );
}

export function ReviewPanel({
  base,
  draft,
  onLocate,
  initialFilter = DEFAULT_REVIEW_FILTER,
  intro = 'review.intro',
  emptyMessage = 'review.empty',
}: ReviewPanelProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState(initialFilter);
  const [limit, setLimit] = useState(REVIEW_PAGE_SIZE);
  const entries = useMemo(() => diffWorkbooks(base, draft), [base, draft]);
  const visible = useMemo(() => filterEntries(entries, filter), [entries, filter]);
  const shown = visible.slice(0, limit);
  const change = (next: ReviewFilter) => {
    setFilter(next);
    setLimit(REVIEW_PAGE_SIZE);
  };

  return (
    <div className="review">
      <p className="review__intro">{t(intro)}</p>
      {entries.length === 0 ? (
        <p className="review__empty">{t(emptyMessage)}</p>
      ) : (
        <>
          <div className="review__filters" role="group" aria-label={t('review.filters')}>
            <SelectField
              label={t('review.groupFilter')}
              value={filter.group}
              options={[
                { value: 'all', label: t('review.group.all') },
                ...DIFF_GROUPS.map((group) => ({ value: group, label: t(GROUP_KEYS[group]) })),
              ]}
              onChange={(value) => {
                change({ ...filter, group: groupOf(value) });
              }}
            />
            <fieldset className="review__kinds">
              <legend>{t('review.changeFilter')}</legend>
              {DIFF_CHANGES.map((kind) => (
                <CheckboxField
                  key={kind}
                  label={changeLabel(kind, t)}
                  checked={filter.changes.has(kind)}
                  onChange={(checked) => {
                    const changes = new Set(filter.changes);
                    if (checked) changes.add(kind);
                    else changes.delete(kind);
                    change({ ...filter, changes });
                  }}
                />
              ))}
            </fieldset>
            <CheckboxField
              label={t('review.computed')}
              checked={filter.computed}
              onChange={(computed) => {
                change({ ...filter, computed });
              }}
            />
          </div>
          <p className="review__count" aria-live="polite">
            {t('review.count', { shown: shown.length, total: visible.length })}
          </p>
          {shown.length === 0 ? (
            <p className="review__empty">{t('review.noMatch')}</p>
          ) : (
            DIFF_GROUPS.map((group) => {
              const items = shown.filter((entry) => entry.group === group);
              if (items.length === 0) return null;
              return (
                <section key={group} className="review__group">
                  <h3 className="review__heading">
                    {t(GROUP_KEYS[group])}{' '}
                    <span className="review__group-count">{items.length}</span>
                  </h3>
                  <ul className="review__list">
                    {items.map((entry) => (
                      <EntryItem key={entry.key} entry={entry} onLocate={onLocate} />
                    ))}
                  </ul>
                </section>
              );
            })
          )}
          {shown.length < visible.length ? (
            <Button
              onClick={() => {
                setLimit((current) => current + REVIEW_PAGE_SIZE);
              }}
            >
              {t('review.more')}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * The review panel for the loaded workbook: the workbook as it was opened (the store's first
 * state) against the workbook now.
 */
export function WorkbookReview({
  onLocate,
}: {
  readonly onLocate?: ((target: ReviewTarget) => void) | undefined;
}) {
  const store = useWorkbookStore();
  const draft = useWorkbook(selectWorkbook);
  return <ReviewPanel base={store.getInitialState().workbook} draft={draft} onLocate={onLocate} />;
}
