-- Up Migration

-- Workspace secrets, encrypted with AES-256-GCM using a versioned key from the environment
-- (AGENTS.md invariant 3). The plaintext is never stored; schemas refer to a secret by its id
-- (a SecretRef) only.
CREATE TABLE secrets (
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  id opaque_id NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  key_version integer NOT NULL CHECK (key_version >= 1),
  -- GCM: 96-bit nonce, 128-bit authentication tag.
  iv bytea NOT NULL CHECK (length(iv) = 12),
  ciphertext bytea NOT NULL,
  auth_tag bytea NOT NULL CHECK (length(auth_tag) = 16),
  created_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT secrets_workspace_id_name_key UNIQUE (workspace_id, name)
);

-- Down Migration

DROP TABLE secrets;