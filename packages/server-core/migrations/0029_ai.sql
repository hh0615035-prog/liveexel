-- Up Migration

-- AI gateway (P45). By default the model sees a workspace's metadata and schema only (names,
-- types, structure), never cell values; admins may opt in to redacted sample values.
ALTER TABLE workspaces ADD COLUMN ai_sample_values boolean NOT NULL DEFAULT false;

-- Tokens each member used per UTC day, from the AI provider's usage data.
CREATE TABLE ai_usage (
  workspace_id opaque_id NOT NULL,
  user_id opaque_id NOT NULL,
  day date NOT NULL,
  input_tokens bigint NOT NULL CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
  calls integer NOT NULL CHECK (calls >= 0),
  PRIMARY KEY (workspace_id, user_id, day),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members (workspace_id, user_id)
    ON DELETE CASCADE
);

-- Tokens the whole service used per UTC day; AI_DAILY_TOKEN_CAP is checked against it. No
-- foreign key: removing a member or a workspace never lowers the day's total.
CREATE TABLE ai_daily_usage (
  day date PRIMARY KEY,
  tokens bigint NOT NULL CHECK (tokens >= 0)
);

-- Down Migration

DROP TABLE ai_daily_usage;
DROP TABLE ai_usage;
ALTER TABLE workspaces DROP COLUMN ai_sample_values;
