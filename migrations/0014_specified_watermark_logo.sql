ALTER TABLE jobs ADD COLUMN watermark_logo_asset_key TEXT;

ALTER TABLE steps ADD COLUMN watermark_outcome TEXT
  CHECK (watermark_outcome IS NULL OR watermark_outcome IN ('removed','not_found'));
