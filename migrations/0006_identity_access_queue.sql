PRAGMA foreign_keys = ON;

CREATE TABLE principals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('staff','customer')),
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE staff_credentials (
  principal_id TEXT PRIMARY KEY REFERENCES principals(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  trusted_ip TEXT,
  trusted_device_hash TEXT,
  last_seen_at TEXT
);

CREATE TABLE access_codes (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  quota_total INTEGER NOT NULL CHECK (quota_total >= 0),
  quota_used INTEGER NOT NULL DEFAULT 0 CHECK (quota_used >= 0 AND quota_used <= quota_total),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','active','expired','disabled')),
  activated_at TEXT,
  expires_at TEXT,
  active_device_hash TEXT,
  cycle_number INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES principals(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE quota_ledger (
  id TEXT PRIMARY KEY,
  access_code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE,
  job_id TEXT,
  step_id TEXT,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('submit','manual_retry','reactivate','admin_adjustment','refund')),
  cycle_number INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE bridge_nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online','offline','disabled')),
  heartbeat_at TEXT,
  models_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(models_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE jobs ADD COLUMN access_code_id TEXT REFERENCES access_codes(id);
ALTER TABLE jobs ADD COLUMN expires_at TEXT;
ALTER TABLE jobs ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN last_claimed_at TEXT;
ALTER TABLE jobs ADD COLUMN stopped_at TEXT;

ALTER TABLE steps ADD COLUMN attempt_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE steps ADD COLUMN bridge_node_id TEXT REFERENCES bridge_nodes(id);
ALTER TABLE steps ADD COLUMN result_expires_at TEXT;
ALTER TABLE steps ADD COLUMN review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed','approved','rejected'));
ALTER TABLE steps ADD COLUMN reviewed_at TEXT;
ALTER TABLE steps ADD COLUMN reviewed_by TEXT REFERENCES principals(id);

CREATE INDEX idx_access_codes_principal ON access_codes(principal_id, status);
CREATE INDEX idx_access_codes_expiry ON access_codes(status, expires_at);
CREATE INDEX idx_quota_ledger_code ON quota_ledger(access_code_id, created_at);
CREATE INDEX idx_jobs_owner_status ON jobs(owner_id, status, created_at);
CREATE INDEX idx_jobs_queue_fair ON jobs(status, priority DESC, last_claimed_at, created_at);
CREATE INDEX idx_steps_result_expiry ON steps(status, result_expires_at);
