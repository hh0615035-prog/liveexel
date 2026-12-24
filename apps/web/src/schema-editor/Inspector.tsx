// The inspector of the selected block: the cell it points at (picked by table, field and row),
// what feeds each input (a list, so every edit works from the keyboard), and its settings form.
import {
  versionOfNode,
  type CellId,
  type CellReference,
  type CellSchema,
  type CustomBlock,
  type Edge,
  type PortType,
  type SchemaNode,
} from '@livetables/contracts';
import type { SchemaPortTypes } from '@livetables/engine';
import { useId } from 'react';
import type { CellPosition } from '../canvas/flow.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import { SelectField, type SelectOption } from '../ui/Field.js';
import { ConfigEditor } from './ConfigEditor.js';
import { blockOfNode, latestVersion } from './custom-blocks.js';
import { KIND_LABELS } from './describe.js';
import { shownPorts, UNTYPED } from './flow-model.js';
import { connectProblem, referenceOf, sourceOf } from './graph.js';
import { ReferencePicker } from './ReferencePicker.js';
import { portTypesLabel, typesMeet } from './typing.js';

/** "node.port" names an output: node IDs and port keys never contain a dot. */
export const sourceValue = (source: Edge['from']): string => `${source.nodeId}.${source.port}`;

/**
 * The outputs an input can take: those that make no loop, and the one it has now. An output
 * whose types do not fit is offered marked: picking it explains why and offers a convert block.
 */
export const sourceOptions = (
  schema: CellSchema,
  input: Edge['to'],
  label: (nodeId: string, port: string, fits: boolean) => string,
  nothing: string,
  types: SchemaPortTypes = UNTYPED,
): SelectOption[] => {
  const current = sourceOf(schema, input);
  const options: SelectOption[] = [{ value: '', label: nothing }];
  for (const node of schema.nodes) {
    for (const port of shownPorts(node).outputs) {
      const from = { nodeId: node.id, port: port.key };
      const isCurrent = current?.nodeId === node.id && current.port === port.key;
      if (isCurrent || connectProblem(schema, { from, to: input }) === undefined) {
        const fits = typesMeet(schema, { from, to: input }, types);
        options.push({ value: sourceValue(from), label: label(node.id, port.key, fits) });
      }
    }
  }
  return options;
};

export interface InspectorProps {
  readonly schema: CellSchema;
  /** The selected node IDs. */
  readonly selected: ReadonlySet<string>;
  readonly types: SchemaPortTypes;
  /** The cell whose schema is edited (blocks cannot point at it). */
  readonly edited: CellId | undefined;
  /** The cell selected in the table beside the editor, if any. */
  readonly selectedCell: CellPosition | undefined;
  readonly onTarget: (nodeId: string, ref: CellReference, type: PortType) => void;
  /** Feeds an input from an output ("node.port"), or from nothing (""). */
  readonly onSource: (input: Edge['to'], source: string) => void;
  /** A node with new valid settings from its form. */
  readonly onNode: (node: SchemaNode) => void;
  readonly onDelete: (nodeId: string) => void;
  /** The workbook's custom blocks. */
  readonly blocks?: readonly CustomBlock[];
  /** Moves a custom block node to its block's latest version. */
  readonly onUpgrade?: (nodeId: string) => void;
  /** Replaces a custom block node by its block's nodes, to edit them and save a new version. */
  readonly onUnpack?: (nodeId: string) => void;
}

const NO_BLOCKS: readonly CustomBlock[] = [];

/** What the inspector says and offers for a custom block node. */
function BlockSection({
  node,
  blocks,
  onUpgrade,
  onUnpack,
}: {
  readonly node: SchemaNode;
  readonly blocks: readonly CustomBlock[];
  readonly onUpgrade: ((nodeId: string) => void) | undefined;
  readonly onUnpack: ((nodeId: string) => void) | undefined;
}) {
  const { t } = useI18n();
  if (node.kind !== 'customBlock') return null;
  const found = blockOfNode(node, blocks);
  const version = versionOfNode(node.config);
  if (found?.version === undefined) {
    return (
      <p className="schema-panel__note">
        {t('schema.block.missing', { block: node.config.blockId, version })}
      </p>
    );
  }
  const latest = latestVersion(found.block);
  return (
    <div className="schema-inspector__block">
      <p className="schema-panel__note">
        {t('schema.block.info', { name: found.block.name, version, latest })}
      </p>
      {version < latest && onUpgrade !== undefined ? (
        <Button
          onClick={() => {
            onUpgrade(node.id);
          }}
        >
          {t('schema.block.upgrade', { version: latest })}
        </Button>
      ) : null}
      {onUnpack === undefined ? null : (
        <Button
          onClick={() => {
            onUnpack(node.id);
          }}
        >
          {t('schema.block.unpack')}
        </Button>
      )}
    </div>
  );
}

export function Inspector({
  schema,
  selected,
  types,
  edited,
  selectedCell,
  onTarget,
  onSource,
  onNode,
  onDelete,
  blocks = NO_BLOCKS,
  onUpgrade,
  onUnpack,
}: InspectorProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const nodes = schema.nodes.filter((node) => selected.has(node.id));
  const node = nodes.length === 1 ? nodes[0] : undefined;

  const body = () => {
    if (nodes.length > 1) {
      return (
        <p className="schema-panel__note">{t('schema.inspector.many', { count: nodes.length })}</p>
      );
    }
    if (node === undefined) {
      return <p className="schema-panel__note">{t('schema.inspector.none')}</p>;
    }
    const reference = referenceOf(node);
    const sourceLabel = (nodeId: string, port: string, fits: boolean) => {
      const source = t('schema.inspector.source', { node: nodeId, port });
      return fits ? source : t('schema.inspector.needsConvert', { source });
    };
    return (
      <>
        <p className="schema-inspector__heading">
          {t('schema.inspector.title', { kind: t(KIND_LABELS[node.kind]), id: node.id })}
        </p>
        <BlockSection node={node} blocks={blocks} onUpgrade={onUpgrade} onUnpack={onUnpack} />
        {reference === undefined ? null : (
          <ReferencePicker
            value={reference}
            edited={edited}
            selectedCell={selectedCell}
            onPick={(ref, type) => {
              onTarget(node.id, ref, type);
            }}
          />
        )}
        {shownPorts(node, types).inputs.map((port) => {
          const input = { nodeId: node.id, port: port.key };
          const current = sourceOf(schema, input);
          return (
            <SelectField
              key={port.key}
              label={t('schema.inspector.input', {
                port: port.key,
                types: portTypesLabel(port.types, t, locale),
              })}
              value={current === undefined ? '' : sourceValue(current)}
              options={sourceOptions(
                schema,
                input,
                sourceLabel,
                t('schema.inspector.notConnected'),
                types,
              )}
              onChange={(value) => {
                onSource(input, value);
              }}
            />
          );
        })}
        <ConfigEditor key={node.id} node={node} onNode={onNode} />
        <Button
          onClick={() => {
            onDelete(node.id);
          }}
        >
          {t('schema.inspector.delete')}
        </Button>
      </>
    );
  };

  return (
    <section className="schema-inspector" aria-labelledby={titleId}>
      <h3 id={titleId} className="schema-panel__title">
        {t('schema.inspector')}
      </h3>
      {body()}
    </section>
  );
}
