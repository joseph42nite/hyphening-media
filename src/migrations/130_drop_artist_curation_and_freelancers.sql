-- Artist curation moved to Muse-ing and the Freelancers tab is gone, so their
-- tables are dropped. Archive the rows first on the server with
-- scripts/archive-dropped-tables.mjs; the predeploy DB backup also keeps them.
--
-- marketing_content_tracker.freelancer_id references freelancers. SQLite refuses
-- every write to a table whose foreign-key parent no longer exists, so the
-- tracker is rebuilt without that column (same columns otherwise, same indexes).
PRAGMA foreign_keys = OFF;

CREATE TABLE marketing_content_tracker_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  platform TEXT CHECK (platform IN ('instagram', 'youtube')),
  media_id TEXT,
  date TEXT,
  post_type TEXT CHECK (post_type IN ('Story', 'Static', 'Carousel', 'Reel', 'Youtube', 'Short')),
  title TEXT,
  script TEXT,
  status TEXT DEFAULT 'Draft' CHECK (status IN (
    'Draft', 'Pending Client Approval', 'Client Approved', 'Client Rejected', 'Posted', 'Pending'
  )),
  client_comments TEXT,
  client_approved INTEGER DEFAULT 0,
  is_tracked INTEGER DEFAULT 1,
  metric_override TEXT, -- JSON: {"views": true, "likes": true}
  source TEXT DEFAULT 'manual' CHECK (source IN ('manual', 'api_discovered', 'migration')),
  
  -- Metrics
  views INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  shares INTEGER DEFAULT 0,
  saves INTEGER DEFAULT 0,
  avg_watch_time_pct REAL,
  
  -- Auto-computed (set by backend)
  skip_rate_pct REAL,
  engagement_rate_pct REAL,
  save_rate_pct REAL,
  content_score REAL,
  
  boosted TEXT DEFAULT 'No',
  
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  link TEXT,
  time TEXT,
  caption TEXT,
  follows INTEGER DEFAULT 0,
  youtube_views INTEGER DEFAULT 0,
  youtube_watch_time REAL DEFAULT 0.0,
  youtube_avg_view_duration TEXT,
  youtube_ctr REAL DEFAULT 0.0,
  kanban_task_id INTEGER REFERENCES kanban_tasks(id) ON DELETE SET NULL, facebook_post_id TEXT, instagram_media_id TEXT, youtube_video_id TEXT, assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL, scheduled_at DATETIME, platform_post_id TEXT, linkedin_post_id TEXT, x_tweet_id TEXT, platform_metadata TEXT, is_trial INTEGER DEFAULT 0, instagram_link TEXT, youtube_link TEXT, facebook_link TEXT, linkedin_link TEXT, youtube_published_at TEXT, youtube_duration_seconds INTEGER, youtube_format TEXT, youtube_views_per_day REAL, youtube_like_rate_pct REAL, youtube_comment_rate_pct REAL, metrics_synced_at TEXT, avg_watch_time_sec REAL, ig_reach INTEGER, ig_total_interactions INTEGER, ig_profile_visits INTEGER, youtube_likes INTEGER, youtube_comments INTEGER, youtube_shares INTEGER, youtube_subscribers_gained INTEGER, youtube_avg_view_pct REAL, youtube_analytics_synced_at TEXT,
  FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE CASCADE
);

INSERT INTO marketing_content_tracker_new (id, client_id, platform, media_id, date, post_type, title, script, status, client_comments, client_approved, is_tracked, metric_override, source, views, likes, comments, shares, saves, avg_watch_time_pct, skip_rate_pct, engagement_rate_pct, save_rate_pct, content_score, boosted, created_at, updated_at, link, time, caption, follows, youtube_views, youtube_watch_time, youtube_avg_view_duration, youtube_ctr, kanban_task_id, facebook_post_id, instagram_media_id, youtube_video_id, assigned_to, scheduled_at, platform_post_id, linkedin_post_id, x_tweet_id, platform_metadata, is_trial, instagram_link, youtube_link, facebook_link, linkedin_link, youtube_published_at, youtube_duration_seconds, youtube_format, youtube_views_per_day, youtube_like_rate_pct, youtube_comment_rate_pct, metrics_synced_at, avg_watch_time_sec, ig_reach, ig_total_interactions, ig_profile_visits, youtube_likes, youtube_comments, youtube_shares, youtube_subscribers_gained, youtube_avg_view_pct, youtube_analytics_synced_at)
SELECT id, client_id, platform, media_id, date, post_type, title, script, status, client_comments, client_approved, is_tracked, metric_override, source, views, likes, comments, shares, saves, avg_watch_time_pct, skip_rate_pct, engagement_rate_pct, save_rate_pct, content_score, boosted, created_at, updated_at, link, time, caption, follows, youtube_views, youtube_watch_time, youtube_avg_view_duration, youtube_ctr, kanban_task_id, facebook_post_id, instagram_media_id, youtube_video_id, assigned_to, scheduled_at, platform_post_id, linkedin_post_id, x_tweet_id, platform_metadata, is_trial, instagram_link, youtube_link, facebook_link, linkedin_link, youtube_published_at, youtube_duration_seconds, youtube_format, youtube_views_per_day, youtube_like_rate_pct, youtube_comment_rate_pct, metrics_synced_at, avg_watch_time_sec, ig_reach, ig_total_interactions, ig_profile_visits, youtube_likes, youtube_comments, youtube_shares, youtube_subscribers_gained, youtube_avg_view_pct, youtube_analytics_synced_at
FROM marketing_content_tracker;

DROP TABLE marketing_content_tracker;
ALTER TABLE marketing_content_tracker_new RENAME TO marketing_content_tracker;

CREATE INDEX idx_content_client ON marketing_content_tracker(client_id);
CREATE INDEX idx_content_platform ON marketing_content_tracker(platform);
CREATE INDEX idx_content_tracked ON marketing_content_tracker(is_tracked);
CREATE INDEX idx_content_kanban_task_id ON marketing_content_tracker(kanban_task_id);
CREATE INDEX idx_content_client_date ON marketing_content_tracker(client_id, date DESC);
CREATE INDEX idx_content_facebook_post_id ON marketing_content_tracker(facebook_post_id);
CREATE INDEX idx_content_instagram_media_id ON marketing_content_tracker(instagram_media_id);
CREATE INDEX idx_content_youtube_video_id ON marketing_content_tracker(youtube_video_id);

-- Artist curation
DROP TABLE IF EXISTS venue_artist_message_templates;
DROP TABLE IF EXISTS artist_message_templates;
DROP TABLE IF EXISTS gig_status;
DROP TABLE IF EXISTS venues;
DROP TABLE IF EXISTS artists;
DROP TABLE IF EXISTS artist_planning_cycles;

-- Freelancers
DROP TABLE IF EXISTS freelancer_monthly_payments;
DROP TABLE IF EXISTS freelancers;
