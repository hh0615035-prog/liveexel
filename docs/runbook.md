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
