/**
 * All runtime limits for Live Tables, in one place (AGENTS.md invariant 9).
 *
 * These values are generous placeholders. They are meant to be changed in this one file only:
 * never repeat a limit as a magic number anywhere else; import it from here.
 * There are no plans or pricing: every user gets the same limits.
 */

/** Most iterations one `repeat` / `map` block may run. */
export const maxRepeatIterations = 1000;

/** Most node evaluation steps in one schema run, iterations included. */
export const maxSteps = 100_000;

/** Deepest nesting allowed (custom blocks inside custom blocks, nested repeat / map). */
export const maxDepth = 64;

/** Longest wall-clock time one schema run may take, in milliseconds. */
export const maxMillis = 30_000;

/** Largest external response body accepted, in bytes (5 MiB). */
export const maxResponseBytes = 5 * 1024 * 1024;

/** Most nodes in one cell's schema. */
export const maxNodesPerSchema = 500;

/** Most custom blocks one workbook holds. */
export const maxCustomBlocksPerWorkbook = 200;

/** Most versions one custom block keeps (versions are never deleted). */
export const maxCustomBlockVersions = 100;

/** Most inputs, and most outputs, one custom block has. */
export const maxCustomBlockPorts = 20;

/** Most cells with a schema in one workbook. */
export const maxCellsWithSchemaPerWorkbook = 2000;

/** Largest serialized workbook, in bytes (10 MiB). */
export const maxWorkbookBytes = 10 * 1024 * 1024;

/**
 * Most Operations one `POST /workbooks/:id/operations` request may carry (one user action, such
 * as a paste, can be many operations). The request body must also fit in maxWorkbookBytes.
 */
export const maxOperationsPerBatch = 10_000;

/** Most rows in one table. */
export const maxRowsPerTable = 100_000;

/**
 * Rows per stored value chunk: the database keeps each column's cell values as jsonb in chunks
 * of this many rows (never one database row per cell). Changing it needs a data migration.
 */
export const valueChunkRows = 1000;

/** Longest URL path the request log keeps, in characters; longer paths are cut. */
export const maxRequestLogPathLength = 2_048;

/** Most entries one read of a log or a cell's history returns (request, security, history). */
export const maxLogEntriesPerPage = 500;

/** Shortest allowed interval between scheduled (polling) runs of a live cell, in seconds. */
export const pollIntervalSeconds = 60;

/** Quiet time after the last change before dependent cells recompute, in milliseconds. */
export const minSettleMillis = 250;

/** Longest stable ID or secretRef, in characters. */
export const maxIdLength = 128;

/** Longest display name or label (workbook, table, column, reference label, port key), in characters. */
export const maxNameLength = 200;

/** Longest message of a `notify` block, in characters. */
export const maxNotifyMessageLength = 200;

/** Longest i18n message key (e.g. in an error envelope), in characters. */
export const maxMessageKeyLength = 200;

/** Shortest `Idempotency-Key` header value, in characters (a UUID is 36). */
export const minIdempotencyKeyLength = 16;

/** Longest `Idempotency-Key` header value, in characters. */
export const maxIdempotencyKeyLength = 128;

/** Length of one API rate-limit window, in seconds. */
export const rateLimitWindowSeconds = 60;

/** Most API requests one client IP may make per rate-limit window. */
export const maxRequestsPerIpPerWindow = 300;

/** Most API requests one signed-in user may make per rate-limit window. */
export const maxRequestsPerUserPerWindow = 600;

/** Most keys an in-memory rate limiter tracks at once (bounds its memory). */
export const maxRateLimiterKeys = 100_000;

/** How long a signed-in session lasts, in seconds (then the user signs in again). */
export const sessionLifetimeSeconds = 7 * 24 * 60 * 60;

/** How long a started single sign-on (state, nonce, PKCE verifier) stays valid, in seconds. */
export const loginFlowLifetimeSeconds = 600;

/** Timeout of one request to the identity provider (discovery, keys, token), in milliseconds. */
export const oidcRequestTimeoutMillis = 10_000;

/** Largest response accepted from the identity provider, in bytes. */
export const maxOidcResponseBytes = 1024 * 1024;

/** Longest subject (user ID at the identity provider) accepted, in characters (OIDC Core). */
export const maxOidcSubjectLength = 255;

/** Longest accepted email address, in characters. */
export const maxEmailLength = 254;

/** Shortest allowed SESSION_SECRET, in characters. */
export const minSessionSecretLength = 32;

/** Deepest nesting the log redaction walks into; anything deeper is replaced, not logged. */
export const maxLogRedactionDepth = 20;

/** Longest string a log entry keeps; longer ones are cut (also bounds redaction time). */
export const maxLogStringLength = 8_192;

/**
 * Most changes the browser's undo history keeps per session; older ones are dropped. A change
 * is one operation, or the operations of one action (such as a paste), undone together.
 */
export const maxUndoOperations = 100;

/**
 * The range the grid lets people resize columns and rows to, in px (dragging and the size
 * dialog). The contracts accept any positive size, so older or imported data may lie outside it.
 */
export const minColumnWidth = 24;
export const maxColumnWidth = 2_000;
export const minRowHeight = 16;
export const maxRowHeight = 600;

/** The zoom range of the canvas (1 = 100%). */
export const minCanvasZoom = 0.1;
export const maxCanvasZoom = 4;

/**
 * Quiet time after the last change before the browser sends the workbook's changes to the
 * server (and keeps schema drafts), in milliseconds. A burst of changes (typing, dragging) is
 * sent as one batch.
 */
export const browserSaveDelayMillis = 500;

/**
 * How long the browser waits for one API request (apps/web's API client) before reporting that
 * the server cannot be reached, in milliseconds.
 */
export const apiRequestTimeoutMillis = 30_000;

/**
 * How long the browser waits before sending unsaved workbook changes again after the server could
 * not be reached or answered with a temporary error (server error, rate limit), in milliseconds.
 * Coming back online retries at once.
 */
export const syncRetryMillis = 5_000;

/**
 * Most flow arrows the canvas draws one by one. With more in view, it bundles them: the arrows
 * between the same two tables become one trunk with a count.
 */
export const maxOpenFlowArrows = 500;

/** Most entries the terminal panel keeps; older ones drop off first. */
export const maxTerminalEntries = 200;

/** Devices with this many CPU cores or fewer get no animations (the recompute flash). */
export const maxCpuCoresWithoutAnimations = 4;

/** Below this measured frame rate, in frames per second, animations turn off. */
export const minAnimationFramesPerSecond = 30;

/** How long the browser measures the frame rate after the app opens, in milliseconds. */
export const frameRateSampleMillis = 1000;

/**
 * Largest CSV or XLSX file the browser imports, in bytes (5 MiB). Checked before the file is
 * read; the table it becomes must still fit in a workbook (maxWorkbookBytes).
 */
export const maxImportFileBytes = 5 * 1024 * 1024;

/** Most columns an imported table gets; fields past this column are left out. */
export const maxImportColumns = 200;

/** Most row problems the import dialog lists one by one; it counts the rest. */
export const maxImportProblemsListed = 100;

/** Most cases one `switch` block may list. */
export const maxSwitchCases = 100;

/** Most decimal places `round` may keep. */
export const maxRoundDecimals = 20;

/**
 * Largest decimal exponent a number may reach (|x| < 10^(this + 1)); larger results are an
 * overflow error. Smaller than 10^-this rounds to zero. Bounds the length of number strings.
 */
export const maxDecimalExponent = 1_000;

/** Deepest nesting of arrays and objects in a JSON value built from text (jsonParse). */
export const maxJsonDepth = 100;

/** Longest secret value (an API key or token) the vault stores, in characters. */
export const maxSecretValueLength = 8_192;

/** Most secrets the key rotation command re-encrypts per database round trip. */
export const secretRotationBatchSize = 100;

/**
 * Ports the server's HTTP proxy may connect to (https only). A URL without a port uses 443.
 * Every other port is refused, so blocks cannot reach internal services on odd ports.
 */
export const proxyAllowedPorts: readonly number[] = [443, 8443];

/** Most redirects the proxy follows for one request; each target is checked again. */
export const maxProxyRedirects = 3;

/** How long the proxy waits for a connection (TCP and TLS) to one address, in milliseconds. */
export const proxyConnectTimeoutMillis = 5_000;

/**
 * Longest time one proxied request may take in total (DNS, every redirect and the whole
 * response body), in milliseconds.
 */
export const proxyTotalTimeoutMillis = 15_000;

/** Most outgoing proxy requests one user may cause per rate-limit window. */
export const maxProxyRequestsPerUserPerWindow = 120;

/** Most outgoing proxy requests one workspace may cause per rate-limit window. */
export const maxProxyRequestsPerWorkspacePerWindow = 600;

/**
 * How long after its time to live a cached proxy response may still be served when the source
 * fails (stale-if-error), in seconds.
 */
export const proxyStaleIfErrorSeconds = 24 * 60 * 60;

/** Most responses the proxy cache keeps; the least recently used go first. */
export const maxProxyCacheEntries = 1_000;

/** Most bytes of response bodies the proxy cache keeps in total (64 MiB). */
export const maxProxyCacheBytes = 64 * 1024 * 1024;

/** Most custom headers one httpGet block may send. */
export const maxProxyHeaders = 10;

/** Longest custom header value of an httpGet block, in characters (before the secret is put in). */
export const maxProxyHeaderValueLength = 1_024;

/** Longest URL the proxy accepts, in characters. */
export const maxProxyUrlLength = 2_048;

/**
 * Largest response preview `POST /proxy/test` returns, in bytes of its text (64 KiB). A larger
 * response is cut and cannot be saved as the block's recorded sample.
 */
export const maxProxyPreviewBytes = 64 * 1024;

// Worker (P35): scheduled runs of live cells, through a Postgres queue.

/** How often the worker looks for due cells, in seconds (the same as the shortest schedule). */
export const workerPollSeconds = pollIntervalSeconds;

/** Precision of the clock input of server runs: the time a run sees is cut to the minute. */
export const clockPrecisionMillis = 60_000;

/** Consecutive failed runs of a cell's external source before it shows as unavailable. */
export const failuresBeforeUnavailable = 3;

/** Most cell jobs one worker runs at the same time (identical requests among them are pooled). */
export const workerBatchSize = 20;

/** Times a failed cell job is tried again by the queue before it is given up. */
export const workerJobRetries = 3;

/**
 * Times the worker writes a run's result again when other values of the workbook changed first
 * (the values are recomputed on the new state, without calling the APIs again).
 */
export const maxValueWriteAttempts = 3;

/** How long a graceful shutdown waits for running jobs, in milliseconds. */
export const workerShutdownMillis = 30_000;

/** Request log rows older than this many days are deleted by the daily clean-up. */
export const requestLogRetentionDays = 30;

/** Security log rows older than this many days are deleted by the daily clean-up. */
export const securityLogRetentionDays = 365;

/** How often an open workbook in the browser asks the server for changed values, in milliseconds. */
export const valuesPollMillis = 5_000;

// Schedules (P36): when the worker runs a live cell.

/** Shortest time between two runs of the same cell by the worker, in milliseconds. */
export const minCellRunIntervalMillis = 1_000;

/**
 * Change threshold of a value from an external API when the cell sets none, in percent: a
 * smaller change is not published (no dependents recompute, no notification).
 */
export const defaultChangeThresholdPercent = 0.1;

/** Wait before the first retry after a failed external source, in milliseconds (doubles each time). */
export const failureBackoffBaseMillis = 60_000;

/** Longest wait between retries of a failing external source, in milliseconds. */
export const failureBackoffMaxMillis = 60 * 60_000;

// Incoming webhooks (P37), behind FEATURE_WEBHOOKS.

/** Largest body of one incoming webhook request, in bytes (64 KiB). */
export const maxWebhookPayloadBytes = 64 * 1024;

/** Incoming webhook requests one token may make per minute. */
export const webhookRequestsPerMinute = 60;

/** How long an incoming event key is remembered to drop repeats, in hours. */
export const webhookDedupeHours = 24;

/** Most active (not revoked) webhook tokens of one cell. */
export const maxWebhookTokensPerCell = 5;

/** Longest event key of an incoming webhook (its event-key header), in characters. */
export const maxWebhookEventKeyLength = 200;

// Notifications (P38): in-app notifications and emails made by notify blocks, sent by the worker.

/** After a cell made a notification, further notify requests of that cell wait this long, in seconds. */
export const notifyCellCooldownSeconds = 300;

/** The same message to the same member is not repeated within this window, in minutes. */
export const notificationDedupeMinutes = 60;

/** Most notifications one member receives per hour (in-app and email together). */
export const notificationsPerUserPerHour = 20;

/** Most notifications one workspace creates per hour. */
export const notificationsPerWorkspacePerHour = 200;

/** Most emails one workspace sends per day (the daily email cap). */
export const emailsPerWorkspacePerDay = 100;

/** Days of sent emails over which bounces and complaints are counted. */
export const emailReputationWindowDays = 7;

/** Emails a workspace must have sent in that window before its rates can pause it. */
export const emailReputationMinSent = 20;

/** Bounce rate, in percent of sent emails, at which a workspace's emails are paused. */
export const maxEmailBounceRatePercent = 5;

/** Complaint (spam report) rate, in percent of sent emails, at which a workspace's emails are paused. */
export const maxEmailComplaintRatePercent = 0.1;

/** How often the worker reads bounces and complaints from the email provider, in minutes. */
export const emailBouncePollMinutes = 15;

/** Attempts to hand one email to the provider before it counts as failed. */
export const maxEmailSendAttempts = 3;

/** Wait before an email whose attempt failed (or got no answer) is tried again, in milliseconds. */
export const emailRetryMillis = 60_000;

/** Longest wait for the email provider's answer, in milliseconds. */
export const emailProviderTimeoutMillis = 10_000;

/** Most notifications the bell menu lists (newest first). */
export const maxNotificationsListed = 50;

/** How often the web app asks for new notifications, in milliseconds. */
export const notificationPollMillis = 60_000;

/** Notifications, sent-email records and bounces older than this many days are deleted daily. */
export const notificationRetentionDays = 90;

// Invitations (P39): an admin invites someone by email; the worker sends the link.

/** An invitation link works for this many hours after the invitation is made. */
export const invitationExpiryHours = 72;

/** Most invitations one workspace makes per day (each sends one email). */
export const invitationsPerWorkspacePerDay = 20;

/** Most open invitations (not accepted or revoked) the members screen lists, newest first. */
export const maxInvitationsListed = 100;

// Public view links (P40): anyone with the link sees a workbook's or table's values, read only.

/** Most public links of one workbook that are not revoked (active, expired or disabled). */
export const maxPublicLinksPerWorkbook = 20;

/** The latest expiry a public link may get, in days from its creation. */
export const maxPublicLinkExpiryDays = 365;

/** Abuse reports (from different visitors) after which a public link is disabled automatically. */
export const abuseReportsToDisableLink = 5;

/** Longest text a visitor may add to an abuse report. */
export const maxAbuseReportDetailsLength = 1000;

/** Requests to one public link per minute (in memory, per API process). */
export const publicViewRequestsPerMinutePerLink = 120;

/** Requests to any public link from one client IP per minute (in memory, per API process). */
export const publicViewRequestsPerMinutePerIp = 30;

/** Computed public views kept in memory per API process (one per workbook version and scope). */
export const maxCachedPublicViews = 100;

// Drafts, snapshots and the operations log (P41).

/** Most Changes (stored operations) one draft holds; its author's next edits are refused. */
export const maxChangesPerDraft = 10_000;

/** Most snapshots of one workbook. */
export const maxSnapshotsPerWorkbook = 100;

/** Most operations log entries one read returns, oldest first. */
export const maxOperationLogEntriesListed = 1_000;

// The approval flow (P43).

/** Longest note an admin may give with a decision on a draft. */
export const maxDraftNoteLength = 1000;

/** Most submitted drafts one list returns, oldest first. */
export const maxDraftsListed = 100;

/**
 * Most operations main may have gained since a draft's base revision for the draft to be merged
 * (each is checked for conflicts); an older draft is refused and its author starts again.
 */
export const maxMergeLogEntries = 10_000;

// Snapshots, rollback and history (P44).

/** Most logged operations one rollback undoes; an older point can only be reached by a snapshot newer than it. */
export const maxRollbackLogEntries = 10_000;

/** Revisions one page of a workbook's change history lists, newest first. */
export const maxHistoryRevisionsListed = 50;

/** Past values of a live cell one request lists, newest first. */
export const maxCellHistoryEntriesListed = 200;

/** Past values of live cells (cell_history) older than this are deleted by the worker's daily job. */
export const cellHistoryRetentionDays = 365;

/** Past values older than this are downsampled by the daily job (see cellHistoryDownsampleMinutes). */
export const cellHistoryDownsampleAfterDays = 30;

/**
 * Of the downsampled past values (older than cellHistoryDownsampleAfterDays), only the newest one of
 * each cell in each period of this many minutes is kept.
 */
export const cellHistoryDownsampleMinutes = 60;

// AI gateway (P45).

/** Largest AI_DAILY_TOKEN_CAP accepted: the service-wide tokens of one UTC day. */
export const maxAiDailyTokenCap = 1_000_000_000_000;

/** Longest question a member may send with an AI request, in characters. */
export const maxAiQuestionChars = 2000;

/**
 * Longest workbook context (metadata and schema, as JSON) sent to the model, in characters.
 * Larger workbooks are cut table by table and the context says so.
 */
export const maxAiContextChars = 60_000;

/** Redacted sample values per column when a workspace opts in to them; none by default. */
export const maxAiSampleValuesPerColumn = 3;

/** Longest redacted sample value, in characters (the rest is cut). */
export const maxAiSampleValueChars = 32;

/** Most output tokens (thinking included) one AI call may use. */
export const maxAiOutputTokens = 16_000;

/** How long the gateway waits for the AI provider before giving up, in milliseconds. */
export const aiProviderTimeoutMs = 120_000;

/** Largest provider response the gateway reads, in bytes; a larger one is a failed call. */
export const maxAiProviderResponseBytes = 1_000_000;

/** Longest answer the API returns, in characters (a longer one is cut). */
export const maxAiAnswerChars = 20_000;

/** Named rows per table listed in the AI context (row labels are metadata); the count is always given. */
export const maxAiRowNamesPerTable = 50;

// Schema generation (P46): a cell schema written by the AI assistant from a description.

/** Automatic repair attempts after a generated schema fails its checks (so at most 3 calls). */
export const maxAiSchemaRepairs = 2;

/** Most problems of a failed attempt returned to the member and fed back to the model. */
export const maxAiSchemaProblems = 20;

/** Most node IDs one problem lists (a long cycle is cut). */
export const maxAiProblemNodes = 20;

/** Longest location of a problem in a schema ("nodes.2.config.op"), in characters. */
export const maxAiProblemPathChars = 200;

/** Most existing cells listed for the model to reference (IDs, names and types, never values). */
export const maxAiReferableCells = 300;

// AI cell debugger (P47): explanations of a failing cell and suggested fixes, with a chat history.

/** Messages kept per member and cell (questions and answers); older ones are deleted. */
export const maxAiChatMessagesPerCell = 50;

/** Earlier messages of the cell's chat sent with a new question. */
export const maxAiChatMessagesInPrompt = 10;

/** Most suggested fixes one answer carries (each a complete schema, shown as a preview). */
export const maxAiDebugFixes = 3;

/** Longest summary of a suggested fix, in characters. */
export const maxAiFixSummaryChars = 500;

/** Most trace entries of the cell's run sent to the model (the rest are counted). */
export const maxAiTraceEntries = 200;

// Observability (P48): error reports, metrics, the extended health check, the degradation banner.

/** Longest degradation banner text the API serves through GET /status, in characters. */
export const maxDegradationBannerChars = 500;

/** How often the web app asks GET /status again for the degradation banner, in seconds. */
export const statusPollSeconds = 60;

/** Longest error message of an error report, in characters (after PII scrubbing). */
export const maxErrorMessageChars = 1_000;

/** Longest stack trace of an error report, in characters (after PII scrubbing). */
export const maxErrorStackChars = 8_000;

/** Largest body of POST /client-errors (one error report from the web app), in bytes. */
export const maxClientErrorReportBytes = 16_384;

/** Most error reports one page of the web app sends (a repeated error is sent once). */
export const maxClientErrorReportsPerPage = 10;

/** Error reports from the web app accepted per client IP per minute. */
export const clientErrorReportsPerMinutePerIp = 30;

/** Upper bounds of the request latency histogram buckets, in milliseconds (ascending). */
export const requestLatencyBucketsMillis = [
  5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000,
] as const;

/** Shortest METRICS_TOKEN, the bearer token a metrics scraper sends to GET /metrics. */
export const minMetricsTokenLength = 32;

/** How often the worker writes its metrics (queue depth, job failures, upstream errors) to the log. */
export const workerMetricsLogSeconds = 60;

/** A database ping slower than this makes GET /health report "degraded", in milliseconds. */
export const healthDatabaseSlowMillis = 1_000;

/** A database ping that takes longer than this counts as failed in GET /health, in milliseconds. */
export const healthDatabaseTimeoutMillis = 2_000;

/** Rows read per round trip while writing a database backup (P49). */
export const backupFetchRows = 500;

/** Most rows one insert statement restores from a backup. */
export const backupRestoreBatchRows = 500;

/** Most bytes of row data one insert statement restores from a backup (a larger row goes alone). */
export const backupRestoreBatchBytes = 8 * 1024 * 1024;

/** Newest backup files the daily backup job keeps in BACKUP_DIR; older ones are deleted. */
export const backupRetentionCount = 14;

/** How long the daily backup job may run before pg-boss fails it, in minutes. */
export const backupJobTimeoutMinutes = 240;
