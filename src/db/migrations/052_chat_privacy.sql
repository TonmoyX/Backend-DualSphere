-- Chat privacy settings (Settings → Chats):
--  read_receipts   off → you don't send "seen" and you don't see others' (WhatsApp rule)
--  message_privacy who may start a NEW chat with you: everyone (non-friends land in Message requests) or friends only
ALTER TABLE users ADD COLUMN read_receipts boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN message_privacy text NOT NULL DEFAULT 'everyone' CHECK (message_privacy IN ('everyone', 'friends'));
