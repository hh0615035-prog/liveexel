-- Up Migration

-- Only cells that have a schema (live cells): their node graph and their settings (schedule,
-- history, ...). The cell's value stays in value_chunks.
CREATE TABLE cell_schemas (
  workspace_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  table_id opaque_id NOT NULL,
  cell_id opaque_id NOT NULL,
  row_id opaque_id NOT NULL,
  column_id opaque_id NOT NULL,
  schema jsonb NOT NULL CHECK (jsonb_typeof(schema) = 'object'),
  settings jsonb CHECK (settings IS NULL OR jsonb_typeof(settings) = 'object'),
  PRIMARY KEY (workspace_id, workbook_id, table_id, cell_id),
  FOREIGN KEY (workspace_id, workbook_id, table_id) REFERENCES tables (workspace_id, workbook_id, id)
    ON DELETE CASCADE
);

-- Down Migration

DROP TABLE cell_schemas;