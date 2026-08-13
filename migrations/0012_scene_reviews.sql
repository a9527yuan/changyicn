CREATE TABLE IF NOT EXISTS scene_reviews (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  automatic_text TEXT NOT NULL CHECK(length(automatic_text) <= 2000),
  automatic_source TEXT NOT NULL CHECK(automatic_source IN ('local','ai')),
  prompt_snapshot TEXT NOT NULL CHECK(length(prompt_snapshot) <= 8000),
  manual_text TEXT NOT NULL DEFAULT '' CHECK(length(manual_text) <= 4000),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(job_id, scene_id)
);

CREATE INDEX IF NOT EXISTS scene_reviews_scene_idx ON scene_reviews(scene_id);
