ALTER TABLE jobs ADD COLUMN review_template_type TEXT NOT NULL DEFAULT 'general'
  CHECK(review_template_type IN ('general','fabric','functional','leather'));

CREATE TABLE buyer_review_templates (
  owner_id TEXT PRIMARY KEY,
  body TEXT NOT NULL CHECK(length(body) <= 262144),
  updated_at TEXT NOT NULL
);

ALTER TABLE scene_reviews ADD COLUMN final_source TEXT NOT NULL DEFAULT 'manual'
  CHECK(final_source IN ('manual','automatic'));
