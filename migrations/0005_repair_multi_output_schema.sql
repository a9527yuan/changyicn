PRAGMA defer_foreign_keys = ON;

CREATE TABLE jobs_fixed (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('draft','queued','running','paused','stopped','completed')),
  owner_id TEXT NOT NULL,
  main_asset_key TEXT,
  keep_replacement INTEGER NOT NULL DEFAULT 0,
  conflict_strategy TEXT NOT NULL DEFAULT 'resume',
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  updated_at TEXT NOT NULL,
  task_type TEXT NOT NULL DEFAULT 'sofa_pipeline' CHECK (task_type IN ('sofa_pipeline','image_generation','image_reference_edit')),
  prompt TEXT,
  model TEXT CHECK (model IS NULL OR length(model) <= 128),
  image_ratio TEXT CHECK (image_ratio IS NULL OR image_ratio IN ('auto','square','landscape','portrait','wide','source')),
  messages_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(messages_json) AND json_type(messages_json) = 'array')
);

INSERT INTO jobs_fixed
SELECT id,status,owner_id,main_asset_key,keep_replacement,conflict_strategy,created_at,confirmed_at,updated_at,task_type,prompt,model,image_ratio,messages_json
FROM jobs;

CREATE TABLE scenes_fixed (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs_fixed(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  group_name TEXT NOT NULL,
  source_asset_key TEXT,
  group_status TEXT NOT NULL DEFAULT 'pending',
  UNIQUE(job_id, position)
);

INSERT INTO scenes_fixed
SELECT id,job_id,position,source_name,group_name,source_asset_key,group_status
FROM scenes;

CREATE TABLE steps_fixed (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs_fixed(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes_fixed(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('replace','front','left45','right45','wide')),
  output_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','succeeded','failed','skipped')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  result_asset_key TEXT,
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  claimed_at TEXT,
  lease_until TEXT,
  claim_token TEXT,
  terminal_token TEXT,
  terminal_outcome TEXT CHECK (terminal_outcome IS NULL OR terminal_outcome IN ('succeeded','failed','pending')),
  UNIQUE(scene_id, step_index)
);

INSERT INTO steps_fixed
SELECT id,job_id,scene_id,step_index,kind,output_name,status,retry_count,result_asset_key,error,started_at,finished_at,claimed_at,lease_until,claim_token,terminal_token,terminal_outcome
FROM steps;

CREATE TABLE image_references_fixed (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs_fixed(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_name TEXT NOT NULL CHECK (length(source_name) <= 255),
  asset_key TEXT,
  UNIQUE(job_id, position)
);

INSERT INTO image_references_fixed
SELECT id,job_id,position,source_name,asset_key
FROM image_references;

DROP TABLE steps;
DROP TABLE image_references;
DROP TABLE scenes;
DROP TABLE jobs;

ALTER TABLE jobs_fixed RENAME TO jobs;
ALTER TABLE scenes_fixed RENAME TO scenes;
ALTER TABLE steps_fixed RENAME TO steps;
ALTER TABLE image_references_fixed RENAME TO image_references;

DROP TABLE IF EXISTS jobs_legacy;

CREATE INDEX idx_steps_claim ON steps(status, job_id, scene_id, step_index);
CREATE INDEX idx_steps_claim_lease ON steps(status, lease_until);
CREATE INDEX idx_image_references_job ON image_references(job_id, position);

PRAGMA foreign_key_check;
