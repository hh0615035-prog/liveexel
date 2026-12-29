// Schema nodes in words, and the cells a reference node can point at.
import {
  maxNameLength,
  versionOfNode,
  type CellId,
  type CustomBlock,
  type CellReference,
  type CellValue,
  type NodeKind,
  type PortType,
  type SchemaNode,
  type Workbook,
} from '@livetables/contracts';
import { positionLabel } from '../canvas/flow.js';
import type { MessageKey, Translate } from '../i18n/translate.js';
import { TYPE_LABELS } from '../table/describe.js';

export const KIND_LABELS: Readonly<Record<NodeKind, MessageKey>> = {
  constant: 'schema.kind.constant',
  cellRef: 'schema.kind.cellRef',
  logic: 'schema.kind.logic',
  switch: 'schema.kind.switch',
  math: 'schema.kind.math',
  aggregate: 'schema.kind.aggregate',
  convert: 'schema.kind.convert',
  ifEmpty: 'schema.kind.ifEmpty',
  clock: 'schema.kind.clock',
  repeat: 'schema.kind.repeat',
  map: 'schema.kind.map',
  httpGet: 'schema.kind.httpGet',
  notify: 'schema.kind.notify',
  setStyle: 'schema.kind.setStyle',
  sendToCell: 'schema.kind.sendToCell',
  customBlock: 'schema.kind.customBlock',
  comment: 'schema.kind.comment',
  bodyInput: 'schema.kind.bodyInput',
};

/** The longest summary a node shows; longer ones end with an ellipsis. */
export const MAX_SUMMARY_LENGTH = 60;

export const shorten = (text: string, max: number = MAX_SUMMARY_LENGTH): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/**
 * A node's kind and what it does, in short and in words: its value, its cell, its operation or
 * its settings (a kind without settings says what it gives). A comment's
 * summary is its whole text (the node shows it as a note); a custom block shows its name and
 * version (`blocks` is the workbook's library); an API call that lost its secret says so.
 */
export const describeNode = (
  node: SchemaNode,
  t: Translate,
  cellLabel: (cellId: CellId) => string,
  show: (value: CellValue) => string,
  blocks: readonly CustomBlock[] = [],
): { readonly label: string; readonly summary: string } => {
  const label = t(KIND_LABELS[node.kind]);
  switch (node.kind) {
    case 'constant':
      return { label, summary: shorten(show(node.config.value)) };
    case 'cellRef':
      return { label, summary: t('schema.summary.reads', { cell: cellLabel(node.config.ref.id) }) };
    case 'setStyle':
      return {
        label,
        summary: t('schema.summary.styles', { cell: cellLabel(node.config.target.id) }),
      };
    case 'sendToCell':
      return {
        label,
        summary: t('schema.summary.sends', { cell: cellLabel(node.config.target.id) }),
      };
    case 'comment':
      return { label, summary: node.config.text };
    case 'customBlock': {
      const version = versionOfNode(node.config);
      const block = blocks.find((candidate) => candidate.id === node.config.blockId);
      return block === undefined
        ? {
            label,
            summary: t('schema.summary.missingBlock', { block: node.config.blockId, version }),
          }
        : {
            label: shorten(block.name),
            summary: t('schema.summary.blockVersion', {
              version,
              latest: block.versions.length,
            }),
          };
    }
    case 'httpGet':
      return {
        label,
        summary:
          node.config.needsSecret === true
            ? t('schema.summary.needsSecret', { url: shorten(node.config.urlTemplate) })
            : shorten(node.config.urlTemplate),
      };
    case 'math': {
      const operation = t(`schema.op.math.${node.config.op}`);
      const { decimals } = node.config;
      return {
        label,
        summary:
          decimals === undefined
            ? operation
            : `${operation}, ${t('schema.form.decimalsLabel')}: ${String(decimals)}`,
      };
    }
    case 'logic':
      return { label, summary: t(`schema.op.logic.${node.config.op}`) };
    case 'aggregate':
      return { label, summary: t(`schema.op.aggregate.${node.config.op}`) };
    case 'convert': {
      const { to, currency } = node.config;
      const type = t(TYPE_LABELS[to]);
      return {
        label,
        summary: t('schema.summary.converts', {
          type: currency === undefined ? type : `${type} (${currency})`,
        }),
      };
    }
    case 'switch':
      return { label, summary: shorten(node.config.cases.map(show).join(', ')) };
    case 'ifEmpty':
      return { label, summary: t('schema.blockInfo.ifEmpty') };
    case 'clock':
      return { label, summary: t('schema.blockInfo.clock') };
    case 'repeat':
      return { label, summary: t('schema.summary.repeats', { count: node.config.iterations }) };
    case 'map':
      return { label, summary: t('schema.summary.maps') };
    case 'bodyInput':
      return { label, summary: t(`schema.summary.input.${node.config.source}`) };
    case 'notify':
      return { label, summary: shorten(node.config.message) };
  }
};

/** A cell a reference node can point at: its reference and its column's type. */
export interface CellChoice {
  readonly ref: CellReference;
  readonly type: PortType;
}

/**
 * Every stored cell of the workbook that still has its row and column, in table and cell order,
 * as references labelled "Table.Field, row N".
 */
export const cellChoices = (workbook: Workbook, t: Translate): CellChoice[] =>
  workbook.tables.flatMap((table) =>
    table.cells.flatMap((cell): CellChoice[] => {
      const label = positionLabel(workbook, { tableId: table.id, ...cell }, t);
      const column = table.columns.find((candidate) => candidate.id === cell.columnId);
      if (label === undefined || column === undefined) return [];
      return [
        {
          ref: { kind: 'cell', id: cell.id, label: shorten(label, maxNameLength) },
          type: column.type,
        },
      ];
    }),
  );

/**
 * The cell a new reference node points at: `preferred` (the cell selected beside the editor)
 * when it is another stored cell, else the first stored cell other than the edited one.
 */
export const defaultChoice = (
  choices: readonly CellChoice[],
  edited: CellId | undefined,
  preferred: CellId | undefined,
): CellChoice | undefined =>
  choices.find((choice) => choice.ref.id === preferred && choice.ref.id !== edited) ??
  choices.find((choice) => choice.ref.id !== edited);
