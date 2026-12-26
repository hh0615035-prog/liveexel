-- Up Migration

-- Public view links (P40): anyone with the link sees the values and styles of one workbook, or
-- of one of its tables (table_id), read only. The token itself is never stored: token_hash is
-- its SHA-256 (64 hex digits). A link stops working when it is revoked (revoked_at, kept for its
-- history), when its time is over (expires_at; NULL: until revoked), or when abuse reports
-- disabled it (disabled_at). Deleting the workbook deletes its links.
CREATE TABLE public_links (
  workspace_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  table_id opaque_id,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  disabled_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT public_links_token_hash_key UNIQUE (token_hash),
  CONSTRAINT public_links_expiry_check CHECK (expires_at IS NULL OR expires_at > created_at),
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX public_links_workbook_idx
  ON public_links (workspace_id, workbook_id, created_at DESC) WHERE revoked_at IS NULL;

-- Down Migration

DROP TABLE public_links;
