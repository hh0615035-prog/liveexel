// The daily clean-up: request_log rows older than requestLogRetentionDays (30), security_log
// rows older than securityLogRetentionDays (365), webhook event keys older than
// webhookDedupeHours (24), and notifications (with their emails) and email bounce reports older
// than notificationRetentionDays (90) are deleted.
import type { Logger } from '@livetables/logger';
import type { DeletedLogs } from '@livetables/server-core';

export interface CleanupDeps {
  readonly deleteExpiredLogs: (now: Date) => Promise<DeletedLogs>;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly logger: Pick<Logger, 'info'>;
}

export const cleanUpLogs = async (deps: CleanupDeps): Promise<DeletedLogs> => {
  const deleted = await deps.deleteExpiredLogs(new Date(deps.now()));
  deps.logger.info(
    {
      requestLog: deleted.requestLog,
      securityLog: deleted.securityLog,
      webhookEvents: deleted.webhookEvents,
      notifications: deleted.notifications,
      emailBounces: deleted.emailBounces,
    },
    'old log rows deleted',
  );
  return deleted;
};
