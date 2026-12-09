import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isStreamTitleBlocked, getBlockedTitleSqlClause } from '../config/streamFilters.ts';
import { getPool, executeQuery, getCachedResponse, setCachedResponse } from '../utils/serverDb.ts';
import { calculateStreamEngagement } from '../utils/engagement.ts';

const OCT_2026_CUTOFF = '2026-10-01 00:00:00';

function cleanEternalTitle(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function areTitlesSameShow(t1: string, t2: string): boolean {
  if (t1 === t2) return true;
  const c1 = cleanEternalTitle(t1);
  const c2 = cleanEternalTitle(t2);
  if (c1 === c2) return true;

  const stopWords = new Set([
    'en', 'vivo', 'radio', 'play', 'fm', 'con', 'del', 'los', 'las', 'por', 'para',
    'la', 'el', 'de', 'y', 'al', 'un', 'una', 'directo', 'online', 'hd'
  ]);

  const words1 = c1.split(' ').filter(w => w.length > 2 && !stopWords.has(w));
  const words2 = c2.split(' ').filter(w => w.length > 2 && !stopWords.has(w));

  if (words1.length === 0 || words2.length === 0) return false;

  const set1 = new Set(words1);
  const set2 = new Set(words2);

  let common = 0;
  for (const w of set1) {
    if (set2.has(w)) common++;
  }

  const minWords = Math.min(set1.size, set2.size);
  const containment = common / minWords;
  const union = new Set([...set1, ...set2]).size;
  const jaccard = common / union;

  if (containment >= 0.70 && common >= 2) return true;
  if (jaccard >= 0.55 && common >= 2) return true;

  return false;
}

function clusterEternalTitleGroups(rawGroups: any[]): any[] {
  const sorted = [...rawGroups].sort(
    (a, b) => new Date(b.end_time).getTime() - new Date(a.end_time).getTime()
  );

  const clusters: any[] = [];

  for (const group of sorted) {
    let merged = false;
    for (const cluster of clusters) {
      if (
        cluster.video_id === group.video_id &&
        areTitlesSameShow(cluster.video_title, group.video_title)
      ) {
        const tClusterStart = new Date(cluster.start_time).getTime();
        const tGroupEnd = new Date(group.end_time).getTime();
        const gapHours = Math.abs(tClusterStart - tGroupEnd) / (1000 * 3600);

        if (gapHours <= 3) {
          cluster.start_time = new Date(
            Math.min(new Date(cluster.start_time).getTime(), new Date(group.start_time).getTime())
          ).toISOString();
          cluster.end_time = new Date(
            Math.max(new Date(cluster.end_time).getTime(), new Date(group.end_time).getTime())
          ).toISOString();
          cluster.max_viewers = Math.max(cluster.max_viewers, group.max_viewers);
          cluster.min_likes = Math.min(cluster.min_likes, group.min_likes);
          cluster.max_likes = Math.max(cluster.max_likes, group.max_likes);
          cluster.likes_delta = Math.max(0, cluster.max_likes - cluster.min_likes);
          cluster.min_comments = Math.min(cluster.min_comments, group.min_comments);
          cluster.max_comments = Math.max(cluster.max_comments, group.max_comments);
          cluster.comm_delta = Math.max(0, cluster.max_comments - cluster.min_comments);
          cluster.min_authors = Math.min(cluster.min_authors ?? 0, group.min_authors ?? 0);
          cluster.max_authors = Math.max(cluster.max_authors ?? 0, group.max_authors ?? 0);
          cluster.authors_delta = Math.max(0, cluster.max_authors - cluster.min_authors);
          cluster.point_count += group.point_count;

          if (group.video_title.length > cluster.video_title.length) {
            cluster.video_title = group.video_title;
          }
          if (!cluster.titles.includes(group.video_title)) {
            cluster.titles.push(group.video_title);
          }
          merged = true;
          break;
        }
      }
    }

    if (!merged) {
      clusters.push({
        ...group,
        titles: [group.video_title],
      });
    }
  }

  return clusters;
}

/**
 * Chains cumulative metrics (likes and comments) across sequential shows within each video_id.
 * For the first show of a video_id: baseline is the first measurement of that video_id.
 * For any subsequent show i >= 1: baseline is the LAST measurement of the previous show (L_end,i-1).
 * Telescoping sum property:
 * Sum(Likes_delta_i) = Sum(L_end,i - L_end,i-1) = Max likes for that video_id.
 */
function chainEternalTitleDeltas(groups: any[]): any[] {
  if (!groups || groups.length === 0) return groups;

  const byVideoId = new Map<string, any[]>();
  for (const g of groups) {
    const vid = g.video_id || 'unknown';
    if (!byVideoId.has(vid)) {
      byVideoId.set(vid, []);
    }
    byVideoId.get(vid)!.push(g);
  }

  for (const [, videoGroups] of byVideoId.entries()) {
    videoGroups.sort(
      (a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
    );

    let prevLastLikes: number | null = null;
    let prevLastComments: number | null = null;
    let prevLastAuthors: number | null = null;

    for (let i = 0; i < videoGroups.length; i++) {
      const g = videoGroups[i];
      const curMaxLikes = Number(g.max_likes || 0);
      const curMinLikes = Number(g.min_likes || 0);
      const curMaxComm = Number(g.max_comments || 0);
      const curMinComm = Number(g.min_comments || 0);
      const curMaxAuth = Number(g.max_authors || 0);
      const curMinAuth = Number(g.min_authors || 0);

      let baselineLikes: number;
      if (i === 0 || prevLastLikes === null) {
        baselineLikes = curMinLikes;
      } else {
        baselineLikes = curMaxLikes >= prevLastLikes ? prevLastLikes : curMinLikes;
      }

      let baselineComments: number;
      if (i === 0 || prevLastComments === null) {
        baselineComments = curMinComm;
      } else {
        baselineComments = curMaxComm >= prevLastComments ? prevLastComments : curMinComm;
      }

      let baselineAuthors: number;
      if (i === 0 || prevLastAuthors === null) {
        baselineAuthors = curMinAuth;
      } else {
        baselineAuthors = curMaxAuth >= prevLastAuthors ? prevLastAuthors : curMinAuth;
      }

      g.baseline_likes = baselineLikes;
      g.baseline_comments = baselineComments;
      g.baseline_authors = baselineAuthors;
      g.likes_delta = Math.max(0, curMaxLikes - baselineLikes);
      g.comm_delta = Math.max(0, curMaxComm - baselineComments);
      g.authors_delta = Math.max(0, curMaxAuth - baselineAuthors);

      prevLastLikes = curMaxLikes;
      prevLastComments = curMaxComm;
      prevLastAuthors = curMaxAuth;
    }
  }

  return groups;
}

async function enrichEternalStreams(streams: any[]) {
  if (!streams || streams.length === 0) return;
  const eternalStreams = streams.filter((s: any) => s.type === 'eternal');
  if (eternalStreams.length === 0) return;

  const channelIds = [...new Set(eternalStreams.map((s: any) => s.channel_id).filter(Boolean))];
  if (channelIds.length === 0) return;

  try {
    const titleGroupsRes: any = await executeQuery(
      `SELECT video_title,
              video_id,
              channel_id,
              MIN(scrape_date) AS start_time,
              MAX(scrape_date) AS end_time,
              MAX(concurrent_viewers) AS max_viewers,
              AVG(concurrent_viewers)::int AS avg_viewers,
              MIN(likes) AS min_likes,
              MAX(likes) AS max_likes,
              MIN(comments_count) AS min_comments,
              MAX(comments_count) AS max_comments,
              COUNT(*) AS point_count
       FROM public.minute
       WHERE channel_id = ANY($1) 
         AND scrape_date >= '${OCT_2026_CUTOFF}'
         AND video_title IS NOT NULL AND video_title <> ''
       GROUP BY video_title, video_id, channel_id
       ORDER BY MAX(scrape_date) DESC`,
      [channelIds]
    );

    const channelRawMap = new Map<string, any[]>();
    for (const row of titleGroupsRes.rows || []) {
      if (!channelRawMap.has(row.channel_id)) {
        channelRawMap.set(row.channel_id, []);
      }
      const maxLikes = Number(row.max_likes || 0);
      const minLikes = Number(row.min_likes || 0);
      const maxComm = Number(row.max_comments || 0);
      const minComm = Number(row.min_comments || 0);

      channelRawMap.get(row.channel_id)!.push({
        video_title: row.video_title,
        video_id: row.video_id,
        channel_id: row.channel_id,
        start_time: row.start_time,
        end_time: row.end_time,
        max_viewers: Number(row.max_viewers || 0),
        avg_viewers: Number(row.avg_viewers || 0),
        min_likes: minLikes,
        max_likes: maxLikes,
        likes_delta: Math.max(0, maxLikes - minLikes),
        min_comments: minComm,
        max_comments: maxComm,
        comm_delta: Math.max(0, maxComm - minComm),
        point_count: Number(row.point_count || 0),
      });
    }

    const channelSessionsMap = new Map<string, any[]>();
    for (const [chId, rawGroups] of channelRawMap.entries()) {
      const clustered = clusterEternalTitleGroups(rawGroups);
      const chained = chainEternalTitleDeltas(clustered);
      chained.sort(
        (a, b) => new Date(b.end_time).getTime() - new Date(a.end_time).getTime()
      );
      channelSessionsMap.set(chId, chained);
    }

    for (const stream of eternalStreams) {
      const sessions = channelSessionsMap.get(stream.channel_id);
      if (sessions && sessions.length > 0) {
        if (stream.live === 'live') {
          const currentSession = sessions[0];
          stream.current_likes = currentSession.likes_delta;
          stream.comments_count = currentSession.comm_delta;
          if (currentSession.video_title) {
            stream.video_title = currentSession.video_title;
          }
          if (currentSession.start_time) {
            stream.start_date = currentSession.start_time;
          }
        } else {
          const matched = sessions.find((s: any) =>
            areTitlesSameShow(s.video_title, stream.video_title)
          );
          if (matched) {
            stream.current_likes = matched.likes_delta;
            stream.comments_count = matched.comm_delta;
            if (matched.video_title) {
              stream.video_title = matched.video_title;
            }
            if (matched.start_time) {
              stream.start_date = matched.start_time;
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('Error enriching eternal streams in /api/streams ranking:', err);
  }
}

function formatEternalStreamTitle(dateVal?: string | Date | null): string {
  if (!dateVal) return 'Transmisión completa';
  let isoStr = '';
  if (dateVal instanceof Date) {
    isoStr = dateVal.toISOString();
  } else {
    isoStr = String(dateVal).trim();
  }
  const match = isoStr.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (match) {
    const [, y, m, d] = match;
    const dateObj = new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10));
    const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const dayName = !isNaN(dateObj.getTime()) ? dayNames[dateObj.getDay()] : '';
    const dateFormatted = `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}`;
    return dayName
      ? `Transmisión completa - ${dayName} ${dateFormatted}`
      : `Transmisión completa - ${dateFormatted}`;
  }
  return 'Transmisión completa';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const p = getPool();
  if (!p) {
    return res.status(200).json({
      success: false,
      configured: false,
      error: 'Base de datos no configurada en Vercel.',
      streams: [],
    });
  }

  const tagParam = (req.query.tag as string | undefined)?.toLowerCase().trim();
  let tag = '';
  if (tagParam && tagParam !== 'all') {
    tag = tagParam.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  const rawSearch = (((req.query.q || req.query.search || '') as string) || '').trim();
  // Strip enclosing quotes like "la trinchera" or 'la trinchera'
  const searchParam = rawSearch.replace(/^["'«»“”„]+|["'«»“”„]+$/g, '').trim();
  const sortParamReq = (((req.query.sort || '') as string) || 'engagement').toLowerCase();

  const cached = getCachedResponse(`api:streams:v5:7bdays:${tag || 'all'}:${searchParam}:${sortParamReq}`);
  if (cached) {
    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    return res.status(200).json(cached);
  }

  try {
    // 1. Standard channels: Query individual streams from public.live (last 7 business days)
    const standardParams: any[] = [];
    let paramIndex = 1;

    let standardQuery = `
      WITH last_7_business_days AS (
        SELECT DISTINCT scrape_date::date AS bday
        FROM public.live
        WHERE scrape_date >= '${OCT_2026_CUTOFF}'
          AND GREATEST(COALESCE(concurrent_viewers, 0), COALESCE(old_viewers, 0)) > 0
          AND EXTRACT(ISODOW FROM scrape_date) BETWEEN 1 AND 5
        ORDER BY bday DESC
        LIMIT 7
      )
      SELECT 
        sub.video_id, sub.channel_id, 
        GREATEST(sub.concurrent_viewers, sub.old_viewers, 0)::int AS concurrent_viewers,
        sub.old_viewers,
        COALESCE(NULLIF(v_avg.avg_viewers, 0), sub.old_viewers, sub.concurrent_viewers, 0)::int AS avg_viewers,
        sub.current_likes, sub.old_likes, sub.scrape_date, sub.start_date, sub.actual_start, sub.live,
        sub.video_title,
        c.channel, c.channel_name, c.description, c.subs, c.thumb, c.tags, c.twitter, c.type,
        COALESCE(comm.comments_count, 0)::int as comments_count,
        COALESCE(comm.unique_commentators, 0)::int as unique_commentators,
        CASE
          WHEN COALESCE(comm.unique_commentators, 0) >= COALESCE(NULLIF(v_avg.avg_viewers, 0), sub.old_viewers, sub.concurrent_viewers, 0)
               AND COALESCE(v_avg.pt_chatters_ratio, 0) > 0
            THEN v_avg.pt_chatters_ratio
          WHEN COALESCE(NULLIF(v_avg.avg_viewers, 0), sub.old_viewers, sub.concurrent_viewers, 0) > 0
            THEN ROUND(LEAST(1.0, COALESCE(comm.unique_commentators, 0)::numeric / COALESCE(NULLIF(v_avg.avg_viewers, 0), sub.old_viewers, sub.concurrent_viewers, 1)), 4)
          ELSE 0
        END::numeric as chatters_per_viewer,
        0::numeric as superchats_total,
        0::int as superchats_count
      FROM (
        SELECT DISTINCT ON (video_id)
          video_id, channel_id, concurrent_viewers, old_viewers,
          current_likes, old_likes, scrape_date, start_date, actual_start, live,
          COALESCE(video_title, '') AS video_title
        FROM public.live
        WHERE scrape_date >= COALESCE((SELECT MIN(bday)::timestamp FROM last_7_business_days), '${OCT_2026_CUTOFF}'::timestamp)
          AND scrape_date::date IN (SELECT bday FROM last_7_business_days)
          ${getBlockedTitleSqlClause('video_title')}
        ${!searchParam ? 'AND GREATEST(COALESCE(concurrent_viewers, 0), COALESCE(old_viewers, 0)) > 0' : ''}
        ORDER BY video_id, (CASE WHEN video_title IS NOT NULL AND video_title <> '' THEN 1 ELSE 0 END) DESC, GREATEST(COALESCE(concurrent_viewers, 0), COALESCE(old_viewers, 0)) DESC
      ) sub
      JOIN public.channels c ON sub.channel_id = c.channel_id
      LEFT JOIN LATERAL (
        -- Promedio simple previo (comentado):
        -- SELECT COALESCE(ROUND(AVG(m.concurrent_viewers)), 0)::int as avg_viewers
        -- FROM public.minute m 
        -- WHERE m.video_id = sub.video_id AND m.concurrent_viewers > 0
        --   AND m.scrape_date >= '${OCT_2026_CUTOFF}'
        -- Promedio con umbral sobre el pico (descarta placa previa / arranque en 0 < 20% del pico):
        WITH m_pts AS (
          SELECT m.concurrent_viewers,
                 m.authors_count,
                 MAX(m.concurrent_viewers) OVER () AS peak_viewers
          FROM public.minute m 
          WHERE m.video_id = sub.video_id AND m.concurrent_viewers > 0
            AND m.scrape_date >= '${OCT_2026_CUTOFF}'
        )
        SELECT COALESCE(
          ROUND(AVG(CASE WHEN concurrent_viewers >= (peak_viewers * 0.20) THEN concurrent_viewers END)),
          ROUND(AVG(concurrent_viewers)),
          0
        )::int AS avg_viewers,
        COALESCE(
          ROUND(AVG(CASE WHEN concurrent_viewers > 0 AND authors_count IS NOT NULL THEN LEAST(1.0, authors_count::numeric / concurrent_viewers) END), 4),
          0
        )::numeric AS pt_chatters_ratio
        FROM m_pts
      ) v_avg ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(m.comments_count, 0) as comments_count,
               COALESCE(m.authors_count, 0) as unique_commentators
        FROM public.minute m 
        WHERE m.video_id = sub.video_id 
          AND m.scrape_date >= '${OCT_2026_CUTOFF}'
        ORDER BY m.scrape_date DESC, m.id DESC 
        LIMIT 1
      ) comm ON true
      WHERE c.active::text IN ('1', 'true')
        AND (c.type IS NULL OR c.type <> 'eternal')
    `;

    if (tag) {
      standardParams.push(`%${tag}%`);
      standardQuery += ` AND (c.tags ILIKE $${paramIndex} OR REPLACE(c.tags, 'í', 'i') ILIKE $${paramIndex})`;
      paramIndex++;
    }

    if (searchParam) {
      standardParams.push(`%${searchParam}%`);
      standardQuery += ` AND (sub.video_title ILIKE $${paramIndex} OR c.channel_name ILIKE $${paramIndex} OR c.channel ILIKE $${paramIndex} OR sub.video_id ILIKE $${paramIndex})`;
      paramIndex++;
    }

    const sortParam = (((req.query.sort || '') as string) || 'viewers').toLowerCase();

    if (sortParam === 'likes') {
      standardQuery += ` ORDER BY COALESCE(sub.current_likes, sub.old_likes, 0) DESC;`;
    } else if (sortParam === 'comments') {
      standardQuery += ` ORDER BY COALESCE(comm.comments_count, 0) DESC;`;
    } else {
      standardQuery += ` ORDER BY COALESCE(NULLIF(v_avg.avg_viewers, 0), sub.old_viewers, sub.concurrent_viewers, 0) DESC;`;
    }
    const standardRes: any = await executeQuery(standardQuery, standardParams);
    const standardStreams: any[] = standardRes.rows || [];

    // 2. Eternal channels: Group by video_title from public.minute exactly as in /channel/:id
    let eternalStreams: any[] = [];
    try {
      let eternalChQuery = `
        SELECT channel_id, channel, channel_name, description, subs, thumb, tags, twitter, type
        FROM public.channels
        WHERE active::text IN ('1', 'true') AND type = 'eternal'
      `;
      const eternalChParams: any[] = [];
      let eternalParamIdx = 1;
      if (tag) {
        eternalChParams.push(`%${tag}%`);
        eternalChQuery += ` AND (tags ILIKE $${eternalParamIdx} OR REPLACE(tags, 'í', 'i') ILIKE $${eternalParamIdx})`;
        eternalParamIdx++;
      }

      const eternalChRes: any = await executeQuery(eternalChQuery, eternalChParams);
      const eternalChannels = eternalChRes.rows || [];
      const eternalChannelIds = eternalChannels.map((c: any) => c.channel_id).filter(Boolean);

      if (eternalChannelIds.length > 0) {
        const liveRes: any = await executeQuery(
          `SELECT l.channel_id, l.concurrent_viewers, l.video_id, l.video_title, l.scrape_date, l.start_date, l.actual_start
           FROM public.live l
           WHERE l.channel_id = ANY($1)
             AND l.live = 'live'
             AND (l.scrape_date >= '${OCT_2026_CUTOFF}' OR l.start_date >= '${OCT_2026_CUTOFF}')
             AND l.concurrent_viewers > 0`,
          [eternalChannelIds]
        );
        const liveMap = new Map<string, any>();
        for (const r of liveRes.rows || []) {
          liveMap.set(r.channel_id, r);
        }

        let titleGroupsQuery = `
          WITH last_7_business_days AS (
            SELECT DISTINCT scrape_date::date AS bday
            FROM public.live
            WHERE scrape_date >= '${OCT_2026_CUTOFF}'
              AND GREATEST(COALESCE(concurrent_viewers, 0), COALESCE(old_viewers, 0)) > 0
              AND EXTRACT(ISODOW FROM scrape_date) BETWEEN 1 AND 5
            ORDER BY bday DESC
            LIMIT 7
          ),
          m_filtered AS (
            SELECT video_title, video_id, channel_id, scrape_date, concurrent_viewers, likes, comments_count, authors_count,
                   MAX(concurrent_viewers) OVER (PARTITION BY video_title, video_id, channel_id) AS peak_v
            FROM public.minute
            WHERE channel_id = ANY($1) 
              AND scrape_date >= COALESCE((SELECT MIN(bday)::timestamp FROM last_7_business_days), '${OCT_2026_CUTOFF}'::timestamp)
              AND scrape_date::date IN (SELECT bday FROM last_7_business_days)
              AND video_title IS NOT NULL AND video_title <> ''
        `;

        const titleParams: any[] = [eternalChannelIds];
        if (searchParam) {
          titleParams.push(`%${searchParam}%`);
          titleGroupsQuery += ` AND (video_title ILIKE $2 OR video_id ILIKE $2)`;
        }

        titleGroupsQuery += `
          )
          SELECT video_title,
                 video_id,
                 channel_id,
                 MIN(scrape_date) AS start_time,
                 MAX(scrape_date) AS end_time,
                 MAX(concurrent_viewers) AS max_viewers,
                 -- Promedio simple anterior (comentado):
                 -- AVG(concurrent_viewers)::int AS avg_viewers,
                 -- Promedio con umbral sobre el pico (descarta puntos < 20% del pico):
                 COALESCE(
                   ROUND(AVG(CASE WHEN concurrent_viewers >= (peak_v * 0.20) THEN concurrent_viewers END)),
                   ROUND(AVG(concurrent_viewers)),
                   0
                 )::int AS avg_viewers,
                 MIN(likes) AS min_likes,
                 MAX(likes) AS max_likes,
                 MIN(comments_count) AS min_comments,
                 MAX(comments_count) AS max_comments,
                 MIN(COALESCE(authors_count, 0)) AS min_authors,
                 MAX(COALESCE(authors_count, 0)) AS max_authors,
                 COUNT(*) AS point_count
          FROM m_filtered
          GROUP BY video_title, video_id, channel_id
          ORDER BY MAX(scrape_date) DESC
        `;

        const titleGroupsRes: any = await executeQuery(titleGroupsQuery, titleParams);

        const chGroupsMap = new Map<string, any[]>();
        for (const row of titleGroupsRes.rows || []) {
          if (!chGroupsMap.has(row.channel_id)) {
            chGroupsMap.set(row.channel_id, []);
          }
          const maxLikes = Number(row.max_likes || 0);
          const minLikes = Number(row.min_likes || 0);
          const maxComm = Number(row.max_comments || 0);
          const minComm = Number(row.min_comments || 0);
          const maxAuth = Number(row.max_authors || 0);
          const minAuth = Number(row.min_authors || 0);

          chGroupsMap.get(row.channel_id)!.push({
            video_title: row.video_title,
            video_id: row.video_id,
            channel_id: row.channel_id,
            start_time: row.start_time,
            end_time: row.end_time,
            max_viewers: Number(row.max_viewers || 0),
            avg_viewers: Number(row.avg_viewers || 0),
            min_likes: minLikes,
            max_likes: maxLikes,
            likes_delta: Math.max(0, maxLikes - minLikes),
            min_comments: minComm,
            max_comments: maxComm,
            comm_delta: Math.max(0, maxComm - minComm),
            min_authors: minAuth,
            max_authors: maxAuth,
            authors_delta: Math.max(0, maxAuth - minAuth),
            point_count: Number(row.point_count || 0),
          });
        }

        for (const ch of eternalChannels) {
          const rawGroups = chGroupsMap.get(ch.channel_id) || [];
          const clustered = clusterEternalTitleGroups(rawGroups);
          const chained = chainEternalTitleDeltas(clustered);
          chained.sort(
            (a, b) => new Date(b.end_time).getTime() - new Date(a.end_time).getTime()
          );
          const liveRow = liveMap.get(ch.channel_id);
          const isChannelLive = Boolean(liveRow);

          chained.forEach((group: any, idx: number) => {
            const isLiveShow = isChannelLive && idx === 0;
            if (
              isStreamTitleBlocked(group.video_title) ||
              (Array.isArray(group.titles) && group.titles.some((t: string) => isStreamTitleBlocked(t)))
            ) {
              return;
            }
            if (searchParam) {
              const qLower = searchParam.toLowerCase();
              const titleMatch = (group.video_title || '').toLowerCase().includes(qLower);
              const chNameMatch = (ch.channel_name || '').toLowerCase().includes(qLower);
              const chHandleMatch = (ch.channel || '').toLowerCase().includes(qLower);
              const vidMatch = (group.video_id || '').toLowerCase().includes(qLower);
              if (!titleMatch && !chNameMatch && !chHandleMatch && !vidMatch) {
                return;
              }
            }

            eternalStreams.push({
              video_id: group.video_id,
              channel_id: ch.channel_id,
              channel_name: ch.channel_name,
              channel: ch.channel,
              thumb: ch.thumb,
              tags: ch.tags,
              subs: ch.subs,
              twitter: ch.twitter,
              type: 'eternal',
              video_title: group.video_title,
              live: isLiveShow ? 'live' : 'none',
              concurrent_viewers: isLiveShow ? (liveRow.concurrent_viewers || group.max_viewers) : group.max_viewers,
              old_viewers: group.avg_viewers,
              avg_viewers: group.avg_viewers,
              max_viewers: group.max_viewers,
              current_likes: group.likes_delta,
              old_likes: group.min_likes,
              comments_count: group.comm_delta,
              unique_commentators: Number(group.authors_delta || 0),
              chatters_per_viewer: group.avg_viewers > 0 ? Math.min(1, Number((Number(group.authors_delta || 0) / group.avg_viewers).toFixed(4))) : 0,
              start_date: group.start_time,
              actual_start: isLiveShow ? (liveRow.actual_start || null) : null,
              scrape_date: group.end_time,
              superchats_total: 0,
              superchats_count: 0,
            });
          });
        }
      }
    } catch (e) {
      console.warn('Error fetching eternal channel programs for /api/streams:', e);
    }

    // 3. Batch superchats for standard streams
    const standardVideoIds = standardStreams.map((s: any) => s.video_id).filter(Boolean);
    if (standardVideoIds.length > 0) {
      try {
        const scRes: any = await executeQuery(
          `SELECT video_id,
                  SUM(CASE WHEN currency = 'ARS' OR UPPER(currency) LIKE '%ARS%' THEN amount ELSE 0 END)::numeric as superchats_total,
                  COUNT(*)::int as superchats_count
           FROM public.superchats
           WHERE video_id = ANY($1) AND created_at >= '${OCT_2026_CUTOFF}'
           GROUP BY video_id`,
          [standardVideoIds]
        );
        const scMap = new Map<string, any>();
        for (const row of scRes.rows || []) {
          scMap.set(row.video_id, row);
        }
        for (const s of standardStreams) {
          const sc = scMap.get(s.video_id);
          s.superchats_total = sc ? Number(sc.superchats_total || 0) : 0;
          s.superchats_count = sc ? Number(sc.superchats_count || 0) : 0;
        }
      } catch (scErr) {
        console.warn('Error fetching standard superchats for /api/streams:', scErr);
      }
    }

    // 4. Enrich eternal streams with bounded superchats (single batched query)
    const eternalVideoIds = [...new Set(eternalStreams.map((s: any) => s.video_id).filter(Boolean))];
    if (eternalVideoIds.length > 0) {
      try {
        const scEternalRes: any = await executeQuery(
          `SELECT video_id, created_at, amount, currency
           FROM public.superchats
           WHERE video_id = ANY($1)
             AND created_at >= '${OCT_2026_CUTOFF}'
             AND (currency = 'ARS' OR UPPER(currency) LIKE '%ARS%')`,
          [eternalVideoIds]
        );
        const scByVideo = new Map<string, any[]>();
        for (const r of scEternalRes.rows || []) {
          if (!scByVideo.has(r.video_id)) {
            scByVideo.set(r.video_id, []);
          }
          scByVideo.get(r.video_id)!.push(r);
        }
        for (const stream of eternalStreams) {
          const rows = scByVideo.get(stream.video_id) || [];
          const tStart = stream.start_date ? new Date(stream.start_date).getTime() : 0;
          const tEnd = stream.scrape_date ? new Date(stream.scrape_date).getTime() : Infinity;
          let total = 0;
          let count = 0;
          for (const r of rows) {
            const t = r.created_at ? new Date(r.created_at).getTime() : 0;
            if (t >= tStart && t <= tEnd) {
              total += Number(r.amount || 0);
              count += 1;
            }
          }
          stream.superchats_total = total;
          stream.superchats_count = count;
        }
      } catch {
        // ignore
      }
    }

    // 5. Combine both standard and eternal streams
    const allStreams = [...standardStreams, ...eternalStreams];

    // Filter out @Radio10am if present and any streams with blocked title keywords (e.g. "DALE MATCH")
    const filtered = allStreams.filter((s: any) => s.channel !== '@Radio10am' && !isStreamTitleBlocked(s.video_title));

    // 6. Compute engagement_score and sort according to requested sort option (default: engagement)
    for (const s of filtered) {
      s.engagement_score = calculateStreamEngagement(s);
    }

    filtered.sort((a: any, b: any) => {
      if (sortParam === 'viewers') {
        const aAvg = Number(a.avg_viewers ?? a.old_viewers ?? a.concurrent_viewers) || 0;
        const bAvg = Number(b.avg_viewers ?? b.old_viewers ?? b.concurrent_viewers) || 0;
        return bAvg - aAvg;
      }
      if (sortParam === 'likes') {
        const aLikes = Number(a.current_likes ?? a.max_likes ?? a.old_likes) || 0;
        const bLikes = Number(b.current_likes ?? b.max_likes ?? b.old_likes) || 0;
        return bLikes - aLikes;
      }
      if (sortParam === 'comments') {
        const aComm = Number(a.comments_count) || 0;
        const bComm = Number(b.comments_count) || 0;
        return bComm - aComm;
      }
      if (sortParam === 'chat_users') {
        const aUsers = Math.max(0, Number(a.unique_commentators || 0));
        const bUsers = Math.max(0, Number(b.unique_commentators || 0));
        return bUsers - aUsers;
      }
      if (sortParam === 'superchats') {
        const aSc = Number(a.superchats_total) || 0;
        const bSc = Number(b.superchats_total) || 0;
        return bSc - aSc;
      }
      const aAvg = Number(a.avg_viewers ?? a.old_viewers ?? a.concurrent_viewers) || 0;
      const bAvg = Number(b.avg_viewers ?? b.old_viewers ?? b.concurrent_viewers) || 0;
      return (Number(b.engagement_score) || 0) - (Number(a.engagement_score) || 0) || bAvg - aAvg;
    });

    const returnStreams = filtered;

    const payload = {
      success: true,
      streams: returnStreams,
      total_found: filtered.length,
      is_search: Boolean(searchParam),
    };
    setCachedResponse(`api:streams:v5:7bdays:${tag || 'all'}:${searchParam}:${sortParam}`, payload, 12000);
    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    return res.status(200).json(payload);
  } catch (err: any) {
    console.error('Error in /api/streams:', err);
    return res.status(500).json({
      success: false,
      error: err.message,
      streams: [],
    });
  }
}
