-- Up Migration

-- The AI debugger's chat history (P47): one conversation per member and cell with a schema. A
-- member sees and deletes only their own messages. Kept apart from the workbook, so it never
-- reaches snapshots, exports or public links. Removing the cell's schema, the cell's table or
-- workbook, or the membership deletes the messages with it.
CREATE TABLE ai_chat_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id opaque_id NOT NULL,
  workbook_id opaque_id NOT NULL,
  table_id opaque_id NOT NULL,
  cell_id opaque_id NOT NULL,
  user_id opaque_id NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  -- Suggested fixes of an assistant message: [{ summary, schema }], shown as previews only.
  fixes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fixes) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, workbook_id, table_id, cell_id)
    REFERENCES cell_schemas (workspace_id, workbook_id, table_id, cell_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES members (workspace_id, user_id)
    ON DELETE CASCADE
);

CREATE INDEX ai_chat_messages_cell_idx
  ON ai_chat_messages (workspace_id, workbook_id, table_id, cell_id, user_id, id);

-- Down Migration

DROP TABLE ai_chat_messages;
