-- Up Migration

-- Notifications (P38). A notify block only asks for a notification; the worker creates them.

-- Whether the identity provider confirmed the user's email address (single sign-on with
-- email_verified): emails go only to confirmed addresses. The language of the user's emails.
ALTER TABLE users
  ADD COLUMN email_confirmed_at timestamptz,
  ADD COLUMN email_locale text NOT NULL DEFAULT 'en' CHECK (email_locale IN ('en', 'ru', 'es'));

-- A member who turned emails of this workspace off (or unsubscribed from one).
ALTER TABLE members ADD COLUMN email_opt_out_at timestamptz;

-- Emails of a workspace stop when its bounces or complaints are too many (see limits.ts);
-- only an operator lifts the pause (docs/runbook.md).
ALTER TABLE workspaces ADD COLUMN emails_paused_at timestamptz;

-- In-app notifications, one row per recipient. message_hash (SHA-256 of workbook, cell, channel
-- and message) finds repeats of the same message within notificationDedupeMinutes.
CREATE TABLE notifications (
  workspace_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  user_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  cell_id opaque_id NOT NULL,
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 200),
  message_hash text NOT NULL CHECK (message_hash ~ '^[0-9a-f]{64}$'),
  email boolean NOT NULL,
  created_at timestamptz NOT NULL,
  read_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members (workspace_id, user_id)
    ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, workbook_id) REFERENCES workbooks (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX notifications_member_idx
  ON notifications (workspace_id, user_id, created_at DESC);
CREATE INDEX notifications_unread_idx
  ON notifications (workspace_id, user_id) WHERE read_at IS NULL;
CREATE INDEX notifications_cell_idx
  ON notifications (workspace_id, workbook_id, cell_id, created_at DESC);
CREATE INDEX notifications_workspace_idx ON notifications (workspace_id, created_at);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at);

-- Emails of notifications, sent by the worker through the provider. Holds no address and no
-- text: the address is read from users when sending, the text from the notification. Each
-- attempt gets a new one-click unsubscribe token, stored as its SHA-256 only.
CREATE TABLE emails (
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  id opaque_id NOT NULL,
  notification_id opaque_id NOT NULL,
  user_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_attempt_at timestamptz,
  unsubscribe_token_hash text CHECK (unsubscribe_token_hash ~ '^[0-9a-f]{64}$'),
  provider_message_id text CHECK (length(provider_message_id) BETWEEN 1 AND 200),
  error_code text CHECK (error_code ~ '^[A-Za-z0-9_]{1,64}$'),
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT emails_unsubscribe_token_hash_key UNIQUE (unsubscribe_token_hash),
  CONSTRAINT emails_provider_message_id_key UNIQUE (provider_message_id),
  FOREIGN KEY (workspace_id, notification_id) REFERENCES notifications (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX emails_pending_idx ON emails (created_at) WHERE status = 'pending';
CREATE INDEX emails_workspace_idx ON emails (workspace_id, created_at);

-- Bounces and spam complaints the provider reported for our emails (by its bounce ID, so a
-- report read twice counts once). A user with one gets no more emails.
CREATE TABLE email_bounces (
  provider_bounce_id text PRIMARY KEY CHECK (length(provider_bounce_id) BETWEEN 1 AND 200),
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id opaque_id NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('bounce', 'complaint')),
  bounced_at timestamptz NOT NULL
);

CREATE INDEX email_bounces_workspace_idx ON email_bounces (workspace_id, bounced_at);
CREATE INDEX email_bounces_user_idx ON email_bounces (user_id);

-- Down Migration

DROP TABLE email_bounces;

DROP TABLE emails;

DROP TABLE notifications;

ALTER TABLE workspaces DROP COLUMN emails_paused_at;

ALTER TABLE members DROP COLUMN email_opt_out_at;

ALTER TABLE users DROP COLUMN email_locale, DROP COLUMN email_confirmed_at;
