// The editor's side panels: the palette that adds blocks, and the inspector of the selected
// block. The inspector also connects inputs from a list, so every edit works from the keyboard.
import type { CellSchema, Edge, SchemaNode } from '@livetables/contracts';
import { useId, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider.js';
import { Button } from '../ui/Button.js';
import { SelectField, TextAreaField, type SelectOption } from '../ui/Field.js';
import { KIND_LABELS, type CellChoice } from './describe.js';
import { shownPorts } from './flow-model.js';
import {
  PALETTE_KINDS,
  REFERENCE_KINDS,
  connectProblem,
  referenceOf,
  sourceOf,
  type ConfigResult,
  type PaletteKind,
} from './graph.js';

export function Palette({
  canReference,
  onAdd,
}: {
  /** Whether there is a cell for blocks that point at one. */
  readonly canReference: boolean;
  readonly onAdd: (kind: PaletteKind) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <section className="schema-palette" aria-labelledby={titleId}>
      <h3 id={titleId} className="schema-panel__title">
        {t('schema.palette')}
      </h3>
      <ul className="schema-palette__list">
        {PALETTE_KINDS.map((kind) => (
          <li key={kind}>
            <Button
              disabled={!canReference && REFERENCE_KINDS.has(kind)}
              onClick={() => {
                onAdd(kind);
              }}
            >
              {t(KIND_LABELS[kind])}
            </Button>
          </li>
        ))}
      </ul>
      {canReference ? null : <p className="schema-panel__note">{t('schema.palette.needsCell')}</p>}
    </section>
  );
}

/** "node.port" names an output: node IDs and port keys never contain a dot. */
export const sourceValue = (source: Edge['from']): string => `${source.nodeId}.${source.port}`;

/** The outputs an input can take: those that make no loop, and the one it has now. */
export const sourceOptions = (
  schema: CellSchema,
  input: Edge['to'],
  label: (nodeId: string, port: string) => string,
  nothing: string,
): SelectOption[] => {
  const current = sourceOf(schema, input);
  const options: SelectOption[] = [{ value: '', label: nothing }];
  for (const node of schema.nodes) {
    for (const port of shownPorts(node).outputs) {
      const from = { nodeId: node.id, port: port.key };
      const isCurrent = current?.nodeId === node.id && current.port === port.key;
      if (isCurrent || connectProblem(schema, { from, to: input }) === undefined) {
        options.push({ value: sourceValue(from), label: label(node.id, port.key) });
      }
    }
  }
  return options;
};

export interface InspectorProps {
  readonly schema: CellSchema;
  /** The selected node IDs. */
  readonly selected: ReadonlySet<string>;
  readonly choices: readonly CellChoice[];
  readonly onTarget: (nodeId: string, choice: CellChoice) => void;
  /** Feeds an input from an output ("node.port"), or from nothing (""). */
  readonly onSource: (input: Edge['to'], source: string) => void;
  readonly onConfig: (nodeId: string, text: string) => ConfigResult;
  readonly onDelete: (nodeId: string) => void;
}

function ConfigEditor({
  node,
  onConfig,
}: {
  readonly node: SchemaNode;
  readonly onConfig: InspectorProps['onConfig'];
}) {
  const { t } = useI18n();
  const [text, setText] = useState(() => JSON.stringify(node.config, null, 2));
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <form
      className="schema-inspector__config"
      onSubmit={(event) => {
        event.preventDefault();
        const result = onConfig(node.id, text);
        if (result.ok) setError(undefined);
        else
          setError(
            t(
              result.problem === 'json'
                ? 'schema.inspector.configJson'
                : 'schema.inspector.configInvalid',
            ),
          );
      }}
    >
      <TextAreaField
        label={t('schema.inspector.config')}
        value={text}
        onChange={(value) => {
          setText(value);
          setError(undefined);
        }}
        error={error}
      />
      <Button type="submit">{t('schema.inspector.useConfig')}</Button>
    </form>
  );
}

export function Inspector({
  schema,
  selected,
  choices,
  onTarget,
  onSource,
  onConfig,
  onDelete,
}: InspectorProps) {
  const { t } = useI18n();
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
    const sourceLabel = (nodeId: string, port: string) =>
      t('schema.inspector.source', { node: nodeId, port });
    return (
      <>
        <p className="schema-inspector__heading">
          {t('schema.inspector.title', { kind: t(KIND_LABELS[node.kind]), id: node.id })}
        </p>
        {reference === undefined ? null : (
          <SelectField
            label={t('schema.inspector.cell')}
            value={reference.id}
            options={[
              ...(choices.some((choice) => choice.ref.id === reference.id)
                ? []
                : [{ value: reference.id, label: reference.label }]),
              ...choices.map((choice) => ({ value: choice.ref.id, label: choice.ref.label })),
            ]}
            onChange={(value) => {
              const choice = choices.find((candidate) => candidate.ref.id === value);
              if (choice !== undefined) onTarget(node.id, choice);
            }}
          />
        )}
        {shownPorts(node).inputs.map((port) => {
          const input = { nodeId: node.id, port: port.key };
          const current = sourceOf(schema, input);
          return (
            <SelectField
              key={port.key}
              label={t('schema.inspector.input', { port: port.key })}
              value={current === undefined ? '' : sourceValue(current)}
              options={sourceOptions(
                schema,
                input,
                sourceLabel,
                t('schema.inspector.notConnected'),
              )}
              onChange={(value) => {
                onSource(input, value);
              }}
            />
          );
        })}
        <ConfigEditor
          key={`${node.id}:${JSON.stringify(node.config)}`}
          node={node}
          onConfig={onConfig}
        />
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
