-- "Delivered" receipts (two grey ticks): when each member's app last received this chat's messages.
-- Read (blue ticks) still comes from last_read_at.
ALTER TABLE conversation_participants ADD COLUMN last_delivered_at timestamptz;
