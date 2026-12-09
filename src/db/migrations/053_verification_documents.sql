-- Verification badge now needs an ID document: a passport (photo page) or a national ID card (front + back).
-- The images never go to the public media bucket: they're stored AES-256-GCM encrypted in this table, only staff
-- with users.manage can open them (every view is audited), and they're deleted as soon as the request is decided.
ALTER TABLE verification_requests ADD COLUMN document_type text CHECK (document_type IN ('passport', 'national_id'));

CREATE TABLE verification_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id  uuid REFERENCES verification_requests(id) ON DELETE CASCADE,   -- NULL until the application is sent
  side        text CHECK (side IN ('passport', 'front', 'back')),
  mime        text NOT NULL,
  size_bytes  integer NOT NULL,
  iv          bytea NOT NULL,
  tag         bytea NOT NULL,
  data        bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_documents_user_idx ON verification_documents (user_id, created_at DESC);
CREATE INDEX verification_documents_request_idx ON verification_documents (request_id);
