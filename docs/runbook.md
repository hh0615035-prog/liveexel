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
