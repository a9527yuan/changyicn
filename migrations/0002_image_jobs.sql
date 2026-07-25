ALTER TABLE jobs ADD COLUMN task_type TEXT NOT NULL DEFAULT 'sofa_pipeline'
  CHECK (task_type IN ('sofa_pipeline','image_generation','image_reference_edit'));
ALTER TABLE jobs ADD COLUMN prompt TEXT;
ALTER TABLE jobs ADD COLUMN model TEXT CHECK (model IS NULL OR length(model) <= 128);
ALTER TABLE jobs ADD COLUMN image_ratio TEXT
  CHECK (image_ratio IS NULL OR image_ratio IN ('square','landscape','portrait','source'));

CREATE TABLE IF NOT EXISTS image_references (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_name TEXT NOT NULL CHECK (length(source_name) <= 255),
  asset_key TEXT,
  UNIQUE(job_id, position)
);

CREATE INDEX IF NOT EXISTS idx_image_references_job ON image_references(job_id, position);
