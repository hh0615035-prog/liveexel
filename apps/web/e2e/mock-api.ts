// A fake of the API for the end-to-end tests (P49), answered inside the browser with page.route:
// every request to API_URL is handled here, like the real API would (the success and error
// envelopes, CORS with credentials, the session cookie's effect), and every answer is checked
// against the contracts schemas before it is sent, so the mocks cannot drift from the real API.
// It keeps its own small state: whether the visitor signed in, the workbooks, and what was sent.
import { readFileSync } from 'node:fs';
import {
  CSRF_TOKEN_HEADER,
  CreatedWorkbook,
  ErrorEnvelope,
  IDEMPOTENCY_KEY_HEADER,
  NotificationList,
  PublicView,
  REQUEST_ID_HEADER,
  ServiceStatus,
  SessionInfo,
  WebhookList,
  Workbook,
  WorkbookDetail,
  WorkbookList,
  WorkbookOperationsRequest,
  WorkbookOperationsResult,
  WorkbookValues,
  RequestId,
  httpStatusByErrorCode,
  type ErrorCode,
} from '@livetables/contracts';
import type { Page, Route } from '@playwright/test';
import { API_URL, APP_ORIGIN } from './origins.js';

/** The signed-in account of every test: an admin of one workspace. */
export const SESSION = SessionInfo.parse({
  user: { id: 'e2e-user', email: 'ada@example.com', displayName: 'Ada' },
  workspace: { id: 'e2e-workspace', name: 'E2E workspace' },
  role: 'admin',
  csrfToken: 'e2e-csrf',
});

/** The web app's sample workbook, as stored in the signed-in workspace. */
export const sampleWorkbook = (): Workbook => {
  const json: unknown = JSON.parse(
    readFileSync(new URL('../src/workbook/fixtures/sample-workbook.json', import.meta.url), 'utf8'),
  );
  return Workbook.parse({
    ...(json as Record<string, unknown>),
    id: 'wb-sample',
    workspaceId: SESSION.workspace.id,
  });
};

/** The public view link of the tests: its token, and what it shows. */
export const PUBLIC_TOKEN = 'A'.repeat(43);
export const PUBLIC_VIEW = PublicView.parse({
  name: 'Shared prices',
  tables: [
    {
      id: 'prices',
      name: 'Prices',
      position: { x: 40, y: 40 },
      size: { width: 360, height: 200 },
      columns: [
        { id: 'item', name: 'Item', type: 'text', width: 160 },
        { id: 'price', name: 'Price', type: 'number', width: 100 },
      ],
      rows: [{ id: 'r1' }, { id: 'r2' }],
      cells: [
        { id: 'c1', rowId: 'r1', columnId: 'item', value: { type: 'text', value: 'Coffee' } },
        { id: 'c2', rowId: 'r1', columnId: 'price', value: { type: 'number', value: '3.5' } },
        { id: 'c3', rowId: 'r2', columnId: 'item', value: { type: 'text', value: 'Tea' } },
        { id: 'c4', rowId: 'r2', columnId: 'price', value: { type: 'number', value: '2.75' } },
      ],
    },
  ],
});

export interface MockApi {
  /** Whether the visitor has a session (set by following the single sign-on link). */
  signedIn: boolean;
  readonly workbooks: Map<string, Workbook>;
  /** The operation batches the app sent, in order. */
  readonly batches: WorkbookOperationsRequest[];
  /** Error reports the app sent (POST /client-errors): a test expects none. */
  readonly clientErrors: unknown[];
  /** Requests no handler answered (a 404 was sent), as "METHOD /path". */
  readonly unhandled: string[];
}

const CORS = {
  'Access-Control-Allow-Origin': APP_ORIGIN,
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Expose-Headers': REQUEST_ID_HEADER,
  Vary: 'Origin',
};

/** Starts answering the page's API requests; `options` sets the starting state. */
export const mockApi = async (
  page: Page,
  options: { readonly signedIn?: boolean; readonly workbooks?: readonly Workbook[] } = {},
): Promise<MockApi> => {
  const api: MockApi = {
    signedIn: options.signedIn ?? true,
    workbooks: new Map((options.workbooks ?? []).map((workbook) => [workbook.id, workbook])),
    batches: [],
    clientErrors: [],
    unhandled: [],
  };
  let requests = 0;
  const requestId = () => `e2e-request-${String((requests += 1))}`;

  const send = async (route: Route, status: number, body: unknown, id: string) =>
    route.fulfill({
      status,
      headers: { ...CORS, 'Content-Type': 'application/json', [REQUEST_ID_HEADER]: id },
      body: JSON.stringify(body),
    });
  /** The success envelope, its data checked by the contracts schema of the route. */
  const ok = async (
    route: Route,
    schema: { parse: (value: unknown) => unknown },
    data: unknown,
  ) => {
    const id = RequestId.parse(requestId());
    await send(route, 200, { data: schema.parse(data), requestId: id }, id);
  };
  const fail = async (route: Route, code: ErrorCode, message: string) => {
    const id = requestId();
    const body = ErrorEnvelope.parse({ error: { code, message, requestId: id } });
    await send(route, httpStatusByErrorCode[code], body, id);
  };
  const bodyOf = (route: Route): unknown => route.request().postDataJSON() as unknown;

  await page.route(`${API_URL}/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    if (method === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          ...CORS,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
          'Access-Control-Allow-Headers': `Accept, Content-Type, ${IDEMPOTENCY_KEY_HEADER}, ${CSRF_TOKEN_HEADER}`,
        },
      });
      return;
    }
    // Single sign-on: the provider signs the visitor in and sends them back to the app.
    if (method === 'GET' && path === '/auth/login') {
      api.signedIn = true;
      await route.fulfill({ status: 302, headers: { Location: `${APP_ORIGIN}/` } });
      return;
    }
    if (method === 'GET' && path === '/status') {
      await ok(route, ServiceStatus, { banner: null });
      return;
    }
    if (method === 'POST' && path === '/client-errors') {
      api.clientErrors.push(bodyOf(route));
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const publicView = /^\/public\/([A-Za-z0-9_-]+)$/.exec(path);
    if (method === 'GET' && publicView !== null) {
      if (publicView[1] === PUBLIC_TOKEN) await ok(route, PublicView, PUBLIC_VIEW);
      else await fail(route, 'NOT_FOUND', 'errors.publicLink.notFound');
      return;
    }
    if (!api.signedIn) {
      await fail(route, 'UNAUTHENTICATED', 'errors.auth.required');
      return;
    }
    if (
      method !== 'GET' &&
      request.headers()[CSRF_TOKEN_HEADER.toLowerCase()] !== SESSION.csrfToken
    ) {
      await fail(route, 'FORBIDDEN', 'errors.csrf.invalid');
      return;
    }
    if (method === 'GET' && path === '/auth/session') {
      await ok(route, SessionInfo, SESSION);
      return;
    }
    if (method === 'GET' && path === '/notifications') {
      await ok(route, NotificationList, { notifications: [], unread: 0 });
      return;
    }
    if (method === 'GET' && path === '/workbooks') {
      const workbooks = [...api.workbooks.values()].map((workbook) => ({
        id: workbook.id,
        name: workbook.name,
        revision: workbook.revision,
        updatedAt: '2026-12-29T10:00:00.000Z',
      }));
      await ok(route, WorkbookList, { workbooks });
      return;
    }
    if (method === 'POST' && path === '/workbooks') {
      const sent = Workbook.parse(bodyOf(route));
      const id = `wb-${String(api.workbooks.size + 1)}`;
      const stored = { ...sent, id, workspaceId: SESSION.workspace.id, revision: 0 };
      api.workbooks.set(id, Workbook.parse(stored));
      await ok(route, CreatedWorkbook, { id, name: stored.name, revision: 0 });
      return;
    }
    const workbookPath = /^\/workbooks\/([A-Za-z0-9_-]+)(\/operations|\/values)?$/.exec(path);
    const workbook = workbookPath === null ? undefined : api.workbooks.get(workbookPath[1] ?? '');
    if (workbookPath !== null && workbook === undefined) {
      await fail(route, 'NOT_FOUND', 'errors.workbook.notFound');
      return;
    }
    if (workbook !== undefined && method === 'GET' && workbookPath?.[2] === undefined) {
      await ok(route, WorkbookDetail, { workbook });
      return;
    }
    if (workbook !== undefined && method === 'POST' && workbookPath?.[2] === '/operations') {
      const batch = WorkbookOperationsRequest.parse(bodyOf(route));
      if (request.headers()[IDEMPOTENCY_KEY_HEADER.toLowerCase()] === undefined) {
        await fail(route, 'VALIDATION', 'errors.idempotencyKey.required');
        return;
      }
      if (batch.baseRevision !== workbook.revision) {
        await fail(route, 'CONFLICT', 'errors.workbook.revisionConflict');
        return;
      }
      api.batches.push(batch);
      const revision = workbook.revision + 1;
      api.workbooks.set(workbook.id, { ...workbook, revision });
      await ok(route, WorkbookOperationsResult, { revision, values: [], errors: [], pending: [] });
      return;
    }
    if (workbook !== undefined && method === 'GET' && workbookPath?.[2] === '/values') {
      await ok(route, WorkbookValues, { valuesVersion: 0, revision: workbook.revision, cells: [] });
      return;
    }
    if (method === 'GET' && /^\/workbooks\/[^/]+\/cells\/[^/]+\/webhooks$/.test(path)) {
      await ok(route, WebhookList, { webhooks: [] });
      return;
    }
    // The AI assistant is off, as on a server with the AI feature switched off: every AI route answers so.
    if (/\/ai(\/|$)/.test(path)) {
      await fail(route, 'NOT_FOUND', 'errors.ai.disabled');
      return;
    }
    api.unhandled.push(`${method} ${path}`);
    await fail(route, 'NOT_FOUND', 'errors.notFound');
  });
  return api;
};
