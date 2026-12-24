// One schema node on the React Flow canvas: its kind, ID and summary, with its input ports on the
// left and output ports on the right. Each port is a handle edges connect to, labelled in text
// with the types it makes or accepts. A comment shows as a note: its whole text, and no ports.
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { useI18n } from '../i18n/I18nProvider.js';
import type { SchemaFlowNode, ShownPort } from './flow-model.js';
import { portTypesLabel } from './typing.js';

function PortList({
  ports,
  side,
}: {
  readonly ports: readonly ShownPort[];
  readonly side: 'input' | 'output';
}) {
  const { t, locale } = useI18n();
  if (ports.length === 0) return null;
  const input = side === 'input';
  return (
    <ul
      className={`schema-node__ports schema-node__ports--${side}`}
      aria-label={t(input ? 'schema.inputs' : 'schema.outputs')}
    >
      {ports.map((port) => (
        <li key={port.key} className="schema-node__port">
          <Handle
            type={input ? 'target' : 'source'}
            position={input ? Position.Left : Position.Right}
            id={port.key}
          />
          <span className="schema-node__port-key">{port.key}</span>{' '}
          <span className="schema-node__port-type">{portTypesLabel(port.types, t, locale)}</span>
        </li>
      ))}
    </ul>
  );
}

export function SchemaNodeView({ data, selected }: NodeProps<SchemaFlowNode>) {
  const { t } = useI18n();
  const classes = [
    'schema-node',
    data.comment ? 'schema-node--comment' : '',
    selected ? 'schema-node--selected' : '',
    data.current === undefined ? '' : 'schema-node--current',
  ]
    .filter((name) => name !== '')
    .join(' ');
  return (
    <div className={classes}>
      {data.current === undefined ? null : <p className="schema-node__step">{data.current}</p>}
      <p className="schema-node__title">
        <strong>{data.label}</strong> <span className="schema-node__id">{data.nodeId}</span>
      </p>
      {data.comment ? (
        <p className="schema-node__note">
          {data.summary === '' ? t('schema.comment.empty') : data.summary}
        </p>
      ) : (
        <>
          <p className="schema-node__summary">{data.summary}</p>
          <div className="schema-node__body">
            <PortList ports={data.inputs} side="input" />
            <PortList ports={data.outputs} side="output" />
          </div>
        </>
      )}
    </div>
  );
}
