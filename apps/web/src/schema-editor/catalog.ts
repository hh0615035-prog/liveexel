// The block palette's catalog: every kind the palette adds (the editor's own kinds and every block
// of the engine's registry), sorted into groups, with a name and a description to search by; and
// the workbook's custom blocks, searched by name.
import type { CustomBlock } from '@livetables/contracts';
import type { BlockKind } from '@livetables/engine';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { KIND_LABELS } from './describe.js';
import { EDITOR_KINDS, PALETTE_KINDS, type EditorKind, type PaletteKind } from './graph.js';

export const PALETTE_GROUPS = ['inputs', 'calculate', 'decide', 'effects', 'notes'] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];

const EDITOR_GROUPS: Readonly<Record<EditorKind, PaletteGroup>> = {
  constant: 'inputs',
  cellRef: 'inputs',
  setStyle: 'effects',
  sendToCell: 'effects',
  comment: 'notes',
};

/** Every registered block needs a group: a new block kind fails to compile until it has one. */
const BLOCK_GROUPS: Readonly<Record<BlockKind, PaletteGroup>> = {
  clock: 'inputs',
  math: 'calculate',
  aggregate: 'calculate',
  convert: 'calculate',
  logic: 'decide',
  switch: 'decide',
  ifEmpty: 'decide',
};

const isEditorKind = (kind: PaletteKind): kind is EditorKind =>
  (EDITOR_KINDS as readonly PaletteKind[]).includes(kind);

export const groupOf = (kind: PaletteKind): PaletteGroup =>
  isEditorKind(kind) ? EDITOR_GROUPS[kind] : BLOCK_GROUPS[kind];

export const GROUP_LABELS: Readonly<Record<PaletteGroup, MessageKey>> = {
  inputs: 'schema.group.inputs',
  calculate: 'schema.group.calculate',
  decide: 'schema.group.decide',
  effects: 'schema.group.effects',
  notes: 'schema.group.notes',
};

export const BLOCK_DESCRIPTIONS: Readonly<Record<PaletteKind, MessageKey>> = {
  constant: 'schema.blockInfo.constant',
  cellRef: 'schema.blockInfo.cellRef',
  setStyle: 'schema.blockInfo.setStyle',
  sendToCell: 'schema.blockInfo.sendToCell',
  comment: 'schema.blockInfo.comment',
  clock: 'schema.blockInfo.clock',
  math: 'schema.blockInfo.math',
  aggregate: 'schema.blockInfo.aggregate',
  convert: 'schema.blockInfo.convert',
  logic: 'schema.blockInfo.logic',
  switch: 'schema.blockInfo.switch',
  ifEmpty: 'schema.blockInfo.ifEmpty',
};

/** One kind as the palette shows it. */
export interface PaletteEntry {
  readonly kind: PaletteKind;
  readonly group: PaletteGroup;
  readonly label: string;
  readonly description: string;
}

/** Every palette kind in words, by group, in registry order within a group. */
export const paletteEntries = (t: Translate): PaletteEntry[] =>
  PALETTE_GROUPS.flatMap((group) =>
    PALETTE_KINDS.filter((kind) => groupOf(kind) === group).map((kind) => ({
      kind,
      group,
      label: t(KIND_LABELS[kind]),
      description: t(BLOCK_DESCRIPTIONS[kind]),
    })),
  );

/** Lower case, without accents ("É" and "ё" match "e" and "е"), for searching. */
export const searchForm = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The entries every word of the query appears in (in its name, its description or its group's
 * name), in palette order. An empty query keeps them all.
 */
export const searchPalette = (
  entries: readonly PaletteEntry[],
  query: string,
  t: Translate,
): PaletteEntry[] => {
  const words = searchForm(query)
    .split(/\s+/u)
    .filter((word) => word !== '');
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const text = searchForm(
      `${entry.label} ${entry.description} ${t(GROUP_LABELS[entry.group])} ${entry.kind}`,
    );
    return words.every((word) => text.includes(word));
  });
};

/**
 * The workbook's custom blocks every word of the query appears in (in its name or the custom
 * group's name), in library order. An empty query keeps them all.
 */
export const searchBlocks = (
  blocks: readonly CustomBlock[],
  query: string,
  t: Translate,
): CustomBlock[] => {
  const words = searchForm(query)
    .split(/\s+/u)
    .filter((word) => word !== '');
  return blocks.filter((block) => {
    const text = searchForm(`${block.name} ${t('schema.group.custom')}`);
    return words.every((word) => text.includes(word));
  });
};

/** Entries by group, in group order; groups with no entry are left out. */
export const groupEntries = (
  entries: readonly PaletteEntry[],
): { readonly group: PaletteGroup; readonly entries: PaletteEntry[] }[] =>
  PALETTE_GROUPS.map((group) => ({
    group,
    entries: entries.filter((entry) => entry.group === group),
  })).filter((section) => section.entries.length > 0);
