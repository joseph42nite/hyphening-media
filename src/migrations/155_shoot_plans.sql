-- 155_shoot_plans.sql
-- The monthly shoot plan (Script Tracker, "Shoot plan"): what worked lately,
-- what to film next, and which videos already shot need a better cut.
--
-- Same queue as reel_lab_runs, drained by the same worker
-- (scripts/ig_worker.mjs). facts_json is what the run was given, kept so the
-- screen shows our synced numbers and never the model's. Suggestions only:
-- nothing here writes to the calendar, the client portal or Instagram.
--
-- Statuses: queued -> running -> ready | failed

CREATE TABLE IF NOT EXISTS shoot_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  month TEXT NOT NULL,                     -- YYYY-MM, the month we film in
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  requested_by TEXT,
  worker TEXT,
  model TEXT,
  facts_json TEXT,
  result_json TEXT,
  error TEXT,
  log TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shoot_plans_client ON shoot_plans(client_id, id);
CREATE INDEX IF NOT EXISTS idx_shoot_plans_status ON shoot_plans(status);

-- One row per idea, so a dismissed one is never suggested again.
CREATE TABLE IF NOT EXISTS shoot_plan_ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES shoot_plans(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  idea_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'used', 'dismissed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shoot_plan_ideas_client ON shoot_plan_ideas(client_id, status);
CREATE INDEX IF NOT EXISTS idx_shoot_plan_ideas_plan ON shoot_plan_ideas(plan_id);
