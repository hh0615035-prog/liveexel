// Test support only (excluded from the build): a small workbook with live cells for worker tests.
//   rate-1:  httpGet https://api.example.com/rate (the source);
//   copy-1:  reads rate-1 (a dependent);
//   rate-2:  the same request as rate-1 (pooled with it);
//   chain-1: two httpGet nodes, the second built from the first one's result;
//   fetch-1: httpGet https://api.example.com/items/{id}, whose id comes from id-1 (a plain cell).
import {
  CELL_SCHEMA_VERSION,
  CellSchema,
  CellValue,
  Workbook,
  type CellSettings,
} from '@livetables/contracts';

const node = (id: string, kind: string, config: unknown, inputs: readonly string[] = []) => ({
  id,
  kind,
  kindVersion: 1,
  inputs: inputs.map((key) => ({ key, type: 'any' })),
  outputs: [],
  config,
});
const edge = (from: string, fromPort: string, to: string, toPort: string) => ({
  from: { nodeId: from, port: fromPort },
  to: { nodeId: to, port: toPort },
});
const schemaOf = (nodes: unknown[], edges: unknown[] = []): CellSchema =>
  CellSchema.parse({ schemaVersion: CELL_SCHEMA_VERSION, nodes, edges });
const cellRef = (id: string, cellId: string) =>
  node(id, 'cellRef', { ref: { kind: 'cell', id: cellId, label: cellId } });
const httpGet = (id: string, urlTemplate: string, inputs: readonly string[] = []) =>
  node(id, 'httpGet', { urlTemplate, cacheTtlSeconds: 60 }, inputs);

export const RATE_URL = 'https://api.example.com/rate';

/** A schema that reads `cellId` and asks for a notification with its value (P38). */
export const alertSchema = (
  cellId: string,
  message: string,
  channel: 'inApp' | 'email' = 'email',
  recipients: readonly string[] = ['user-1'],
): CellSchema =>
  schemaOf(
    [cellRef('read', cellId), node('tell', 'notify', { channel, message, recipients }, ['value'])],
    [edge('read', 'value', 'tell', 'value')],
  );

export const SETTINGS: CellSettings = {
  paused: false,
  triggerOnDependencyChange: true,
  webhookTrigger: false,
  historyEnabled: true,
};

const json = (value: unknown): CellValue => CellValue.parse({ type: 'json', value });

export const testWorkbook = (revision = 0): Workbook =>
  Workbook.parse({
    id: 'wb-worker',
    workspaceId: 'ws-worker',
    name: 'Worker test',
    schemaVersion: 1,
    revision,
    tables: [
      {
        id: 'rates',
        name: 'Rates',
        position: { x: 0, y: 0 },
        size: { width: 400, height: 200 },
        columns: [
          { id: 'source', name: 'Source', type: 'json', width: 100 },
          { id: 'copy', name: 'Copy', type: 'json', width: 100 },
        ],
        rows: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }],
        cells: [
          {
            id: 'rate-1',
            rowId: 'r1',
            columnId: 'source',
            value: json(1),
            schema: schemaOf([httpGet('fetch', RATE_URL)]),
            settings: SETTINGS,
          },
          {
            id: 'copy-1',
            rowId: 'r1',
            columnId: 'copy',
            value: json(1),
            schema: schemaOf([cellRef('read', 'rate-1')]),
          },
          {
            id: 'rate-2',
            rowId: 'r2',
            columnId: 'source',
            value: json(1),
            schema: schemaOf([httpGet('fetch', RATE_URL)]),
          },
          {
            id: 'chain-1',
            rowId: 'r2',
            columnId: 'copy',
            value: { type: 'empty' },
            schema: schemaOf(
              [
                httpGet('first', 'https://a.example.com/id'),
                httpGet('second', 'https://b.example.com/items/{id}', ['id']),
              ],
              [edge('first', 'value', 'second', 'id')],
            ),
          },
          {
            id: 'id-1',
            rowId: 'r3',
            columnId: 'source',
            value: { type: 'text', value: '7' },
          },
          {
            id: 'fetch-1',
            rowId: 'r3',
            columnId: 'copy',
            value: { type: 'empty' },
            schema: schemaOf(
              [cellRef('id', 'id-1'), httpGet('get', 'https://api.example.com/items/{id}', ['id'])],
              [edge('id', 'value', 'get', 'id')],
            ),
          },
        ],
      },
    ],
  });

export const valueOf = (workbook: Workbook, cellId: string): CellValue | undefined =>
  workbook.tables.flatMap((table) => table.cells).find((cell) => cell.id === cellId)?.value;
