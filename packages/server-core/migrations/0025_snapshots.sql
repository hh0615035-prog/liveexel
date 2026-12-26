-- Up Migration

-- Snapshots (P41): a named, immutable copy of a workbook's full state (the workbook as JSON,
-- values included) at one main revision. A trigger refuses every change of a row, except the
-- creator becoming NULL when that account is deleted. Deleting the workbook deletes them.
CREATE TABLE snapshots (
  workspace_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  revision integer NOT NULL CHECK (revision >= 0),
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  created_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX snapshots_workbook_idx ON snapshots (workspace_id, workbook_id, created_at DESC);

CREATE FUNCTION snapshots_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by IS NULL
    AND (NEW.workspace_id, NEW.id, NEW.workbook_id, NEW.name, NEW.revision, NEW.state,
      NEW.created_at)
    IS NOT DISTINCT FROM (OLD.workspace_id, OLD.id, OLD.workbook_id, OLD.name, OLD.revision,
      OLD.state, OLD.created_at)
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'snapshots are immutable' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER snapshots_immutable BEFORE UPDATE ON snapshots
  FOR EACH ROW EXECUTE FUNCTION snapshots_immutable();

-- Down Migration

DROP TABLE snapshots;
DROP FUNCTION snapshots_immutable();
