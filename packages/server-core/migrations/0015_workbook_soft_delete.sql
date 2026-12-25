-- Up Migration

-- Soft delete: a deleted workbook keeps its rows (header, tables, values, schemas) but is hidden
-- from every repository query. deleted_by is who deleted it.
ALTER TABLE workbooks
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by opaque_id REFERENCES users (id) ON DELETE SET NULL;

-- Lists show the workbooks of one workspace that are not deleted.
CREATE INDEX workbooks_workspace_id_live_idx ON workbooks (workspace_id) WHERE deleted_at IS NULL;

-- Down Migration

DROP INDEX workbooks_workspace_id_live_idx;

ALTER TABLE workbooks
  DROP COLUMN deleted_by,
  DROP COLUMN deleted_at;
