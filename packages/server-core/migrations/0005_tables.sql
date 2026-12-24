-- Up Migration

-- One row per table of a workbook: everything except its cells (columns, rows, merges, layout).
-- sort_order keeps the order of Workbook.tables.
CREATE TABLE tables (
  workspace_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  position jsonb NOT NULL CHECK (jsonb_typeof(position) = 'object'),
  size jsonb NOT NULL CHECK (jsonb_typeof(size) = 'object'),
  columns jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  rows jsonb NOT NULL CHECK (jsonb_typeof(rows) = 'array'),
  merges jsonb CHECK (merges IS NULL OR jsonb_typeof(merges) = 'array'),
  PRIMARY KEY (workspace_id, workbook_id, id),
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

-- Down Migration

DROP TABLE tables;