-- Up Migration

-- The unit of ownership: every workbook, secret and log entry belongs to one workspace.
CREATE TABLE workspaces (
  id opaque_id PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration

DROP TABLE workspaces;