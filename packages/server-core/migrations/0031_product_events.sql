-- Up Migration

-- Product events (P48): five moments of a workspace's journey, recorded by the server only. No
-- cookies, no third-party analytics, no IP address, user agent or page data: a workspace, the
-- member who caused the event, the workbook it concerns (if any) and when. "first_*" events are
-- kept once per workspace and "signup" once per user (the unique indexes below); a later
-- attempt is ignored. Deleting the workspace deletes its events; deleting a user keeps the
-- events without the user.
CREATE TABLE product_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id opaque_id REFERENCES users (id) ON DELETE SET NULL,
  event text NOT NULL CHECK (
    event IN (
      'signup',
      'workbook_created',
      'first_schema_saved',
      'first_live_cell',
      'first_public_link'
    )
  ),
  -- The workbook the event concerns; not a foreign key, so a deleted workbook keeps its events.
  workbook_id opaque_id,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX product_events_first_idx
  ON product_events (workspace_id, event)
  WHERE event IN ('first_schema_saved', 'first_live_cell', 'first_public_link');

CREATE UNIQUE INDEX product_events_signup_idx
  ON product_events (user_id)
  WHERE event = 'signup';

CREATE INDEX product_events_occurred_idx ON product_events (event, occurred_at);

-- Down Migration

DROP TABLE product_events;
