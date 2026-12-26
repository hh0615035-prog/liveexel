-- Up Migration

-- Drafts (P41, AGENTS.md invariant 20): a member's edits of a workbook are stored as Changes on
-- that member's open draft instead of on main. A draft is an overlay on main, not a copy: it
-- keeps only the operations, which are applied to main whenever its author reads the workbook.
--   base_revision: main's revision when the draft was started.
--   status: open (its author is editing it; at most one per author and workbook), submitted,
--     approved, rejected or discarded.
-- Deleting the workbook, or the author's account, deletes the drafts.
CREATE TABLE branches (
  workspace_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  author_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  base_revision integer NOT NULL CHECK (base_revision >= 0),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'submitted', 'approved', 'rejected', 'discarded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX branches_open_author_key
  ON branches (workspace_id, workbook_id, author_id) WHERE status = 'open';

-- The Changes of a draft: one Operation each, with its author and the main revision the
-- author's view showed, in the order they were made (seq from 1).
CREATE TABLE branch_changes (
  workspace_id opaque_id NOT NULL,
  branch_id opaque_id NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  operation jsonb NOT NULL CHECK (jsonb_typeof(operation) = 'object'),
  author_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  base_revision integer NOT NULL CHECK (base_revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, branch_id, seq),
  FOREIGN KEY (workspace_id, branch_id) REFERENCES branches (workspace_id, id) ON DELETE CASCADE
);

-- Down Migration

DROP TABLE branch_changes;
DROP TABLE branches;
