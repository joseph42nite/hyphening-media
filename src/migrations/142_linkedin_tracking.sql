-- LinkedIn posts in the content tracker: platform 'linkedin', LinkedIn post
-- types, who posted it (author), and the numbers typed in each week (LinkedIn
-- does not give personal-profile post analytics to us by API).
--
-- SQLite cannot change a CHECK in place, so the table is rebuilt from 130's
-- column set (freelancer_id already gone).
-- Like 130, this builds the new table under a temporary name, copies, drops
-- the old one and renames the new one into place (SQLite's documented order):
-- renaming the OLD table away first would make SQLite >= 3.26 rewrite the
-- foreign keys in social_comments and marketing_content_script_relation to
-- point at the soon-dropped copy. Every existing column and row is kept.
PRAGMA foreign_keys = OFF;

CREATE TABLE marketing_content_tracker_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  platform TEXT CHECK (platform IN ('instagram', 'youtube', 'linkedin')),
  media_id TEXT,
  date TEXT,
  post_type TEXT CHECK (post_type IN ('Story', 'Static', 'Carousel', 'Reel', 'Youtube', 'Short', 'Text', 'Image', 'Document', 'Video')),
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
  views INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  shares INTEGER DEFAULT 0,
  saves INTEGER DEFAULT 0,
  avg_watch_time_pct REAL,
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
  kanban_task_id INTEGER REFERENCES kanban_tasks(id) ON DELETE SET NULL,
  facebook_post_id TEXT,
  instagram_media_id TEXT,
  youtube_video_id TEXT,
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  scheduled_at DATETIME,
  platform_post_id TEXT,
  linkedin_post_id TEXT,
  x_tweet_id TEXT,
  platform_metadata TEXT,
  is_trial INTEGER DEFAULT 0,
  instagram_link TEXT,
  youtube_link TEXT,
  facebook_link TEXT,
  linkedin_link TEXT,
  youtube_published_at TEXT,
  youtube_duration_seconds INTEGER,
  youtube_format TEXT,
  youtube_views_per_day REAL,
  youtube_like_rate_pct REAL,
  youtube_comment_rate_pct REAL,
  metrics_synced_at TEXT,
  avg_watch_time_sec REAL,
  ig_reach INTEGER,
  ig_total_interactions INTEGER,
  ig_profile_visits INTEGER,
  youtube_likes INTEGER,
  youtube_comments INTEGER,
  youtube_shares INTEGER,
  youtube_subscribers_gained INTEGER,
  youtube_avg_view_pct REAL,
  youtube_analytics_synced_at TEXT,
  -- LinkedIn (manual weekly entry; comments use the existing comments column)
  author TEXT,
  impressions INTEGER,
  members_reached INTEGER,
  reactions INTEGER,
  reposts INTEGER,
  link_clicks INTEGER,
  profile_views INTEGER,
  dms INTEGER,
  demo_requests INTEGER,
  metrics_entered_at TEXT,
  FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE CASCADE
);

INSERT INTO marketing_content_tracker_new (
  id, client_id, platform, media_id, date, post_type, title, script, status, client_comments, client_approved, is_tracked, metric_override, source, views, likes, comments, shares, saves, avg_watch_time_pct, skip_rate_pct, engagement_rate_pct, save_rate_pct, content_score, boosted, created_at, updated_at, link, time, caption, follows, youtube_views, youtube_watch_time, youtube_avg_view_duration, youtube_ctr, kanban_task_id, facebook_post_id, instagram_media_id, youtube_video_id, assigned_to, scheduled_at, platform_post_id, linkedin_post_id, x_tweet_id, platform_metadata, is_trial, instagram_link, youtube_link, facebook_link, linkedin_link, youtube_published_at, youtube_duration_seconds, youtube_format, youtube_views_per_day, youtube_like_rate_pct, youtube_comment_rate_pct, metrics_synced_at, avg_watch_time_sec, ig_reach, ig_total_interactions, ig_profile_visits, youtube_likes, youtube_comments, youtube_shares, youtube_subscribers_gained, youtube_avg_view_pct, youtube_analytics_synced_at
)
SELECT
  id, client_id, platform, media_id, date, post_type, title, script, status, client_comments, client_approved, is_tracked, metric_override, source, views, likes, comments, shares, saves, avg_watch_time_pct, skip_rate_pct, engagement_rate_pct, save_rate_pct, content_score, boosted, created_at, updated_at, link, time, caption, follows, youtube_views, youtube_watch_time, youtube_avg_view_duration, youtube_ctr, kanban_task_id, facebook_post_id, instagram_media_id, youtube_video_id, assigned_to, scheduled_at, platform_post_id, linkedin_post_id, x_tweet_id, platform_metadata, is_trial, instagram_link, youtube_link, facebook_link, linkedin_link, youtube_published_at, youtube_duration_seconds, youtube_format, youtube_views_per_day, youtube_like_rate_pct, youtube_comment_rate_pct, metrics_synced_at, avg_watch_time_sec, ig_reach, ig_total_interactions, ig_profile_visits, youtube_likes, youtube_comments, youtube_shares, youtube_subscribers_gained, youtube_avg_view_pct, youtube_analytics_synced_at
FROM marketing_content_tracker;

DROP TABLE marketing_content_tracker;
ALTER TABLE marketing_content_tracker_new RENAME TO marketing_content_tracker;

CREATE INDEX IF NOT EXISTS idx_content_client ON marketing_content_tracker(client_id);
CREATE INDEX IF NOT EXISTS idx_content_platform ON marketing_content_tracker(platform);
CREATE INDEX IF NOT EXISTS idx_content_tracked ON marketing_content_tracker(is_tracked);
CREATE INDEX IF NOT EXISTS idx_content_kanban_task_id ON marketing_content_tracker(kanban_task_id);
CREATE INDEX IF NOT EXISTS idx_content_client_date ON marketing_content_tracker(client_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_content_facebook_post_id ON marketing_content_tracker(facebook_post_id);
CREATE INDEX IF NOT EXISTS idx_content_instagram_media_id ON marketing_content_tracker(instagram_media_id);
CREATE INDEX IF NOT EXISTS idx_content_youtube_video_id ON marketing_content_tracker(youtube_video_id);
CREATE INDEX IF NOT EXISTS idx_content_author ON marketing_content_tracker(client_id, platform, author);
