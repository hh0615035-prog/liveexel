-- Up Migration

-- Stable opaque IDs, as in packages/contracts (ids.ts): letters, digits, "_" and "-",
-- 1 to 128 characters (maxIdLength). Every ID column uses this domain.
CREATE DOMAIN opaque_id AS text
  CHECK (VALUE ~ '^[A-Za-z0-9_-]{1,128}$');

-- User accounts. Later steps (sign-in, sessions) add their own columns in their own migrations.
CREATE TABLE users (
  id opaque_id PRIMARY KEY,
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_key UNIQUE (email)
);

-- Down Migration

DROP TABLE users;
DROP DOMAIN opaque_id;