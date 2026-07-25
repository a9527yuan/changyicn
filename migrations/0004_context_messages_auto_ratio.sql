PRAGMA foreign_keys = OFF;
PRAGMA legacy_alter_table = ON;
ALTER TABLE jobs RENAME TO jobs_legacy;
CREATE TABLE jobs (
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
  image_ratio TEXT CHECK (image_ratio IS NULL OR image_ratio IN ('auto','square','landscape','portrait','source')),
  messages_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(messages_json) AND json_type(messages_json) = 'array')
);
INSERT INTO jobs(id,status,owner_id,main_asset_key,keep_replacement,conflict_strategy,created_at,confirmed_at,updated_at,task_type,prompt,model,image_ratio,messages_json)
SELECT id,status,owner_id,main_asset_key,keep_replacement,conflict_strategy,created_at,confirmed_at,updated_at,task_type,prompt,model,image_ratio,'[]' FROM jobs_legacy;
DROP TABLE jobs_legacy;
PRAGMA legacy_alter_table = OFF;
PRAGMA foreign_keys = ON;