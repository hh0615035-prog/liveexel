# Runbook

Procedures for whoever runs a Live Tables server: what to do, in order, and how to check that it worked. Commands are run from the repository root (see the Commands section of `AGENTS.md`).

## Secrets vault keys

Users store secrets (API keys and passwords that their blocks use) on the **Secrets** screen (main menu → Secrets). The server encrypts each value with AES-256-GCM before storing it, under a key from the environment: `SECRET_KEY_V1`, and later `SECRET_KEY_V2`, `SECRET_KEY_V3` and so on. Each stored secret remembers which key version encrypted it. The highest version that is set encrypts every new or replaced value.

The keys are needed by the API, the worker and `pnpm secrets:rotate`. They are never in the repository, the browser, a log or an API response. No one, not even an admin, can read a stored value back: the Secrets screen only shows names and dates.

### Create the first key

1. Generate 32 random bytes in base64:

   ```sh
   node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))"
   ```

2. Put the result in the server's environment as `SECRET_KEY_V1` (for local development: the root `.env`, copied from `.env.example`).
3. **Store a copy in a password manager** right away, labelled with the deployment and the version (for example "Live Tables production SECRET_KEY_V1"). This copy is the only way to recover from a lost server or a broken `.env`.
4. Start the API and the worker. They refuse to start, naming `SECRET_KEY_V1` but never its value, when the key is missing or malformed.

### Rotate to a new key

Rotate when a key may have been exposed, when someone who knew it leaves, or on your regular schedule.

1. Generate a new key as above and store it in the password manager as the next version (for example `SECRET_KEY_V2`).
2. Add it to the environment **next to** the old one. Keep the old key set: secrets encrypted under it still need it until they are re-encrypted.
3. Restart the API and the worker. New and replaced values are now encrypted under the new version.
4. Run `pnpm secrets:rotate`. It re-encrypts every secret still under an older version and writes a `secret.rotated` event per secret to `security_log`. It prints counts only: `rotated`, `failed`, `skipped` (changed while it ran) and `secretsByKeyVersion`.
5. Run it again until it reports `rotated: 0` and `secretsByKeyVersion` lists only the new version. It is safe to run any number of times.
6. Only then remove the old key from the environment and restart. Keep the old key in the password manager for a while (for example, until the next database backup that still holds old ciphertexts expires), marked as retired.

If `pnpm secrets:rotate` exits with `failed` above 0, some secrets are under a key version that is not set. Set that key again and rerun. If that key is lost, follow the next section.

### If a key is lost

A lost key cannot be worked around: AES-256-GCM without the key cannot be decrypted, and the server keeps no other copy. **The secrets encrypted under that key are gone for good, and users have to enter them again.** Everything else (workbooks, members, the other secrets) is unaffected.

1. Look in the password manager first. If the key is there, put it back into the environment, restart, and stop here.
2. If it is gone, generate a new key with a **higher** version number than any used before (never reuse a version number), store it in the password manager, set it, and restart the API and the worker.
3. Find the affected secrets. Every use of one fails and is logged in `security_log` as `secret.use_failed` with reason `key_missing`, and `pnpm secrets:rotate` reports them as `failed` (`secretsByKeyVersion` shows how many are still under the lost version). To list them per workspace, run on the database:

   ```sql
   SELECT workspace_id, name, key_version FROM secrets WHERE key_version = <lost version>;
   ```

4. Tell the admins of those workspaces which secrets (by name) they need to enter again. Each admin opens the **Secrets** screen (main menu → Secrets) and uses **Replace the value** with the original API key or password, which they get again from the service that issued it. Replacing keeps the secret's ID, so the blocks that refer to it work again without any change to the workbooks.
5. Run `pnpm secrets:rotate` until it reports `failed: 0`.
6. Find out how the key was lost and fix that (for example: the `.env` was not backed up, or the password manager entry was never made).

### Checks

- A key was set correctly: the API and the worker start without naming `SECRET_KEY_V<n>` in their startup error.
- Every secret is under the newest key: `pnpm secrets:rotate` reports `rotated: 0`, `failed: 0`, and only one version in `secretsByKeyVersion`.
- Who changed which secret, and when: the `security_log` events `secret.created`, `secret.replaced`, `secret.deleted`, `secret.used`, `secret.use_failed` and `secret.rotated` (with the secret's ID as `ref`, never its value).

## Notification emails

A cell's notify block asks for a notification; the worker records it as an in-app notification (the bell menu at the top right) and, for the email channel, also sends an email through the transactional provider Postmark. The API never sends email. Without `EMAIL_API_KEY` the worker sends no email at all and notifications stay in-app only.

Emails go only to members of the workspace whose address the identity provider confirmed at sign-in (`email_verified`; the development login never confirms one), who did not turn emails off, and never to an address that bounced or complained. Each email is a fixed template in the member's language (English, Russian or Spanish, set in the bell menu) around the block's message (at most 200 characters). A message that links anywhere but the app (`PUBLIC_APP_URL`) is shown in the app but never emailed. Every email has a one-click `List-Unsubscribe` header that points to `PUBLIC_API_URL/email/unsubscribe/<token>`.

The limits are in `packages/contracts/src/limits.ts`:

- one notification per cell within `notifyCellCooldownSeconds`;
- the same message to the same member at most once within `notificationDedupeMinutes`;
- at most `notificationsPerUserPerHour` per member and `notificationsPerWorkspacePerHour` per workspace;
- at most `emailsPerWorkspacePerDay` emails per workspace.

Invitation emails (P39) go the same way, from the worker only: an admin of a workspace invites an email address on the members screen, and the worker sends that address one email with a link to `PUBLIC_APP_URL/invitation#<token>` (a new token per attempt; the database keeps only its SHA-256). The link works for `invitationExpiryHours` and only for someone signed in with that address. A workspace makes at most `invitationsPerWorkspacePerDay` invitations. An invitation email is a fixed template in the language the admin's app uses; it names the admin and the workspace unless either name could become a link to anywhere but the app. It has no `List-Unsubscribe` header (it is a one-off email). Invitation emails are never sent while the workspace's emails are paused or to an address that bounced or complained, and they count for the workspace's bounce and complaint rates. Without `EMAIL_API_KEY` invitations wait unsent, and the members screen shows "Email not sent yet".

Bounces and spam complaints are read from Postmark every `emailBouncePollMinutes`. When a workspace's bounces reach `maxEmailBounceRatePercent` or its complaints reach `maxEmailComplaintRatePercent` of the emails it sent in the last `emailReputationWindowDays`, its emails are paused. A pause needs at least `emailReputationMinSent` sent emails. Only an operator lifts a pause (see below).

### Set up the sender domain

1. Create a Postmark account and a server, and copy the server's **API token**. Use the default transactional message stream (`outbound`).
2. Under **Sender signatures**, add the domain you send from (for example `example.com`). Postmark then shows the DNS records below with your values.
3. Add these DNS records at your DNS provider:

   | Record              | Name                                                                     | Value                                                                                                  |
   | ------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
   | DKIM (TXT)          | the selector Postmark shows, such as `20261226pm._domainkey.example.com` | the `k=rsa; p=…` value Postmark shows                                                                  |
   | Return-Path (CNAME) | `pm-bounces.example.com`                                                 | `pm.mtasv.net`                                                                                         |
   | SPF (TXT)           | `example.com`                                                            | `v=spf1 include:spf.mtasv.net ~all`, or add `include:spf.mtasv.net` to the SPF record you already have |
   | DMARC (TXT)         | `_dmarc.example.com`                                                     | `v=DMARC1; p=none; rua=mailto:dmarc-reports@example.com; adkim=r; aspf=r`                              |
   - **SPF.** A name may have only one SPF record, so merge it with any record you already have. The custom Return-Path also makes the bounce address pass SPF under your own domain, which DMARC alignment needs.
   - **DKIM.** This signs every email with your domain.
   - **DMARC.** Start with `p=none` and read the reports sent to the `rua` address. After a week or two without failures from legitimate mail, change it to `p=quarantine`, then `p=reject`.

4. In Postmark, click **Verify** next to DKIM and Return-Path, and wait until both show as verified. DNS changes can take up to 48 hours.
5. Set the environment variables of the worker (see `.env.example`):
   - `EMAIL_API_KEY`: the server API token, a secret;
   - `EMAIL_FROM`: an address of the verified domain, such as `Live Tables <notify@example.com>`;
   - `PUBLIC_API_URL`: the API's public URL.

   Then restart the worker.

### Checks

- At startup the worker logs `worker started` with `emailEnabled: true`.
- A test email arrives. Sign in through single sign-on so your address is confirmed, turn on emails in the bell menu, and give a cell a notify block with the email channel and yourself as recipient. In the mail program, the headers show `dkim=pass`, `spf=pass` and `dmarc=pass`.
- Unsubscribing works: use the mail program's **Unsubscribe**. The bell menu's email setting is then off for that workspace.
- The worker log shows `notification emails sent` with counts, and `notification email not sent` with an error code (never an address or a message).
- Invitations work: invite your own second address on the members screen; the email arrives within a minute, its link opens the app at `/invitation`, and after signing in with that address **Accept invitation** opens the workspace. The worker log shows `invitation emails sent` (or `invitation email not sent` with an error code).

### Lift a paused workspace

1. Find the paused workspaces and why they were paused:

   ```sql
   SELECT id, name, emails_paused_at FROM workspaces WHERE emails_paused_at IS NOT NULL;
   SELECT kind, count(*) FROM email_bounces
   WHERE workspace_id = '<workspace id>' AND bounced_at > now() - interval '7 days' GROUP BY kind;
   ```

2. Fix the cause with the workspace's admins: notify blocks that email many members, members whose addresses no longer exist, or invitations to addresses that do not exist (`SELECT email_status, email_error_code, count(*) FROM invitations WHERE workspace_id = '<workspace id>' GROUP BY 1, 2;`).
3. Lift the pause:

   ```sql
   UPDATE workspaces SET emails_paused_at = NULL WHERE id = '<workspace id>';
   ```

   The rates count the last `emailReputationWindowDays` (7) days. While those days still exceed the limits, the next bounce poll pauses the workspace again.

A member whose address bounced or complained gets no more emails, in any workspace, until the report is deleted after `notificationRetentionDays` (90) days. Notifications, their email records and bounce reports older than that are deleted by the daily clean-up.

## Public view links and abuse reports

A public link (P40) shows a workbook or one table to anyone who has it. Visitors can report a page; after `abuseReportsToDisableLink` (5) reports from different visitors the link turns off by itself and `security_log` gets a `public_link.disabled` row (no user). Reports are kept as a reason, optional details and an HMAC of link and IP (never the IP itself).

### Look at reports

```sql
SELECT pl.workspace_id, pl.id, pl.workbook_id, pl.table_id, pl.disabled_at, count(ar.id) AS reports
FROM public_links pl LEFT JOIN abuse_reports ar
  ON ar.workspace_id = pl.workspace_id AND ar.link_id = pl.id
GROUP BY pl.workspace_id, pl.id ORDER BY reports DESC LIMIT 50;
SELECT reason, details, created_at FROM abuse_reports
WHERE workspace_id = '<workspace id>' AND link_id = '<link id>' ORDER BY created_at;
```

### Take a link down at once

```sql
UPDATE public_links SET disabled_at = now()
WHERE workspace_id = '<workspace id>' AND id = '<link id>' AND disabled_at IS NULL;
```

The page answers "not found" from the next request on; the Share dialog shows the link as turned off (the same status as after reports).

### Re-enable a link reported by mistake

Only after reading the reports and the shared content. Delete the reports too, or the next report disables it again:

```sql
BEGIN;
DELETE FROM abuse_reports WHERE workspace_id = '<workspace id>' AND link_id = '<link id>';
UPDATE public_links SET disabled_at = NULL WHERE workspace_id = '<workspace id>' AND id = '<link id>';
COMMIT;
```

A revoked link (`revoked_at`) is never re-enabled: the admin creates a new one.

## Database backups

The worker backs up the whole database **every day at 02:30 UTC** when `BACKUP_DIR` is set in its environment: an absolute folder on the worker's machine, for example `/var/backups/livetables`. Without `BACKUP_DIR` it makes no backups (and logs `backupEnabled: false` at start). `pnpm db:backup` makes one right away (it needs `DATABASE_URL` and `BACKUP_DIR`).

- **What is in a backup:** every row of every application table, read from one consistent snapshot (rows written meanwhile are in it entirely or not at all), plus the list of migrations the database had. Not in it: the job queue (the `pgboss` schema; jobs are recreated by the worker) and the migration table itself (the restore runs the migrations).
- **The file:** `livetables-backup-<UTC time>.ndjson.gz`, gzipped JSON lines: a header line, then per table a line with its name and row count followed by its rows, then an end line, so a cut-off file is detected. `gunzip -c <file> | head -3` shows the header. A backup is written under a `.partial` name and renamed only when complete.
- **Retention:** after each backup the worker deletes all but the newest 14 files (`backupRetentionCount`) and `.partial` files left by a killed process. It never touches other files in the folder.
- **It holds personal data and secrets:** names, email addresses, cell values, and the encrypted secrets of the vault (still encrypted; they need the `SECRET_KEY_V<n>` of the time to be read). Files are created readable by their owner only. Copy the folder to storage in another place every day (a different machine or a cloud bucket with encryption and restricted access); a backup that lives only next to the database is lost with it. Keep the vault keys in the password manager, **not** next to the backups.
- **The hosting provider's own backups:** if the database is a managed service, also turn on its automatic snapshots or point-in-time recovery. They restore faster and to any minute; these files are the copy that does not depend on that provider.

### Restore a backup

A restore goes into an **empty** database: it refuses one that already has tables, so it can never overwrite live data. It runs the migrations the backup was taken at, loads every table in one transaction (all or nothing), sets the id counters past the restored ids, then applies newer migrations, so a backup from an older version of the app can be restored with a newer one. A backup from a newer version than the code is refused: restore it with the version that made it.

1. Stop the API and the worker, so nothing writes to the database while you switch over.
2. Pick the file: the newest good one, unless the problem started earlier (then the last one from before it). Copy it to the machine that runs the command if needed.
3. Create an empty database. With the local `docker compose` database:

   ```sh
   docker compose exec postgres createdb -U livetables livetables_restore
   ```

   On a hosting provider, create a new database in its console instead. Keep the old database until the restore is checked: do not drop it first.

4. Point `DATABASE_URL` in the root `.env` at the new database (for the local example: `postgres://livetables:<password>@localhost:5432/livetables_restore`).
5. Restore, giving the **absolute** path of the file:

   ```sh
   pnpm db:restore /var/backups/livetables/livetables-backup-20260101T023000Z.ndjson.gz
   ```

   It logs `backup restored` with the backup's time, the row count of each table and the migrations applied after the data. On failure it logs `restore failed` with the reason and exits with code 1. If it failed while loading rows, the database has the tables but no rows: drop it, create it empty again, and rerun.

6. Make sure the vault keys (`SECRET_KEY_V<n>`) from the time of the backup are set: the restored secrets are encrypted under them.
7. Start the API and the worker against the new database, run the checks below, then retire the old database.

### Checks

- After a restore: sign in, open a few workbooks and check their latest values; open the Secrets screen (names are listed; if a key version is missing, `pnpm secrets:rotate` reports `failed`); `totalRows` in the `backup restored` line matches the one the backup logged (`database backed up` in the worker log, or `backup written` from `pnpm db:backup`, which also lists the rows of each table under `tables`).
- Every day: the worker logs `database backed up` with the file name and `totalRows`, and a new file is in `BACKUP_DIR`. A failed backup is logged as `error.captured` with operation `daily backup`, counted as a job failure of queue `backup-database`, and retried by the queue; it leaves no file.
- **Restore drill, at least once a quarter and after any change to the backup code:** restore the newest backup into a scratch database (steps 3 to 5, with a different database name and without stopping anything), check the row counts, then drop the scratch database. A backup that was never restored is not known to work. The same round trip (back up, wipe, restore, back up again and compare every row) runs in CI against PostgreSQL in `packages/server-core/src/backup/backup.integration.test.ts`.

## Web hosting

`pnpm --filter @livetables/web build` writes the web app to `apps/web/dist` as static files: the app (`index.html` and `assets/`), the public pages `home/`, `terms/` and `privacy/`, and `robots.txt`, `sitemap.xml` and `_headers`. Build it with the production values in `apps/web/.env` or the shell: `VITE_PUBLIC_API_URL` (the API, also the only other origin the Content-Security-Policy allows) and `VITE_PUBLIC_SITE_URL` (where the site is served, for the canonical links and `sitemap.xml`).

1. Serve every unknown path with `index.html` (the app routes itself), but serve existing files first, so `/home/`, `/terms/` and `/privacy/` get their own pages.
2. Send the headers of `_headers` with every response. Netlify and Cloudflare Pages read the file as it is; on another host, copy its lines into that host's header configuration. They are the API's security headers (HSTS, `X-Content-Type-Options`, `Referrer-Policy`) plus the app's Content-Security-Policy, and `X-Robots-Tag: noindex` on public view links.
3. Before launch, fill in the placeholders in square brackets on the Terms and Privacy pages (company name and address, governing law, contact address) and the hosting region of the Privacy Policy, in `apps/web/src/i18n/messages/en.ts`, `ru.ts` and `es.ts`, and have both pages reviewed by a lawyer. Update `LEGAL_UPDATED` in `apps/web/src/site/pages.ts` whenever they change.

### Checks

- `https://<site>/robots.txt` names the sitemap; `https://<site>/sitemap.xml` lists the three public pages only.
- The response headers of `https://<site>/` include `Content-Security-Policy` and `Strict-Transport-Security`; the browser console shows no Content-Security-Policy errors while you sign in, open a workbook and open a public link.
- The page source of `/` has `<meta name="robots" content="noindex, nofollow, noarchive">`; `/home/` has `index, follow` and its canonical link.
