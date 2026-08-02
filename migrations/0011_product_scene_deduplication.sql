ALTER TABLE jobs ADD COLUMN main_asset_hash TEXT;
ALTER TABLE scenes ADD COLUMN source_asset_hash TEXT;

CREATE TABLE wash_scene_uniques (
  owner_id TEXT NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
  product_hash TEXT NOT NULL CHECK(length(product_hash)=64),
  scene_hash TEXT NOT NULL CHECK(length(scene_hash)=64),
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1)),
  PRIMARY KEY(owner_id, product_hash, scene_hash),
  UNIQUE(scene_id)
);

CREATE INDEX wash_scene_uniques_job_idx ON wash_scene_uniques(job_id);

CREATE TABLE wash_submission_scenes (
  submission_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  scene_hash TEXT NOT NULL CHECK(length(scene_hash)=64),
  classification TEXT NOT NULL CHECK(classification IN ('new','duplicate')),
  producer_job_id TEXT NOT NULL,
  producer_scene_id TEXT NOT NULL,
  producer_position INTEGER NOT NULL,
  producer_job_status TEXT NOT NULL,
  PRIMARY KEY(submission_job_id, position),
  UNIQUE(submission_job_id, scene_hash)
);
