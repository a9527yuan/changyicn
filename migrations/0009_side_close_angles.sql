PRAGMA defer_foreign_keys = ON;

CREATE TABLE steps_angle_v2 (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('replace','front','left45','right45','side','close','wide')),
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
  attempt_number INTEGER NOT NULL DEFAULT 1,
  bridge_node_id TEXT REFERENCES bridge_nodes(id),
  result_expires_at TEXT,
  review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed','approved','rejected')),
  reviewed_at TEXT,
  reviewed_by TEXT REFERENCES principals(id),
  UNIQUE(scene_id, step_index)
);

INSERT INTO steps_angle_v2 (
  id,job_id,scene_id,step_index,kind,output_name,status,retry_count,
  result_asset_key,error,started_at,finished_at,claimed_at,lease_until,
  claim_token,terminal_token,terminal_outcome,attempt_number,bridge_node_id,
  result_expires_at,review_status,reviewed_at,reviewed_by
)
SELECT
  id,job_id,scene_id,step_index,kind,output_name,status,retry_count,
  result_asset_key,error,started_at,finished_at,claimed_at,lease_until,
  claim_token,terminal_token,terminal_outcome,attempt_number,bridge_node_id,
  result_expires_at,review_status,reviewed_at,reviewed_by
FROM steps;

DROP TABLE steps;
ALTER TABLE steps_angle_v2 RENAME TO steps;

CREATE INDEX idx_steps_claim ON steps(status, job_id, scene_id, step_index);
CREATE INDEX idx_steps_claim_lease ON steps(status, lease_until);
CREATE INDEX idx_steps_result_expiry ON steps(status, result_expires_at);
CREATE INDEX steps_job_status_idx ON steps(job_id, status);

PRAGMA foreign_key_check;