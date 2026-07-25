PRAGMA foreign_keys = ON;

ALTER TABLE staff_credentials ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'disabled'));
ALTER TABLE staff_credentials ADD COLUMN created_at TEXT;
ALTER TABLE staff_credentials ADD COLUMN updated_at TEXT;

CREATE INDEX idx_staff_credentials_status_principal
  ON staff_credentials(status, principal_id);
