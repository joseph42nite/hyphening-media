-- 158_blog_countries.sql
-- Target countries for a client's blog. Keyword research was India only for
-- every client; now each country a client sells in is researched on its own
-- (src/services/keywordPlan.js) and a post is written for one of them
-- (scripts/lib/countries.mjs has the list of countries).

ALTER TABLE crm_clients ADD COLUMN blog_countries TEXT NOT NULL DEFAULT '["IN"]';  -- JSON array of codes, main one first

-- A keyword stays unique per client whatever the country: it belongs to the
-- country it is worth most in, so two countries never get the same post.
ALTER TABLE seo_keywords ADD COLUMN country TEXT NOT NULL DEFAULT 'IN';

-- The country a topic's post is for. NULL = the client's main country.
ALTER TABLE blog_topics ADD COLUMN country TEXT;

-- F16s sells in India and is expanding to the UAE and Singapore.
UPDATE crm_clients SET blog_countries = '["IN","AE","SG"]' WHERE id = 8 AND name LIKE 'F16s%';
