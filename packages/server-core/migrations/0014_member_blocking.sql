-- Up Migration

-- An admin can block a member of their workspace. A blocked member keeps their membership row
-- (so it can be undone) but is refused on every request, by every repository query.
ALTER TABLE members
  ADD COLUMN blocked_at timestamptz,
  ADD COLUMN blocked_by opaque_id REFERENCES users (id) ON DELETE SET NULL;

-- Down Migration

ALTER TABLE members
  DROP COLUMN blocked_by,
  DROP COLUMN blocked_at;