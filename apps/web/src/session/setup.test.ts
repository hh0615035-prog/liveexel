import { CSRF_TOKEN_HEADER } from '@livetables/contracts';
import { describe, expect, it } from 'vitest';
import type { FetchFunction } from '../api/client.js';
import { sampleWorkbook } from '../workbook/sample-workbook.js';
import { createSessionSetup } from './setup.js';
import { SESSION } from './testing.js';

const recordingFetch = (body: unknown, status = 200) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { fetch, calls };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createSessionSetup', () => {
  it('has no sign-in without an API URL, and calls nothing', () => {
    const { fetch, calls } = recordingFetch({});
    expect(createSessionSetup({ apiUrl: undefined, fetch, devLogin: true })).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('asks the API who is signed in at once', async () => {
    const { fetch, calls } = recordingFetch({ data: SESSION, requestId: 'req_1' });
    const setup = createSessionSetup({ apiUrl: 'http://localhost:8787', fetch, devLogin: false });
    expect(setup?.loginUrl).toBe('http://localhost:8787/auth/login');
    expect(setup?.devLogin).toBe(false);
    expect(setup?.store.getState()).toEqual({ status: 'checking' });
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ['GET', 'http://localhost:8787/auth/session'],
    ]);
    await settle();
    expect(setup?.store.getState()).toMatchObject({
      status: 'signedIn',
      current: { role: 'admin' },
    });
  });

  it('builds the webhook URLs of the API from its base URL', () => {
    const { fetch } = recordingFetch({ data: SESSION, requestId: 'req_1' });
    const setup = createSessionSetup({ apiUrl: 'http://localhost:8787', fetch, devLogin: false });
    expect(setup?.webhooks?.hookUrl(`/hooks/${'A'.repeat(43)}`)).toBe(
      `http://localhost:8787/hooks/${'A'.repeat(43)}`,
    );
  });

  it('shows the login page when the API has no session', async () => {
    const { fetch } = recordingFetch(
      { error: { code: 'UNAUTHENTICATED', message: 'errors.auth.required', requestId: 'req_1' } },
      401,
    );
    const setup = createSessionSetup({ apiUrl: 'http://localhost:8787', fetch, devLogin: true });
    await settle();
    expect(setup?.store.getState()).toEqual({ status: 'signedOut', pending: false });
  });

  it("gives the workbook routes the session's CSRF token", async () => {
    const { fetch, calls } = recordingFetch({ data: SESSION, requestId: 'req_1' });
    const setup = createSessionSetup({ apiUrl: 'http://localhost:8787', fetch, devLogin: false });
    await settle();
    await setup?.workbooks?.create(sampleWorkbook);
    const create = calls.at(-1);
    expect([create?.init.method, create?.url]).toEqual(['POST', 'http://localhost:8787/workbooks']);
    expect((create?.init.headers as Record<string, string>)[CSRF_TOKEN_HEADER]).toBe(
      SESSION.csrfToken,
    );
  });
});
