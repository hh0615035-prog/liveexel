-- Up Migration

-- Cell values, never one row per cell: one row holds one column of one table for a run of
-- valueChunkRows (1000) rows, as a jsonb array indexed by row position within the chunk.
-- Chunk k covers the table's rows k*1000 .. k*1000+999 in row order. An entry is null where the
-- grid has no cell, otherwise {"id", "value"} plus "style" and "settings" when the cell has them.
-- Chunks with no cell at all are not stored. The chunk size is enforced by server-core.
CREATE TABLE value_chunks (
  workspace_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  table_id opaque_id NOT NULL,
  column_id opaque_id NOT NULL,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  cells jsonb NOT NULL CHECK (jsonb_typeof(cells) = 'array' AND jsonb_array_length(cells) > 0),
  PRIMARY KEY (workspace_id, workbook_id, table_id, column_id, chunk_index),
  FOREIGN KEY (workspace_id, workbook_id, table_id) REFERENCES tables (workspace_id, workbook_id, id)
    ON DELETE CASCADE
);

-- Down Migration

DROP TABLE value_chunks;