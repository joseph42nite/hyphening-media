-- 173_meta_campaign_status.sql
-- Meta's own status for a synced campaign (ACTIVE, PAUSED, ARCHIVED, DELETED...),
-- as of the last sync. Only shown beside the name: a deleted campaign's spend
-- still happened, so it stays in every total. NULL when it isn't known.
ALTER TABLE marketing_ad_campaigns ADD COLUMN platform_status TEXT;
