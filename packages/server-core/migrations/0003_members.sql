-- Up Migration

-- Who belongs to which workspace, and with which role (packages/contracts role.ts): admins edit
-- main directly, members edit through drafts, viewers cannot write.
CREATE TABLE members (
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'member', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX members_user_id_idx ON members (user_id);

-- Down Migration

DROP TABLE members;