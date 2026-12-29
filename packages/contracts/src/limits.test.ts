import { describe, expect, it } from 'vitest';
import * as limits from './limits.js';

const entries = Object.entries(limits);

describe('limits', () => {
  it('exports every expected limit', () => {
    expect(Object.keys(limits).sort()).toEqual(
      [
        'maxCellsWithSchemaPerWorkbook',
        'maxCustomBlocksPerWorkbook',
        'maxCustomBlockVersions',
        'maxCustomBlockPorts',
        'maxDecimalExponent',
        'maxRoundDecimals',
        'maxSwitchCases',
        'maxDepth',
        'maxIdLength',
        'maxIdempotencyKeyLength',
        'maxJsonDepth',
        'maxLogRedactionDepth',
        'maxLogStringLength',
        'minColumnWidth',
        'maxColumnWidth',
        'minRowHeight',
        'maxRowHeight',
        'minCanvasZoom',
        'maxCanvasZoom',
        'browserSaveDelayMillis',
        'maxSecretValueLength',
        'secretRotationBatchSize',
        'apiRequestTimeoutMillis',
        'syncRetryMillis',
        'maxOpenFlowArrows',
        'maxTerminalEntries',
        'maxCpuCoresWithoutAnimations',
        'minAnimationFramesPerSecond',
        'frameRateSampleMillis',
        'maxImportFileBytes',
        'maxImportColumns',
        'maxImportProblemsListed',
        'maxMessageKeyLength',
        'maxMillis',
        'minIdempotencyKeyLength',
        'maxNameLength',
        'maxNotifyMessageLength',
        'maxRateLimiterKeys',
        'maxRequestsPerIpPerWindow',
        'maxRequestsPerUserPerWindow',
        'rateLimitWindowSeconds',
        'maxNodesPerSchema',
        'maxOperationsPerBatch',
        'maxRepeatIterations',
        'maxResponseBytes',
        'maxRowsPerTable',
        'maxSteps',
        'maxUndoOperations',
        'maxWorkbookBytes',
        'minSettleMillis',
        'pollIntervalSeconds',
        'valueChunkRows',
        'maxRequestLogPathLength',
        'maxLogEntriesPerPage',
        'sessionLifetimeSeconds',
        'loginFlowLifetimeSeconds',
        'oidcRequestTimeoutMillis',
        'maxOidcResponseBytes',
        'minSessionSecretLength',
        'maxEmailLength',
        'maxOidcSubjectLength',
        'proxyAllowedPorts',
        'maxProxyRedirects',
        'proxyConnectTimeoutMillis',
        'proxyTotalTimeoutMillis',
        'maxProxyRequestsPerUserPerWindow',
        'maxProxyRequestsPerWorkspacePerWindow',
        'proxyStaleIfErrorSeconds',
        'maxProxyCacheEntries',
        'maxProxyCacheBytes',
        'maxProxyHeaders',
        'maxProxyHeaderValueLength',
        'maxProxyUrlLength',
        'maxProxyPreviewBytes',
        'workerPollSeconds',
        'clockPrecisionMillis',
        'failuresBeforeUnavailable',
        'workerBatchSize',
        'workerJobRetries',
        'maxValueWriteAttempts',
        'workerShutdownMillis',
        'requestLogRetentionDays',
        'securityLogRetentionDays',
        'valuesPollMillis',
        'minCellRunIntervalMillis',
        'defaultChangeThresholdPercent',
        'failureBackoffBaseMillis',
        'failureBackoffMaxMillis',
        'maxWebhookPayloadBytes',
        'webhookRequestsPerMinute',
        'webhookDedupeHours',
        'maxWebhookTokensPerCell',
        'maxWebhookEventKeyLength',
        'notifyCellCooldownSeconds',
        'notificationDedupeMinutes',
        'notificationsPerUserPerHour',
        'notificationsPerWorkspacePerHour',
        'emailsPerWorkspacePerDay',
        'emailReputationWindowDays',
        'emailReputationMinSent',
        'maxEmailBounceRatePercent',
        'maxEmailComplaintRatePercent',
        'emailBouncePollMinutes',
        'maxEmailSendAttempts',
        'emailRetryMillis',
        'emailProviderTimeoutMillis',
        'maxNotificationsListed',
        'notificationPollMillis',
        'notificationRetentionDays',
        'invitationExpiryHours',
        'invitationsPerWorkspacePerDay',
        'maxInvitationsListed',
        'maxPublicLinksPerWorkbook',
        'maxPublicLinkExpiryDays',
        'abuseReportsToDisableLink',
        'maxAbuseReportDetailsLength',
        'publicViewRequestsPerMinutePerLink',
        'publicViewRequestsPerMinutePerIp',
        'maxCachedPublicViews',
        'maxChangesPerDraft',
        'maxSnapshotsPerWorkbook',
        'maxOperationLogEntriesListed',
        'maxDraftNoteLength',
        'maxDraftsListed',
        'maxMergeLogEntries',
        'maxRollbackLogEntries',
        'maxHistoryRevisionsListed',
        'maxCellHistoryEntriesListed',
        'cellHistoryRetentionDays',
        'cellHistoryDownsampleAfterDays',
        'cellHistoryDownsampleMinutes',
        'maxAiDailyTokenCap',
        'maxAiQuestionChars',
        'maxAiContextChars',
        'maxAiSampleValuesPerColumn',
        'maxAiSampleValueChars',
        'maxAiOutputTokens',
        'aiProviderTimeoutMs',
        'maxAiProviderResponseBytes',
        'maxAiAnswerChars',
        'maxAiRowNamesPerTable',
        'maxAiSchemaRepairs',
        'maxAiSchemaProblems',
        'maxAiProblemNodes',
        'maxAiProblemPathChars',
        'maxAiReferableCells',
        'maxAiChatMessagesPerCell',
        'maxAiChatMessagesInPrompt',
        'maxAiDebugFixes',
        'maxAiFixSummaryChars',
        'maxAiTraceEntries',
        'maxDegradationBannerChars',
        'statusPollSeconds',
        'maxErrorMessageChars',
        'maxErrorStackChars',
        'maxClientErrorReportBytes',
        'maxClientErrorReportsPerPage',
        'clientErrorReportsPerMinutePerIp',
        'requestLatencyBucketsMillis',
        'minMetricsTokenLength',
        'workerMetricsLogSeconds',
        'healthDatabaseSlowMillis',
        'healthDatabaseTimeoutMillis',
        'backupFetchRows',
        'backupRestoreBatchRows',
        'backupRestoreBatchBytes',
        'backupRetentionCount',
        'backupJobTimeoutMinutes',
      ].sort(),
    );
  });

  const numbers = entries.filter((entry): entry is [string, number] => !Array.isArray(entry[1]));

  it('downsamples cell history only before deleting it, in whole minutes', () => {
    expect(limits.cellHistoryDownsampleAfterDays).toBeLessThan(limits.cellHistoryRetentionDays);
    expect(Number.isInteger(limits.cellHistoryDownsampleMinutes)).toBe(true);
    expect(limits.cellHistoryDownsampleMinutes).toBeGreaterThan(0);
  });

  it('restores a backup in batches no larger than one read of it', () => {
    expect(limits.backupRestoreBatchRows).toBeLessThanOrEqual(limits.backupFetchRows);
    expect(limits.backupRetentionCount).toBeGreaterThanOrEqual(7);
    // pg-boss accepts at most 14 days.
    expect(limits.backupJobTimeoutMinutes * 60).toBeLessThanOrEqual(1_209_600);
  });

  it('keeps AI limits consistent', () => {
    expect(limits.maxAiSampleValueChars).toBeLessThan(limits.maxAiContextChars);
    expect(Number.isSafeInteger(limits.maxAiDailyTokenCap)).toBe(true);
    expect(limits.maxAiAnswerChars).toBeLessThan(limits.maxAiProviderResponseBytes);
    // At most two automatic repairs: three model calls per generated schema.
    expect(limits.maxAiSchemaRepairs).toBe(2);
    expect(limits.maxAiSchemaProblems).toBeGreaterThan(0);
    expect(limits.maxAiProblemNodes).toBeGreaterThan(0);
    expect(limits.maxAiChatMessagesInPrompt).toBeLessThanOrEqual(limits.maxAiChatMessagesPerCell);
    expect(limits.maxAiFixSummaryChars).toBeLessThan(limits.maxAiAnswerChars);
  });

  it('keeps observability limits consistent', () => {
    const buckets = limits.requestLatencyBucketsMillis;
    expect(buckets.every((bound, index) => index === 0 || bound > (buckets[index - 1] ?? 0))).toBe(
      true,
    );
    expect(limits.healthDatabaseSlowMillis).toBeLessThan(limits.healthDatabaseTimeoutMillis);
    expect(limits.maxErrorMessageChars + limits.maxErrorStackChars).toBeLessThan(
      limits.maxClientErrorReportBytes,
    );
  });

  it('has positive integer ports in proxyAllowedPorts, 443 first', () => {
    expect(limits.proxyAllowedPorts[0]).toBe(443);
    for (const port of limits.proxyAllowedPorts) {
      expect(Number.isInteger(port) && port > 0 && port <= 65_535).toBe(true);
    }
  });

  it.each(numbers)('%s is a positive number', (_name, value) => {
    expect(typeof value).toBe('number');
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThan(0);
  });

  it('keeps the values the specification fixes', () => {
    expect(limits.maxRepeatIterations).toBe(1000);
    expect(limits.maxNodesPerSchema).toBe(500);
    expect(limits.maxCellsWithSchemaPerWorkbook).toBe(2000);
    expect(limits.maxWorkbookBytes).toBe(10 * 1024 * 1024);
    expect(limits.maxRowsPerTable).toBe(100_000);
    expect(limits.maxNotifyMessageLength).toBe(200);
    expect(limits.maxUndoOperations).toBe(100);
    expect(limits.valueChunkRows).toBe(1000);
    expect(limits.failuresBeforeUnavailable).toBe(3);
    expect(limits.requestLogRetentionDays).toBe(30);
    expect(limits.securityLogRetentionDays).toBe(365);
    expect(limits.clockPrecisionMillis).toBe(60_000);
    expect(limits.defaultChangeThresholdPercent).toBe(0.1);
    expect(limits.minCellRunIntervalMillis).toBe(1_000);
    expect(limits.webhookDedupeHours).toBe(24);
    expect(limits.maxNotifyMessageLength).toBe(200);
    expect(limits.notificationsPerUserPerHour).toBeLessThanOrEqual(
      limits.notificationsPerWorkspacePerHour,
    );
  });

  it('keeps the retry backoff range in order', () => {
    expect(limits.failureBackoffBaseMillis).toBeLessThan(limits.failureBackoffMaxMillis);
  });

  it('lets the worker look for due cells as often as the shortest schedule', () => {
    expect(limits.workerPollSeconds).toBeLessThanOrEqual(limits.pollIntervalSeconds);
  });

  it('keeps each resize range in order', () => {
    expect(limits.minColumnWidth).toBeLessThan(limits.maxColumnWidth);
    expect(limits.minRowHeight).toBeLessThan(limits.maxRowHeight);
  });

  it('keeps the canvas zoom range around 100%', () => {
    expect(limits.minCanvasZoom).toBeGreaterThan(0);
    expect(limits.minCanvasZoom).toBeLessThan(1);
    expect(limits.maxCanvasZoom).toBeGreaterThan(1);
  });

  it('draws a useful number of flow arrows one by one before bundling them', () => {
    expect(Number.isInteger(limits.maxOpenFlowArrows)).toBe(true);
    expect(limits.maxOpenFlowArrows).toBeGreaterThan(0);
  });

  it('keeps a bounded terminal log and sane animation thresholds', () => {
    expect(Number.isInteger(limits.maxTerminalEntries)).toBe(true);
    expect(limits.maxTerminalEntries).toBeGreaterThan(0);
    expect(Number.isInteger(limits.maxCpuCoresWithoutAnimations)).toBe(true);
    expect(limits.maxCpuCoresWithoutAnimations).toBeGreaterThan(0);
    expect(limits.minAnimationFramesPerSecond).toBeGreaterThan(0);
    expect(limits.frameRateSampleMillis).toBeGreaterThan(0);
  });

  it('caps imports below what a workbook may hold', () => {
    expect(limits.maxImportFileBytes).toBeLessThan(limits.maxWorkbookBytes);
    expect(Number.isInteger(limits.maxImportColumns)).toBe(true);
    expect(Number.isInteger(limits.maxImportProblemsListed)).toBe(true);
  });

  it('keeps sign-in limits whole and consistent', () => {
    expect(Number.isSafeInteger(limits.sessionLifetimeSeconds)).toBe(true);
    expect(Number.isSafeInteger(limits.loginFlowLifetimeSeconds)).toBe(true);
    expect(limits.loginFlowLifetimeSeconds).toBeLessThan(limits.sessionLifetimeSeconds);
    expect(limits.oidcRequestTimeoutMillis).toBeLessThan(limits.loginFlowLifetimeSeconds * 1000);
    // 32 characters of a random base64 secret carry far more than 128 bits.
    expect(limits.minSessionSecretLength).toBeGreaterThanOrEqual(32);
  });

  it('lets a browser API request wait longer than the API waits for the identity provider', () => {
    expect(Number.isSafeInteger(limits.apiRequestTimeoutMillis)).toBe(true);
    expect(limits.apiRequestTimeoutMillis).toBeGreaterThan(limits.oidcRequestTimeoutMillis);
    expect(limits.syncRetryMillis).toBeGreaterThan(limits.browserSaveDelayMillis);
  });
});
