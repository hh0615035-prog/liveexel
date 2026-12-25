-- Up Migration

-- values_version counts value changes of a workbook: it goes up by one whenever a save changes
-- any cell value or a live cell's errors (user changes and their recompute in the API, and the
-- worker's runs). Unlike revision it is no concurrency counter for users: worker value writes
-- change it, never the revision. Clients ask for what changed after the version they have.
ALTER TABLE workbooks
  ADD COLUMN values_version integer NOT NULL DEFAULT 0 CHECK (values_version >= 0);

-- The run state of each live cell, next to its schema (cell values stay in value_chunks):
--   values_version: the workbook's values_version when the cell's value or errors last changed.
--   errors: the error codes of the cell's last run, sorted; null when it did not fail.
--   failure_count: consecutive runs whose external source failed (reset by a good run).
--   failing_since: when the current run of failures started; null without failures.
--   last_run_at: when the worker last ran the cell (schedules are due from here).
--   run_requested_at: the cell waits for external results; the worker runs it soon.
ALTER TABLE cell_schemas
  ADD COLUMN values_version integer NOT NULL DEFAULT 0 CHECK (values_version >= 0),
  ADD COLUMN errors jsonb CHECK (errors IS NULL OR jsonb_typeof(errors) = 'array'),
  ADD COLUMN failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  ADD COLUMN failing_since timestamptz,
  ADD COLUMN last_run_at timestamptz,
  ADD COLUMN run_requested_at timestamptz;

-- "What changed after version N" of one workbook.
CREATE INDEX cell_schemas_values_version_idx
  ON cell_schemas (workspace_id, workbook_id, values_version);

-- The daily clean-up deletes log rows by age.
CREATE INDEX request_log_created_at_idx ON request_log (created_at);
CREATE INDEX security_log_created_at_idx ON security_log (created_at);

-- Down Migration

DROP INDEX security_log_created_at_idx;
DROP INDEX request_log_created_at_idx;
DROP INDEX cell_schemas_values_version_idx;

ALTER TABLE cell_schemas
  DROP COLUMN run_requested_at,
  DROP COLUMN last_run_at,
  DROP COLUMN failing_since,
  DROP COLUMN failure_count,
  DROP COLUMN errors,
  DROP COLUMN values_version;

ALTER TABLE workbooks DROP COLUMN values_version;
