-- AI assistant: saved conversations, so a person can see their chat history on any device and pick a chat up again.
-- Private to the owner: only ever read through routes that check user_id. Deleted with the account (cascade).
CREATE TABLE ai_chats (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT 'New chat',
  pinned     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_chats_user_recent ON ai_chats (user_id, pinned DESC, updated_at DESC);

CREATE TABLE ai_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id    uuid NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user', 'assistant')),
  content    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_messages_chat ON ai_messages (chat_id, created_at);

-- Pictures attached to a message ([{id, url, w, h}] — media rows with purpose 'ai', deleted with the message/chat)
ALTER TABLE ai_messages ADD COLUMN images jsonb NOT NULL DEFAULT '[]';
ALTER TABLE media DROP CONSTRAINT media_purpose_check;
ALTER TABLE media ADD CONSTRAINT media_purpose_check CHECK (purpose IN ('post','avatar','cover','message','story','community','ad','group','ai'));
