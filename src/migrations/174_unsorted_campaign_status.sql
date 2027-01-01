-- 174_unsorted_campaign_status.sql
-- Meta's status for an unsorted campaign, shown beside its name like 173's.
ALTER TABLE ads_unsorted_campaigns ADD COLUMN platform_status TEXT;
