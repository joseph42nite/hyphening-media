-- Migration: 152_meta_ads_sync.sql
--
-- Meta Ads sync, and sharing one ad account between clients by campaign name.
--
-- Hyphening runs Muse-ing's ads and its own from one Meta ad account, so the
-- account can't say whose a campaign is. The campaign's name does:
--   Muse-ing | Anish Ahuja | Booking | Jan 2027
-- `ads_name_prefix` is that first part. A client with one only ever receives
-- campaigns that start with it; a client without one owns its whole account.
ALTER TABLE crm_clients ADD COLUMN ads_name_prefix TEXT;
UPDATE crm_clients SET ads_name_prefix = 'Muse-ing' WHERE name LIKE 'Muse-ing%';
UPDATE crm_clients SET ads_name_prefix = 'Hyphening' WHERE name LIKE 'Hyphening Media%';

-- Kept apart from ads_last_synced_at / ads_last_sync_error, which are Google's:
-- one platform working must not hide the other failing.
ALTER TABLE crm_clients ADD COLUMN meta_last_synced_at TEXT;
ALTER TABLE crm_clients ADD COLUMN meta_last_sync_error TEXT;

-- Sales the platform credited to the campaign (ticket orders). Never added to
-- leads: a ticket buyer is not an enquiry, and mixing them breaks cost per lead.
ALTER TABLE marketing_ad_campaigns ADD COLUMN platform_purchases REAL;
ALTER TABLE marketing_ad_campaigns ADD COLUMN platform_purchase_value_inr REAL;

-- Campaigns in a shared account that no client received, and why. Listed for a
-- person to rename; never guessed. Replaced per account on every sync.
CREATE TABLE IF NOT EXISTS ads_unsorted_campaigns (
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL,
  external_campaign_id TEXT NOT NULL,
  name TEXT,
  spend REAL NOT NULL DEFAULT 0,
  last_month TEXT,
  -- no_match: no client's name in front. client_off: it names a client whose ads
  -- are switched off. not_linked: it names a client without this account set.
  reason TEXT NOT NULL CHECK (reason IN ('no_match', 'client_off', 'not_linked')),
  owner_client_id INTEGER,
  seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, account_id, external_campaign_id)
);
