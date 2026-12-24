-- Up Migration

-- Security-relevant events (denied access, role changes, secret changes, ...). detail holds
-- short non-secret facts only.
CREATE TABLE security_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id opaque_id REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id opaque_id REFERENCES users (id) ON DELETE SET NULL,
  event text NOT NULL CHECK (event ~ '^[a-z][a-z0-9_.]{0,63}$'),
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX security_log_workspace_idx ON security_log (workspace_id, id DESC);

-- Down Migration

DROP TABLE security_log;