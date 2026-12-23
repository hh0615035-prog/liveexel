// One schema node on the React Flow canvas: its kind, ID and summary, with its input ports on the
// left and output ports on the right. Each port is a handle edges connect to, labelled in text.
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { useI18n } from '../i18n/I18nProvider.js';
import { portTypeLabel } from './describe.js';
import type { SchemaFlowNode, ShownPort } from './flow-model.js';

function PortList({
  ports,
  side,
}: {
  readonly ports: readonly ShownPort[];
  readonly side: 'input' | 'output';
}) {
  const { t } = useI18n();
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
          <span className="schema-node__port-type">{portTypeLabel(port.type, t)}</span>
        </li>
      ))}
    </ul>
  );
}

export function SchemaNodeView({ data, selected }: NodeProps<SchemaFlowNode>) {
  return (
    <div className={selected ? 'schema-node schema-node--selected' : 'schema-node'}>
      <p className="schema-node__title">
        <strong>{data.label}</strong> <span className="schema-node__id">{data.nodeId}</span>
      </p>
      <p className="schema-node__summary">{data.summary}</p>
      <div className="schema-node__body">
        <PortList ports={data.inputs} side="input" />
        <PortList ports={data.outputs} side="output" />
      </div>
    </div>
  );
}
