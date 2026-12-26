// Records the notifications a cell run asked for (P38): the notify blocks of the cell and of its
// recomputed dependents only produce requests; this turns them into in-app notifications and
// queued emails through notification-delivery.ts (which applies the anti-spam rules and checks
// every recipient is a member). A message may be emailed only when an email provider is set up
// and the message links nowhere but the app. A failure is logged and never fails the run: its
// values are already saved. Messages and recipients are never logged.
import {
  foreignLinksIn,
  type CellId,
  type WorkbookId,
  type WorkspaceId,
} from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import type { RecordNotificationsInput, RecordNotificationsResult } from '@livetables/server-core';
import type { CellNotifyRequest } from './run-cell.js';

export interface NotifierDeps {
  recordNotifications(input: RecordNotificationsInput): Promise<RecordNotificationsResult>;
  /** PUBLIC_APP_URL: the only place an emailed message may link to. */
  readonly appUrl: string;
  /** An email provider is set up (EMAIL_API_KEY). */
  readonly emailEnabled: boolean;
  readonly logger: Pick<Logger, 'info' | 'error'>;
}

export interface RunNotifications {
  readonly workspaceId: WorkspaceId;
  readonly workbookId: WorkbookId;
  /** When the run happened. */
  readonly at: Date;
  readonly requests: readonly CellNotifyRequest[];
}

/** Records the run's notifications, cell by cell; returns how many emails were queued. */
export const recordRunNotifications = async (
  run: RunNotifications,
  deps: NotifierDeps,
): Promise<number> => {
  const byCell = new Map<CellId, CellNotifyRequest[]>();
  for (const request of run.requests) {
    const list = byCell.get(request.cellId) ?? [];
    list.push(request);
    byCell.set(request.cellId, list);
  }
  let emails = 0;
  for (const [cellId, requests] of byCell) {
    try {
      const result = await deps.recordNotifications({
        workspaceId: run.workspaceId,
        workbookId: run.workbookId,
        cellId,
        at: run.at,
        requests: requests.map((request) => ({
          channel: request.channel,
          message: request.message,
          recipients: request.recipients,
          emailAllowed:
            deps.emailEnabled && foreignLinksIn(request.message, deps.appUrl).length === 0,
        })),
      });
      deps.logger.info(
        {
          workbookId: run.workbookId,
          cellId,
          outcome: result.status,
          ...(result.status === 'recorded'
            ? { created: result.created, emails: result.emails, skipped: result.skipped }
            : {}),
        },
        'notifications recorded',
      );
      if (result.status === 'recorded') emails += result.emails;
    } catch (error: unknown) {
      deps.logger.error(
        { err: error, workbookId: run.workbookId, cellId },
        'notifications not recorded',
      );
    }
  }
  return emails;
};
