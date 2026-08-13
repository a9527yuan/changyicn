ALTER TABLE steps ADD COLUMN next_attempt_at TEXT;

ALTER TABLE bridge_status ADD COLUMN mode TEXT NOT NULL DEFAULT 'single'
  CHECK (mode IN ('single','dual','single_protection','auth_blocked'));
ALTER TABLE bridge_status ADD COLUMN max_workers INTEGER NOT NULL DEFAULT 1
  CHECK (max_workers IN (1,2));
ALTER TABLE bridge_status ADD COLUMN active_workers INTEGER NOT NULL DEFAULT 0
  CHECK (active_workers BETWEEN 0 AND 2);
ALTER TABLE bridge_status ADD COLUMN degraded_until TEXT;
ALTER TABLE bridge_status ADD COLUMN degrade_reason TEXT;
ALTER TABLE bridge_status ADD COLUMN auth_blocked INTEGER NOT NULL DEFAULT 0
  CHECK (auth_blocked IN (0,1));

CREATE INDEX IF NOT EXISTS idx_steps_retry_eligibility
  ON steps(status, next_attempt_at, lease_until);
