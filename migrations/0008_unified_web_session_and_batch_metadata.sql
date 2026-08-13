CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_sessions_active_idx ON auth_sessions(token_hash, expires_at, revoked_at);

ALTER TABLE jobs ADD COLUMN submit_key TEXT;
ALTER TABLE jobs ADD COLUMN submit_payload_hash TEXT;
ALTER TABLE jobs ADD COLUMN display_name TEXT;
ALTER TABLE jobs ADD COLUMN custom_instructions TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS jobs_owner_submit_key_idx ON jobs(owner_id, submit_key) WHERE submit_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS job_support_references (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  asset_key TEXT,
  original_name TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE,
  UNIQUE(job_id, position)
);
CREATE INDEX IF NOT EXISTS jobs_owner_type_updated_idx ON jobs(owner_id, task_type, updated_at DESC, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS steps_job_status_idx ON steps(job_id, status);
CREATE INDEX IF NOT EXISTS jobs_queue_rank_idx ON jobs(status, priority DESC, COALESCE(last_claimed_at, created_at) ASC, created_at ASC, id ASC);
