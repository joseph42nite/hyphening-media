-- A client's fixed brief for the blog writer: product facts it may use, exact
-- terms, claims it must never make, post structure. The nightly blog worker
-- puts it into the prompt word for word and it overrides the default steps
-- (scripts/blog_worker.mjs). F16s keeps its copy in the vault:
-- Companies/F16s/Docs/F16s - Blog Writer Brief.md.
ALTER TABLE crm_clients ADD COLUMN blog_writer_brief TEXT;
