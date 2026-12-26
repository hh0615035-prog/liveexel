-- Up Migration

-- The approval flow (P43). A member submits their open draft with a name; an admin approves it
-- (its Changes are applied to main as one new revision) or rejects it, with an optional note.
--   name: given when submitting.
--   submitted_at, decided_at: when it was submitted, approved or rejected.
--   decided_by: the admin who decided (NULL once that account is deleted).
--   note: the admin's note with the decision.
--   merged_revision: the main revision an approved draft became.
ALTER TABLE branches
  ADD COLUMN name text CHECK (name IS NULL OR length(name) BETWEEN 1 AND 200),
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN decided_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN note text CHECK (note IS NULL OR length(note) <= 1000),
  ADD COLUMN merged_revision integer CHECK (merged_revision IS NULL OR merged_revision >= 1);

-- At most one draft per author and workbook waits for review.
CREATE UNIQUE INDEX branches_submitted_author_key
  ON branches (workspace_id, workbook_id, author_id) WHERE status = 'submitted';

CREATE INDEX branches_review_idx
  ON branches (workspace_id, workbook_id, submitted_at) WHERE status = 'submitted';

-- The history records who made each operation and from which draft, by name as they were when
-- it was applied (names stay when the account or the draft is deleted). author_name and
-- branch_id are NULL in entries from before this migration; branch_id is NULL for an admin's
-- direct change.
ALTER TABLE operations_log
  ADD COLUMN author_name text,
  ADD COLUMN branch_id opaque_id,
  ADD COLUMN branch_name text;

-- Down Migration

ALTER TABLE operations_log
  DROP COLUMN branch_name,
  DROP COLUMN branch_id,
  DROP COLUMN author_name;
DROP INDEX branches_review_idx;
DROP INDEX branches_submitted_author_key;
ALTER TABLE branches
  DROP COLUMN merged_revision,
  DROP COLUMN note,
  DROP COLUMN decided_by,
  DROP COLUMN decided_at,
  DROP COLUMN submitted_at,
  DROP COLUMN name;
