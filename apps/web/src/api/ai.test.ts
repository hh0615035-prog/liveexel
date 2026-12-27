import {
  CellId,
  ColumnId,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  RowId,
  TableId,
  WorkbookId,
} from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import { aiApi } from './ai.js';
import { createApiClient, type FetchFunction } from './client.js';

const BASE = 'http://localhost:8787';
const KEY = IdempotencyKey.parse('idempotency-key-0001');
const WORKBOOK = WorkbookId.parse('wb_1');
const REQUEST = {
  tableId: TableId.parse('t1'),
  rowId: RowId.parse('r1'),
  columnId: ColumnId.parse('c1'),
  description: 'Sum of the prices',
};

const answering = (data: unknown, status = 200) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(status === 200 ? { data, requestId: 'req_1' } : data), {
        status,
      }),
    );
  };
  return { api: aiApi(createApiClient({ baseUrl: BASE, fetch })), calls };
};

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('AI API', () => {
  it('asks for a schema with the description and the given key', async () => {
    const ok = {
      status: 'ok',
      schema: { schemaVersion: 1, nodes: [], edges: [] },
      attempts: 1,
      tokens: { input: 1, output: 2 },
    };
    const { api, calls } = answering(ok);
    expect(await api.generateSchema(WORKBOOK, REQUEST, KEY)).toMatchObject({ ok: true, data: ok });
    expect(calls[0]?.url).toBe(`${BASE}/workbooks/wb_1/ai/schema`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(bodyOf(calls[0]?.init)).toEqual(REQUEST);
    expect(headersOf(calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('reads the problems of a failed generation', async () => {
    const failed = {
      status: 'failed',
      problems: [{ stage: 'json', code: 'notJson' }],
      lastAttempt: 'no',
      attempts: 3,
      tokens: { input: 1, output: 2 },
    };
    const { api } = answering(failed);
    expect(await api.generateSchema(WORKBOOK, REQUEST)).toMatchObject({ ok: true, data: failed });
  });

  it('refuses an answer that is not a generated schema', async () => {
    const { api } = answering({ status: 'applied' });
    expect(await api.generateSchema(WORKBOOK, REQUEST)).toMatchObject({
      ok: false,
      error: { kind: 'badResponse' },
    });
  });
});

describe('AI debugger API', () => {
  const CELL = {
    workbookId: WORKBOOK,
    tableId: TableId.parse('t1'),
    cellId: CellId.parse('c-1'),
  };
  const PATH = `${BASE}/workbooks/wb_1/tables/t1/cells/c-1/ai`;
  const message = (id: number, role: 'user' | 'assistant', text: string) => ({
    id,
    role,
    text,
    fixes: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  it('asks about a cell with the question and the given key', async () => {
    const answer = {
      question: message(1, 'user', 'Why?'),
      answer: message(2, 'assistant', 'Because.'),
      droppedFixes: 0,
      truncated: false,
      tokens: { input: 1, output: 2 },
    };
    const { api, calls } = answering(answer);
    expect(await api.debugCell(CELL, { question: 'Why?' }, KEY)).toMatchObject({
      ok: true,
      data: answer,
    });
    expect(calls[0]?.url).toBe(`${PATH}/debug`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(bodyOf(calls[0]?.init)).toEqual({ question: 'Why?' });
    expect(headersOf(calls[0]?.init)[IDEMPOTENCY_KEY_HEADER]).toBe(KEY);
  });

  it('reads and deletes the chat of a cell', async () => {
    const chat = { messages: [message(1, 'user', '')] };
    const read = answering(chat);
    expect(await read.api.cellChat(CELL)).toMatchObject({ ok: true, data: chat });
    expect(read.calls[0]?.url).toBe(`${PATH}/chat`);
    expect(read.calls[0]?.init.method ?? 'GET').toBe('GET');

    const removed = answering({ deleted: 1 });
    expect(await removed.api.deleteCellChat(CELL, KEY)).toMatchObject({
      ok: true,
      data: { deleted: 1 },
    });
    expect(removed.calls[0]?.url).toBe(`${PATH}/chat`);
    expect(removed.calls[0]?.init.method).toBe('DELETE');
  });

  it('refuses an answer that is not a debugger answer', async () => {
    const { api } = answering({ applied: true });
    expect(await api.debugCell(CELL, {})).toMatchObject({
      ok: false,
      error: { kind: 'badResponse' },
    });
  });
});
