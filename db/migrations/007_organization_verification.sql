ALTER TABLE goodraise.campaign_applications
  ADD COLUMN IF NOT EXISTS organization_verification JSONB NOT NULL DEFAULT '{}'::jsonb;
