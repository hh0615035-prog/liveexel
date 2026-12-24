-- Up Migration

-- Idempotency-Key of each mutation, per user and workspace, with the stored response so a retry
-- gets the same answer. request_hash (SHA-256, hex) detects a key reused for another request.
CREATE TABLE idempotency_keys (
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response_status integer CHECK (response_status BETWEEN 100 AND 599),
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (workspace_id, user_id, key),
  CHECK ((completed_at IS NULL) = (response_status IS NULL))
);

CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);

-- Down Migration

DROP TABLE idempotency_keys;