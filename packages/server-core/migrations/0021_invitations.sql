-- Up Migration

-- Invitations to join a workspace (P39). An admin invites an email address with a role; the
-- worker emails a link with a random token (made when the email is sent; each attempt makes a
-- new one), and only the token's SHA-256 is stored. The link works until expires_at. Whoever
-- signs in with that address and sends the token becomes a member. Accepted and revoked
-- invitations stay as a record.
CREATE TABLE invitations (
  workspace_id opaque_id NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  id opaque_id NOT NULL,
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  role text NOT NULL CHECK (role IN ('admin', 'member', 'viewer')),
  -- The language of the email (the inviting admin's choice).
  locale text NOT NULL CHECK (locale IN ('en', 'ru', 'es')),
  invited_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  token_hash text CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  email_status text NOT NULL DEFAULT 'pending'
    CHECK (email_status IN ('pending', 'sent', 'failed')),
  email_attempts integer NOT NULL DEFAULT 0 CHECK (email_attempts >= 0),
  email_last_attempt_at timestamptz,
  email_error_code text CHECK (email_error_code ~ '^[A-Za-z0-9_]{1,64}$'),
  provider_message_id text CHECK (length(provider_message_id) BETWEEN 1 AND 200),
  email_sent_at timestamptz,
  accepted_at timestamptz,
  accepted_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  revoked_at timestamptz,
  revoked_by opaque_id REFERENCES users (id) ON DELETE SET NULL,
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT invitations_token_hash_key UNIQUE (token_hash),
  CONSTRAINT invitations_provider_message_id_key UNIQUE (provider_message_id),
  CHECK (expires_at > created_at),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);

-- Open invitations of a workspace by address, and its invitations of the day (the daily cap).
CREATE INDEX invitations_email_idx ON invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_created_idx ON invitations (workspace_id, created_at);
CREATE INDEX invitations_email_pending_idx ON invitations (created_at)
  WHERE email_status = 'pending';

-- A bounce or complaint can now be about an invitation email (no user yet): it counts for the
-- workspace's reputation and stops further invitations to that address.
ALTER TABLE email_bounces
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN invitation_id opaque_id,
  ADD CONSTRAINT email_bounces_invitation_fkey FOREIGN KEY (workspace_id, invitation_id)
    REFERENCES invitations (workspace_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT email_bounces_subject_check CHECK ((user_id IS NULL) <> (invitation_id IS NULL));

-- Down Migration

DELETE FROM email_bounces WHERE invitation_id IS NOT NULL;

ALTER TABLE email_bounces
  DROP CONSTRAINT email_bounces_subject_check,
  DROP CONSTRAINT email_bounces_invitation_fkey,
  DROP COLUMN invitation_id,
  ALTER COLUMN user_id SET NOT NULL;

DROP TABLE invitations;
