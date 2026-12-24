-- Up Migration

-- One row per workbook: its header. Tables, cell values and cell schemas are stored as separate
-- parts (tables, value_chunks, cell_schemas) so a save writes back only what changed.
--   schema_version: data format version (WORKBOOK_SCHEMA_VERSION); old rows are migrated on load.
--   revision: optimistic concurrency counter; user and structural changes only.
CREATE TABLE workbooks (
  id opaque_id PRIMARY KEY,
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  custom_blocks jsonb CHECK (custom_blocks IS NULL OR jsonb_typeof(custom_blocks) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Target of the composite foreign keys below: a part can only belong to a workbook of the
  -- same workspace.
  CONSTRAINT workbooks_workspace_id_id_key UNIQUE (workspace_id, id)
);

-- Down Migration

DROP TABLE workbooks;