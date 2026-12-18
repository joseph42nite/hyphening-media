import db from '../../database.js';
import { executeClientAction } from './composioService.js';
import { extractYouTubeId } from './linkExtractor.js';

/**
 * Extract Instagram shortcode from post link URL
 * e.g., https://www.instagram.com/reel/DaiJZ_Qzb6N/ => 'DaiJZ_Qzb6N'
 */
function extractInstagramShortcode(link) {
  if (!link) return null;
  const match = link.match(/instagram\.com\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/i);
  return match ? match[1] : null;
}

/**
 * Fetch the full Instagram media list for a client (cached per sync run)
 */
const mediaListCache = new Map();
async function getClientMediaList(clientId) {
  if (mediaListCache.has(clientId)) return mediaListCache.get(clientId);
  try {
    const userMedia = await executeClientAction(clientId, 'INSTAGRAM_GET_IG_USER_MEDIA', {
      ig_user_id: 'me',
      fields: 'id,caption,media_type,permalink,shortcode,like_count,comments_count,timestamp',
      limit: 100 // the API's default is 25, which drops a busy account's older posts
    });
    const list = Array.isArray(userMedia?.data?.data) ? userMedia.data.data : [];
    mediaListCache.set(clientId, list);
    return list;
  } catch (e) {
    console.warn(`[METRIC-SYNC] Could not fetch IG media list for client #${clientId}:`, e.message);
    mediaListCache.set(clientId, []);
    return [];
  }
}

/**
 * A LinkedIn post: platform says so, or an unlabelled row whose only link is a
 * LinkedIn one. LinkedIn numbers are typed in by hand (Marketing > LinkedIn),
 * so these rows are never synced, and above all never treated as Instagram:
 * the ±2-day fallback below would otherwise hand them an IG post's figures.
 */
export function isLinkedInRow(item) {
  const platform = (item.platform || '').toLowerCase();
  if (platform) return platform.includes('linkedin');
  const hasLinkedIn = !!(item.linkedin_link || item.linkedin_post_id || /linkedin\.com/i.test(item.link || ''));
  const hasOther = !!(item.instagram_link || item.youtube_link || item.youtube_video_id || item.instagram_media_id
    || /instagram\.com|youtube\.com|youtu\.be/i.test(item.link || ''));
  return hasLinkedIn && !hasOther;
}

/**
 * Match a content tracker row to an Instagram media item.
 * Strategy: 1) Match by shortcode/link  2) Match by date proximity (±2 days)
 */
export function findMatchingMedia(item, mediaList) {
  if (isLinkedInRow(item)) return null;
  // The post can be in the main Link or in the IG field, which the form
  // fills when a row has a link per platform.
  const links = [item.link, item.instagram_link].filter(Boolean);

  for (const link of links) {
    // 1. Match by shortcode
    const shortcode = extractInstagramShortcode(link);
    if (shortcode) {
      const match = mediaList.find(m =>
        m.shortcode === shortcode || (m.permalink && m.permalink.includes(shortcode))
      );
      if (match) return match;
    }

    // 2. Match by link containing shortcode
    const match = mediaList.find(m => m.shortcode && link.includes(m.shortcode));
    if (match) return match;
  }

  // 3. Match by date proximity (±2 days) + post_type alignment
  if (item.date) {
    const itemDate = new Date(item.date);
    const postType = (item.post_type || '').toLowerCase();

    // Filter by media type alignment
    const candidates = mediaList.filter(m => {
      if (!m.timestamp) return false;
      const mediaDate = new Date(m.timestamp);
      const diffDays = Math.abs((mediaDate - itemDate) / (1000 * 60 * 60 * 24));
      if (diffDays > 2) return false;

      // Align post_type with media_type
      const mediaType = (m.media_type || '').toUpperCase();
      if (postType === 'reel' && mediaType !== 'VIDEO') return false;
      if (postType === 'carousel' && mediaType !== 'CAROUSEL_ALBUM') return false;
      if (postType === 'static' && mediaType !== 'IMAGE') return false;

      return true;
    });

    // Pick the closest by date
    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        const diffA = Math.abs(new Date(a.timestamp) - itemDate);
        const diffB = Math.abs(new Date(b.timestamp) - itemDate);
        return diffA - diffB;
      });
      return candidates[0];
    }
  }

  return null;
}

/**
 * How far back a sync run reaches, on both platforms. Roughly two months by
 * default: recent posts are the ones still moving and the ones anyone analyses,
 * and the roster is expected to grow, so each new client should cost a bounded
 * number of calls rather than a number that climbs with their back catalogue.
 *
 * Posts outside the window keep their stored figures. On Instagram they still
 * pick up likes and comments from the account feed, which is fetched once per
 * client regardless. The trade is that an older video's view count freezes —
 * YouTube in particular keeps earning views for months — so widen this if the
 * long tail matters more than the call budget.
 */
const SYNC_WINDOW_DAYS = parseInt(
  process.env.METRIC_SYNC_WINDOW_DAYS || process.env.METRIC_INSIGHTS_WINDOW_DAYS,
  10
) || 60;

function isWithinSyncWindow(item) {
  if (!item.date) return true; // undated posts can't be aged out — keep them live
  const ageDays = (Date.now() - new Date(item.date).getTime()) / (1000 * 60 * 60 * 24);
  return !Number.isFinite(ageDays) || ageDays <= SYNC_WINDOW_DAYS;
}

/**
 * Parse an ISO 8601 duration (PT1H2M41S) into seconds.
 */
function parseIsoDuration(iso) {
  const m = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso || '');
  if (!m) return null;
  const [, d, h, min, s] = m;
  return (+(d || 0)) * 86400 + (+(h || 0)) * 3600 + (+(min || 0)) * 60 + Math.round(+(s || 0));
}

/**
 * Short / Long / Live as YouTube itself classes the video (Analytics
 * creatorContentType), not guessed from length: Shorts run up to 3 minutes
 * since Oct 2024, so a length cut-off mislabels them. Until Analytics has the
 * video (2-3 days), a /shorts/ link is YouTube's own URL for a Short; anything
 * else stays blank until YouTube reports.
 */
const YT_CONTENT_TYPE_LABEL = { shorts: 'Short', videoOnDemand: 'Long', liveStream: 'Live' };
function youtubeFormatFor(analytics, item) {
  const fromYouTube = YT_CONTENT_TYPE_LABEL[analytics?.creatorContentType];
  if (fromYouTube) return fromYouTube;
  const link = `${item.youtube_link || ''} ${item.link || ''}`;
  return /youtube\.com\/shorts\//i.test(link) ? 'Short' : null;
}

/**
 * Views per day since publication. Raw view count mostly measures how long a
 * video has been up; this is what makes a 3-day-old video comparable to one
 * from last year.
 */
function viewsPerDay(views, publishedAt) {
  if (!publishedAt || !views) return null;
  const ageDays = (Date.now() - new Date(publishedAt).getTime()) / (1000 * 60 * 60 * 24);
  if (!Number.isFinite(ageDays) || ageDays <= 0) return null;
  return Math.round((views / Math.max(ageDays, 1)) * 10) / 10;
}

function ratePct(part, whole) {
  if (!whole) return null;
  return Math.round((part / whole) * 10000) / 100;
}

/**
 * Extract a YouTube video ID from a watch/shorts/youtu.be URL. Shared with the
 * create/update path so a link resolves to the same video in both places.
 */
const extractYouTubeVideoId = extractYouTubeId;

/**
 * YouTube Data API returns statistics as strings ("766"), so coerce carefully —
 * a legitimate "0" must not fall through to the stored value.
 */
function toCount(value, fallback = 0) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Fetch the connected channel's uploads for a client (cached per sync run)
 */
const ytVideoListCache = new Map();
async function getClientYouTubeVideos(clientId) {
  if (ytVideoListCache.has(clientId)) return ytVideoListCache.get(clientId);
  try {
    const res = await executeClientAction(clientId, 'YOUTUBE_LIST_CHANNEL_VIDEOS', {
      mine: true,
      maxResults: 50
    });
    const items = Array.isArray(res?.data?.items) ? res.data.items : [];
    const list = items
      .map(i => ({
        videoId: i.snippet?.resourceId?.videoId || null,
        title: i.snippet?.title || '',
        description: i.snippet?.description || '',
        publishedAt: i.snippet?.publishedAt || null
      }))
      .filter(v => v.videoId);
    ytVideoListCache.set(clientId, list);
    return list;
  } catch (e) {
    console.warn(`[METRIC-SYNC] Could not fetch YouTube video list for client #${clientId}:`, e.message);
    ytVideoListCache.set(clientId, []);
    return [];
  }
}

function normalizeTitle(t) {
  return (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Match a content tracker row to a channel upload.
 * Strategy: 1) Match by title  2) Match by publish date proximity (±2 days)
 */
function findMatchingYouTubeVideo(item, videos) {
  const title = normalizeTitle(item.title);
  if (title) {
    const match = videos.find(v => normalizeTitle(v.title) === title);
    if (match) return match;
  }

  if (item.date) {
    const itemDate = new Date(item.date);
    const candidates = videos.filter(v => {
      if (!v.publishedAt) return false;
      const diffDays = Math.abs((new Date(v.publishedAt) - itemDate) / (1000 * 60 * 60 * 24));
      return diffDays <= 2;
    });

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        const diffA = Math.abs(new Date(a.publishedAt) - itemDate);
        const diffB = Math.abs(new Date(b.publishedAt) - itemDate);
        return diffA - diffB;
      });
      return candidates[0];
    }
  }

  return null;
}

/**
 * True when the row points at a YouTube video, whatever its `platform` says.
 */
function hasYouTubeVideo(item) {
  return !!(item.youtube_video_id
    || extractYouTubeVideoId(item.youtube_link)
    || extractYouTubeVideoId(item.link));
}

/**
 * Resolve an item's video ID without spending an API call: stored ID first, then
 * the link columns, then the (already cached) channel upload feed.
 */
async function resolveYouTubeVideoId(item) {
  const stored = item.youtube_video_id
    || extractYouTubeVideoId(item.youtube_link)
    || extractYouTubeVideoId(item.link);
  if (stored) return { videoId: stored, matched: null };

  const matched = findMatchingYouTubeVideo(item, await getClientYouTubeVideos(item.client_id));
  return { videoId: matched?.videoId || null, matched };
}

/**
 * Look up video statistics, fetching in batches of 50 and memoising per client.
 *
 * YOUTUBE_GET_VIDEO_DETAILS_BATCH costs one Composio call whether it carries a
 * single ID or fifty, so a whole channel's back catalogue collapses into one or
 * two calls per run instead of one call per post.
 */
const YT_BATCH_SIZE = 50;
// A real YouTube video ID is 11 URL-safe characters. Anything else (old test
// rows hold IDs like "mock_post_…") is never sent: YouTube Analytics rejects
// a whole batch over one invalid ID.
const YT_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const ytStatsCache = new Map();
const ytStatsErrors = new Map();
async function primeYouTubeStats(clientId, videoIds) {
  let cache = ytStatsCache.get(clientId);
  if (!cache) {
    cache = new Map();
    ytStatsCache.set(clientId, cache);
  }

  const wanted = [...new Set(videoIds)].filter(id => id && !cache.has(id));
  for (const id of wanted.filter(id => !YT_VIDEO_ID.test(id))) cache.set(id, null);
  const missing = wanted.filter(id => YT_VIDEO_ID.test(id));
  for (let i = 0; i < missing.length; i += YT_BATCH_SIZE) {
    const chunk = missing.slice(i, i + YT_BATCH_SIZE);
    try {
      const res = await executeClientAction(clientId, 'YOUTUBE_GET_VIDEO_DETAILS_BATCH', {
        id: chunk,
        parts: ['snippet', 'statistics', 'contentDetails']
      });
      for (const video of (res?.data?.items || [])) {
        if (video?.id) cache.set(video.id, video);
      }
      // IDs YouTube did not return are deleted, private, or on another channel.
      // Cache the miss so later posts in the same run don't re-request them.
      for (const id of chunk) {
        if (!cache.has(id)) cache.set(id, null);
      }
    } catch (e) {
      console.warn(`[METRIC-SYNC] YouTube stats batch failed for client #${clientId}:`, e.message);
      ytStatsErrors.set(clientId, e.message);
      // A failed toolkit call — no connection, revoked auth — won't heal between
      // posts, so cache the miss rather than retrying it once per post.
      for (const id of chunk) {
        if (!cache.has(id)) cache.set(id, null);
      }
    }
  }

  return cache;
}

/**
 * YouTube Analytics per video: watch time, average view duration, average %
 * watched, shares and subscribers gained. These are YouTube's own figures; the
 * Data API used for views/likes/comments does not carry them.
 *
 * One YOUTUBE_QUERY_ANALYTICS call covers up to 200 videos (dimension=video,
 * filtered to the IDs). Analytics runs 2-3 days behind, so a video too new to
 * have a row is cached as null and its columns are left as they were.
 */
const YT_ANALYTICS_BATCH = 200;
const YT_ANALYTICS_METRICS = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'shares', 'subscribersGained'];
const ytAnalyticsCache = new Map();
async function primeYouTubeAnalytics(clientId, videoIds) {
  let cache = ytAnalyticsCache.get(clientId);
  if (!cache) {
    cache = new Map();
    ytAnalyticsCache.set(clientId, cache);
  }

  const wanted = [...new Set(videoIds)].filter(id => id && !cache.has(id));
  for (const id of wanted.filter(id => !YT_VIDEO_ID.test(id))) cache.set(id, null);
  const missing = wanted.filter(id => YT_VIDEO_ID.test(id));
  const endDate = new Date().toISOString().slice(0, 10);
  for (let i = 0; i < missing.length; i += YT_ANALYTICS_BATCH) {
    const chunk = missing.slice(i, i + YT_ANALYTICS_BATCH);
    try {
      const res = await executeClientAction(clientId, 'YOUTUBE_QUERY_ANALYTICS', {
        ids: 'channel==MINE',
        startDate: '2005-01-01',
        endDate,
        metrics: YT_ANALYTICS_METRICS.join(','),
        dimensions: 'video,creatorContentType',
        filters: `video==${chunk.join(',')}`,
        sort: '-views',
        maxResults: YT_ANALYTICS_BATCH
      });
      const data = res?.data || {};
      if (res?.successful === false && !data.rows) throw new Error(String(res.error || 'YouTube Analytics refused the request').slice(0, 200));
      if (data.http_error || data.error) throw new Error(String(data.http_error || data.error?.message || data.error).slice(0, 200));
      const headers = (data.columnHeaders || []).map(h => h.name);
      for (const row of (data.rows || [])) {
        const rec = Object.fromEntries(headers.map((h, idx) => [h, row[idx]]));
        // Sorted by views, so a video split across types keeps its main one.
        if (rec.video && !cache.get(rec.video)) cache.set(rec.video, rec);
      }
    } catch (e) {
      console.warn(`[METRIC-SYNC] YouTube Analytics failed for client #${clientId}:`, e.message);
    }
    for (const id of chunk) {
      if (!cache.has(id)) cache.set(id, null);
    }
  }

  return cache;
}

/** Seconds as YouTube shows a duration: "1:04", "12:30", "1:02:05". */
function formatDuration(totalSeconds) {
  const t = Math.round(totalSeconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * Resolve a YouTube video ID for the item and pull live statistics into `metrics`.
 * Returns the resolved video ID, or null if the post could not be matched.
 *
 * Views, likes and comments come from the YouTube Data API (live). Watch time,
 * average view duration, % watched, shares and subscribers gained come from
 * YouTube Analytics. Likes and comments go to youtube_likes/youtube_comments so
 * a reel cross-posted to Instagram keeps both platforms' figures. CTR is not
 * available per video from the API and stays as entered.
 */
async function syncYouTubeMetrics(item, metrics) {
  const { videoId } = await resolveYouTubeVideoId(item);
  if (!videoId) return null;

  const updateFields = {};
  if (videoId !== item.youtube_video_id) updateFields.youtube_video_id = videoId;
  if (!item.link) updateFields.link = `https://youtu.be/${videoId}`;

  // Already primed by the worker for batch runs; falls back to a chunk of one
  // when called from the single-post refresh endpoint.
  const statsCache = await primeYouTubeStats(item.client_id, [videoId]);
  const video = statsCache.get(videoId);
  if (!video) {
    const batchError = ytStatsErrors.get(item.client_id);
    throw new Error(batchError
      ? `YouTube stats unavailable for ${videoId} — ${batchError} (is YouTube connected for this client?)`
      : `Video ${videoId} not returned by YouTube (deleted, private, or on another channel)`);
  }

  const stats = video.statistics || {};
  metrics.youtube_views = toCount(stats.viewCount, metrics.youtube_views);
  metrics.youtube_likes = toCount(stats.likeCount, metrics.youtube_likes);
  metrics.youtube_comments = toCount(stats.commentCount, metrics.youtube_comments);

  // Performance context: age and length, so a video can be judged against its
  // own format and how long it has had to accumulate views.
  const publishedAt = video.snippet?.publishedAt || null;
  const durationSeconds = parseIsoDuration(video.contentDetails?.duration);

  updateFields.youtube_published_at = publishedAt;
  updateFields.youtube_duration_seconds = durationSeconds;
  updateFields.youtube_views_per_day = viewsPerDay(metrics.youtube_views, publishedAt);
  updateFields.youtube_like_rate_pct = ratePct(metrics.youtube_likes, metrics.youtube_views);
  updateFields.youtube_comment_rate_pct = ratePct(metrics.youtube_comments, metrics.youtube_views);

  const analytics = (await primeYouTubeAnalytics(item.client_id, [videoId])).get(videoId);
  updateFields.youtube_format = youtubeFormatFor(analytics, item);
  if (analytics) {
    if (Number.isFinite(analytics.estimatedMinutesWatched)) {
      updateFields.youtube_watch_time = Math.round((analytics.estimatedMinutesWatched / 60) * 100) / 100;
    }
    if (Number.isFinite(analytics.averageViewDuration)) {
      updateFields.youtube_avg_view_duration = formatDuration(analytics.averageViewDuration);
    }
    if (Number.isFinite(analytics.averageViewPercentage)) {
      updateFields.youtube_avg_view_pct = Math.round(analytics.averageViewPercentage * 100) / 100;
    }
    if (Number.isFinite(analytics.shares)) updateFields.youtube_shares = analytics.shares;
    if (Number.isFinite(analytics.subscribersGained)) updateFields.youtube_subscribers_gained = analytics.subscribersGained;
    updateFields.youtube_analytics_synced_at = new Date().toISOString();
  }

  if (!item.title && video.snippet?.title) {
    updateFields.title = video.snippet.title;
  }
  if (!item.caption && video.snippet?.description) {
    updateFields.caption = video.snippet.description;
  }

  if (Object.keys(updateFields).length > 0) {
    const setClauses = Object.keys(updateFields).map(k => `${k} = ?`).join(', ');
    db.prepare(`UPDATE marketing_content_tracker SET ${setClauses} WHERE id = ?`)
      .run(...Object.values(updateFields), item.id);
  }

  return videoId;
}

/**
 * Instagram media insights by post type, as Instagram accepts them (checked
 * against the live API, Nov 2026): every type takes the universal set; reels
 * add watch time and skip rate; carousels and single posts add follows and
 * profile visits, which Instagram refuses for reels. "impressions" was retired
 * in favour of views and is not requested.
 */
const IG_UNIVERSAL_METRICS = ['views', 'reach', 'likes', 'comments', 'saved', 'shares', 'total_interactions'];
export function instagramMetricsFor(postType) {
  const t = (postType || '').toLowerCase();
  if (t === 'story') return ['views', 'reach', 'shares', 'total_interactions', 'follows', 'profile_visits'];
  if (['carousel', 'static', 'post', 'image', 'photo'].includes(t)) {
    return [...IG_UNIVERSAL_METRICS, 'follows', 'profile_visits'];
  }
  return [...IG_UNIVERSAL_METRICS, 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'reels_skip_rate'];
}

/**
 * Composio returns a refused request (e.g. a metric this media type does not
 * support) as { successful: false, error } rather than throwing; turn that
 * into an error so the fallbacks run.
 */
async function fetchIgInsights(clientId, mediaId, metric) {
  const res = await executeClientAction(clientId, 'INSTAGRAM_GET_IG_MEDIA_INSIGHTS', { ig_media_id: mediaId, metric });
  if (res?.successful === false || (res?.error && !Array.isArray(res?.data?.data))) {
    throw new Error(String(res.error || res?.data?.message || 'Instagram refused the request').slice(0, 300));
  }
  return res;
}

/**
 * Copy Instagram's figures into the row. Only metrics Instagram returned are
 * written; anything it left out keeps its stored value. Nothing is derived:
 * watch time arrives in milliseconds and is stored in seconds, skip rate is a
 * percentage as given.
 */
export function applyInstagramInsights(res, metrics, extra) {
  const list = res?.data?.data || res?.data || [];
  if (!Array.isArray(list)) return;
  for (const m of list) {
    const v = m.values?.[0]?.value;
    if (typeof v !== 'number') continue;
    switch (m.name) {
      case 'views': metrics.views = v; break;
      case 'likes': metrics.likes = v; break;
      case 'comments': metrics.comments = v; break;
      case 'saved': metrics.saves = v; break;
      case 'shares': metrics.shares = v; break;
      case 'reach': extra.ig_reach = v; break;
      case 'total_interactions': extra.ig_total_interactions = v; break;
      case 'profile_visits': extra.ig_profile_visits = v; break;
      case 'follows': extra.follows = v; break;
      case 'ig_reels_avg_watch_time': if (v > 0) metrics.avg_watch_time_sec = Math.round((v / 1000) * 100) / 100; break;
      case 'reels_skip_rate': metrics.skip_rate_pct = v; break;
    }
  }
}

/**
 * Fetch and sync metrics for a single post item
 */
export async function syncSingleContentMetrics(contentId, { bulk = false } = {}) {
  const item = db.prepare(`
    SELECT t.*, c.composio_entity_id
    FROM marketing_content_tracker t
    JOIN crm_clients c ON t.client_id = c.id
    WHERE t.id = ?
  `).get(contentId);

  if (!item) {
    throw new Error(`Content item #${contentId} not found`);
  }

  // Hand-entered; nothing to fetch, and the stored numbers must stay as typed.
  if (isLinkedInRow(item)) return { skipped: 'linkedin' };

  let numericMediaId = item.instagram_media_id || item.platform_post_id;
  const platform = (item.platform || 'instagram').toLowerCase();
  // `platform` names the primary channel, but Shorts are routinely logged as
  // platform=instagram/post_type=Reel with the YouTube URL in `link` — the same
  // cut posted to both. Route on the links present, not on the label, or every
  // cross-posted Short goes unsynced.
  const isYouTubePrimary = platform.includes('youtube') || platform.includes('shorts');
  const isYouTube = isYouTubePrimary || hasYouTubeVideo(item);
  const isInstagram = platform.includes('instagram') || platform.includes('meta');
  let metrics = {
    views: item.views || 0,
    youtube_views: item.youtube_views || 0,
    likes: item.likes || 0,
    comments: item.comments || 0,
    shares: item.shares || 0,
    saves: item.saves || 0,
    youtube_likes: item.youtube_likes || 0,
    youtube_comments: item.youtube_comments || 0
  };
  // Instagram-only extras, written only when Instagram returned them.
  const igExtra = {};
  let youtubeSynced = false;

  // Single-post refreshes are deliberate — an operator asked for this row — so
  // they bypass the window. Only the sweep is bounded by it.
  const withinWindow = isWithinSyncWindow(item);

  if (process.env.COMPOSIO_API_KEY && isYouTube && (withinWindow || !bulk)) {
    try {
      youtubeSynced = !!(await syncYouTubeMetrics(item, metrics));
      if (!youtubeSynced) {
        console.warn(`[METRIC-SYNC] No YouTube video matched for post #${contentId} — add a link or title to match on.`);
      }
    } catch (err) {
      console.error(`[METRIC-SYNC] YouTube metric fetch failed for content #${contentId}:`, err.message);
    }
  }

  if (process.env.COMPOSIO_API_KEY && isInstagram) {
    try {
      // 1. Resolve numeric Graph API media ID if we don't have a valid one
      if (!numericMediaId || !/^\d+$/.test(numericMediaId)) {
        const mediaList = await getClientMediaList(item.client_id);
        const matched = findMatchingMedia(item, mediaList);

        if (matched) {
          numericMediaId = matched.id;
          metrics.likes = matched.like_count || metrics.likes;
          metrics.comments = matched.comments_count || metrics.comments;

          // Store resolved ID, link, and posting time back in database
          const updateFields = { instagram_media_id: numericMediaId };
          if (!item.link && matched.permalink) {
            updateFields.link = matched.permalink;
          }
          if (!item.time && matched.timestamp) {
            // Convert UTC timestamp to IST (UTC+5:30) and format as HH:MM
            const postDate = new Date(matched.timestamp);
            const istOffset = 5.5 * 60 * 60 * 1000;
            const istDate = new Date(postDate.getTime() + istOffset);
            const hours = String(istDate.getUTCHours()).padStart(2, '0');
            const minutes = String(istDate.getUTCMinutes()).padStart(2, '0');
            updateFields.time = `${hours}:${minutes}`;
          }
          if (!item.caption && matched.caption) {
            updateFields.caption = matched.caption;
          }
          const setClauses = Object.keys(updateFields).map(k => `${k} = ?`).join(', ');
          db.prepare(`UPDATE marketing_content_tracker SET ${setClauses} WHERE id = ?`)
            .run(...Object.values(updateFields), contentId);
        }
      }

      // 2. Fetch live insights via INSTAGRAM_GET_IG_MEDIA_INSIGHTS. The sweep
      //    filters out-of-window rows before they get here, so anything that
      //    reaches this point is meant to hit the API.
      if (numericMediaId && /^\d+$/.test(numericMediaId)) {
        try {
          const metricsToFetch = instagramMetricsFor(item.post_type);
          const fetchInsights = metric => fetchIgInsights(item.client_id, numericMediaId, metric);

          let insightsRes;
          try {
            insightsRes = await fetchInsights(metricsToFetch);
          } catch (e) {
            // reels_skip_rate is newer than the other reel metrics; if Instagram
            // refuses it for this reel, still take everything else.
            if (!metricsToFetch.includes('reels_skip_rate')) throw e;
            console.warn(`[METRIC-SYNC] Skip rate unavailable for post #${contentId}, retrying without it:`, e.message);
            insightsRes = await fetchInsights(metricsToFetch.filter(m => m !== 'reels_skip_rate'));
          }

          applyInstagramInsights(insightsRes, metrics, igExtra);
        } catch (e) {
          console.warn(`[METRIC-SYNC] Insights fetch failed for post #${contentId}:`, e.message);
          // If the error was a media type mismatch or invalid parameter, retry with minimal safe metrics
          try {
            const fallbackRes = await fetchIgInsights(item.client_id, numericMediaId, IG_UNIVERSAL_METRICS);
            applyInstagramInsights(fallbackRes, metrics, igExtra);
          } catch (fallbackErr) {
            // Clear invalid media ID so it re-resolves on next sync
            db.prepare('UPDATE marketing_content_tracker SET instagram_media_id = NULL WHERE id = ?').run(contentId);
          }
        }
      }
    } catch (err) {
      console.error(`[METRIC-SYNC] Live metric fetch failed for content #${contentId}:`, err.message);
    }
  }

  // YouTube view counts live in youtube_views; reports sum `views + youtube_views`,
  // so leaving a stale `views` on a YouTube-only row would double-count it. A
  // cross-posted row keeps both: `views` is its Instagram figure, earned
  // separately, and zeroing it here would delete real data.
  if (youtubeSynced && isYouTubePrimary) metrics.views = 0;

  // Calculate engagement rate, save rate & content score against the channel the
  // post actually belongs to.
  // These ratios are for the internal tracker only; the client portal shows
  // platform figures alone.
  const effectiveViews = isYouTubePrimary ? metrics.youtube_views : metrics.views;
  const likesFor = isYouTubePrimary ? metrics.youtube_likes : metrics.likes;
  const commentsFor = isYouTubePrimary ? metrics.youtube_comments : metrics.comments;
  const viewsVal = Math.max(effectiveViews, 1);
  const totalEngagements = likesFor + commentsFor + metrics.shares + metrics.saves;
  const engagementRatePct = Math.round((totalEngagements / viewsVal) * 10000) / 100;
  const saveRatePct = Math.round((metrics.saves / viewsVal) * 10000) / 100;
  const contentScore = Math.round(effectiveViews * 0.1 + likesFor * 0.5 + commentsFor * 1.5 + metrics.shares * 2.0 + metrics.saves * 2.0);

  // Instagram's own figures when it gave them, otherwise whatever the row held.
  // Skip rate is never worked out here: it is Instagram's reels_skip_rate or
  // a value someone typed in.
  const avgWatchTimeSec = metrics.avg_watch_time_sec ?? item.avg_watch_time_sec ?? null;
  const skipRatePct = metrics.skip_rate_pct ?? item.skip_rate_pct ?? null;
  const avgWatchTimePct = item.avg_watch_time_pct ?? null;
  const boostedVal = item.boosted ? item.boosted : 'No';

  db.prepare(`
    UPDATE marketing_content_tracker
    SET views = ?, youtube_views = ?, likes = ?, comments = ?, shares = ?, saves = ?,
        youtube_likes = ?, youtube_comments = ?,
        avg_watch_time_sec = ?, skip_rate_pct = ?, boosted = ?,
        engagement_rate_pct = ?, save_rate_pct = ?, content_score = ?,
        metrics_synced_at = datetime('now')
    WHERE id = ?
  `).run(
    metrics.views,
    metrics.youtube_views,
    metrics.likes,
    metrics.comments,
    metrics.shares,
    metrics.saves,
    metrics.youtube_likes,
    metrics.youtube_comments,
    avgWatchTimeSec,
    skipRatePct,
    boostedVal,
    engagementRatePct,
    saveRatePct,
    contentScore,
    contentId
  );

  if (Object.keys(igExtra).length > 0) {
    const setClauses = Object.keys(igExtra).map(k => `${k} = ?`).join(', ');
    db.prepare(`UPDATE marketing_content_tracker SET ${setClauses} WHERE id = ?`)
      .run(...Object.values(igExtra), contentId);
  }

  return {
    ...metrics,
    avg_watch_time_pct: avgWatchTimePct,
    avg_watch_time_sec: avgWatchTimeSec,
    skip_rate_pct: skipRatePct,
    boosted: boostedVal,
    engagement_rate_pct: engagementRatePct,
    save_rate_pct: saveRatePct,
    content_score: contentScore
  };
}

/**
 * Resolve every YouTube post's video ID up front so their statistics can be
 * pulled 50 at a time, rather than one Composio call per post inside the loop.
 */
async function prefetchYouTubeStats(items) {
  const byClient = new Map();
  for (const item of items) {
    if (isLinkedInRow(item)) continue;
    const platform = (item.platform || '').toLowerCase();
    const isYt = platform.includes('youtube') || platform.includes('shorts') || hasYouTubeVideo(item);
    if (!isYt || !(isWithinSyncWindow(item) || !item.metrics_synced_at)) continue;
    if (!byClient.has(item.client_id)) byClient.set(item.client_id, []);
    byClient.get(item.client_id).push(item);
  }

  for (const [clientId, clientItems] of byClient) {
    const videoIds = [];
    for (const item of clientItems) {
      const { videoId } = await resolveYouTubeVideoId(item);
      if (videoId) videoIds.push(videoId);
    }
    if (videoIds.length > 0) {
      await primeYouTubeStats(clientId, videoIds);
      await primeYouTubeAnalytics(clientId, videoIds);
      console.log(`[METRIC-SYNC] Primed ${videoIds.length} YouTube video(s) for client #${clientId} in ${Math.ceil(videoIds.length / YT_BATCH_SIZE)} call(s).`);
    }
  }
}

/**
 * Refresh metrics for posted items — including those without links.
 * Fetches each client's IG feed / YouTube uploads once and auto-matches by
 * shortcode, title or date.
 *
 * @param {object} [options]
 * @param {number} [options.clientId] Restrict the run to a single client. The
 *   nightly cron omits it; the dashboard button passes the selected client so
 *   the request returns in seconds instead of walking every account.
 * @returns {Promise<object>} Summary for the caller to display.
 */
export async function runMetricSyncWorker({ clientId = null } = {}) {
  const summary = {
    total: 0, synced: 0, failed: 0, skippedStale: 0, skippedLinkedIn: 0, youtube: 0, instagram: 0,
    windowDays: SYNC_WINDOW_DAYS,
    startedAt: new Date().toISOString(), finishedAt: null
  };

  try {
    // Clear caches at start of each run
    mediaListCache.clear();
    ytVideoListCache.clear();
    ytStatsCache.clear();
    ytStatsErrors.clear();
    ytAnalyticsCache.clear();

    // Sync ALL posted items, not just those with links
    const itemsToRefresh = db.prepare(`
      SELECT id, client_id, date, title, platform, link, youtube_link, youtube_video_id, metrics_synced_at,
             instagram_link, instagram_media_id, linkedin_link, linkedin_post_id
      FROM marketing_content_tracker
      WHERE status = 'Posted' ${clientId ? 'AND client_id = ?' : ''}
    `).all(...(clientId ? [clientId] : []));

    summary.total = itemsToRefresh.length;
    if (itemsToRefresh.length === 0) {
      summary.finishedAt = new Date().toISOString();
      return summary;
    }

    const scope = clientId ? `client #${clientId}` : 'all clients';
    console.log(`[METRIC-SYNC] Syncing live metrics for ${itemsToRefresh.length} posted item(s), ${scope} (Composio Free Tier Safe)...`);
    if (process.env.COMPOSIO_API_KEY) {
      await prefetchYouTubeStats(itemsToRefresh);
    }

    for (const row of itemsToRefresh) {
      if (isLinkedInRow(row)) {
        summary.skippedLinkedIn++;
        continue;
      }
      const platform = (row.platform || '').toLowerCase();
      const isYt = platform.includes('youtube') || platform.includes('shorts') || hasYouTubeVideo(row);
      // A row that has never been fetched gets one pass whatever its date —
      // otherwise anything entered late would fall outside the window on first
      // sight and stay blank forever. After that the window governs refreshes:
      // recomputing an old row would only rewrite the values it already holds.
      const inWindow = isWithinSyncWindow(row) || !row.metrics_synced_at;

      if (!inWindow) {
        summary.skippedStale++;
        continue;
      }

      try {
        await syncSingleContentMetrics(row.id, { bulk: true });
        summary.synced++;
        if (isYt) summary.youtube++; else summary.instagram++;
        // 300ms rate-limit pause between posts that actually reach the API.
        await new Promise(res => setTimeout(res, 300));
      } catch (err) {
        summary.failed++;
        console.warn(`[METRIC-SYNC] Skipped post #${row.id}:`, err.message);
      }
    }

    summary.finishedAt = new Date().toISOString();
    console.log(`[METRIC-SYNC] ✓ Live metrics sync complete — ${summary.synced} synced, ${summary.failed} failed.`);
    return summary;
  } catch (err) {
    console.error('[METRIC-SYNC] Error running metric sync worker:', err.message);
    summary.finishedAt = new Date().toISOString();
    summary.error = err.message;
    return summary;
  }
}

export default {
  syncSingleContentMetrics,
  runMetricSyncWorker
};
