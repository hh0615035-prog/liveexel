-- Up Migration

-- Abuse reports sent from public view pages (P40), one per visitor and link: reporter_hash is an
-- HMAC-SHA256 of the visitor's IP address and the link (64 hex digits), under a key derived from
-- SESSION_SECRET, so the address itself is never stored and reports of one visitor cannot be
-- linked across links. When abuseReportsToDisableLink visitors have reported a link, it is
-- disabled (public_links.disabled_at). Deleting the link deletes its reports.
CREATE TABLE abuse_reports (
  workspace_id opaque_id NOT NULL,
  id opaque_id NOT NULL,
  link_id opaque_id NOT NULL,
  reason text NOT NULL CHECK (reason IN ('scam', 'spam', 'illegal', 'personalData', 'other')),
  details text NOT NULL DEFAULT '' CHECK (length(details) <= 1000),
  reporter_hash text NOT NULL CHECK (reporter_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT abuse_reports_reporter_key UNIQUE (workspace_id, link_id, reporter_hash),
  FOREIGN KEY (workspace_id, link_id) REFERENCES public_links (workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX abuse_reports_created_at_idx ON abuse_reports (created_at);

-- Down Migration

DROP TABLE abuse_reports;
