-- Up Migration

-- When the proxy or the worker last used a secret (shown in the secrets list; null: never).
ALTER TABLE secrets ADD COLUMN last_used_at timestamptz;

-- The key rotation command finds the secrets not yet sealed under the newest key version.
CREATE INDEX secrets_key_version_idx ON secrets (key_version);

-- Down Migration

DROP INDEX secrets_key_version_idx;

ALTER TABLE secrets DROP COLUMN last_used_at;
