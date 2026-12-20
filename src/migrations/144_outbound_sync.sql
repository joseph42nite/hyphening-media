-- Migration 144: Outbound in sync with the other monitors.
--
-- growth_recommendations  what kind of work each one is, who closed it and why,
--                         so Manual tasks and Site changes can show the same
--                         row (src/services/growthTasks.js). Nothing is copied.
--   kind  ask_client   a question or sign-off only the client can give
--         by_hand      work a person does outside the website
--         site_change  a change to the client's website
--         reply        a drafted answer to a prospect (Outbound tab only)
-- client_competitors      a run may suggest a competitor, optionally in place
--                         of a current one. It stays 'discovered' until a
--                         person decides (src/services/marketingContext.js).
--   replaced_by  set on the one that was swapped out: rejected for research,
--                but still a competitor, so never a prospect.

ALTER TABLE growth_recommendations ADD COLUMN kind TEXT NOT NULL DEFAULT 'by_hand'
  CHECK (kind IN ('ask_client', 'by_hand', 'site_change', 'reply'));
ALTER TABLE growth_recommendations ADD COLUMN page_url TEXT;
ALTER TABLE growth_recommendations ADD COLUMN assigned_to TEXT;
ALTER TABLE growth_recommendations ADD COLUMN closed_note TEXT;
ALTER TABLE growth_recommendations ADD COLUMN closed_by TEXT;
ALTER TABLE growth_recommendations ADD COLUMN closed_at TEXT;
UPDATE growth_recommendations SET kind = 'reply' WHERE card_key = 'outbound_replies';

ALTER TABLE client_competitors ADD COLUMN suggested_reason TEXT;
ALTER TABLE client_competitors ADD COLUMN suggested_source_url TEXT;
ALTER TABLE client_competitors ADD COLUMN suggested_replaces TEXT;  -- domain of the current one it could replace
ALTER TABLE client_competitors ADD COLUMN suggested_at TEXT;
ALTER TABLE client_competitors ADD COLUMN replaced_by TEXT;         -- domain of the one that took its place
