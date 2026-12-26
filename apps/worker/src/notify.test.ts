import { CellId, WorkbookId, WorkspaceId } from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import type { RecordNotificationsInput } from '@livetables/server-core';
import { describe, expect, it } from 'vitest';
import { recordRunNotifications, type NotifierDeps } from './notify.js';
import type { CellNotifyRequest } from './run-cell.js';

const silent = () => createLogger({ name: 'worker-test', level: 'silent' });
const APP = 'https://app.example.com';

const request = (cellId: string, message: string, channel: 'inApp' | 'email' = 'email') =>
  ({ cellId: CellId.parse(cellId), channel, message, recipients: ['u1'] }) as CellNotifyRequest;

const run = (requests: readonly CellNotifyRequest[]) => ({
  workspaceId: WorkspaceId.parse('ws'),
  workbookId: WorkbookId.parse('wb'),
  at: new Date(0),
  requests,
});

const recorder = (emailEnabled = true, fail = false) => {
  const inputs: RecordNotificationsInput[] = [];
  const deps: NotifierDeps = {
    recordNotifications: (input) => {
      inputs.push(input);
      if (fail) return Promise.reject(new Error('database down'));
      const emails = input.requests.filter((r) => r.channel === 'email' && r.emailAllowed).length;
      return Promise.resolve({
        status: 'recorded',
        created: input.requests.length,
        emails,
        skipped: { notMember: 0, duplicate: 0, userCap: 0, workspaceCap: 0 },
      });
    },
    appUrl: APP,
    emailEnabled,
    logger: silent(),
  };
  return { deps, inputs };
};

describe('recording the notifications of a run', () => {
  it('records them cell by cell; only messages linking to the app may be emailed', async () => {
    const { deps, inputs } = recorder();
    const queued = await recordRunNotifications(
      run([
        request('a', 'Plain text'),
        request('b', `See ${APP}/workbooks/wb`),
        request('a', 'Visit https://evil.example.com'),
        request('b', 'report.pdf is ready'),
        request('a', 'In the app only', 'inApp'),
      ]),
      deps,
    );
    expect(queued).toBe(2);
    expect(
      inputs.map((input) => [input.cellId, input.requests.map((r) => r.emailAllowed)]),
    ).toEqual([
      ['a', [true, false, true]],
      ['b', [true, false]],
    ]);
  });

  it('emails nothing without an email provider', async () => {
    const { deps, inputs } = recorder(false);
    expect(await recordRunNotifications(run([request('a', 'Plain text')]), deps)).toBe(0);
    expect(inputs[0]?.requests[0]?.emailAllowed).toBe(false);
  });

  it('never throws: a failure is logged and the next cell still gets its notifications', async () => {
    const { deps, inputs } = recorder(true, true);
    expect(
      await recordRunNotifications(run([request('a', 'One'), request('b', 'Two')]), deps),
    ).toBe(0);
    expect(inputs).toHaveLength(2);
  });
});
