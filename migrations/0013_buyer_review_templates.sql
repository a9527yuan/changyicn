ALTER TABLE jobs ADD COLUMN review_template_type TEXT NOT NULL DEFAULT 'general'
  CHECK(review_template_type IN ('general','fabric','functional','leather'));

CREATE TABLE buyer_review_templates (
  owner_id TEXT PRIMARY KEY,
  body TEXT NOT NULL CHECK(length(body) <= 262144),
  updated_at TEXT NOT NULL
);
