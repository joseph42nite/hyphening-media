-- 157_gaps_and_blog_refresh.sql

-- Gaps page: questions people ask, set against what the client offers
-- (src/services/audienceGaps.js). Filled by the audience_gaps run.
CREATE TABLE IF NOT EXISTS audience_gaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES growth_runs(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  question_key TEXT NOT NULL,              -- lower case, letters and digits only, to spot repeats
  urls_json TEXT NOT NULL,                 -- where people asked it
  verdict TEXT NOT NULL CHECK (verdict IN ('solved', 'could_solve', 'not_for_us')),
  why TEXT,
  proof TEXT,                              -- solved: what we offer that answers it
  proof_url TEXT,
  angle TEXT,                              -- solved: how to tell it; could_solve: the idea
  post_title TEXT,
  target_keyword TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'post', 'saved', 'dismissed')),
  topic_id INTEGER REFERENCES blog_topics(id) ON DELETE SET NULL,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, question_key)
);

-- A run that rewrites a live post instead of adding one (src/services/blogRefresh.js).
ALTER TABLE blog_agent_runs ADD COLUMN refresh_url TEXT;
ALTER TABLE blog_agent_runs ADD COLUMN refresh_json TEXT;  -- { path, slug, by_hand, title, content, ... }: the post as it was
