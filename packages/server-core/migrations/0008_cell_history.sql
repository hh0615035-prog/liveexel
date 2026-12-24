-- Up Migration

-- Past values of live cells whose settings have historyEnabled. A value is stored only when it
-- differs from the cell's latest stored value (enforced by the insert in server-core). Removing
-- the cell's schema removes its history.
CREATE TABLE cell_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  table_id opaque_id NOT NULL,
  cell_id opaque_id NOT NULL,
  value jsonb NOT NULL CHECK (jsonb_typeof(value) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, workbook_id, table_id, cell_id)
    REFERENCES cell_schemas (workspace_id, workbook_id, table_id, cell_id) ON DELETE CASCADE
);

CREATE INDEX cell_history_cell_idx
  ON cell_history (workspace_id, workbook_id, table_id, cell_id, id DESC);

-- Down Migration

DROP TABLE cell_history;