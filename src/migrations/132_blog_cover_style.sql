-- How a client's blog covers should look: palette, look, what to avoid.
-- The image model reads it with every cover prompt (scripts/lib/geminiImage.mjs).
ALTER TABLE crm_clients ADD COLUMN blog_cover_style TEXT;
