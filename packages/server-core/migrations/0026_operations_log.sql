-- Up Migration

-- The operations log (P41): every operation applied to main, with the revision it produced
-- (every operation of one batch shares it), its place in the batch (seq from 0) and who applied
-- it (NULL once that account is deleted). Written in the same transaction as the save, from
-- this migration on; earlier changes are not in it. Values the server or the worker computes
-- are not operations of a user and are not logged.
CREATE TABLE operations_log (
  workspace_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  seq integer NOT NULL CHECK (seq >= 0),
  operation jsonb NOT NULL CHECK (jsonb_typeof(operation) = 'object'),
  author_id opaque_id REFERENCES users (id) ON DELETE SET NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, workbook_id, revision, seq),
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

-- Down Migration

DROP TABLE operations_log;
