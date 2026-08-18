ALTER TABLE jobs ADD COLUMN workflow_type TEXT
  CHECK (workflow_type IS NULL OR workflow_type IN ('watermark_removal'));

ALTER TABLE scenes ADD COLUMN source_type TEXT
  CHECK (source_type IS NULL OR source_type IN ('image/jpeg','image/png','image/webp'));
ALTER TABLE scenes ADD COLUMN source_width INTEGER
  CHECK (source_width IS NULL OR source_width > 0);
ALTER TABLE scenes ADD COLUMN source_height INTEGER
  CHECK (source_height IS NULL OR source_height > 0);

CREATE INDEX IF NOT EXISTS jobs_owner_workflow_updated_idx
  ON jobs(owner_id, workflow_type, updated_at DESC, created_at DESC, id DESC);
