-- The blue verification badge is no longer given by verifying an email. People apply; staff approve (or grant it
-- directly). users.is_verified now means ONLY the badge; email verification moves to its own column.
ALTER TABLE users ADD COLUMN email_verified boolean NOT NULL DEFAULT false;
UPDATE users SET email_verified = is_verified;   -- everyone verified so far did it by email

CREATE TABLE verification_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name    text NOT NULL,
  category     text NOT NULL CHECK (category IN ('creator', 'public_figure', 'business', 'organization', 'journalist', 'other')),
  reason       text NOT NULL,
  links        text[] NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note   text,
  reviewed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX verification_requests_one_pending ON verification_requests (user_id) WHERE status = 'pending';
CREATE INDEX verification_requests_status_idx ON verification_requests (status, created_at DESC);
