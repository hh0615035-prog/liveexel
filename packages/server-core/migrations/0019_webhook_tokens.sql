-- Up Migration

-- Incoming webhook tokens (P37, behind FEATURE_WEBHOOKS): a POST to /hooks/<token> asks the
-- worker to run one cell. The token itself is never stored: token_hash is its HMAC-SHA256 under
-- a key derived from SESSION_SECRET (64 hex digits), like session tokens. A revoked token stays
-- (revoked_at) so its history is kept; deleting the workbook deletes its tokens.
CREATE TABLE webhook_tokens (
  workspace_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  table_id opaque_id NOT NULL,
  cell_id opaque_id NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT webhook_tokens_token_hash_key UNIQUE (token_hash),
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX webhook_tokens_cell_idx
  ON webhook_tokens (workspace_id, workbook_id, cell_id) WHERE revoked_at IS NULL;

-- Event keys of accepted webhook requests, to drop repeats for webhookDedupeHours (24 hours).
-- The worker's daily clean-up deletes older rows; until then an older row no longer counts.
CREATE TABLE webhook_events (
  workspace_id opaque_id NOT NULL,
  token_id opaque_id NOT NULL,
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
  received_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, token_id, event_key),
  FOREIGN KEY (workspace_id, token_id) REFERENCES webhook_tokens (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX webhook_events_received_at_idx ON webhook_events (received_at);

-- Down Migration

DROP TABLE webhook_events;

DROP TABLE webhook_tokens;
