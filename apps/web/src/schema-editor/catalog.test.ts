import { CustomBlock } from '@livetables/contracts';
import { blockKinds } from '@livetables/engine';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../i18n/translate.js';
import {
  BLOCK_DESCRIPTIONS,
  GROUP_LABELS,
  PALETTE_GROUPS,
  groupEntries,
  groupOf,
  paletteEntries,
  searchBlocks,
  searchForm,
  searchPalette,
} from './catalog.js';
import { EDITOR_KINDS, PALETTE_KINDS } from './graph.js';

const t: Translate = (key, params) => translate('en', key, params);
const ru: Translate = (key, params) => translate('ru', key, params);
const es: Translate = (key, params) => translate('es', key, params);

const kindsOf = (entries: readonly { readonly kind: string }[]) => entries.map((e) => e.kind);

describe('palette catalog', () => {
  const entries = paletteEntries(t);

  it('offers every block of the registry and every editor kind, each once', () => {
    expect(new Set(kindsOf(entries))).toEqual(new Set([...EDITOR_KINDS, ...blockKinds]));
    expect(entries).toHaveLength(PALETTE_KINDS.length);
    for (const kind of blockKinds) expect(kindsOf(entries)).toContain(kind);
  });

  it('sorts the kinds into groups, in group order', () => {
    expect(groupOf('constant')).toBe('inputs');
    expect(groupOf('cellRef')).toBe('inputs');
    expect(groupOf('clock')).toBe('inputs');
    expect(groupOf('math')).toBe('calculate');
    expect(groupOf('aggregate')).toBe('calculate');
    expect(groupOf('convert')).toBe('calculate');
    expect(groupOf('logic')).toBe('decide');
    expect(groupOf('switch')).toBe('decide');
    expect(groupOf('ifEmpty')).toBe('decide');
    expect(groupOf('setStyle')).toBe('effects');
    expect(groupOf('sendToCell')).toBe('effects');
    expect(groupOf('comment')).toBe('notes');
    const order = entries.map((entry) => PALETTE_GROUPS.indexOf(entry.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('keeps registry order within a group', () => {
    const calculate = kindsOf(entries.filter((entry) => entry.group === 'calculate'));
    expect(calculate).toEqual(PALETTE_KINDS.filter((kind) => groupOf(kind) === 'calculate'));
  });

  it('names and describes every kind and group in every language', () => {
    for (const entry of entries) {
      expect(entry.label).not.toBe('');
      expect(entry.description).toBe(t(BLOCK_DESCRIPTIONS[entry.kind]));
      expect(ru(BLOCK_DESCRIPTIONS[entry.kind])).not.toBe(entry.description);
      expect(es(BLOCK_DESCRIPTIONS[entry.kind])).not.toBe(entry.description);
    }
    for (const group of PALETTE_GROUPS)
      expect(ru(GROUP_LABELS[group])).not.toBe(t(GROUP_LABELS[group]));
  });
});

describe('searching the palette', () => {
  const entries = paletteEntries(t);
  const search = (query: string, translateWith: Translate = t) =>
    kindsOf(searchPalette(paletteEntries(translateWith), query, translateWith));

  it('keeps everything for an empty or blank query', () => {
    expect(search('')).toEqual(kindsOf(entries));
    expect(search('   ')).toEqual(kindsOf(entries));
  });

  it('finds a block by its name, ignoring case', () => {
    expect(search('MATH')).toContain('math');
    expect(search('convert')).toEqual(['convert']);
  });

  it('finds blocks by their description and by their group’s name', () => {
    expect(search('rounds')).toEqual(['math']);
    expect(search('decide')).toEqual(['logic', 'switch', 'ifEmpty']);
  });

  it('needs every word of the query, in any order', () => {
    expect(search('cell another')).toEqual(expect.arrayContaining(['cellRef', 'sendToCell']));
    expect(search('another reads')).toEqual(['cellRef']);
    expect(search('reads nothing-like-this')).toEqual([]);
  });

  it('ignores accents, and searches the language shown', () => {
    expect(searchForm('Éé Ёё')).toBe('ee ее');
    expect(search('calculo', es)).toEqual(search('cálculo', es));
    expect(search('calculo', es).length).toBeGreaterThan(0);
    expect(search('ячейк', ru).length).toBeGreaterThan(0);
    expect(search('ячейк', t)).toEqual([]);
  });
});

describe('grouping entries', () => {
  it('splits entries by group and leaves out empty groups', () => {
    const entries = paletteEntries(t);
    const all = groupEntries(entries);
    expect(all.map((section) => section.group)).toEqual([...PALETTE_GROUPS]);
    expect(all.flatMap((section) => kindsOf(section.entries))).toEqual(kindsOf(entries));
    const some = groupEntries(entries.filter((entry) => entry.kind === 'comment'));
    expect(some).toEqual([
      { group: 'notes', entries: [expect.objectContaining({ kind: 'comment' })] },
    ]);
    expect(groupEntries([])).toEqual([]);
  });
});

describe('searching custom blocks', () => {
  const block = (id: string, name: string) =>
    CustomBlock.parse({
      id,
      name,
      versions: [
        {
          version: 1,
          inputs: [],
          outputs: [{ key: 'value', type: 'any', source: { nodeId: 'k', port: 'value' } }],
          body: { schemaVersion: 1, nodes: [], edges: [] },
        },
      ],
    });
  const library = [block('a', 'Sales tax'), block('b', 'Rounded total')];
  const ids = (found: readonly CustomBlock[]) => found.map((entry) => entry.id);

  it('finds blocks by every word of their name or the group, ignoring case and accents', () => {
    expect(ids(searchBlocks(library, '', t))).toEqual(['a', 'b']);
    expect(ids(searchBlocks(library, 'TAX', t))).toEqual(['a']);
    expect(ids(searchBlocks(library, 'rounded tot', t))).toEqual(['b']);
    expect(ids(searchBlocks(library, 'custom', t))).toEqual(['a', 'b']);
    expect(ids(searchBlocks(library, 'свои', ru))).toEqual(['a', 'b']);
    expect(ids(searchBlocks(library, 'propios', es))).toEqual(['a', 'b']);
    expect(searchBlocks(library, 'nothing', t)).toEqual([]);
  });
});
