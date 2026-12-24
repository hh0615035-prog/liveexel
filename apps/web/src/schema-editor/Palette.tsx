// The block palette: every kind the editor adds, in groups, with a search box (Ctrl+K). Enter in
// the search box adds the first block that matches.
import type { CustomBlock } from '@livetables/contracts';
import { useId, useMemo, useState, type RefObject } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import {
  GROUP_LABELS,
  groupEntries,
  paletteEntries,
  searchBlocks,
  searchPalette,
  type PaletteEntry,
} from './catalog.js';
import { REFERENCE_KINDS, type PaletteKind } from './graph.js';

export interface PaletteProps {
  /** Whether there is a cell for blocks that point at one. */
  readonly canReference: boolean;
  readonly onAdd: (kind: PaletteKind) => void;
  /** The workbook's custom blocks, added at their latest version. */
  readonly blocks?: readonly CustomBlock[];
  readonly onAddBlock?: (block: CustomBlock) => void;
  /** The search box, for the Ctrl+K shortcut. */
  readonly searchRef?: RefObject<HTMLInputElement | null>;
}

const NO_BLOCKS: readonly CustomBlock[] = [];

export function Palette({
  canReference,
  onAdd,
  blocks = NO_BLOCKS,
  onAddBlock,
  searchRef,
}: PaletteProps) {
  const { t } = useI18n();
  const titleId = useId();
  const hintId = useId();
  const [query, setQuery] = useState('');
  const entries = useMemo(() => paletteEntries(t), [t]);
  const usable = (entry: PaletteEntry) => canReference || !REFERENCE_KINDS.has(entry.kind);
  const found = searchPalette(entries, query, t);
  const sections = groupEntries(found);
  const customFound = onAddBlock === undefined ? [] : searchBlocks(blocks, query, t);
  return (
    <section className="schema-palette" aria-labelledby={titleId}>
      <h3 id={titleId} className="schema-panel__title">
        {t('schema.palette')}
      </h3>
      <div className="field schema-palette__search">
        <label htmlFor={`${titleId}-search`}>{t('schema.palette.search')}</label>
        <input
          id={`${titleId}-search`}
          ref={searchRef}
          type="search"
          value={query}
          aria-describedby={hintId}
          aria-keyshortcuts="Control+K Meta+K"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              const first = found.find(usable);
              const block = customFound[0];
              if (first !== undefined) onAdd(first.kind);
              else if (block !== undefined) onAddBlock?.(block);
            } else if (event.key === 'Escape' && query !== '') {
              event.preventDefault();
              setQuery('');
            }
          }}
        />
        <p id={hintId} className="schema-panel__note">
          {t('schema.palette.searchHint')}
        </p>
      </div>
      {sections.length === 0 && customFound.length === 0 ? (
        <p className="schema-panel__note" role="status">
          {t('schema.palette.noMatch', { query: query.trim() })}
        </p>
      ) : (
        sections.map((section) => (
          <div key={section.group} className="schema-palette__group">
            <h4 className="schema-palette__group-title" id={`${titleId}-${section.group}`}>
              {t(GROUP_LABELS[section.group])}
            </h4>
            <ul className="schema-palette__list" aria-labelledby={`${titleId}-${section.group}`}>
              {section.entries.map((entry) => (
                <li key={entry.kind}>
                  <Button
                    className="schema-palette__block"
                    disabled={!usable(entry)}
                    onClick={() => {
                      onAdd(entry.kind);
                    }}
                  >
                    <span className="schema-palette__name">{entry.label}</span>
                    <span className="schema-palette__description">{entry.description}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      {customFound.length === 0 ? null : (
        <div className="schema-palette__group">
          <h4 className="schema-palette__group-title" id={`${titleId}-custom`}>
            {t('schema.group.custom')}
          </h4>
          <ul className="schema-palette__list" aria-labelledby={`${titleId}-custom`}>
            {customFound.map((block) => (
              <li key={block.id}>
                <Button
                  className="schema-palette__block"
                  onClick={() => {
                    onAddBlock?.(block);
                  }}
                >
                  <span className="schema-palette__name">{block.name}</span>
                  <span className="schema-palette__description">
                    {t('schema.blockInfo.custom', { version: block.versions.length })}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {canReference ? null : <p className="schema-panel__note">{t('schema.palette.needsCell')}</p>}
    </section>
  );
}
