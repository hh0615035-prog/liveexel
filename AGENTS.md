# AGENTS.md: Live Tables

Rules for any AI agent or human working in this repository. Read this before every task. If a task conflicts with a rule here, stop and say so instead of working around it.

## Product in one paragraph

Live Tables is a browser app where several tables sit in a 2D space. Any cell can hold a node graph (a schema) that computes its value from other cells, external APIs, and logic or math blocks. Cells are "live": they recompute when dependencies change or on a schedule. Teams work through draft branches with admin approval. An AI assistant can generate and debug schemas.

## Glossary (use these words exactly)

- **Workspace**: an account-level group of members.
- **Workbook**: a project containing several tables, with version history.
- **Table**: a grid placed at an x,y position on the 2D canvas.
- **Cell**: one grid position with a value and an optional schema.
- **Schema**: the node graph inside a cell that computes its value.
- **Node / Block**: one step in a schema. Custom blocks are saved reusable subgraphs.
- **Effect**: a declared side action of a schema (style another cell, send data to another cell), applied in a final phase.
- **Draft**: an author's overlay on main, awaiting admin approval.
- **Snapshot**: a named, immutable copy of the full workbook state.
- **secretRef**: an opaque reference to a server-stored secret.

## Commands

Keep this section accurate. Update it whenever a script changes. Never invent commands that are not listed here.

- Install: `pnpm install` (its `prepare` script also points git at `.githooks/`, which installs the pre-commit hook)
- Typecheck / lint / test: `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`
- Build: `pnpm -r build`
- Web dev server: `pnpm --filter @livetables/web dev` (Vite, http://localhost:5173; the design system page is at `/design`. With `VITE_PUBLIC_API_URL` set (P32), workbooks live on the server: `/` lists the workspace's workbooks (admins create and delete them) `/workbooks/<id>` opens one, and `/secrets` (main menu "Secrets", P33) lists the workspace's secrets by name, where admins add one (name and value), replace its value or delete it; a value is never shown again; `/members` (main menu "Members", P39) lists the workspace's members with role and status, where admins invite by email, change roles, block and unblock members and revoke open invitations (each after a confirmation dialog), and members and viewers only read; `/invitation#<token>` is the page of an invitation link; changes are autosaved to the API in batches a moment after the last edit, and changes not confirmed yet (offline edits) are kept in the browser's IndexedDB (database `livetables`, keys `queue:<workbook id>`) and sent when the connection is back. Without it nothing is saved: development opens the sample workbook from `apps/web/src/workbook/fixtures/sample-workbook.json`, production builds (which leave the sample out) a new empty one, kept in the page only; "New workbook…" in the main menu starts over. Schema drafts are kept in the same IndexedDB either way)
- Root scripts (run from the repository root; they also cover root tooling such as the import-boundary tests):
  - `pnpm typecheck`, `pnpm lint` (ESLint + Prettier check; in `apps/web` components it also rejects hardcoded user-visible strings, see `tooling/eslint-i18n.test.ts`), `pnpm test`, `pnpm build`
  - `pnpm format`: rewrite files with Prettier
  - `pnpm scan:secrets`: secret scan of all tracked and new files (common key formats plus high-entropy strings); also fails if any `.env` file is in the repository. The pre-commit hook runs the same scan on staged files (`node tooling/scan-secrets.ts --staged`) and blocks the commit. Findings never print the value; mark a proven non-secret with `secret-scan:allow` on its line.
  - `pnpm run ci` (not `pnpm ci`, which is pnpm's built-in clean install): the same steps as the GitHub Actions workflow (`.github/workflows/ci.yml`): `pnpm install --frozen-lockfile`, `pnpm scan:secrets`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm audit --audit-level high` (fails only on high or critical findings). The workflow also starts a Postgres service and sets `TEST_DATABASE_URL`, so the database tests run there.
  - `pnpm db:migrate`: builds `packages/server-core` (and the packages it uses), then applies every pending SQL migration from `packages/server-core/migrations` (node-pg-migrate, one transaction, history in the `pgmigrations` table). Reads `DATABASE_URL` from the shell or the root `.env`.
  - `pnpm db:seed`: builds the same way, then inserts the development data: users Alice and Bob, each the admin of their own workspace, and the sample workbook (two linked tables) in Alice's workspace. Safe to run again. Run `pnpm db:migrate` first.
  - `pnpm secrets:rotate` (P33): builds the same way, then re-encrypts every stored secret that is not under the newest vault key (the highest `SECRET_KEY_V<n>` set) and writes a `secret.rotated` event per secret to `security_log`. Reads `DATABASE_URL` and every `SECRET_KEY_V<n>` from the shell or the root `.env`; prints only counts. Safe to run again; exits 1 if a secret could not be opened (its key is missing). See `docs/runbook.md`.
  - `pnpm worker:start` (P35): builds `apps/worker` (and the packages it uses), then starts the background worker: every `workerPollSeconds` it queues a run for each live cell that is due before the next poll (its schedule, a requested run of a new or changed httpGet cell or of a changed dependency, or the retry of a failing source; P36) in a pg-boss queue kept in PostgreSQL (schema `pgboss`, created by pg-boss itself); runs fetch through the REST GET proxy, write values and errors back without changing the workbook revision, and a daily job (03:00 UTC) deletes `request_log` rows older than 30 days, `security_log` rows older than 365 days, webhook event keys older than 24 hours, and notifications (with their email records) and email bounce reports older than `notificationRetentionDays` (P38). With `EMAIL_API_KEY` set it also sends notification emails every minute (job `send-emails`) and right after a run queues some, and reads bounces and complaints from Postmark every `emailBouncePollMinutes`. Reads `DATABASE_URL` and `SECRET_KEY_V<n>` (plus the other server variables) from the shell or the root `.env`; run `pnpm db:migrate` first. Ctrl+C (SIGINT) or SIGTERM stops it gracefully (no new polls or jobs, running jobs finish within `workerShutdownMillis`).
- Local database (Docker): `docker compose up -d` starts PostgreSQL from `docker-compose.yml` (pinned image, named volume `postgres-data`, healthcheck, port 5432 on 127.0.0.1 only; credentials match `DATABASE_URL` in `.env.example`, local use only). `docker compose ps` shows its health, `docker compose down` stops it, and `docker compose down -v` also deletes the data. `docker compose exec postgres createdb -U livetables livetables_test` creates the throwaway test database.
- server-core package scripts (after a build): `pnpm --filter @livetables/server-core migrate`, `pnpm --filter @livetables/server-core seed` and `pnpm --filter @livetables/server-core rotate-keys` run the built scripts without rebuilding. Likewise `pnpm --filter @livetables/worker start` starts the built worker.
- Database tests: `packages/server-core/src/db.integration.test.ts` runs only when `TEST_DATABASE_URL` is set in the shell (`pnpm test` does not read `.env`), for example in PowerShell `$env:TEST_DATABASE_URL='postgres://livetables:livetables@localhost:5432/livetables_test'; pnpm --filter @livetables/server-core test`. It wipes that database and refuses any database whose name does not end in `_test`. `packages/server-core/src/vault/vault.integration.test.ts` (the secrets vault with real encryption: create, use, rotate) runs with it, applies pending migrations, and only adds rows with unique IDs.
- API database tests: `apps/api/src/db.integration.test.ts` (sign-in, sessions, roles and blocking, invitations, and the workbook endpoints with Idempotency-Key replay, revision conflicts and soft delete, and the secret endpoints, through the API against PostgreSQL) also runs only when `TEST_DATABASE_URL` is set: `pnpm --filter @livetables/api test`. It applies pending migrations and adds rows with unique IDs, never wipes, and refuses a database whose name does not end in `_test`.
- Worker database tests (P35): `apps/worker/src/db.integration.test.ts` (a requested cell polled, queued in a real pg-boss queue and run with a fake request pool; a source marked unavailable after `failuresBeforeUnavailable` failed runs) runs only when `TEST_DATABASE_URL` is set: `pnpm --filter @livetables/worker test`. Same rules as the API database tests; pg-boss adds its own `pgboss` schema to that database.
- API sign-in settings (P29), all in `.env.example`: `NODE_ENV` (`development` enables `POST /auth/dev-login` and makes single sign-on optional; default `production`), `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI` (required unless `NODE_ENV=development`), `SESSION_SECRET` (always required, at least 32 characters; generate with `node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))"`). The API has no HTTP server entry point yet (no server adapter dependency), so no command starts it.
- Secrets vault keys (P33), in `.env.example`: `SECRET_KEY_V1` (required by the API, the worker and `pnpm secrets:rotate`; 32 random bytes in base64, generate with `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))"`). Rotation adds `SECRET_KEY_V2`, `SECRET_KEY_V3`, … next to it; the highest version set encrypts. Keep a copy of every key in a password manager: a lost key makes its secrets unrecoverable (`docs/runbook.md`).
- Incoming webhooks (P37): `FEATURE_WEBHOOKS` (in `.env.example`, default `false`) turns them on in the API; off, every webhook route answers 404. Needs migration `0019_webhook_tokens` (`pnpm db:migrate`). An admin creates a token for a live cell in Cells > Cell settings… (`POST /workbooks/:id/cells/:cellId/webhooks`, Idempotency-Key required); the answer shows the URL `<API>/hooks/<token>` and its signing key once (the database keeps only an HMAC of the token; the signing key is derived from `SESSION_SECRET` and the token, so changing `SESSION_SECRET` invalidates every webhook URL). A sender posts to `/hooks/<token>` with `X-LiveTables-Signature: sha256=<hex HMAC-SHA256 of the raw body under the signing key>` and optionally `X-LiveTables-Event-Key` (else the body's SHA-256 is the key): at most `maxWebhookPayloadBytes`, `webhookRequestsPerMinute` per token (in memory, per API process), the same event key runs once within `webhookDedupeHours`. A run is requested only while the cell's `webhookTrigger` setting is on; the worker's poller queues the job. This route and `POST /email/unsubscribe/<token>` (P38) are the only ones exempt from CSRF (they never read cookies).
- Notifications (P38): needs migration `0020_notifications` (`pnpm db:migrate`). A notify block only produces a request: the worker records it after a saved run (and a cell whose notify block asks for one during an API save gets a requested worker run; a new or imported workbook notifies nobody). Each recipient must be an unblocked member of the workspace; in-app notifications show in the web app's bell menu (`GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `GET`/`PUT /notifications/email`; any role, only the member's own, Idempotency-Key required on changes). Emails (email channel only) go through Postmark from `apps/worker` only, with `EMAIL_API_KEY`, `EMAIL_FROM` and `PUBLIC_API_URL` (in `.env.example`; without the key, notifications are in-app only), only to addresses the identity provider confirmed (`email_verified: true` at single sign-on; the development login never confirms), never after a bounce or complaint, and never for a message that links anywhere but `PUBLIC_APP_URL` (`foreignLinksIn` in contracts). Fixed templates in EN, RU and ES (`apps/worker/src/email.ts`); every email has a one-click `List-Unsubscribe` header to `POST /email/unsubscribe/<token>` (no session, no Idempotency-Key; the database keeps the token's SHA-256 only). Anti-spam limits in `limits.ts`: `notifyCellCooldownSeconds`, `notificationDedupeMinutes`, `notificationsPerUserPerHour`, `notificationsPerWorkspacePerHour`, `emailsPerWorkspacePerDay`, and the automatic pause of a workspace's emails (`maxEmailBounceRatePercent`, `maxEmailComplaintRatePercent` over `emailReputationWindowDays`, at least `emailReputationMinSent` sent), lifted only by an operator. No digest. DNS records (SPF, DKIM, DMARC) and lifting a pause: `docs/runbook.md`.
- Invitations (P39): needs migration `0021_invitations` (`pnpm db:migrate`). Admins only: `GET /invitations` (open ones), `POST /invitations` (email, role, email language; Idempotency-Key required, a retry gets the stored answer; at most `invitationsPerWorkspacePerDay` per workspace, refused for a member's address or one with an open, unexpired invitation), `POST /invitations/:id/revoke`. The worker emails the link `PUBLIC_APP_URL/invitation#<token>` (fixed EN/RU/ES templates in `apps/worker/src/invitation-email.ts`, a new token per attempt, only its SHA-256 stored; never while the workspace's emails are paused or to an address that bounced; needs the same `EMAIL_*` settings as notification emails, without them invitations wait unsent). The link works for `invitationExpiryHours`. `POST /invitations/accept` (any signed-in account whose email address is the invited one; Idempotency-Key required) adds the member with the invited role and moves the session to that workspace (a new session cookie). The web app keeps a link's token in the tab's sessionStorage (key `livetables:invitation`) while signing in. Creating, revoking, accepting and refused accepts are written to `security_log` (as are role changes, blocks and unblocks), never with the address or the token.
- Web sign-in setting (P30), in `.env.example`: `VITE_PUBLIC_API_URL` (optional; the API base URL, e.g. `http://localhost:8787`). Vite reads it from `apps/web/.env` or the shell, not from the root `.env`; restart the dev server after changing it. Set: the web app asks the API for the session at start and shows the login page without one (the development login form only in development builds). Unset: no sign-in, as before.

Only the commands above exist at the start. Each later step that adds a script (dev, CI, secret scan, database, migrations, seed) must add it here. Do not call a command that is not listed.

## Repository layout and dependency direction

- `packages/contracts`: zod schemas, types, error envelope. Imports nothing from this repo.
- `packages/engine`: pure graph and evaluation logic. Imports only `contracts`.
- `packages/logger` (created in P8): pino logger with secret redaction. Imported by `api`, `worker` and `server-core` only.
- `packages/server-core` (created in P28): database access, repositories, secrets vault, HTTP proxy. May import `contracts`, `engine`, `logger` (and `@livetables/contracts/server-env`, for its database scripts). Imported by `api` and `worker` only. SQL migrations live in `packages/server-core/migrations`; every later step that needs a table adds its own migration file there. The sign-in repository (`repositories/auth.ts`), the key rotation repository (`repositories/secret-rotation.ts`, used only by the operator command `pnpm secrets:rotate`), the worker repository (`repositories/worker.ts`, used only by `apps/worker`: the live cells to run across workspaces, the admin the worker acts as in a workspace, and the daily clean-up of logs and expired webhook event keys) the webhook delivery repository (`repositories/webhook-delivery.ts`, P37, used only by `apps/api` for `POST /hooks/<token>`, found by the token's hash), the notification delivery repository (`repositories/notification-delivery.ts`, P38, used only by `apps/worker`: creating notifications with the anti-spam rules, claiming and marking emails, bounces and pauses) and the email unsubscribe repository (`repositories/email-unsubscribe.ts`, P38, used only by `apps/api` for `POST /email/unsubscribe/<token>`, found by the token's SHA-256) and the invitation delivery repository (`repositories/invitation-delivery.ts`, P39, used only by `apps/worker`: claiming invitation emails and marking them sent or failed) are the only ones whose methods take no `Actor`: the first turns a verified identity or a session token hash into one. A workbook's values version (`workbooks.values_version`, P35) goes up by one with every save that changes a value or a live cell's errors (worker runs and the API's recompute), never the revision; the run state of live cells (errors, consecutive source failures, last run, requested run) lives next to their schema in `cell_schemas`, and `GET /workbooks/:id/values?since=N` returns the live cells changed after version N. The secrets vault (`src/vault`) encrypts with the main entry point; decrypting a secret is only exported from the subpath `@livetables/server-core/secret-access`, which only `apps/worker` (and the HTTP proxy inside server-core, `src/proxy`) may import: `apps/api` never can, so no API response can carry a plaintext (enforced by `tooling/eslint-boundaries.js`). The REST GET proxy is the subpath `@livetables/server-core/proxy` (`createPostgresProxy`), used by `apps/api` (`POST /proxy/test`, the httpGet form's "Test request") and `apps/worker`: it checks the URL (https, no credentials, `proxyAllowedPorts`), resolves DNS itself and refuses private, loopback, link-local, carrier-grade NAT, multicast and metadata addresses (IPv4, IPv6, IPv4-mapped) on every hop, connects to the checked IP, follows at most `maxProxyRedirects`, injects the secret into the request headers on the server and removes it from the response, caches by method, URL and secretRef (TTL plus `proxyStaleIfErrorSeconds`), rate-limits per user and workspace, and writes each hop to `request_log` (host, path, status, duration, `error_code`; never the query string, headers or body). All its limits are in `limits.ts`.
- `apps/web`: React + TypeScript + Vite UI. May import `engine` and `contracts`.
- `apps/api`: Hono + TypeScript API, auth, routes, AI gateway. May import `engine`, `contracts`, `logger`, `server-core`.
- `apps/worker`: scheduled runs, queue (pg-boss on Postgres). May import `engine`, `contracts`, `logger`, `server-core`. Started with `pnpm worker:start` (P35). A run of a cell collects its httpGet requests, performs them through the proxy (identical requests in a batch of jobs are made once; the proxy's cache is shared), evaluates the schema again until no new request appears (the clock at minute precision), recomputes dependents with the workbook engine and saves values and errors. Jobs are keyed by workbook, cell and revision, idempotent and retried; a result for an outdated revision is dropped and a job for the new one queued. Secrets are used only inside the proxy (`@livetables/server-core/proxy`). When a cell runs (P36, `src/schedule.ts`): its `CellSettings` schedule (an interval counted from UTC, or daily at HH:MM in an IANA time zone with luxon: a time skipped by daylight saving runs at the first valid moment, a repeated one once), a requested run (a changed httpGet cell, or a changed dependency when `triggerOnDependencyChange` is on) `minSettleMillis` after the latest request, and a failing source retried with exponential backoff and jitter (`failureBackoffBaseMillis` to `failureBackoffMaxMillis`, which also holds back its schedule); never a paused cell, never twice within `minCellRunIntervalMillis`. Runs due before the next poll are queued with that start time. A value from an external API that changes by less than `changeThresholdPercent` (default `defaultChangeThresholdPercent`) is not published: no dependent recomputes and no notification. The web app sets these in Cells > Cell settings… (a `setCellSettings` operation). After a saved run, the notify requests of the cells that computed are recorded (`src/notify.ts`), and pending emails are sent through Postmark (`src/email.ts`), as are invitation emails (P39, `src/invitation-email.ts`); the only place that sends email.

Never import against this direction. The engine must never import web, api, worker, logger, server-core, or any DB, HTTP, or filesystem library. `web` must never import `logger`, `server-core` or a database library. Enforced by an ESLint boundaries rule. Packages marked with a step number do not exist before that step.

## Hard invariants (never break these)

1. **Engine is pure.** No I/O, no network, no filesystem, no `Date.now()` or `Math.random()` (inject a clock and an ID generator), no global state.
2. **No code execution from user data.** Never use `eval`, `new Function`, `setTimeout` with a string, `innerHTML`, or `dangerouslySetInnerHTML`. Schemas are data, interpreted by the engine only.
3. **Secrets stay on the server.** No key, token, or secret in `apps/web`, in logs, in API responses, or in the repo. Only `VITE_PUBLIC_*` variables may reach the client. Blocks hold a `secretRef`, never a secret. Secrets are encrypted with AES-256-GCM using a versioned key from env.
4. **Every endpoint checks identity, ownership, and role.** Repository methods take an `Actor` and enforce ownership inside the query. Never trust IDs sent by the client (IDOR).
5. **All SQL is parameterized.** No string-built queries.
6. **Errors use the shared envelope** from `contracts` (`code`, `message` key, `details`, `requestId`). No ad hoc error shapes.
7. **Mutations are idempotent** and require an `Idempotency-Key`. Workbook writes use optimistic concurrency by `revision`. `revision` counts user and structural changes only; worker value updates do not change it.
8. **All user-facing text is an i18n key** (EN, RU, ES). No hardcoded strings in UI, emails, or error messages.
9. **Limits are named constants in one file**, `packages/contracts/src/limits.ts` (loop iterations, steps, depth, timeout, response size, polling and rate limits). Values are placeholders that are meant to be changed in that file only. No magic numbers elsewhere. There are no plans or pricing in the code for now: everything works without plans.
10. **Cell dependencies form a DAG.** Cycles are errors and must report the exact cycle path. The only iteration is the bounded `repeat` / `map` block.
11. **Last good value wins.** When a run fails, hits a budget, or an external API fails, keep the previous value and report the error in the terminal panel and cell border.
12. **Effects are applied in a final deterministic phase.** Styling goes to a separate style layer and never mutates values. Conflicts resolve by priority, then by lower node ID.
13. **Outbound requests go through the proxy.** https only, SSRF guard (block private, loopback, link-local, metadata IPs; re-check after DNS and on every redirect), size and time limits.
14. **AI sees metadata and schema only by default.** Cell values are opt-in and redacted. Model output is never executed and never applied without a preview and user confirmation.
15. **Import and export are values only.** Excel and CSV never carry schemas. On export, prefix cells starting with `=`, `+`, `-`, `@` to prevent CSV injection.

16. **All workbook changes are Operations.** Every change goes through the `Operation` type and the pure `applyOperation` and `invertOperation` functions in the engine. The browser store, the server, undo and drafts all use the same functions. Nothing mutates a workbook any other way.
17. **The engine never performs external calls.** `httpGet` and `notify` blocks are handled by the host: the engine only reports the requests it needs (`collectExternalRequests`), the host performs them and calls the engine again with the results.
18. **The server is the authority for cell values.** Values computed in the browser are flagged `local` until the server confirms them.
19. **Every new table needs a migration, a repository method that takes an `Actor`, and IDOR tests.** Cell values are never stored as one database row per cell.
20. **Edits by members go to drafts; admins edit main directly.** Viewers cannot write.

## Coding standards

- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). No `any`; use `unknown` and narrow.
- Validate every external input with zod at the boundary (HTTP, env, files, AI output).
- Prefer small pure functions. Keep UI, business logic, DB access, and external calls in separate files.
- Identify things by stable IDs. Names are display-only, so renames never break references.
- Accessibility: semantic HTML, keyboard operation, visible focus, `aria-*` where needed, never color alone to convey state, respect `prefers-reduced-motion`.
- Add dependencies only when clearly justified. Keep the lockfile committed and run the audit.

## Testing

- Mandatory tests for: `engine`, `contracts`, security (auth, IDOR, SSRF, secrets, CSRF), and the approval and merge flow.
- Use table-driven tests and golden files where outputs are structured.
- UI: component tests for critical interactions, a few Playwright smoke tests.
- A task is not done until `pnpm -r typecheck && pnpm -r lint && pnpm -r test` pass.

## Working rules for agents

- Do only the task you were given. Do not implement later phases or add unrequested features.
- Do not rename or move existing files unless the task says so.
- Never commit `.env` files. Update `.env.example` when you add a variable.
- If something is ambiguous, state your assumption in the final report rather than guessing silently.
- End every task with: files changed, commands to verify, assumptions made, and anything left unfinished.

## Ask first (stop and ask before doing any of these)

- Adding or upgrading a dependency, unless the current step's prompt names it.
- Creating a new package or changing the import boundaries.
- Changing anything in `packages/contracts` that alters an existing type (additive changes are fine).
- Changing the database schema outside the task's stated migration.
- Touching auth, sessions, CSRF, secrets, SSRF guard, or encryption code beyond the task's scope.
- Deleting or renaming files, or changing a public API route.
- Raising a limit constant or disabling a lint or security rule.

## Data versioning

Workbooks and schemas carry a `schemaVersion` field (the data format). Do not confuse it with the workbook `revision` (concurrency counter). Any change to the data shape needs a migration function in `contracts` that upgrades older data, plus a test with a stored sample of the old format. Never break the ability to open previously saved workbooks. Node kinds carry a `kindVersion`; blocks are never deleted, only marked deprecated.

## Definition of done

A task is done only when all of these are true:

1. `pnpm -r typecheck && pnpm -r lint && pnpm -r test` pass.
2. New behavior has tests; security-relevant behavior has negative tests.
3. `.env.example`, the Commands section, and docs are updated if they changed.
4. No leftover `TODO` without an issue note, no `console.log`, no commented-out code.
5. The final report lists files changed, how to verify, assumptions, and unfinished items.

## Git conventions

- One task, one commit. Message format: `P<number>: short imperative summary`.
- Never commit directly to `main`; work on a branch named `p<number>-short-name`.
- Never commit `.env`, build output, or generated secrets. Run the secret scan before committing.

## Deliberately out of scope for the MVP

Nested tables, dynamic merged cells, custom JS or Python blocks, end-to-end encrypted tables, Gmail account connection, real-time co-editing, mobile editing (mobile is view-only), plans, pricing and payments (added at the end), REST presets and a get-field-from-JSON block, templates and demo onboarding, owner admin panel.
