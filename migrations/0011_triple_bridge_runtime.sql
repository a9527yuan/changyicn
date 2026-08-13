ALTER TABLE bridge_status RENAME TO bridge_status_legacy;

CREATE TABLE bridge_status (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  heartbeat_at TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  models_json TEXT NOT NULL CHECK (length(models_json) <= 65536),
  mode TEXT NOT NULL DEFAULT 'single'
    CHECK (mode IN ('single','dual','triple','single_protection','dual_protection','auth_blocked')),
  max_workers INTEGER NOT NULL DEFAULT 1
    CHECK (max_workers IN (1,2,3)),
  active_workers INTEGER NOT NULL DEFAULT 0
    CHECK (active_workers BETWEEN 0 AND max_workers),
  degraded_until TEXT,
  degrade_reason TEXT,
  auth_blocked INTEGER NOT NULL DEFAULT 0
    CHECK (auth_blocked IN (0,1))
);

INSERT INTO bridge_status (
  singleton, heartbeat_at, reported_at, models_json, mode, max_workers,
  active_workers, degraded_until, degrade_reason, auth_blocked
)
SELECT
  singleton, heartbeat_at, reported_at, models_json, mode, max_workers,
  active_workers, degraded_until, degrade_reason, auth_blocked
FROM bridge_status_legacy;

DROP TABLE bridge_status_legacy;