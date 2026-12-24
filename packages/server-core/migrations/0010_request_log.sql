-- Up Migration

-- Outgoing HTTP requests, by host and path only: never the query string, fragment, headers,
-- credentials or bodies (they may hold secrets).
CREATE TABLE request_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id opaque_id REFERENCES users (id) ON DELETE SET NULL,
  method text NOT NULL CHECK (method ~ '^[A-Z]{1,16}$'),
  host text NOT NULL CHECK (host ~ '^[^/?#@[:space:]]{1,255}$'),
  path text NOT NULL CHECK (path ~ '^/[^?#]*$'),
  status integer CHECK (status BETWEEN 100 AND 599),
  duration_ms integer CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX request_log_workspace_idx ON request_log (workspace_id, id DESC);

-- Down Migration

DROP TABLE request_log;