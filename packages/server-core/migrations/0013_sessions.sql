-- Up Migration

-- Signed-in browser sessions. The cookie holds a random token; only its HMAC-SHA256 (keyed with
-- SESSION_SECRET, 64 hex digits) is stored, so a database leak yields no usable session.
-- A session acts in one workspace and ends when the membership is removed (foreign key) or
-- when it expires. Blocked members are refused on every request (members.blocked_at).
CREATE TABLE sessions (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  user_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  workspace_id opaque_id NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (workspace_id, user_id) REFERENCES members (workspace_id, user_id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);

CREATE INDEX sessions_member_idx ON sessions (workspace_id, user_id);
-- A user's expired sessions are removed whenever they sign in again.
CREATE INDEX sessions_user_expires_at_idx ON sessions (user_id, expires_at);

-- Down Migration

DROP TABLE sessions;