CREATE TABLE IF NOT EXISTS bridge_status (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  heartbeat_at TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  models_json TEXT NOT NULL CHECK (length(models_json) <= 65536)
);
ALTER TABLE steps ADD COLUMN claimed_at TEXT;
ALTER TABLE steps ADD COLUMN lease_until TEXT;
ALTER TABLE steps ADD COLUMN claim_token TEXT;
ALTER TABLE steps ADD COLUMN terminal_token TEXT;
ALTER TABLE steps ADD COLUMN terminal_outcome TEXT CHECK (terminal_outcome IS NULL OR terminal_outcome IN ('succeeded','failed','pending'));
CREATE INDEX IF NOT EXISTS idx_steps_claim_lease ON steps(status, lease_until);