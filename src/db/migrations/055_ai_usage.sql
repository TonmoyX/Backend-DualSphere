-- AI assistant: how many AI requests each person made per day (for the daily limit). No message text is stored.
CREATE TABLE ai_usage (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     date NOT NULL DEFAULT CURRENT_DATE,
  count   int  NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
