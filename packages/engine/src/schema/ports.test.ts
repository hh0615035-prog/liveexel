import { SchemaNode } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { nodePorts } from './compile.js';

const node = (data: Record<string, unknown>): SchemaNode =>
  SchemaNode.parse({ id: 'n', kindVersion: 1, inputs: [], outputs: [], ...data });

const REF = { kind: 'cell', id: 'c1', label: 'C1' };

describe('nodePorts', () => {
  it('gives registry blocks the ports of their config', () => {
    expect(nodePorts(node({ kind: 'math', config: { op: 'add' } }))).toEqual({
      inputs: ['left', 'right'],
      outputs: ['value'],
    });
    expect(nodePorts(node({ kind: 'math', config: { op: 'abs' } }))).toEqual({
      inputs: ['value'],
      outputs: ['value'],
    });
    expect(nodePorts(node({ kind: 'clock', config: {} }))).toEqual({
      inputs: [],
      outputs: ['value'],
    });
  });

  it('falls back to the declared ports of a registry block whose config fails', () => {
    const broken = node({
      kind: 'math',
      config: { op: 'add', decimals: 2 },
      inputs: [{ key: 'a', type: 'number' }],
      outputs: [{ key: 'out', type: 'number' }],
    });
    expect(nodePorts(broken)).toEqual({ inputs: ['a'], outputs: ['out'] });
  });

  it('gives the other kinds their fixed or declared ports', () => {
    const declared = [{ key: 'flag', type: 'boolean' }];
    expect(nodePorts(node({ kind: 'constant', config: { value: { type: 'empty' } } }))).toEqual({
      inputs: [],
      outputs: ['value'],
    });
    expect(nodePorts(node({ kind: 'cellRef', config: { ref: REF } }))).toEqual({
      inputs: [],
      outputs: ['value'],
    });
    expect(nodePorts(node({ kind: 'sendToCell', config: { target: REF } }))).toEqual({
      inputs: ['value'],
      outputs: [],
    });
    expect(
      nodePorts(node({ kind: 'setStyle', inputs: declared, config: { target: REF, style: {} } })),
    ).toEqual({ inputs: ['flag'], outputs: [] });
    expect(nodePorts(node({ kind: 'comment', config: { text: 'x' } }))).toEqual({
      inputs: [],
      outputs: [],
    });
  });
});
