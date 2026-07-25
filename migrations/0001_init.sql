PRAGMA foreign_keys = ON;

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('draft','queued','running','paused','stopped','completed')),
  owner_id TEXT NOT NULL,
  main_asset_key TEXT,
  keep_replacement INTEGER NOT NULL DEFAULT 0,
  conflict_strategy TEXT NOT NULL DEFAULT 'resume',
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  group_name TEXT NOT NULL,
  source_asset_key TEXT,
  group_status TEXT NOT NULL DEFAULT 'pending',
  UNIQUE(job_id, position)
);

CREATE TABLE steps (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('replace','front','left45','right45','wide')),
  output_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','succeeded','failed','skipped')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  result_asset_key TEXT,
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE(scene_id, step_index)
);

CREATE INDEX idx_steps_claim ON steps(status, job_id, scene_id, step_index);
