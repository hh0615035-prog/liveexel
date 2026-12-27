-- Up Migration

-- Snapshot names are unique per workbook, ignoring case (P44). Snapshots taken before this
-- migration with a name already used in their workbook keep it with their ID appended (only
-- the later ones; the earliest keeps its name). The immutability trigger is paused for that.
ALTER TABLE snapshots DISABLE TRIGGER snapshots_immutable;
UPDATE snapshots s
SET name = left(s.name, 60) || ' (' || s.id || ')'
FROM (
  SELECT d.workspace_id, d.id, row_number() OVER (
    PARTITION BY d.workspace_id, d.workbook_id, lower(d.name) ORDER BY d.created_at, d.id
  ) AS n
  FROM snapshots d
) AS ranked
WHERE ranked.workspace_id = s.workspace_id AND ranked.id = s.id AND ranked.n > 1;
ALTER TABLE snapshots ENABLE TRIGGER snapshots_immutable;

CREATE UNIQUE INDEX snapshots_name_key ON snapshots (workspace_id, workbook_id, lower(name));

-- Rollbacks (P44) are logged like any change of main: the inverse operations, as one new
-- revision, authored by the admin. These record what was restored: main as it was after
-- rollback_revision, chosen directly or through a snapshot (its ID and its name then; the name
-- stays when the snapshot goes with its workbook). NULL for every other change.
ALTER TABLE operations_log
  ADD COLUMN rollback_revision integer CHECK (rollback_revision IS NULL OR rollback_revision >= 0),
  ADD COLUMN rollback_snapshot_id opaque_id,
  ADD COLUMN rollback_snapshot_name text
    CHECK (rollback_snapshot_name IS NULL OR length(rollback_snapshot_name) BETWEEN 1 AND 200),
  ADD CONSTRAINT operations_log_rollback_snapshot_check
    CHECK (rollback_snapshot_id IS NULL OR rollback_revision IS NOT NULL);

-- The daily clean-up of cell history looks for old entries by time.
CREATE INDEX cell_history_recorded_idx ON cell_history (recorded_at);

-- Down Migration

DROP INDEX cell_history_recorded_idx;
ALTER TABLE operations_log
  DROP CONSTRAINT operations_log_rollback_snapshot_check,
  DROP COLUMN rollback_snapshot_name,
  DROP COLUMN rollback_snapshot_id,
  DROP COLUMN rollback_revision;
-- Renamed duplicate snapshot names stay renamed.
DROP INDEX snapshots_name_key;
