import { getPool, executeQuery } from './serverDb.ts';
import { VideoAdsAnalysisResult, DetectedAd } from './serverAdDetector.ts';
import { isStreamTitleBlocked } from '../config/streamFilters.ts';
import { buildBrandStreamKey, hashStreamTitle } from './brandStreamKey.ts';
import {
  resolveAlignedStreamStartMs,
  utcToArgentinaWallClockMs,
  utcToArgentinaIsoString,
} from './dateFilter.ts';

export { buildBrandStreamKey, hashStreamTitle };

export interface BrandMeasuredStream {
  stream_key: string;
  video_id: string;
  title_hash: string | null;
  channel_id: string;
  channel: string;
  channel_name: string;
  thumb: string;
  channel_type: string;
  video_title: string;
  start_date: string;
  video_start_date: string;
  actual_start?: string | null;
  scrape_date: string;
  avg_viewers: number;
  peak_viewers: number;
  ads_count: number;
  unique_brands: string[];
  has_gov_ads?: boolean;
  gov_ads_count?: number;
  gov_brands?: string[];
  total_ad_seconds: number;
  clock_offset_sec: number;
  analyzed_at: string;
}

const GOV_BRAND_REGEX =
  /\b(gobierno|municipalidad|municipio|ministerio|secretar[ií]a|subsecretar[ií]a|intendencia|presidencia\s+de\s+la\s+naci[oó]n|estado\s+nacional|provincia\s+de|ciudad\s+de\s+buenos\s+aires|buenos\s+aires\s+ciudad|gcba|pba|anses|afip|arca|pami|renaper|conicet|enacom|senasa|inta|inti|banco\s+naci[oó]n|banco\s+provincia|banco\s+ciudad|bna|bapro|cuenta\s+dni|loter[ií]a\s+de\s+la\s+(provincia|ciudad)|aysa|trenes\s+argentinos|aerol[ií]neas\s+argentinas|correo\s+argentino|legislatura|senado|c[aá]mara\s+de\s+diputados|defensor[ií]a|ente\s+de\s+turismo)\b/i;

const GOV_CATEGORY_REGEX =
  /\b(gobierno|estatal|municipal|pauta\s+oficial|organismo\s+p[uú]blico)\b/i;

export function isGovernmentOrStateAd(ad: Pick<DetectedAd, 'brand' | 'category'>): boolean {
  const brand = String(ad?.brand || '').trim();
  const category = String(ad?.category || '').trim();
  return GOV_CATEGORY_REGEX.test(category) || GOV_BRAND_REGEX.test(brand);
}

export interface BrandsListSummary {
  total_streams: number;
  total_ads: number;
  unique_brands_count: number;
  total_ad_seconds: number;
  avg_viewers_across_streams: number;
  top_brands: string[];
}

export interface BrandStreamDetailPayload {
  stream_key: string;
  stream: {
    video_id: string;
    channel_id: string;
    channel_name: string;
    channel: string;
    thumb: string;
    tags: string;
    subs: number;
    twitter?: string;
    type: string;
    video_title: string;
    live: string;
    concurrent_viewers: number;
    old_viewers: number;
    avg_viewers: number;
    max_users: number;
    max_viewers: number;
    current_likes: number;
    old_likes: number;
    max_likes: number;
    comments_count: number;
    unique_commentators: number;
    start_date: string;
    video_start_date: string;
    actual_start: string | null;
    scrape_date: string;
    superchats_total: number;
    superchats_count: number;
    data: Array<{
      scrape_date: string;
      raw_date: string;
      concurrent_viewers: number;
      likes: number;
      comments_count: number;
    }>;
  };
  channel: {
    channel_id: string;
    channel: string;
    channel_name: string;
    thumb: string;
    tags: string;
    subs: number;
    type: string;
  };
  ads_analysis: VideoAdsAnalysisResult;
  full_ads_analysis?: VideoAdsAnalysisResult;
  audience_timeline_points: Array<{
    scrape_date: string;
    raw_date: string;
    concurrent_viewers: number;
    likes: number;
    comments_count: number;
  }>;
}

export function parseBrandStreamKey(rawKey: string): {
  videoId: string;
  titleHash: string | null;
} {
  const clean = decodeURIComponent(String(rawKey || '').trim());
  const match = clean.match(/^([A-Za-z0-9_-]{11})--([a-f0-9]{8,16})$/i);
  if (match) {
    return { videoId: match[1], titleHash: match[2].toLowerCase() };
  }
  return { videoId: clean, titleHash: null };
}

function parseDbTimestampMs(dateStr?: string | Date | null): number | null {
  if (!dateStr) return null;
  if (dateStr instanceof Date) {
    return isNaN(dateStr.getTime()) ? null : dateStr.getTime();
  }
  const str = String(dateStr).trim();
  if (!str) return null;

  const match = str.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    const day = parseInt(match[3], 10);
    const hour = match[4] !== undefined ? parseInt(match[4], 10) : 0;
    const minute = match[5] !== undefined ? parseInt(match[5], 10) : 0;
    const second = match[6] !== undefined ? parseInt(match[6], 10) : 0;
    return Date.UTC(year, month - 1, day, hour, minute, second);
  }

  const parsed = new Date(str).getTime();
  return isNaN(parsed) ? null : parsed;
}

function normalizeDbTimestampString(val: any): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val.toISOString();
  }
  const str = String(val).trim();
  if (!str || str.toLowerCase() === 'null' || str.toLowerCase() === 'invalid datetime') {
    return null;
  }
  return str;
}

async function ensureAdsCacheTableSafe(): Promise<boolean> {
  const p = getPool();
  if (!p) return false;
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS public.video_ads_cache (
        video_id VARCHAR(64) PRIMARY KEY,
        result_json TEXT NOT NULL,
        engine VARCHAR(32) NOT NULL DEFAULT 'gemini',
        version VARCHAR(32) NOT NULL DEFAULT 'ads_v1',
        clock_offset_sec INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await executeQuery(
      `ALTER TABLE public.video_ads_cache ADD COLUMN IF NOT EXISTS clock_offset_sec INTEGER NOT NULL DEFAULT 0;`
    );
    return true;
  } catch {
    return false;
  }
}

export interface VideoAdsCacheEntrySummary {
  video_id: string;
  ads: DetectedAd[];
  clock_offset_sec: number;
}

/**
 * Batch-fetches cached ad entries (`ads` array + `clock_offset_sec`) for the given video_ids.
 * Used by eternal channels so each program only counts ads inside its `public.minute` time window.
 */
export async function findVideoAdsCacheEntries(
  videoIds: string[]
): Promise<Map<string, VideoAdsCacheEntrySummary>> {
  const result = new Map<string, VideoAdsCacheEntrySummary>();
  const cleanIds = Array.from(new Set(videoIds.map((v) => String(v || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return result;

  const p = getPool();
  if (!p) return result;

  try {
    const res: any = await executeQuery(
      `SELECT video_id, result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
       FROM public.video_ads_cache
       WHERE video_id = ANY($1)`,
      [cleanIds]
    );
    for (const row of res.rows || []) {
      const vid = String(row.video_id || '').trim();
      if (!vid) continue;
      try {
        const parsed = JSON.parse(row.result_json);
        const ads = Array.isArray(parsed?.ads) ? (parsed.ads as DetectedAd[]) : [];
        const clockOffsetSec = Math.round(
          Number(row.clock_offset_sec ?? parsed?.clock_offset_sec ?? 0) || 0
        );
        result.set(vid, {
          video_id: vid,
          ads,
          clock_offset_sec: clockOffsetSec,
        });
      } catch {
        // ignore malformed cache row
      }
    }
  } catch {
    // ignore if table does not exist yet
  }

  return result;
}

/**
 * Counts how many ads from an eternal video's full ad cache fall strictly within
 * a specific program's `public.minute` measurement window `[windowStartDate, windowEndDate]`.
 */
export function countAdsInEternalWindow(
  entry: VideoAdsCacheEntrySummary,
  videoStartDate: string | Date | null | undefined,
  windowStartDate: string | Date | null | undefined,
  windowEndDate: string | Date | null | undefined
): number {
  const videoFirstMs = parseDbTimestampMs(videoStartDate);
  const winStartMs = parseDbTimestampMs(windowStartDate);
  const winEndMs = parseDbTimestampMs(windowEndDate);
  if (videoFirstMs === null || winStartMs === null || winEndMs === null || winEndMs < winStartMs) {
    return entry.ads.length;
  }

  let count = 0;
  for (const ad of entry.ads) {
    const adMs =
      videoFirstMs +
      Math.round(
        (Number(ad.start_sec || 0) + entry.clock_offset_sec + Number(ad.clock_offset_sec || 0)) *
          1000
      );
    if (adMs >= winStartMs && adMs <= winEndMs) {
      count += 1;
    }
  }
  return count;
}

/**
 * Batch-checks which video_ids already have a cached ad measurement in `public.video_ads_cache`
 * and returns a map of `video_id -> total_ads`.
 */
export async function findVideoIdsWithAdsCache(videoIds: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const cleanIds = Array.from(new Set(videoIds.map((v) => String(v || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return result;

  const p = getPool();
  if (!p) return result;

  try {
    const res: any = await executeQuery(
      `SELECT video_id, result_json
       FROM public.video_ads_cache
       WHERE video_id = ANY($1)`,
      [cleanIds]
    );
    for (const row of res.rows || []) {
      const vid = String(row.video_id || '').trim();
      if (!vid) continue;
      try {
        const parsed = JSON.parse(row.result_json);
        const adsCount = Array.isArray(parsed?.ads)
          ? parsed.ads.length
          : Number(parsed?.total_ads || 0);
        result.set(vid, Number.isFinite(adsCount) ? adsCount : 0);
      } catch {
        // ignore malformed cache row
      }
    }
  } catch {
    // ignore if table does not exist yet
  }

  return result;
}

function computeAdsMentionAvgViewers(
  ads: DetectedAd[],
  points: MinuteTimelinePoint[],
  videoFirstMs: number | null,
  entryClockOffsetSec: number,
  fallbackViewers: number
): number {
  if (!ads || ads.length === 0) {
    return Math.max(0, Math.round(fallbackViewers || 0));
  }
  let sum = 0;
  for (const ad of ads) {
    const startSec = Math.max(0, Number(ad.start_sec) || 0);
    const effectiveOffsetSec =
      startSec + entryClockOffsetSec + Number(ad.clock_offset_sec || 0);
    const targetMs =
      videoFirstMs !== null ? videoFirstMs + Math.round(effectiveOffsetSec * 1000) : null;
    const { viewers } = interpolateViewersAtTimestamp(points, targetMs, fallbackViewers);
    sum += viewers;
  }
  return Math.round(sum / ads.length);
}

function compareMeasuredBrandStreams(a: BrandMeasuredStream, b: BrandMeasuredStream): number {
  if (b.ads_count !== a.ads_count) return b.ads_count - a.ads_count;
  if (b.avg_viewers !== a.avg_viewers) return b.avg_viewers - a.avg_viewers;
  if (b.total_ad_seconds !== a.total_ad_seconds) return b.total_ad_seconds - a.total_ad_seconds;
  const aMs =
    a.channel_type === 'eternal'
      ? parseDbTimestampMs(a.start_date) || 0
      : utcToArgentinaWallClockMs(a.start_date) || 0;
  const bMs =
    b.channel_type === 'eternal'
      ? parseDbTimestampMs(b.start_date) || 0
      : utcToArgentinaWallClockMs(b.start_date) || 0;
  return bMs - aMs;
}

/**
 * Lists one measured broadcast per channel (the one with the most detected ads) from `public.video_ads_cache`.
 * For eternal channels (multiple shows sharing one video_id), splits by program using a deterministic title hash
 * before selecting the top emission per channel. `avg_viewers` reflects the average concurrent viewers at each
 * detected ad mention timestamp.
 */
export async function listMeasuredBrandStreams(): Promise<{
  summary: BrandsListSummary;
  streams: BrandMeasuredStream[];
}> {
  const ok = await ensureAdsCacheTableSafe();
  if (!ok) {
    return {
      summary: {
        total_streams: 0,
        total_ads: 0,
        unique_brands_count: 0,
        total_ad_seconds: 0,
        avg_viewers_across_streams: 0,
        top_brands: [],
      },
      streams: [],
    };
  }

  // 1. Read all measured ad analyses from PostgreSQL
  const cacheRes: any = await executeQuery(
    `SELECT video_id, result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec, updated_at
     FROM public.video_ads_cache
     ORDER BY updated_at DESC
     LIMIT 500`
  );

  interface ParsedCacheEntry {
    video_id: string;
    parsed: VideoAdsAnalysisResult;
    clock_offset_sec: number;
    updated_at: string;
  }

  const cacheEntries: ParsedCacheEntry[] = [];
  for (const row of cacheRes.rows || []) {
    try {
      const parsed = JSON.parse(row.result_json) as VideoAdsAnalysisResult;
      if (!parsed || !Array.isArray(parsed.ads)) continue;
      const clockOffset = Math.round(Number(row.clock_offset_sec) || 0);
      cacheEntries.push({
        video_id: String(row.video_id),
        parsed: { ...parsed, clock_offset_sec: clockOffset },
        clock_offset_sec: clockOffset,
        updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : parsed.analyzed_at || new Date().toISOString(),
      });
    } catch {
      // ignore malformed JSON row
    }
  }

  if (cacheEntries.length === 0) {
    return {
      summary: {
        total_streams: 0,
        total_ads: 0,
        unique_brands_count: 0,
        total_ad_seconds: 0,
        avg_viewers_across_streams: 0,
        top_brands: [],
      },
      streams: [],
    };
  }

  const videoIds = cacheEntries.map((e) => e.video_id);

  // 2. Fetch metadata from public.live + public.channels for these video_ids
  const liveMap = new Map<string, any>();
  try {
    const liveRes: any = await executeQuery(
      `SELECT DISTINCT ON (l.video_id)
              l.video_id,
              l.channel_id,
              l.video_title,
              l.start_date,
              l.actual_start,
              l.scrape_date,
              l.concurrent_viewers,
              l.old_viewers,
              c.channel,
              c.channel_name,
              c.thumb,
              c.type
       FROM public.live l
       JOIN public.channels c ON l.channel_id = c.channel_id
       WHERE l.video_id = ANY($1)
       ORDER BY l.video_id, (l.actual_start IS NOT NULL) DESC, l.scrape_date DESC`,
      [videoIds]
    );
    for (const row of liveRes.rows || []) {
      liveMap.set(String(row.video_id), row);
    }
  } catch (err) {
    console.warn('[serverBrands] Error querying public.live:', err);
  }

  // Fallback channel lookup via public.minute for any video_id missing in public.live
  const missingVideoIds = videoIds.filter((vid) => !liveMap.has(vid));
  if (missingVideoIds.length > 0) {
    try {
      const fallbackRes: any = await executeQuery(
        `SELECT DISTINCT ON (m.video_id)
                m.video_id,
                m.channel_id,
                m.video_title,
                m.scrape_date,
                c.channel,
                c.channel_name,
                c.thumb,
                c.type
         FROM public.minute m
         JOIN public.channels c ON m.channel_id = c.channel_id
         WHERE m.video_id = ANY($1)
         ORDER BY m.video_id, m.scrape_date DESC`,
        [missingVideoIds]
      );
      for (const row of fallbackRes.rows || []) {
        liveMap.set(String(row.video_id), row);
      }
    } catch {
      // ignore
    }
  }

  // 3. Aggregate minute-level viewer stats per video_id & load timeline points for mention interpolation
  const videoStatsMap = new Map<
    string,
    { avg_viewers: number; peak_viewers: number; first_date: string | null; last_date: string | null }
  >();
  try {
    const statsRes: any = await executeQuery(
      `SELECT video_id,
              ROUND(AVG(concurrent_viewers))::int AS avg_viewers,
              MAX(concurrent_viewers)::int AS peak_viewers,
              MIN(scrape_date) AS first_date,
              MAX(scrape_date) AS last_date
       FROM public.minute
       WHERE video_id = ANY($1)
       GROUP BY video_id`,
      [videoIds]
    );
    for (const row of statsRes.rows || []) {
      videoStatsMap.set(String(row.video_id), {
        avg_viewers: Number(row.avg_viewers || 0),
        peak_viewers: Number(row.peak_viewers || 0),
        first_date: row.first_date ? new Date(row.first_date).toISOString() : null,
        last_date: row.last_date ? new Date(row.last_date).toISOString() : null,
      });
    }
  } catch (err) {
    console.warn('[serverBrands] Error querying public.minute video stats:', err);
  }

  const pointsByVideo = new Map<string, MinuteTimelinePoint[]>();
  try {
    const ptsRes: any = await executeQuery(
      `SELECT video_id, scrape_date, video_title, concurrent_viewers
       FROM public.minute
       WHERE video_id = ANY($1)
       ORDER BY video_id, scrape_date ASC`,
      [videoIds]
    );
    for (const row of ptsRes.rows || []) {
      const vid = String(row.video_id);
      const rawDate = row.scrape_date ? new Date(row.scrape_date).toISOString() : null;
      const tMs = parseDbTimestampMs(rawDate);
      if (tMs === null) continue;
      const viewers = Number(row.concurrent_viewers);
      if (isNaN(viewers)) continue;

      let arr = pointsByVideo.get(vid);
      if (!arr) {
        arr = [];
        pointsByVideo.set(vid, arr);
      }
      const pt: MinuteTimelinePoint = {
        tMs,
        viewers,
        video_title: row.video_title ? String(row.video_title) : null,
      };
      if (arr.length > 0 && arr[arr.length - 1].tMs === tMs) {
        arr[arr.length - 1] = pt;
      } else {
        arr.push(pt);
      }
    }
  } catch (err) {
    console.warn('[serverBrands] Error querying public.minute timeline points:', err);
  }

  // 4. For eternal channel video_ids, query distinct programs grouped by (video_id, video_title)
  const eternalVideoIds = videoIds.filter((vid) => {
    const meta = liveMap.get(vid);
    return meta && meta.type === 'eternal';
  });

  const eternalProgramsByVideo = new Map<string, any[]>();
  if (eternalVideoIds.length > 0) {
    try {
      const eternalRes: any = await executeQuery(
        `SELECT video_id,
                video_title,
                MIN(scrape_date) AS start_time,
                MAX(scrape_date) AS end_time,
                ROUND(AVG(concurrent_viewers))::int AS avg_viewers,
                MAX(concurrent_viewers)::int AS peak_viewers,
                COUNT(*)::int AS point_count
         FROM public.minute
         WHERE video_id = ANY($1)
           AND video_title IS NOT NULL
           AND TRIM(video_title) <> ''
         GROUP BY video_id, video_title
         ORDER BY MAX(scrape_date) DESC`,
        [eternalVideoIds]
      );

      for (const row of eternalRes.rows || []) {
        if (isStreamTitleBlocked(row.video_title)) continue;
        const vid = String(row.video_id);
        const arr = eternalProgramsByVideo.get(vid) || [];
        arr.push(row);
        eternalProgramsByVideo.set(vid, arr);
      }
    } catch (err) {
      console.warn('[serverBrands] Error querying eternal program groups:', err);
    }
  }

  // 5. Assemble all candidate emissions, then keep only the single emission with the most ads per channel
  const candidateStreams: BrandMeasuredStream[] = [];

  for (const entry of cacheEntries) {
    const meta = liveMap.get(entry.video_id);
    if (!meta) continue;
    if (meta.channel === '@Radio10am') continue;

    const isEternal = meta.type === 'eternal';
    const vStats = videoStatsMap.get(entry.video_id);
    const points = pointsByVideo.get(entry.video_id) || [];
    const allAds: DetectedAd[] = Array.isArray(entry.parsed.ads) ? entry.parsed.ads : [];
    const metaStartDateGmt3Ms = meta.start_date ? utcToArgentinaWallClockMs(meta.start_date) : null;
    const metaStartDateGmt3Iso =
      metaStartDateGmt3Ms !== null ? new Date(metaStartDateGmt3Ms).toISOString() : null;
    const videoFirstDate =
      vStats?.first_date ||
      metaStartDateGmt3Iso ||
      (meta.scrape_date ? new Date(meta.scrape_date).toISOString() : new Date().toISOString());
    const firstPointMs = points.length > 0 ? points[0].tMs : null;
    const videoFirstMs = isEternal
      ? firstPointMs ?? parseDbTimestampMs(videoFirstDate)
      : resolveAlignedStreamStartMs(meta.start_date, true, firstPointMs) ??
        firstPointMs ??
        parseDbTimestampMs(videoFirstDate);

    if (isEternal) {
      const rawPrograms = eternalProgramsByVideo.get(entry.video_id) || [];
      // Deduplicate programs that produce the same title hash (e.g. minor whitespace/case differences)
      const dedupByHash = new Map<string, any>();
      for (const prog of rawPrograms) {
        const tHash = hashStreamTitle(prog.video_title);
        const existing = dedupByHash.get(tHash);
        if (!existing) {
          dedupByHash.set(tHash, { ...prog, title_hash: tHash });
        } else {
          // Merge time range & pick weighted average
          const existingStart = parseDbTimestampMs(existing.start_time) ?? Infinity;
          const progStart = parseDbTimestampMs(prog.start_time) ?? Infinity;
          const existingEnd = parseDbTimestampMs(existing.end_time) ?? 0;
          const progEnd = parseDbTimestampMs(prog.end_time) ?? 0;
          if (progStart < existingStart) existing.start_time = prog.start_time;
          if (progEnd > existingEnd) existing.end_time = prog.end_time;
          const totalPts = (existing.point_count || 1) + (prog.point_count || 1);
          existing.avg_viewers = Math.round(
            ((existing.avg_viewers || 0) * (existing.point_count || 1) +
              (prog.avg_viewers || 0) * (prog.point_count || 1)) /
              totalPts
          );
          existing.peak_viewers = Math.max(existing.peak_viewers || 0, prog.peak_viewers || 0);
          existing.point_count = totalPts;
        }
      }

      const programs = Array.from(dedupByHash.values());
      const matchedItems: BrandMeasuredStream[] = [];

      if (programs.length > 0 && videoFirstMs !== null) {
        for (const prog of programs) {
          const pStartMs = parseDbTimestampMs(prog.start_time);
          const pEndMs = parseDbTimestampMs(prog.end_time);
          if (pStartMs === null || pEndMs === null) continue;

          const windowStart = pStartMs;
          const windowEnd = pEndMs;
          const progAds = allAds.filter((ad) => {
            const adMs =
              videoFirstMs +
              Math.round(
                (Number(ad.start_sec || 0) + entry.clock_offset_sec + Number(ad.clock_offset_sec || 0)) *
                  1000
              );
            return adMs >= windowStart && adMs <= windowEnd;
          });

          if (progAds.length > 0) {
            const brands = Array.from(
              new Set(progAds.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
            );
            const govAds = progAds.filter((a) => isGovernmentOrStateAd(a));
            const govBrands = Array.from(
              new Set(govAds.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
            );
            const adSeconds = progAds.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0);
            const mentionAvgViewers = computeAdsMentionAvgViewers(
              progAds,
              points,
              videoFirstMs,
              entry.clock_offset_sec,
              Number(prog.avg_viewers || 0)
            );
            matchedItems.push({
              stream_key: `${entry.video_id}--${prog.title_hash}`,
              video_id: entry.video_id,
              title_hash: prog.title_hash,
              channel_id: String(meta.channel_id),
              channel: String(meta.channel),
              channel_name: String(meta.channel_name || meta.channel),
              thumb: String(meta.thumb || `https://i.ytimg.com/vi/${entry.video_id}/hqdefault.jpg`),
              channel_type: 'eternal',
              video_title: String(prog.video_title || meta.video_title || 'Emisión'),
              start_date: new Date(prog.start_time).toISOString(),
              video_start_date: videoFirstDate,
              actual_start: normalizeDbTimestampString(meta.actual_start),
              scrape_date: new Date(prog.end_time).toISOString(),
              avg_viewers: mentionAvgViewers,
              peak_viewers: Number(prog.peak_viewers || prog.avg_viewers || 0),
              ads_count: progAds.length,
              unique_brands: brands,
              has_gov_ads: govAds.length > 0,
              gov_ads_count: govAds.length,
              gov_brands: govBrands,
              total_ad_seconds: adSeconds,
              clock_offset_sec: entry.clock_offset_sec,
              analyzed_at: entry.updated_at,
            });
          }
        }
      }

      if (matchedItems.length > 0) {
        candidateStreams.push(...matchedItems);
      } else if (programs.length === 0 && allAds.length > 0) {
        // Fallback: attach full video's measured ads to its most recent program group (or live row)
        const fallbackProg = programs[0];
        const title = String(fallbackProg?.video_title || meta.video_title || 'Emisión');
        if (!isStreamTitleBlocked(title)) {
          const tHash = hashStreamTitle(title);
          const brands = Array.from(
            new Set(allAds.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
          );
          const govAds = allAds.filter((a) => isGovernmentOrStateAd(a));
          const govBrands = Array.from(
            new Set(govAds.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
          );
          const adSeconds = allAds.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0);
          const fallbackViewers = Number(
            fallbackProg?.avg_viewers || vStats?.avg_viewers || meta.concurrent_viewers || 0
          );
          const mentionAvgViewers = computeAdsMentionAvgViewers(
            allAds,
            points,
            videoFirstMs,
            entry.clock_offset_sec,
            fallbackViewers
          );
          candidateStreams.push({
            stream_key: `${entry.video_id}--${tHash}`,
            video_id: entry.video_id,
            title_hash: tHash,
            channel_id: String(meta.channel_id),
            channel: String(meta.channel),
            channel_name: String(meta.channel_name || meta.channel),
            thumb: String(meta.thumb || `https://i.ytimg.com/vi/${entry.video_id}/hqdefault.jpg`),
            channel_type: 'eternal',
            video_title: title,
            start_date: fallbackProg?.start_time
              ? new Date(fallbackProg.start_time).toISOString()
              : videoFirstDate,
            video_start_date: videoFirstDate,
            actual_start: normalizeDbTimestampString(meta.actual_start),
            scrape_date: fallbackProg?.end_time
              ? new Date(fallbackProg.end_time).toISOString()
              : meta.scrape_date
              ? new Date(meta.scrape_date).toISOString()
              : videoFirstDate,
            avg_viewers: mentionAvgViewers,
            peak_viewers: Number(fallbackProg?.peak_viewers || vStats?.peak_viewers || meta.old_viewers || meta.concurrent_viewers || 0),
            ads_count: allAds.length,
            unique_brands: brands,
            has_gov_ads: govAds.length > 0,
            gov_ads_count: govAds.length,
            gov_brands: govBrands,
            total_ad_seconds: adSeconds,
            clock_offset_sec: entry.clock_offset_sec,
            analyzed_at: entry.updated_at,
          });
        }
      }
    } else {
      // Standard channel: video_id is unique
      const title = String(meta.video_title || 'Emisión');
      if (isStreamTitleBlocked(title)) continue;
      const brands = Array.from(
        new Set(allAds.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
      );
      const govAds = allAds.filter((a) => isGovernmentOrStateAd(a));
      const govBrands = Array.from(
        new Set(govAds.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
      );
      const adSeconds = allAds.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0);
      const fallbackViewers = Number(
        vStats?.avg_viewers || meta.concurrent_viewers || meta.old_viewers || 0
      );
      const mentionAvgViewers = computeAdsMentionAvgViewers(
        allAds,
        points,
        videoFirstMs,
        entry.clock_offset_sec,
        fallbackViewers
      );
      const peakViewers = Number(vStats?.peak_viewers || meta.old_viewers || meta.concurrent_viewers || 0);

      candidateStreams.push({
        stream_key: entry.video_id,
        video_id: entry.video_id,
        title_hash: null,
        channel_id: String(meta.channel_id),
        channel: String(meta.channel),
        channel_name: String(meta.channel_name || meta.channel),
        thumb: String(meta.thumb || `https://i.ytimg.com/vi/${entry.video_id}/hqdefault.jpg`),
        channel_type: String(meta.type || 'standard'),
        video_title: title,
        start_date: meta.start_date
          ? new Date(meta.start_date).toISOString()
          : videoFirstDate,
        video_start_date: meta.start_date
          ? new Date(meta.start_date).toISOString()
          : videoFirstDate,
        actual_start: normalizeDbTimestampString(meta.actual_start),
        scrape_date: meta.scrape_date
          ? new Date(meta.scrape_date).toISOString()
          : vStats?.last_date || videoFirstDate,
        avg_viewers: mentionAvgViewers,
        peak_viewers: peakViewers,
        ads_count: allAds.length,
        unique_brands: brands,
        has_gov_ads: govAds.length > 0,
        gov_ads_count: govAds.length,
        gov_brands: govBrands,
        total_ad_seconds: adSeconds,
        clock_offset_sec: entry.clock_offset_sec,
        analyzed_at: entry.updated_at,
      });
    }
  }

  // Keep only ONE emission per channel: the one with the most detected ads
  const bestByChannel = new Map<string, BrandMeasuredStream>();
  for (const item of candidateStreams) {
    const channelKey = (item.channel_id || item.channel || item.stream_key || '')
      .trim()
      .toLowerCase();
    if (!channelKey) continue;
    const existing = bestByChannel.get(channelKey);
    if (!existing || compareMeasuredBrandStreams(item, existing) < 0) {
      bestByChannel.set(channelKey, item);
    }
  }

  // Default order: ads_count descending (with tie-breakers: avg_viewers, total_ad_seconds, start_date)
  const streams = Array.from(bestByChannel.values()).sort(compareMeasuredBrandStreams);

  const globalBrandCount = new Map<string, number>();
  for (const item of streams) {
    for (const b of item.unique_brands || []) {
      globalBrandCount.set(b, (globalBrandCount.get(b) || 0) + 1);
    }
  }

  const totalAds = streams.reduce((s, x) => s + x.ads_count, 0);
  const totalAdSeconds = streams.reduce((s, x) => s + x.total_ad_seconds, 0);
  const avgViewersAcross =
    streams.length > 0
      ? Math.round(streams.reduce((s, x) => s + x.avg_viewers, 0) / streams.length)
      : 0;
  const topBrands = Array.from(globalBrandCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([brand]) => brand);

  return {
    summary: {
      total_streams: streams.length,
      total_ads: totalAds,
      unique_brands_count: globalBrandCount.size,
      total_ad_seconds: totalAdSeconds,
      avg_viewers_across_streams: avgViewersAcross,
      top_brands: topBrands,
    },
    streams,
  };
}

/**
 * Loads full detail for a single measured emission identified by `streamKey`
 * (`video_id` for standard channels, or `video_id--titleHash` for eternal channels).
 */
export async function getBrandStreamDetail(
  rawKey: string
): Promise<BrandStreamDetailPayload | null> {
  const ok = await ensureAdsCacheTableSafe();
  if (!ok) return null;

  const { videoId, titleHash } = parseBrandStreamKey(rawKey);
  if (!videoId) return null;

  // 1. Read cached ads analysis
  const adsRes: any = await executeQuery(
    `SELECT result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
     FROM public.video_ads_cache
     WHERE video_id = $1
     LIMIT 1`,
    [videoId]
  );
  if (!adsRes.rows?.length) return null;

  let adsAnalysis: VideoAdsAnalysisResult;
  try {
    const parsed = JSON.parse(adsRes.rows[0].result_json) as VideoAdsAnalysisResult;
    const savedOffset = Math.round(Number(adsRes.rows[0].clock_offset_sec) || 0);
    adsAnalysis = { ...parsed, clock_offset_sec: savedOffset, cached: true };
  } catch {
    return null;
  }

  // 2. Load live + channel metadata
  let meta: any = null;
  const liveRes: any = await executeQuery(
    `SELECT l.*, c.channel, c.channel_name, c.thumb, c.tags, c.subs, c.twitter, c.type
     FROM public.live l
     JOIN public.channels c ON l.channel_id = c.channel_id
     WHERE l.video_id = $1
     ORDER BY (l.actual_start IS NOT NULL) DESC, l.scrape_date DESC
     LIMIT 1`,
    [videoId]
  );
  meta = liveRes.rows?.[0] || null;

  if (!meta) {
    const fallbackRes: any = await executeQuery(
      `SELECT m.video_id, m.channel_id, m.video_title, m.scrape_date,
              c.channel, c.channel_name, c.thumb, c.tags, c.subs, c.twitter, c.type
       FROM public.minute m
       JOIN public.channels c ON m.channel_id = c.channel_id
       WHERE m.video_id = $1
       ORDER BY m.scrape_date DESC
       LIMIT 1`,
      [videoId]
    );
    meta = fallbackRes.rows?.[0] || null;
  }

  if (!meta) return null;

  const isEternal = meta.type === 'eternal';

  // 3. Load minute points for this video_id
  const allPtsRes: any = await executeQuery(
    `SELECT to_char(scrape_date, 'HH24:MI') AS scrape_date,
            scrape_date AS raw_date,
            video_title,
            concurrent_viewers,
            likes,
            comments_count,
            COALESCE(authors_count, 0) AS authors_count
     FROM public.minute m
     WHERE m.video_id = $1
     ORDER BY m.scrape_date ASC
     LIMIT 1500`,
    [videoId]
  );

  const allRawRows: any[] = allPtsRes.rows || [];
  const fullVideoPoints = allRawRows.map((pt) => ({
    scrape_date: String(pt.scrape_date),
    raw_date: pt.raw_date ? new Date(pt.raw_date).toISOString() : '',
    concurrent_viewers: Number(pt.concurrent_viewers || 0),
    likes: Number(pt.likes || 0),
    comments_count: Number(pt.comments_count || 0),
  }));

  const metaStartDateGmt3Iso = meta.start_date ? utcToArgentinaIsoString(meta.start_date) : null;
  const videoFirstDate =
    fullVideoPoints.length > 0 && fullVideoPoints[0].raw_date
      ? fullVideoPoints[0].raw_date
      : metaStartDateGmt3Iso || new Date().toISOString();

  // Scope chart rows for eternal channels to the exact program matching titleHash
  let scopedRows = allRawRows;
  let resolvedTitle = String(meta.video_title || 'Emisión');

  if (isEternal && titleHash && allRawRows.length > 0) {
    const matchingRows = allRawRows.filter(
      (r) => r.video_title && hashStreamTitle(r.video_title) === titleHash
    );
    if (matchingRows.length > 0) {
      scopedRows = matchingRows;
      resolvedTitle = String(matchingRows[0].video_title);
    }
  }

  // Normalize cumulative likes & comments for eternal scoped program
  const minScopedLikes = scopedRows.length > 0 ? Math.min(...scopedRows.map((r) => Number(r.likes || 0))) : 0;
  const minScopedComments = scopedRows.length > 0 ? Math.min(...scopedRows.map((r) => Number(r.comments_count || 0))) : 0;
  const minScopedAuthors = scopedRows.length > 0 ? Math.min(...scopedRows.map((r) => Number(r.authors_count || 0))) : 0;

  const chartPoints = scopedRows.map((pt) => ({
    scrape_date: String(pt.scrape_date),
    raw_date: pt.raw_date ? new Date(pt.raw_date).toISOString() : '',
    concurrent_viewers: Number(pt.concurrent_viewers || 0),
    likes: isEternal ? Math.max(0, Number(pt.likes || 0) - minScopedLikes) : Number(pt.likes || 0),
    comments_count: isEternal
      ? Math.max(0, Number(pt.comments_count || 0) - minScopedComments)
      : Number(pt.comments_count || 0),
  }));

  const avgViewers =
    chartPoints.length > 0
      ? Math.round(chartPoints.reduce((s, p) => s + p.concurrent_viewers, 0) / chartPoints.length)
      : Number(meta.concurrent_viewers || meta.old_viewers || 0);
  const peakViewers =
    chartPoints.length > 0
      ? Math.max(...chartPoints.map((p) => p.concurrent_viewers))
      : Number(meta.old_viewers || meta.concurrent_viewers || 0);
  const finalLikes =
    chartPoints.length > 0
      ? Math.max(...chartPoints.map((p) => p.likes))
      : Number(meta.max_likes || meta.current_likes || 0);
  const finalComments =
    chartPoints.length > 0
      ? Math.max(...chartPoints.map((p) => p.comments_count))
      : Number(meta.comments_count || 0);
  const finalAuthors =
    scopedRows.length > 0
      ? isEternal
        ? Math.max(0, Math.max(...scopedRows.map((r) => Number(r.authors_count || 0))) - minScopedAuthors)
        : Math.max(...scopedRows.map((r) => Number(r.authors_count || 0)))
      : Number(meta.authors_count || 0);

  const showStartDate = isEternal
    ? chartPoints.length > 0 && chartPoints[0].raw_date
      ? chartPoints[0].raw_date
      : metaStartDateGmt3Iso || videoFirstDate
    : meta.start_date
    ? new Date(meta.start_date).toISOString()
    : videoFirstDate;
  const showEndDate =
    chartPoints.length > 0 && chartPoints[chartPoints.length - 1].raw_date
      ? chartPoints[chartPoints.length - 1].raw_date
      : meta.scrape_date
      ? new Date(meta.scrape_date).toISOString()
      : showStartDate;

  // Superchats total in ARS for this broadcast window
  let superchatsTotal = 0;
  let superchatsCount = 0;
  try {
    const scRes: any = await executeQuery(
      isEternal
        ? `SELECT COALESCE(SUM(amount), 0)::numeric AS total_ars, COUNT(id)::int AS sc_count
           FROM public.superchats
           WHERE video_id = $1 AND (currency = 'ARS' OR currency ILIKE '%ARS%')
             AND created_at >= $2 AND created_at <= $3`
        : `SELECT COALESCE(SUM(amount), 0)::numeric AS total_ars, COUNT(id)::int AS sc_count
           FROM public.superchats
           WHERE video_id = $1 AND (currency = 'ARS' OR currency ILIKE '%ARS%')`,
      isEternal ? [videoId, showStartDate, showEndDate] : [videoId]
    );
    if (scRes.rows?.[0]) {
      superchatsTotal = Number(scRes.rows[0].total_ars || 0);
      superchatsCount = Number(scRes.rows[0].sc_count || 0);
    }
  } catch {
    // ignore
  }

  // For eternal channels, always narrow ads_analysis strictly to the program's public.minute time window
  let scopedAdsAnalysis = adsAnalysis;
  if (isEternal) {
    const videoFirstMs = parseDbTimestampMs(videoFirstDate);
    const pStartMs = parseDbTimestampMs(showStartDate);
    const pEndMs = parseDbTimestampMs(showEndDate);
    if (videoFirstMs !== null && pStartMs !== null && pEndMs !== null && pEndMs >= pStartMs) {
      const offsetSec = Number(adsAnalysis.clock_offset_sec || 0);
      const inWindow = (adsAnalysis.ads || []).filter((ad) => {
        const adMs =
          videoFirstMs +
          Math.round((Number(ad.start_sec || 0) + offsetSec + Number(ad.clock_offset_sec || 0)) * 1000);
        return adMs >= pStartMs && adMs <= pEndMs;
      });
      const uniqueBrands = Array.from(
        new Set(inWindow.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
      );
      scopedAdsAnalysis = {
        ...adsAnalysis,
        ads: inWindow,
        total_ads: inWindow.length,
        unique_brands: uniqueBrands,
        total_ad_seconds: inWindow.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0),
      };
    }
  }

  const canonicalKey = buildBrandStreamKey(videoId, isEternal, resolvedTitle);

  return {
    stream_key: canonicalKey,
    stream: {
      video_id: videoId,
      channel_id: String(meta.channel_id),
      channel_name: String(meta.channel_name || meta.channel),
      channel: String(meta.channel),
      thumb: String(meta.thumb || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`),
      tags: String(meta.tags || ''),
      subs: Number(meta.subs || 0),
      twitter: meta.twitter ? String(meta.twitter) : undefined,
      type: String(meta.type || 'standard'),
      video_title: resolvedTitle,
      live: String(meta.live || 'none'),
      concurrent_viewers: avgViewers,
      old_viewers: avgViewers,
      avg_viewers: avgViewers,
      max_users: peakViewers,
      max_viewers: peakViewers,
      current_likes: finalLikes,
      old_likes: finalLikes,
      max_likes: finalLikes,
      comments_count: finalComments,
      unique_commentators: finalAuthors,
      start_date: showStartDate,
      video_start_date: isEternal ? videoFirstDate : showStartDate,
      actual_start: normalizeDbTimestampString(meta.actual_start),
      scrape_date: showEndDate,
      superchats_total: superchatsTotal,
      superchats_count: superchatsCount,
      data: chartPoints,
    },
    channel: {
      channel_id: String(meta.channel_id),
      channel: String(meta.channel),
      channel_name: String(meta.channel_name || meta.channel),
      thumb: String(meta.thumb || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`),
      tags: String(meta.tags || ''),
      subs: Number(meta.subs || 0),
      type: String(meta.type || 'standard'),
    },
    ads_analysis: scopedAdsAnalysis,
    full_ads_analysis: isEternal ? adsAnalysis : undefined,
    audience_timeline_points: isEternal && fullVideoPoints.length > 0 ? fullVideoPoints : chartPoints,
  };
}

export interface BrandAppearanceItem {
  id: string;
  stream_key: string;
  video_id: string;
  channel_id: string;
  channel: string;
  channel_name: string;
  thumb: string;
  video_title: string;
  broadcast_date: string;
  ad_type: string;
  category: string;
  excerpt: string;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  clock_time_label: string | null;
  viewers_at_timestamp: number;
  is_interpolated: boolean;
  confidence?: string;
}

export interface BrandRankingEntry {
  brand_key: string;
  brand: string;
  category: string;
  is_gov: boolean;
  ads_count: number;
  videos_count: number;
  channels_count: number;
  avg_viewers: number;
  peak_viewers: number;
  total_ad_seconds: number;
  appearances: BrandAppearanceItem[];
}

export interface BrandsRankingSummary {
  total_brands: number;
  total_ads: number;
  total_videos: number;
  avg_viewers_across_brands: number;
}

export interface BrandsRankingPayload {
  summary: BrandsRankingSummary;
  brands: BrandRankingEntry[];
}

function normalizeBrandGroupingKey(brand: string): string {
  return String(brand || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function formatClockLabelFromMs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

interface MinuteTimelinePoint {
  tMs: number;
  viewers: number;
  video_title: string | null;
}

function interpolateViewersAtTimestamp(
  points: MinuteTimelinePoint[],
  targetMs: number | null,
  fallbackViewers: number
): { viewers: number; isInterpolated: boolean } {
  if (!points || points.length === 0 || targetMs === null) {
    return { viewers: Math.max(0, Math.round(fallbackViewers || 0)), isInterpolated: false };
  }

  const first = points[0];
  const last = points[points.length - 1];

  if (targetMs <= first.tMs) {
    return { viewers: Math.max(0, Math.round(first.viewers)), isInterpolated: false };
  }
  if (targetMs >= last.tMs) {
    return { viewers: Math.max(0, Math.round(last.viewers)), isInterpolated: false };
  }

  // Binary search for bracketing interval [p0, p1]
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tMs <= targetMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const p0 = points[lo];
  const p1 = points[hi];
  const span = p1.tMs - p0.tMs;
  if (span <= 0 || targetMs === p0.tMs) {
    return { viewers: Math.max(0, Math.round(p0.viewers)), isInterpolated: false };
  }
  if (targetMs === p1.tMs) {
    return { viewers: Math.max(0, Math.round(p1.viewers)), isInterpolated: false };
  }

  const ratio = (targetMs - p0.tMs) / span;
  const interpolated = Math.round(p0.viewers + (p1.viewers - p0.viewers) * ratio);
  return { viewers: Math.max(0, interpolated), isInterpolated: true };
}

/**
 * Aggregates every detected brand / PNT ad across all measured videos in `public.video_ads_cache`,
 * computing exact interpolated concurrent viewers at each detected timestamp and supporting drill-down.
 */
export async function getBrandsRanking(): Promise<BrandsRankingPayload> {
  const ok = await ensureAdsCacheTableSafe();
  if (!ok) {
    return {
      summary: {
        total_brands: 0,
        total_ads: 0,
        total_videos: 0,
        avg_viewers_across_brands: 0,
      },
      brands: [],
    };
  }

  const cacheRes: any = await executeQuery(
    `SELECT video_id, result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec, updated_at
     FROM public.video_ads_cache
     ORDER BY updated_at DESC
     LIMIT 500`
  );

  interface ParsedEntry {
    video_id: string;
    parsed: VideoAdsAnalysisResult;
    clock_offset_sec: number;
    updated_at: string;
  }

  const entries: ParsedEntry[] = [];
  for (const row of cacheRes.rows || []) {
    try {
      const parsed = JSON.parse(row.result_json) as VideoAdsAnalysisResult;
      if (!parsed || !Array.isArray(parsed.ads) || parsed.ads.length === 0) continue;
      const clockOffset = Math.round(Number(row.clock_offset_sec) || 0);
      entries.push({
        video_id: String(row.video_id),
        parsed: { ...parsed, clock_offset_sec: clockOffset },
        clock_offset_sec: clockOffset,
        updated_at: row.updated_at
          ? new Date(row.updated_at).toISOString()
          : parsed.analyzed_at || new Date().toISOString(),
      });
    } catch {
      // ignore malformed JSON
    }
  }

  if (entries.length === 0) {
    return {
      summary: {
        total_brands: 0,
        total_ads: 0,
        total_videos: 0,
        avg_viewers_across_brands: 0,
      },
      brands: [],
    };
  }

  const videoIds = entries.map((e) => e.video_id);

  // 1. Channel + latest live metadata per video_id
  const metaMap = new Map<string, any>();
  try {
    const liveRes: any = await executeQuery(
      `SELECT DISTINCT ON (l.video_id)
              l.video_id,
              l.channel_id,
              l.video_title,
              l.start_date,
              l.scrape_date,
              l.concurrent_viewers,
              l.old_viewers,
              c.channel,
              c.channel_name,
              c.thumb,
              c.type
       FROM public.live l
       JOIN public.channels c ON l.channel_id = c.channel_id
       WHERE l.video_id = ANY($1)
       ORDER BY l.video_id, l.scrape_date DESC`,
      [videoIds]
    );
    for (const row of liveRes.rows || []) {
      metaMap.set(String(row.video_id), row);
    }
  } catch (err) {
    console.warn('[serverBrands] getBrandsRanking live lookup warning:', err);
  }

  const missingVideoIds = videoIds.filter((vid) => !metaMap.has(vid));
  if (missingVideoIds.length > 0) {
    try {
      const fbRes: any = await executeQuery(
        `SELECT DISTINCT ON (m.video_id)
                m.video_id,
                m.channel_id,
                m.video_title,
                m.scrape_date,
                m.concurrent_viewers,
                c.channel,
                c.channel_name,
                c.thumb,
                c.type
         FROM public.minute m
         JOIN public.channels c ON m.channel_id = c.channel_id
         WHERE m.video_id = ANY($1)
         ORDER BY m.video_id, m.scrape_date DESC`,
        [missingVideoIds]
      );
      for (const row of fbRes.rows || []) {
        metaMap.set(String(row.video_id), row);
      }
    } catch {
      // ignore
    }
  }

  // 2. Load timeline points per video_id for exact timestamp viewer interpolation & eternal show slicing
  const pointsByVideo = new Map<string, MinuteTimelinePoint[]>();
  try {
    const ptsRes: any = await executeQuery(
      `SELECT video_id, scrape_date, video_title, concurrent_viewers
       FROM public.minute
       WHERE video_id = ANY($1)
       ORDER BY video_id, scrape_date ASC`,
      [videoIds]
    );
    for (const row of ptsRes.rows || []) {
      const vid = String(row.video_id);
      const rawDate = row.scrape_date ? new Date(row.scrape_date).toISOString() : null;
      const tMs = parseDbTimestampMs(rawDate);
      if (tMs === null) continue;
      const viewers = Number(row.concurrent_viewers);
      if (isNaN(viewers)) continue;

      let arr = pointsByVideo.get(vid);
      if (!arr) {
        arr = [];
        pointsByVideo.set(vid, arr);
      }
      const pt: MinuteTimelinePoint = {
        tMs,
        viewers,
        video_title: row.video_title ? String(row.video_title) : null,
      };
      if (arr.length > 0 && arr[arr.length - 1].tMs === tMs) {
        arr[arr.length - 1] = pt;
      } else {
        arr.push(pt);
      }
    }
  } catch (err) {
    console.warn('[serverBrands] getBrandsRanking minute points warning:', err);
  }

  // Group builder per normalized brand key
  interface BrandAccumulator {
    brand_key: string;
    nameVotes: Map<string, number>;
    categoryVotes: Map<string, number>;
    is_gov: boolean;
    videoKeys: Set<string>;
    channelIds: Set<string>;
    sumViewers: number;
    peakViewers: number;
    totalAdSeconds: number;
    appearances: BrandAppearanceItem[];
  }

  const brandMap = new Map<string, BrandAccumulator>();
  const globalVideoKeys = new Set<string>();

  for (const entry of entries) {
    const meta = metaMap.get(entry.video_id);
    if (!meta) continue;
    if (meta.channel === '@Radio10am') continue;

    const isEternal = meta.type === 'eternal';
    const points = pointsByVideo.get(entry.video_id) || [];

    // Precompute eternal program windows grouped by title_hash
    interface EternalProgramWindow {
      title: string;
      title_hash: string;
      startMs: number;
      endMs: number;
      avgViewers: number;
    }

    const eternalPrograms: EternalProgramWindow[] = [];
    if (isEternal && points.length > 0) {
      const byHash = new Map<string, { title: string; startMs: number; endMs: number; sumV: number; count: number }>();
      for (const pt of points) {
        if (!pt.video_title || !pt.video_title.trim() || isStreamTitleBlocked(pt.video_title)) continue;
        const tHash = hashStreamTitle(pt.video_title);
        const cur = byHash.get(tHash);
        if (!cur) {
          byHash.set(tHash, {
            title: pt.video_title.trim(),
            startMs: pt.tMs,
            endMs: pt.tMs,
            sumV: pt.viewers,
            count: 1,
          });
        } else {
          if (pt.tMs < cur.startMs) cur.startMs = pt.tMs;
          if (pt.tMs > cur.endMs) cur.endMs = pt.tMs;
          cur.sumV += pt.viewers;
          cur.count += 1;
        }
      }
      for (const [title_hash, item] of byHash.entries()) {
        eternalPrograms.push({
          title: item.title,
          title_hash,
          startMs: item.startMs,
          endMs: item.endMs,
          avgViewers: Math.round(item.sumV / Math.max(1, item.count)),
        });
      }
    }

    if (!isEternal && isStreamTitleBlocked(meta.video_title)) {
      continue;
    }

    const metaStartDateGmt3Ms = meta.start_date ? utcToArgentinaWallClockMs(meta.start_date) : null;
    const metaStartDateGmt3Iso =
      metaStartDateGmt3Ms !== null ? new Date(metaStartDateGmt3Ms).toISOString() : null;
    const fallbackStartDate =
      metaStartDateGmt3Iso ||
      (meta.scrape_date ? new Date(meta.scrape_date).toISOString() : entry.updated_at);
    const firstPointMs = points.length > 0 ? points[0].tMs : null;
    const videoFirstMs = isEternal
      ? firstPointMs ?? parseDbTimestampMs(fallbackStartDate)
      : resolveAlignedStreamStartMs(meta.start_date, true, firstPointMs) ??
        firstPointMs ??
        parseDbTimestampMs(fallbackStartDate);
    const videoFallbackAvgViewers =
      points.length > 0
        ? Math.round(points.reduce((s, p) => s + p.viewers, 0) / points.length)
        : Number(meta.concurrent_viewers || meta.old_viewers || 0);

    const channelId = String(meta.channel_id || '');
    const channelHandle = String(meta.channel || '');
    const channelName = String(meta.channel_name || meta.channel || 'Canal');
    const thumb = String(
      meta.thumb || `https://i.ytimg.com/vi/${entry.video_id}/hqdefault.jpg`
    );

    const ads = Array.isArray(entry.parsed.ads) ? entry.parsed.ads : [];
    for (let i = 0; i < ads.length; i++) {
      const ad = ads[i];
      const rawBrand = String(ad?.brand || '').trim();
      if (!rawBrand || rawBrand === 'Anunciante / PNT detectado') continue;

      const brandKey = normalizeBrandGroupingKey(rawBrand);
      if (!brandKey) continue;

      const startSec = Math.max(0, Number(ad.start_sec) || 0);
      const endSec = Math.max(startSec, Number(ad.end_sec) || startSec);
      const durationSec = Math.max(1, Math.round(Number(ad.duration_sec) || endSec - startSec || 1));

      const effectiveOffsetSec =
        startSec + entry.clock_offset_sec + Number(ad.clock_offset_sec || 0);
      const targetMs =
        videoFirstMs !== null ? videoFirstMs + Math.round(effectiveOffsetSec * 1000) : null;

      // Resolve stream_key, title, broadcast_date (handling eternal shows accurately)
      let resolvedStreamKey = entry.video_id;
      let resolvedTitle = String(meta.video_title || 'Emisión');
      let resolvedBroadcastDate = fallbackStartDate;
      let localFallbackViewers = videoFallbackAvgViewers;

      if (isEternal) {
        let matchedProg: EternalProgramWindow | null = null;
        if (eternalPrograms.length > 0 && targetMs !== null) {
          // Only include eternal channel ads that fall strictly inside a program's public.minute window
          const candidates = eternalPrograms.filter(
            (p) => targetMs >= p.startMs && targetMs <= p.endMs
          );
          if (candidates.length > 0) {
            candidates.sort((a, b) => {
              const midA = (a.startMs + a.endMs) / 2;
              const midB = (b.startMs + b.endMs) / 2;
              return Math.abs(targetMs - midA) - Math.abs(targetMs - midB);
            });
            matchedProg = candidates[0];
          }
        }

        if (matchedProg) {
          resolvedTitle = matchedProg.title;
          resolvedStreamKey = `${entry.video_id}--${matchedProg.title_hash}`;
          resolvedBroadcastDate = new Date(matchedProg.startMs).toISOString();
          localFallbackViewers = matchedProg.avgViewers;
        } else if (eternalPrograms.length > 0) {
          // Ad falls outside every recorded minute window for this eternal video -> exclude from listing
          continue;
        } else {
          if (isStreamTitleBlocked(resolvedTitle)) continue;
          resolvedStreamKey = buildBrandStreamKey(entry.video_id, true, resolvedTitle);
        }
      }

      const { viewers: viewersAtTs, isInterpolated } = interpolateViewersAtTimestamp(
        points,
        targetMs,
        localFallbackViewers
      );
      const clockTimeLabel = targetMs !== null ? formatClockLabelFromMs(targetMs) : null;

      let acc = brandMap.get(brandKey);
      if (!acc) {
        acc = {
          brand_key: brandKey,
          nameVotes: new Map<string, number>(),
          categoryVotes: new Map<string, number>(),
          is_gov: false,
          videoKeys: new Set<string>(),
          channelIds: new Set<string>(),
          sumViewers: 0,
          peakViewers: 0,
          totalAdSeconds: 0,
          appearances: [],
        };
        brandMap.set(brandKey, acc);
      }

      acc.nameVotes.set(rawBrand, (acc.nameVotes.get(rawBrand) || 0) + 1);
      const cat = String(ad.category || '').trim();
      if (cat) {
        acc.categoryVotes.set(cat, (acc.categoryVotes.get(cat) || 0) + 1);
      }
      if (isGovernmentOrStateAd({ brand: rawBrand, category: cat })) {
        acc.is_gov = true;
      }

      acc.videoKeys.add(resolvedStreamKey);
      if (channelId || channelHandle) {
        acc.channelIds.add(channelId || channelHandle);
      }
      globalVideoKeys.add(resolvedStreamKey);

      acc.sumViewers += viewersAtTs;
      if (viewersAtTs > acc.peakViewers) {
        acc.peakViewers = viewersAtTs;
      }
      acc.totalAdSeconds += durationSec;

      acc.appearances.push({
        id: String(ad.id || `${entry.video_id}-${i}`),
        stream_key: resolvedStreamKey,
        video_id: entry.video_id,
        channel_id: channelId,
        channel: channelHandle,
        channel_name: channelName,
        thumb,
        video_title: resolvedTitle,
        broadcast_date: resolvedBroadcastDate,
        ad_type: String(ad.ad_type || 'PNT'),
        category: cat,
        excerpt: String(ad.excerpt || ''),
        start_sec: startSec,
        end_sec: endSec,
        duration_sec: durationSec,
        clock_time_label: clockTimeLabel,
        viewers_at_timestamp: viewersAtTs,
        is_interpolated: isInterpolated,
        confidence: ad.confidence ? String(ad.confidence) : undefined,
      });
    }
  }

  const brands: BrandRankingEntry[] = [];
  for (const acc of brandMap.values()) {
    if (acc.appearances.length === 0) continue;

    // Pick most common display name (tie-break by mixed-case over all-lower/all-upper)
    const displayName = Array.from(acc.nameVotes.entries()).sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      const aHasUpper = /[A-ZÁÉÍÓÚÑ]/.test(a[0]);
      const bHasUpper = /[A-ZÁÉÍÓÚÑ]/.test(b[0]);
      if (aHasUpper !== bHasUpper) return bHasUpper ? 1 : -1;
      return a[0].localeCompare(b[0]);
    })[0][0];

    const topCategory =
      Array.from(acc.categoryVotes.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '';

    acc.appearances.sort((a, b) => {
      if (b.viewers_at_timestamp !== a.viewers_at_timestamp) {
        return b.viewers_at_timestamp - a.viewers_at_timestamp;
      }
      const bMs = parseDbTimestampMs(b.broadcast_date) || 0;
      const aMs = parseDbTimestampMs(a.broadcast_date) || 0;
      if (bMs !== aMs) return bMs - aMs;
      if (a.video_id !== b.video_id) return a.video_id.localeCompare(b.video_id);
      return a.start_sec - b.start_sec;
    });

    const avgViewers = Math.round(acc.sumViewers / acc.appearances.length);

    brands.push({
      brand_key: acc.brand_key,
      brand: displayName,
      category: topCategory,
      is_gov: acc.is_gov,
      ads_count: acc.appearances.length,
      videos_count: acc.videoKeys.size,
      channels_count: acc.channelIds.size,
      avg_viewers: avgViewers,
      peak_viewers: acc.peakViewers,
      total_ad_seconds: acc.totalAdSeconds,
      appearances: acc.appearances,
    });
  }

  brands.sort((a, b) => {
    if (b.ads_count !== a.ads_count) return b.ads_count - a.ads_count;
    if (b.avg_viewers !== a.avg_viewers) return b.avg_viewers - a.avg_viewers;
    if (b.peak_viewers !== a.peak_viewers) return b.peak_viewers - a.peak_viewers;
    return a.brand.localeCompare(b.brand);
  });

  const totalAds = brands.reduce((s, b) => s + b.ads_count, 0);
  const avgAcrossBrands =
    brands.length > 0
      ? Math.round(brands.reduce((s, b) => s + b.avg_viewers, 0) / brands.length)
      : 0;

  return {
    summary: {
      total_brands: brands.length,
      total_ads: totalAds,
      total_videos: globalVideoKeys.size,
      avg_viewers_across_brands: avgAcrossBrands,
    },
    brands,
  };
}

