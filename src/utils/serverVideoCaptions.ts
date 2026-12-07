import { Innertube, ClientType } from 'youtubei.js';
import { getPool, executeQuery } from './serverDb.ts';
import {
  DESKTOP_CHROME_UA,
  ensureYouTubeJsEvaluator,
  getEffectiveYouTubeCookies,
  buildYouTubeAuthHeaders,
  getStoredYouTubeOAuthTokens,
  buildYouTubeJsOAuth2Tokens,
  saveYouTubeOAuthTokens,
  createYouTubeProxyFetch,
} from './serverYouTubeAuth.ts';

export interface VideoCaptionWord {
  t: number; // absolute seconds from video start
  w: string; // word / segment text
}

export interface VideoCaptionCue {
  id: string;
  start: number; // absolute seconds from video start
  end: number;   // absolute seconds from video start
  text: string;
  words?: VideoCaptionWord[];
  source?: 'youtube';
}

export type CaptionDownloadStatus = 'idle' | 'downloading' | 'complete' | 'unavailable';

export interface CaptionAttemptDiagnostic {
  source: 'cache' | 'live_table' | 'supadata' | 'youtube_innertube';
  status: 'skipped' | 'empty' | 'error' | 'ok';
  detail: string;
}

export interface VideoCaptionsResult {
  cues: VideoCaptionCue[];
  status: CaptionDownloadStatus;
  progress: number;
  completed_chunks: number;
  total_chunks: number;
  duration_sec: number;
  source?: 'youtube';
  reason?:
    | 'no_captions'
    | 'youtube_ip_blocked'
    | 'video_unavailable'
    | 'supadata_error'
    | 'timedtext_failed';
  error_detail?: string;
  diagnostics?: CaptionAttemptDiagnostic[];
}

const CACHE_SOURCE_YT = 'yt_v4';
const YT_FULL_WINDOW_KEY = -1;

let tableInitialized = false;
const inFlightNativeFetches = new Map<string, Promise<VideoCaptionsResult>>();

async function ensureCaptionsTable(): Promise<void> {
  if (tableInitialized) return;
  const p = getPool();
  if (!p) return;
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS public.video_captions_cache (
        video_id VARCHAR(64) NOT NULL,
        window_start INT NOT NULL DEFAULT 0,
        cues_json TEXT NOT NULL,
        source VARCHAR(32) NOT NULL DEFAULT 'yt_v4',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (video_id, window_start)
      );
    `);
    tableInitialized = true;
  } catch (err) {
    console.warn('[videoCaptions] Could not create video_captions_cache table:', err);
  }
}

export function parseTimestampToSeconds(ts: string | number): number {
  if (typeof ts === 'number' && !isNaN(ts)) return Math.max(0, Number(ts.toFixed(2)));
  const str = String(ts || '').trim().replace(',', '.');
  if (!str) return 0;
  if (/^\d+(\.\d+)?$/.test(str)) {
    return Math.max(0, Number(parseFloat(str).toFixed(2)));
  }
  const clean = str.replace(/[^\d:.]/g, '');
  const parts = clean.split(':').map((n) => parseFloat(n) || 0);
  if (parts.length === 3) {
    return Number((parts[0] * 3600 + parts[1] * 60 + parts[2]).toFixed(2));
  }
  if (parts.length === 2) {
    return Number((parts[0] * 60 + parts[1]).toFixed(2));
  }
  return Number((parts[0] || 0).toFixed(2));
}

/**
 * Parses YouTube native json3 format (`{ events: [...] }`) including exact per-word `tOffsetMs`.
 */
function parseYouTubeJson3(json3: any): VideoCaptionCue[] {
  const events: any[] = json3?.events || [];
  const cues: VideoCaptionCue[] = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!Array.isArray(ev.segs) || ev.tStartMs === undefined) continue;

    const baseStartSec = Number(ev.tStartMs) / 1000;
    const durSec = ev.dDurationMs ? Number(ev.dDurationMs) / 1000 : 3.0;
    const words: VideoCaptionWord[] = [];
    let fullText = '';

    for (const seg of ev.segs) {
      const piece = String(seg.utf8 || '').replace(/\n/g, ' ');
      if (!piece.trim()) continue;
      const offsetSec = seg.tOffsetMs ? Number(seg.tOffsetMs) / 1000 : 0;
      words.push({
        t: Number((baseStartSec + offsetSec).toFixed(2)),
        w: piece.trim(),
      });
      fullText += (fullText ? ' ' : '') + piece.trim();
    }

    const cleanText = fullText.replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    cues.push({
      id: `yt-${i}-${Math.round(baseStartSec * 100)}`,
      start: Number(baseStartSec.toFixed(2)),
      end: Number((baseStartSec + Math.max(0.5, durSec)).toFixed(2)),
      text: cleanText,
      words: words.length > 0 ? words : undefined,
      source: 'youtube',
    });
  }

  return cues.sort((a, b) => a.start - b.start);
}

/**
 * Parses raw WebVTT or SRT subtitles (e.g., saved directly from yt-dlp / YouTube into public.live.captions).
 */
function parseWebVttOrSrt(raw: string): VideoCaptionCue[] {
  const blocks = raw.replace(/\r\n/g, '\n').split(/\n\n+/);
  const cues: VideoCaptionCue[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;

    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;

    const [rawStart, rawEndPart] = lines[timeLineIdx].split('-->').map((s) => s.trim());
    const rawEnd = (rawEndPart || '').split(/\s+/)[0];
    const start = parseTimestampToSeconds(rawStart);
    const end = parseTimestampToSeconds(rawEnd);
    const textLines = lines.slice(timeLineIdx + 1);
    const cleanText = textLines
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleanText) continue;
    cues.push({
      id: `vtt-${i}-${Math.round(start * 100)}`,
      start,
      end: Math.max(start + 0.5, end),
      text: cleanText,
      source: 'youtube',
    });
  }

  return cues.sort((a, b) => a.start - b.start);
}

function decodeXmlEntities(input: string): string {
  return String(input || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function parseYouTubeXmlTimedText(rawXml: string): VideoCaptionCue[] {
  const cues: VideoCaptionCue[] = [];
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = textRegex.exec(rawXml)) !== null) {
    const attrs = match[1] || '';
    const inner = decodeXmlEntities(String(match[2] || '').replace(/<[^>]+>/g, ' ').replace(/\n/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (!inner) continue;

    const startMatch = attrs.match(/\bstart=["']?([0-9.]+)["']?/i);
    const durMatch = attrs.match(/\bdur=["']?([0-9.]+)["']?/i);
    const start = startMatch ? Number(parseFloat(startMatch[1]).toFixed(2)) : 0;
    const dur = durMatch ? Math.max(0.5, parseFloat(durMatch[1])) : 2.5;

    cues.push({
      id: `xml-${idx}-${Math.round(start * 100)}`,
      start,
      end: Number((start + dur).toFixed(2)),
      text: inner,
      source: 'youtube',
    });
    idx += 1;
  }

  if (cues.length > 0) {
    return cues.sort((a, b) => a.start - b.start);
  }

  // Also support srv3 XML (<p t="ms" d="ms">...)
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  while ((match = pRegex.exec(rawXml)) !== null) {
    const attrs = match[1] || '';
    const inner = decodeXmlEntities(String(match[2] || '').replace(/<[^>]+>/g, ' ').replace(/\n/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (!inner) continue;

    const tMatch = attrs.match(/\bt=["']?([0-9.]+)["']?/i);
    const dMatch = attrs.match(/\bd=["']?([0-9.]+)["']?/i);
    const start = tMatch ? Number((parseFloat(tMatch[1]) / 1000).toFixed(2)) : 0;
    const dur = dMatch ? Math.max(0.5, parseFloat(dMatch[1]) / 1000) : 2.5;

    cues.push({
      id: `srv3-${idx}-${Math.round(start * 100)}`,
      start,
      end: Number((start + dur).toFixed(2)),
      text: inner,
      source: 'youtube',
    });
    idx += 1;
  }

  return cues.sort((a, b) => a.start - b.start);
}

/* Cookie parsing and SAPISIDHASH helpers moved to ./serverYouTubeAuth.ts */

function extractBalancedJsonObject(source: string, markerRegex: RegExp): any | null {
  const m = markerRegex.exec(source);
  if (!m) return null;
  const startIdx = source.indexOf('{', m.index);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(startIdx, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function setQueryParam(rawUrl: string, key: string, value: string | null): string {
  try {
    const u = new URL(rawUrl);
    if (value === null) u.searchParams.delete(key);
    else u.searchParams.set(key, value);
    return u.toString();
  } catch {
    if (value === null) return rawUrl.replace(new RegExp(`([?&])${key}=[^&]*&?`), '$1');
    if (new RegExp(`[?&]${key}=[^&]+`).test(rawUrl)) {
      return rawUrl.replace(new RegExp(`([?&]${key}=)[^&]+`), `$1${encodeURIComponent(value)}`);
    }
    return `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(value)}`;
  }
}

function parseInnerTubeTranscriptResponse(data: any): VideoCaptionCue[] {
  const cues: VideoCaptionCue[] = [];
  const stack: any[] = [data];
  let idx = 0;

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        stack.push(node[i]);
      }
      continue;
    }

    if (node.transcriptSegmentRenderer) {
      const seg = node.transcriptSegmentRenderer;
      const startMs = Number(seg.startMs);
      const endMs = Number(seg.endMs);
      const runs: any[] = Array.isArray(seg?.snippet?.runs) ? seg.snippet.runs : [];
      const text = (runs.map((r) => String(r?.text || '')).join('') || String(seg?.snippet?.simpleText || ''))
        .replace(/\s+/g, ' ')
        .trim();
      if (text && Number.isFinite(startMs)) {
        const start = Number((startMs / 1000).toFixed(2));
        const end = Number.isFinite(endMs) && endMs > startMs
          ? Number((endMs / 1000).toFixed(2))
          : Number((start + 2.5).toFixed(2));
        cues.push({
          id: `it-${idx}-${Math.round(start * 100)}`,
          start,
          end: Math.max(start + 0.3, end),
          text,
          source: 'youtube',
        });
        idx += 1;
      }
      continue;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') stack.push(val);
    }
  }

  return cues.sort((a, b) => a.start - b.start);
}

async function fetchTimedTextCues(
  baseUrl: string,
  headers: Record<string, string>,
  dispatcher: any,
  timeoutMs: number
): Promise<{ cues: VideoCaptionCue[]; errorDetail: string }> {
  const attempts: Array<{ fmt: string | null; label: string }> = [
    { fmt: 'json3', label: 'json3' },
    { fmt: 'vtt', label: 'vtt' },
    { fmt: null, label: 'xml' },
  ];
  const errors: string[] = [];

  for (const att of attempts) {
    const targetUrl = setQueryParam(baseUrl, 'fmt', att.fmt);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const opts: any = { headers, signal: controller.signal };
      if (dispatcher) opts.dispatcher = dispatcher;
      const resp = await fetch(targetUrl, opts);
      clearTimeout(timer);

      const text = await resp.text().catch(() => '');
      if (!resp.ok) {
        errors.push(`${att.label}: HTTP ${resp.status}${text ? ` (${text.slice(0, 80)})` : ''}`);
        if (resp.status === 429) break;
        continue;
      }
      if (!text.trim()) {
        errors.push(`${att.label}: HTTP ${resp.status} 0 bytes`);
        continue;
      }

      if (att.fmt === 'json3') {
        try {
          const json3 = JSON.parse(text);
          const cues = parseYouTubeJson3(json3);
          if (cues.length > 0) return { cues, errorDetail: '' };
          errors.push(`json3: 0 líneas (${Array.isArray(json3?.events) ? json3.events.length : 0} eventos)`);
        } catch {
          errors.push(`json3: no es JSON ("${text.slice(0, 60)}")`);
        }
      } else if (att.fmt === 'vtt') {
        const cues = parseWebVttOrSrt(text);
        if (cues.length > 0) return { cues, errorDetail: '' };
        errors.push(`vtt: 0 líneas (${text.length} bytes)`);
      } else {
        const cues = parseYouTubeXmlTimedText(text);
        if (cues.length > 0) return { cues, errorDetail: '' };
        errors.push(`xml: 0 líneas (${text.length} bytes)`);
      }
    } catch (err: any) {
      clearTimeout(timer);
      errors.push(`${att.label}: ${err?.name === 'AbortError' ? 'timeout' : err?.message || String(err)}`);
    }
  }

  return { cues: [], errorDetail: errors.join(', ') };
}

/**
 * Reads native YouTube captions stored by the scraper in `public.live.captions`
 * (supports WebVTT, SRT, YouTube json3, or JSON cue arrays).
 */
async function tryReadNativeCaptionsFromLiveTable(
  videoId: string
): Promise<{ cues: VideoCaptionCue[]; diagnostic: CaptionAttemptDiagnostic }> {
  try {
    const res: any = await executeQuery(
      `SELECT captions
       FROM public.live
       WHERE video_id = $1 AND captions IS NOT NULL AND captions <> ''
       LIMIT 1`,
      [videoId]
    );
    const raw = String(res.rows?.[0]?.captions || '').trim();
    if (!raw) {
      return {
        cues: [],
        diagnostic: {
          source: 'live_table',
          status: 'empty',
          detail: 'live.captions: sin subtítulos guardados en DB',
        },
      };
    }

    if (raw.startsWith('WEBVTT') || /\d{2}:\d{2}:\d{2}[.,]\d{3}\s*-->/.test(raw)) {
      const cues = parseWebVttOrSrt(raw);
      return {
        cues,
        diagnostic: {
          source: 'live_table',
          status: cues.length > 0 ? 'ok' : 'empty',
          detail:
            cues.length > 0
              ? `live.captions: ${cues.length} líneas (VTT/SRT)`
              : `live.captions: VTT/SRT con 0 líneas (${raw.length} bytes)`,
        },
      };
    }

    if (raw.startsWith('{') || raw.startsWith('[')) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.events)) {
        const cues = parseYouTubeJson3(parsed);
        return {
          cues,
          diagnostic: {
            source: 'live_table',
            status: cues.length > 0 ? 'ok' : 'empty',
            detail:
              cues.length > 0
                ? `live.captions: ${cues.length} líneas (json3)`
                : `live.captions: json3 con 0 líneas (${parsed.events.length} eventos)`,
          },
        };
      }
      if (Array.isArray(parsed)) {
        const cues = parsed
          .map((item: any, idx: number) => {
            const start =
              item.offset !== undefined
                ? Number(item.offset) > 10000
                  ? Number(item.offset) / 1000
                  : Number(item.offset)
                : parseTimestampToSeconds(item.start ?? 0);
            const end =
              item.end !== undefined
                ? parseTimestampToSeconds(item.end)
                : item.duration !== undefined
                ? start + (Number(item.duration) > 1000 ? Number(item.duration) / 1000 : Number(item.duration))
                : start + 3;
            const text = String(item.text || '').replace(/\s+/g, ' ').trim();
            return {
              id: `db-yt-${idx}-${Math.round(start * 100)}`,
              start: Number(start.toFixed(2)),
              end: Number(Math.max(start + 0.5, end).toFixed(2)),
              text,
              source: 'youtube' as const,
            };
          })
          .filter((c) => c.text.length > 0)
          .sort((a, b) => a.start - b.start);
        return {
          cues,
          diagnostic: {
            source: 'live_table',
            status: cues.length > 0 ? 'ok' : 'empty',
            detail:
              cues.length > 0
                ? `live.captions: ${cues.length} líneas (JSON array)`
                : `live.captions: JSON array con 0 líneas (${parsed.length} items)`,
          },
        };
      }
    }

    return {
      cues: [],
      diagnostic: {
        source: 'live_table',
        status: 'error',
        detail: `live.captions: formato no reconocido (${raw.length} bytes, inicio="${raw.slice(0, 60)}")`,
      },
    };
  } catch (err: any) {
    return {
      cues: [],
      diagnostic: {
        source: 'live_table',
        status: 'error',
        detail: `live.captions: error leyendo DB (${err?.message || String(err)})`,
      },
    };
  }
}

function mapSupadataSegmentsToCues(segments: any[]): VideoCaptionCue[] {
  return segments
    .map((seg: any, idx: number) => {
      const start = Number((Number(seg.offset || 0) / 1000).toFixed(2));
      const dur = Number((Number(seg.duration || 2500) / 1000).toFixed(2));
      const text = String(seg.text || '').replace(/\s+/g, ' ').trim();
      return {
        id: `supa-${idx}-${Math.round(start * 100)}`,
        start,
        end: Number((start + Math.max(0.5, dur)).toFixed(2)),
        text,
        source: 'youtube' as const,
      };
    })
    .filter((c) => c.text.length > 0)
    .sort((a, b) => a.start - b.start);
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<{ status: number; ok: boolean; data: any; rawText: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { headers, signal: controller.signal });
    const rawText = await resp.text().catch(() => '');
    let data: any = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
    }
    return { status: resp.status, ok: resp.ok, data, rawText };
  } finally {
    clearTimeout(timeout);
  }
}

async function pollSupadataTranscriptJob(
  jobId: string,
  apiKey: string,
  videoId: string
): Promise<{ cues: VideoCaptionCue[]; detail?: string }> {
  const jobUrl = `https://api.supadata.ai/v1/transcript/${encodeURIComponent(jobId)}`;
  const deadline = Date.now() + 180_000; // up to 3 minutes for AI transcription on long streams
  let attempt = 0;
  let lastJobStatus = 'queued';
  let lastPollErr = '';

  while (Date.now() < deadline) {
    attempt += 1;
    await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 2000 : 2500));

    try {
      const res = await fetchJsonWithTimeout(jobUrl, { 'x-api-key': apiKey }, 15_000);
      if (!res.ok) {
        const msg = res.data?.message || res.data?.error || res.rawText.slice(0, 200) || `HTTP ${res.status}`;
        lastPollErr = `HTTP ${res.status} (${msg})`;
        if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 404) {
          console.warn(`[videoCaptions] Supadata job ${jobId} (${videoId}) failed:`, lastPollErr);
          return { cues: [], detail: `job ${jobId}: ${lastPollErr}` };
        }
        continue;
      }

      const jobStatus = String(res.data?.status || '').toLowerCase();
      if (jobStatus) lastJobStatus = jobStatus;

      if (jobStatus === 'failed' || jobStatus === 'error') {
        const msg = res.data?.error || res.data?.message || res.rawText.slice(0, 200) || 'sin detalle';
        console.warn(`[videoCaptions] Supadata job ${jobId} (${videoId}) status=${jobStatus}:`, msg);
        return { cues: [], detail: `job ${jobId} status=${jobStatus}: ${msg}` };
      }

      if (Array.isArray(res.data?.content) && res.data.content.length > 0) {
        return { cues: mapSupadataSegmentsToCues(res.data.content) };
      }

      if (jobStatus === 'completed') {
        const langs = Array.isArray(res.data?.availableLangs)
          ? res.data.availableLangs.join(',') || 'ninguno'
          : 'n/a';
        return {
          cues: [],
          detail: `job ${jobId} completado con 0 segmentos (lang=${res.data?.lang ?? 'n/a'}, availableLangs=${langs})`,
        };
      }
    } catch (err: any) {
      lastPollErr = err?.name === 'AbortError' ? 'timeout >15s' : err?.message || String(err);
      console.warn(`[videoCaptions] Supadata job poll error (${jobId}):`, lastPollErr);
    }
  }

  console.warn(`[videoCaptions] Supadata job ${jobId} (${videoId}) timed out after 180s`);
  return {
    cues: [],
    detail: `job ${jobId} timeout >180s (último status=${lastJobStatus}${lastPollErr ? `, último error=${lastPollErr}` : ''})`,
  };
}

/**
 * Fetches YouTube captions via Supadata universal `/v1/transcript` with `mode=native`
 * (only fetches existing YouTube captions; avoids per-minute AI transcription costs).
 * Accepts either `SUPADATA_API_KEY` or `SUPADATA_KEY`.
 */
async function tryFetchSupadataYouTubeCaptions(
  videoId: string
): Promise<{ cues: VideoCaptionCue[]; diagnostic: CaptionAttemptDiagnostic }> {
  const apiKey = (process.env.SUPADATA_API_KEY || process.env.SUPADATA_KEY || '').trim();
  if (!apiKey) {
    return {
      cues: [],
      diagnostic: {
        source: 'supadata',
        status: 'skipped',
        detail: 'Supadata: SUPADATA_API_KEY / SUPADATA_KEY no configurada',
      },
    };
  }

  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  const attempts = [
    {
      label: 'lang=es',
      url: `https://api.supadata.ai/v1/transcript?url=${encodeURIComponent(watchUrl)}&lang=es&mode=native`,
    },
    {
      label: 'auto',
      url: `https://api.supadata.ai/v1/transcript?url=${encodeURIComponent(watchUrl)}&mode=native`,
    },
  ];
  const attemptErrors: string[] = [];
  let hadHttpError = false;

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    try {
      const res = await fetchJsonWithTimeout(attempt.url, { 'x-api-key': apiKey }, 25_000);

      if (res.status === 202 || (res.ok && res.data?.jobId && !Array.isArray(res.data?.content))) {
        const jobId = String(res.data?.jobId || '').trim();
        if (jobId) {
          const jobRes = await pollSupadataTranscriptJob(jobId, apiKey, videoId);
          if (jobRes.cues.length > 0) {
            return {
              cues: jobRes.cues,
              diagnostic: {
                source: 'supadata',
                status: 'ok',
                detail: `Supadata (${attempt.label}): ${jobRes.cues.length} líneas`,
              },
            };
          }
          attemptErrors.push(`${attempt.label}: ${jobRes.detail || 'job vacío'}`);
        } else {
          attemptErrors.push(`${attempt.label}: HTTP ${res.status} sin jobId`);
        }
        continue;
      }

      if (!res.ok) {
        hadHttpError = true;
        const msg =
          res.data?.message ||
          res.data?.error ||
          res.data?.detail ||
          res.rawText.slice(0, 200) ||
          '(sin detalle)';
        const errText = `${attempt.label}: HTTP ${res.status} (${msg})`;
        attemptErrors.push(errText);
        console.warn(`[videoCaptions] Supadata HTTP ${res.status} for ${videoId}:`, msg);
        if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) {
          return {
            cues: [],
            diagnostic: {
              source: 'supadata',
              status: 'error',
              detail: `Supadata: ${attemptErrors.join('; ')}`,
            },
          };
        }
        continue;
      }

      const segments: any[] = Array.isArray(res.data?.content) ? res.data.content : [];
      const cues = mapSupadataSegmentsToCues(segments);
      if (cues.length > 0) {
        return {
          cues,
          diagnostic: {
            source: 'supadata',
            status: 'ok',
            detail: `Supadata (${attempt.label}): ${cues.length} líneas`,
          },
        };
      }
      const langs = Array.isArray(res.data?.availableLangs)
        ? res.data.availableLangs.join(',') || 'ninguno'
        : 'n/a';
      const extraMsg = res.data?.message || res.data?.error || '';
      attemptErrors.push(
        `${attempt.label}: HTTP ${res.status} con 0 segmentos (lang=${res.data?.lang ?? 'n/a'}, availableLangs=${langs}${extraMsg ? `, msg=${extraMsg}` : ''})`
      );
    } catch (err: any) {
      hadHttpError = true;
      const errMsg = err?.name === 'AbortError' ? 'timeout >25s' : err?.message || String(err);
      attemptErrors.push(`${attempt.label}: ${errMsg}`);
      console.warn(`[videoCaptions] Supadata fetch error for ${videoId}:`, errMsg);
    }
  }

  return {
    cues: [],
    diagnostic: {
      source: 'supadata',
      status: hadHttpError ? 'error' : 'empty',
      detail: `Supadata: ${attemptErrors.join(' | ') || '0 segmentos'}`,
    },
  };
}

/**
 * Fetches YouTube's exact native json3/vtt/xml caption track via:
 * 1) Authenticated WatchPage + WEB InnerTube client (when YOUTUBE_COOKIES env var is configured)
 * 2) Direct or proxied (`YOUTUBE_PROXY_URL`) InnerTube ANDROID / ANDROID_VR
 */
async function probeAndFetchNativeYouTubeCaptions(videoId: string): Promise<{
  cues: VideoCaptionCue[];
  playability: 'ok' | 'unavailable' | 'blocked' | 'timedtext_failed';
  diagnostic: CaptionAttemptDiagnostic;
}> {
  let dispatcher: any = undefined;
  const proxyUrl = process.env.YOUTUBE_PROXY_URL;
  let proxyNote = '';
  if (proxyUrl) {
    try {
      const undiciMod: any = await import('undici');
      if (undiciMod?.ProxyAgent) {
        dispatcher = new undiciMod.ProxyAgent(proxyUrl);
        proxyNote = 'via proxy';
      }
    } catch (err: any) {
      proxyNote = `proxy error (${err?.message || err})`;
    }
  }

  const clientDetails: string[] = [];
  if (proxyNote) clientDetails.push(proxyNote);

  let sawUnavailable = false;
  let sawOkWithoutTracks = false;
  let sawBlockedOrError = false;
  let sawTimedtextFailed = false;

  // 0. Try stored YouTube OAuth2 (TV Device Sign-In) via youtubei.js
  try {
    const oauthTokens = await getStoredYouTubeOAuthTokens();
    if (oauthTokens) {
      ensureYouTubeJsEvaluator();
      const ytProxyFetch = await createYouTubeProxyFetch();
      const trackFetchTimeout = proxyUrl ? 9000 : 6000;
      try {
        const yt = await Innertube.create({
          retrieve_player: false,
          generate_session_locally: true,
          client_type: ClientType.TV,
          ...(ytProxyFetch ? { fetch: ytProxyFetch as any } : {}),
        });
        yt.session.on('update-credentials', (ev: any) => {
          if (ev?.credentials?.access_token && ev?.credentials?.refresh_token) {
            saveYouTubeOAuthTokens({
              ...oauthTokens,
              access_token: String(ev.credentials.access_token),
              expiry_date: String(ev.credentials.expiry_date || oauthTokens.expiry_date),
            }).catch(() => {});
          }
        });
        await yt.session.signIn(buildYouTubeJsOAuth2Tokens(oauthTokens));

        const info = await yt.getBasicInfo(videoId);
        const oStatus = String(info?.playability_status?.status || 'UNKNOWN').toUpperCase();
        const oReason = String(info?.playability_status?.reason || '').trim();
        const tracks: any[] = info?.captions?.caption_tracks || [];

        if (tracks.length > 0) {
          const trackListDesc = tracks
            .map((t) => `${t.language_code || '?'}${t.kind === 'asr' ? '(asr)' : ''}`)
            .join(',');
          const preferred =
            tracks.find((t) => String(t.language_code || '').startsWith('es') && t.kind !== 'asr') ||
            tracks.find((t) => String(t.language_code || '').startsWith('es')) ||
            tracks[0];
          if (preferred?.base_url) {
            let tt = await fetchTimedTextCues(
              String(preferred.base_url),
              { 'User-Agent': DESKTOP_CHROME_UA },
              dispatcher,
              trackFetchTimeout
            );
            if (tt.cues.length === 0 && oauthTokens.access_token) {
              tt = await fetchTimedTextCues(
                String(preferred.base_url),
                {
                  'User-Agent': DESKTOP_CHROME_UA,
                  Authorization: `Bearer ${oauthTokens.access_token}`,
                },
                dispatcher,
                trackFetchTimeout
              );
            }
            if (tt.cues.length > 0) {
              return {
                cues: tt.cues,
                playability: 'ok',
                diagnostic: {
                  source: 'youtube_innertube',
                  status: 'ok',
                  detail: `YouTube TV (OAuth): ${tt.cues.length} líneas (${preferred.language_code})`,
                },
              };
            }
            sawTimedtextFailed = true;
            clientDetails.push(
              `TV (OAuth): tracks=[${trackListDesc}], timedtext (${tt.errorDetail})`
            );
          }
        } else {
          if (oStatus === 'OK') sawOkWithoutTracks = true;
          else if (oStatus === 'UNPLAYABLE' || oStatus === 'ERROR') sawUnavailable = true;
          else sawBlockedOrError = true;
          clientDetails.push(
            `TV (OAuth): playability=${oStatus}${oReason ? ` ("${oReason}")` : ''}, captionTracks=0`
          );
        }

        // 0B. InnerTube getTranscript via full VideoInfo (bypasses timedtext endpoint if rate-limited)
        try {
          const fullInfo = await yt.getInfo(videoId);
          const fullTracks: any[] = fullInfo?.captions?.caption_tracks || [];
          if (fullTracks.length > 0 && tracks.length === 0) {
            const prefFull =
              fullTracks.find((t) => String(t.language_code || '').startsWith('es') && t.kind !== 'asr') ||
              fullTracks.find((t) => String(t.language_code || '').startsWith('es')) ||
              fullTracks[0];
            if (prefFull?.base_url) {
              const ttFull = await fetchTimedTextCues(
                String(prefFull.base_url),
                { 'User-Agent': DESKTOP_CHROME_UA },
                dispatcher,
                trackFetchTimeout
              );
              if (ttFull.cues.length > 0) {
                return {
                  cues: ttFull.cues,
                  playability: 'ok',
                  diagnostic: {
                    source: 'youtube_innertube',
                    status: 'ok',
                    detail: `YouTube TV getInfo (OAuth): ${ttFull.cues.length} líneas (${prefFull.language_code})`,
                  },
                };
              }
            }
          }
          const transcriptData: any = await fullInfo.getTranscript().catch(() => null);
          const segments: any[] =
            transcriptData?.transcript?.content?.body?.initial_segments || [];
          if (Array.isArray(segments) && segments.length > 0) {
            const cues: VideoCaptionCue[] = [];
            for (let idx = 0; idx < segments.length; idx++) {
              const seg = segments[idx];
              const startMs = Number(seg?.start_ms);
              const endMs = Number(seg?.end_ms);
              const text = String(seg?.snippet?.text || '')
                .replace(/\s+/g, ' ')
                .trim();
              if (text && Number.isFinite(startMs)) {
                const start = Number((startMs / 1000).toFixed(2));
                const end =
                  Number.isFinite(endMs) && endMs > startMs
                    ? Number((endMs / 1000).toFixed(2))
                    : Number((start + 2.5).toFixed(2));
                cues.push({
                  id: `yt-oauth-${idx}-${Math.round(start * 100)}`,
                  start,
                  end: Math.max(start + 0.3, end),
                  text,
                  source: 'youtube',
                });
              }
            }
            if (cues.length > 0) {
              return {
                cues,
                playability: 'ok',
                diagnostic: {
                  source: 'youtube_innertube',
                  status: 'ok',
                  detail: `YouTube getTranscript (OAuth): ${cues.length} líneas`,
                },
              };
            }
          }
        } catch (trErr: any) {
          clientDetails.push(`TV getTranscript (OAuth): ${String(trErr?.message || trErr).slice(0, 100)}`);
        }
      } catch (err: any) {
        sawBlockedOrError = true;
        clientDetails.push(`TV (OAuth): ${String(err?.message || err).slice(0, 120)}`);
      }
    }
  } catch (err: any) {
    clientDetails.push(`OAuth load error: ${String(err?.message || err).slice(0, 100)}`);
  }

  const cookiesResult = await getEffectiveYouTubeCookies();
  const parsedCookies = cookiesResult.parsed;
  if (cookiesResult.rawError && !parsedCookies) {
    clientDetails.push(`YOUTUBE_COOKIES (${cookiesResult.source || 'config'}): ${cookiesResult.rawError}`);
  } else if (parsedCookies) {
    const hasSapisid = Boolean(
      parsedCookies.cookiesMap.get('SAPISID') || parsedCookies.cookiesMap.get('__Secure-3PAPISID')
    );
    if (!hasSapisid) {
      clientDetails.push(
        `YOUTUBE_COOKIES (${parsedCookies.format}, ${parsedCookies.count} cookies): falta SAPISID / __Secure-3PAPISID`
      );
    }

    const authHeaders = buildYouTubeAuthHeaders(parsedCookies, videoId);
    const trackHeaders: Record<string, string> = {
      Cookie: parsedCookies.cookieHeader,
      Referer: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      Origin: 'https://www.youtube.com',
      'User-Agent': DESKTOP_CHROME_UA,
    };
    const trackFetchTimeout = proxyUrl ? 9000 : 6000;

    let extractedApiKey = '';
    let extractedClientVersion = '2.20250201.00.00';
    let extractedVisitorData = '';
    let extractedTranscriptParams = '';

    // 1A. Authenticated Watch Page HTML (ytInitialPlayerResponse)
    try {
      const watchCtrl = new AbortController();
      const watchTimer = setTimeout(() => watchCtrl.abort(), proxyUrl ? 10000 : 7000);
      const watchOpts: any = {
        headers: {
          Cookie: parsedCookies.cookieHeader,
          'User-Agent': DESKTOP_CHROME_UA,
          'Accept-Language': 'es-AR,es;q=0.9,en;q=0.8',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal: watchCtrl.signal,
      };
      if (dispatcher) watchOpts.dispatcher = dispatcher;

      const watchResp = await fetch(
        `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=es&has_verified=1&bpctr=9999999999`,
        watchOpts
      );
      clearTimeout(watchTimer);

      if (watchResp.ok) {
        const html = await watchResp.text();
        const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
        if (apiKeyMatch?.[1]) extractedApiKey = apiKeyMatch[1];
        const verMatch = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
        if (verMatch?.[1]) extractedClientVersion = verMatch[1];
        const visMatch = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/);
        if (visMatch?.[1]) extractedVisitorData = visMatch[1];
        const tpMatch = html.match(/"getTranscriptEndpoint"\s*:\s*\{\s*"params"\s*:\s*"([^"]+)"/);
        if (tpMatch?.[1]) extractedTranscriptParams = tpMatch[1];

        const playerResp = extractBalancedJsonObject(html, /ytInitialPlayerResponse\s*=\s*\{/);
        if (playerResp) {
          const wStatus = String(playerResp?.playabilityStatus?.status || 'UNKNOWN').toUpperCase();
          const wReason = String(
            playerResp?.playabilityStatus?.reason ||
              playerResp?.playabilityStatus?.errorScreen?.playerErrorMessageRenderer?.reason?.simpleText ||
              ''
          ).trim();
          const wTracks: any[] =
            playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

          if (wTracks.length > 0) {
            const trackListDesc = wTracks
              .map((t) => `${t.languageCode || '?'}${t.kind === 'asr' ? '(asr)' : ''}`)
              .join(',');
            const preferred =
              wTracks.find((t) => String(t.languageCode || '').startsWith('es') && t.kind !== 'asr') ||
              wTracks.find((t) => String(t.languageCode || '').startsWith('es')) ||
              wTracks[0];
            if (preferred?.baseUrl) {
              const tt = await fetchTimedTextCues(
                String(preferred.baseUrl),
                trackHeaders,
                dispatcher,
                trackFetchTimeout
              );
              if (tt.cues.length > 0) {
                return {
                  cues: tt.cues,
                  playability: 'ok',
                  diagnostic: {
                    source: 'youtube_innertube',
                    status: 'ok',
                    detail: `YouTube WatchPage (cookies): ${tt.cues.length} líneas (${preferred.languageCode})`,
                  },
                };
              }
              sawTimedtextFailed = true;
              clientDetails.push(
                `WatchPage (cookies): tracks=[${trackListDesc}], falló timedtext (${tt.errorDetail})`
              );
            }
          } else {
            if (wStatus === 'OK') sawOkWithoutTracks = true;
            else if (wStatus === 'UNPLAYABLE' || wStatus === 'ERROR') sawUnavailable = true;
            else sawBlockedOrError = true;
            clientDetails.push(
              `WatchPage (cookies): playability=${wStatus}${wReason ? ` ("${wReason}")` : ''}, captionTracks=0`
            );
          }
        } else {
          sawBlockedOrError = true;
          const loggedInHint = html.includes('SIGN_IN') && !html.includes('INNERTUBE_API_KEY');
          clientDetails.push(
            `WatchPage (cookies): HTML sin ytInitialPlayerResponse (${html.length} bytes${loggedInHint ? ', posible sesión expirada' : ''})`
          );
        }
      } else {
        sawBlockedOrError = true;
        clientDetails.push(`WatchPage (cookies): HTTP ${watchResp.status}`);
      }
    } catch (err: any) {
      sawBlockedOrError = true;
      clientDetails.push(
        `WatchPage (cookies): ${err?.name === 'AbortError' ? 'timeout' : err?.message || String(err)}`
      );
    }

    // 1B. Authenticated WEB InnerTube client (with SAPISIDHASH)
    try {
      const webCtrl = new AbortController();
      const webTimer = setTimeout(() => webCtrl.abort(), proxyUrl ? 8000 : 5000);
      const webUrl = extractedApiKey
        ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(extractedApiKey)}&prettyPrint=false`
        : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

      const webHeaders: Record<string, string> = {
        ...authHeaders,
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': extractedClientVersion,
      };
      if (extractedVisitorData) {
        webHeaders['X-Goog-Visitor-Id'] = extractedVisitorData;
      }

      const webOpts: any = {
        method: 'POST',
        headers: webHeaders,
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: extractedClientVersion,
              hl: 'es',
              gl: 'AR',
              ...(extractedVisitorData ? { visitorData: extractedVisitorData } : {}),
            },
          },
          videoId,
        }),
        signal: webCtrl.signal,
      };
      if (dispatcher) webOpts.dispatcher = dispatcher;

      const webResp = await fetch(webUrl, webOpts);
      clearTimeout(webTimer);

      if (!webResp.ok) {
        sawBlockedOrError = true;
        const snippet = await webResp.text().catch(() => '');
        clientDetails.push(
          `WEB (cookies): player HTTP ${webResp.status}${snippet ? ` (${snippet.slice(0, 100)})` : ''}`
        );
      } else {
        const webData: any = await webResp.json().catch(() => null);
        const wStatus = String(webData?.playabilityStatus?.status || 'UNKNOWN').toUpperCase();
        const wReason = String(
          webData?.playabilityStatus?.reason ||
            webData?.playabilityStatus?.errorScreen?.playerErrorMessageRenderer?.reason?.simpleText ||
            ''
        ).trim();
        const wTracks: any[] = webData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

        if (wTracks.length > 0) {
          const trackListDesc = wTracks
            .map((t) => `${t.languageCode || '?'}${t.kind === 'asr' ? '(asr)' : ''}`)
            .join(',');
          const preferred =
            wTracks.find((t) => String(t.languageCode || '').startsWith('es') && t.kind !== 'asr') ||
            wTracks.find((t) => String(t.languageCode || '').startsWith('es')) ||
            wTracks[0];
          if (preferred?.baseUrl) {
            const tt = await fetchTimedTextCues(
              String(preferred.baseUrl),
              trackHeaders,
              dispatcher,
              trackFetchTimeout
            );
            if (tt.cues.length > 0) {
              return {
                cues: tt.cues,
                playability: 'ok',
                diagnostic: {
                  source: 'youtube_innertube',
                  status: 'ok',
                  detail: `YouTube WEB (cookies): ${tt.cues.length} líneas (${preferred.languageCode})`,
                },
              };
            }
            sawTimedtextFailed = true;
            clientDetails.push(
              `WEB (cookies): tracks=[${trackListDesc}], falló timedtext (${tt.errorDetail})`
            );
          }
        } else {
          if (wStatus === 'OK') sawOkWithoutTracks = true;
          else if (wStatus === 'UNPLAYABLE' || wStatus === 'ERROR') sawUnavailable = true;
          else sawBlockedOrError = true;
          clientDetails.push(
            `WEB (cookies): playability=${wStatus}${wReason ? ` ("${wReason}")` : ''}, captionTracks=0`
          );
        }
      }
    } catch (err: any) {
      sawBlockedOrError = true;
      clientDetails.push(
        `WEB (cookies): ${err?.name === 'AbortError' ? 'timeout' : err?.message || String(err)}`
      );
    }

    // 1C. Authenticated WEB InnerTube get_transcript (bypasses /api/timedtext when IP-rate-limited)
    if (extractedTranscriptParams) {
      try {
        const gtCtrl = new AbortController();
        const gtTimer = setTimeout(() => gtCtrl.abort(), proxyUrl ? 8000 : 6000);
        const gtUrl = extractedApiKey
          ? `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(extractedApiKey)}&prettyPrint=false`
          : 'https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false';

        const gtHeaders: Record<string, string> = {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-YouTube-Client-Name': '1',
          'X-YouTube-Client-Version': extractedClientVersion,
        };
        if (extractedVisitorData) {
          gtHeaders['X-Goog-Visitor-Id'] = extractedVisitorData;
        }

        const gtOpts: any = {
          method: 'POST',
          headers: gtHeaders,
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion: extractedClientVersion,
                hl: 'es',
                gl: 'AR',
                ...(extractedVisitorData ? { visitorData: extractedVisitorData } : {}),
              },
            },
            params: extractedTranscriptParams,
            externalVideoId: videoId,
          }),
          signal: gtCtrl.signal,
        };
        if (dispatcher) gtOpts.dispatcher = dispatcher;

        const gtResp = await fetch(gtUrl, gtOpts);
        clearTimeout(gtTimer);

        if (gtResp.ok) {
          const gtJson: any = await gtResp.json().catch(() => null);
          const cues = parseInnerTubeTranscriptResponse(gtJson);
          if (cues.length > 0) {
            return {
              cues,
              playability: 'ok',
              diagnostic: {
                source: 'youtube_innertube',
                status: 'ok',
                detail: `YouTube get_transcript (cookies): ${cues.length} líneas`,
              },
            };
          }
          clientDetails.push('get_transcript (cookies): HTTP 200 pero 0 segmentos');
        } else {
          const snippet = await gtResp.text().catch(() => '');
          clientDetails.push(
            `get_transcript (cookies): HTTP ${gtResp.status}${snippet ? ` (${snippet.slice(0, 100)})` : ''}`
          );
        }
      } catch (err: any) {
        clientDetails.push(
          `get_transcript (cookies): ${err?.name === 'AbortError' ? 'timeout' : err?.message || String(err)}`
        );
      }
    }
  } else {
    clientDetails.push('YOUTUBE_COOKIES: no configurada');
  }

  const clients = [
    {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
    },
    {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L)',
    },
  ];

  for (const c of clients) {
    try {
      const controller = new AbortController();
      const timeoutMs = proxyUrl ? 7000 : 3000;
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const fetchOpts: any = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': c.ua,
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: c.clientName,
              clientVersion: c.clientVersion,
              hl: 'es',
              gl: 'AR',
            },
          },
          videoId,
        }),
        signal: controller.signal,
      };
      if (dispatcher) fetchOpts.dispatcher = dispatcher;

      const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', fetchOpts);
      clearTimeout(timeout);
      if (!resp.ok) {
        sawBlockedOrError = true;
        const bodySnippet = await resp.text().catch(() => '');
        clientDetails.push(
          `${c.clientName}: player HTTP ${resp.status}${bodySnippet ? ` (${bodySnippet.slice(0, 100)})` : ''}`
        );
        continue;
      }

      const data: any = await resp.json().catch(() => null);
      if (!data) {
        sawBlockedOrError = true;
        clientDetails.push(`${c.clientName}: respuesta player no es JSON válido`);
        continue;
      }

      const status = String(data?.playabilityStatus?.status || 'UNKNOWN').toUpperCase();
      const reasonText = String(
        data?.playabilityStatus?.reason ||
          data?.playabilityStatus?.errorScreen?.playerErrorMessageRenderer?.reason?.simpleText ||
          ''
      ).trim();

      if (status === 'UNPLAYABLE' || status === 'ERROR') {
        sawUnavailable = true;
        clientDetails.push(
          `${c.clientName}: playability=${status}${reasonText ? ` ("${reasonText}")` : ''}`
        );
        continue;
      }

      const tracks: any[] = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      if (!tracks.length) {
        if (status === 'OK') {
          sawOkWithoutTracks = true;
        } else {
          sawBlockedOrError = true;
        }
        clientDetails.push(
          `${c.clientName}: playability=${status}${reasonText ? ` ("${reasonText}")` : ''}, captionTracks=0`
        );
        continue;
      }

      const trackListDesc = tracks
        .map((t) => `${t.languageCode || '?'}${t.kind === 'asr' ? '(asr)' : ''}`)
        .join(',');

      const preferred =
        tracks.find((t) => String(t.languageCode || '').startsWith('es') && t.kind !== 'asr') ||
        tracks.find((t) => String(t.languageCode || '').startsWith('es')) ||
        tracks[0];

      if (!preferred?.baseUrl) {
        sawTimedtextFailed = true;
        clientDetails.push(`${c.clientName}: tracks=[${trackListDesc}] pero baseUrl vacía`);
        continue;
      }

      const tt = await fetchTimedTextCues(
        String(preferred.baseUrl),
        { 'User-Agent': c.ua },
        dispatcher,
        proxyUrl ? 9000 : 5000
      );
      if (tt.cues.length > 0) {
        return {
          cues: tt.cues,
          playability: 'ok',
          diagnostic: {
            source: 'youtube_innertube',
            status: 'ok',
            detail: `YouTube ${c.clientName}: ${tt.cues.length} líneas (${preferred.languageCode})`,
          },
        };
      }

      sawTimedtextFailed = true;
      clientDetails.push(`${c.clientName}: tracks=[${trackListDesc}], timedtext (${tt.errorDetail})`);
    } catch (err: any) {
      sawBlockedOrError = true;
      const msg = err?.name === 'AbortError' ? 'timeout' : err?.message || String(err);
      clientDetails.push(`${c.clientName}: ${msg}`);
    }
  }

  const playability: 'ok' | 'unavailable' | 'blocked' | 'timedtext_failed' = sawTimedtextFailed
    ? 'timedtext_failed'
    : sawUnavailable && !sawOkWithoutTracks
    ? 'unavailable'
    : sawBlockedOrError
    ? 'blocked'
    : 'ok';

  return {
    cues: [],
    playability,
    diagnostic: {
      source: 'youtube_innertube',
      status: playability === 'ok' ? 'empty' : 'error',
      detail: `YouTube InnerTube: ${clientDetails.join(' ; ') || 'sin respuesta'}`,
    },
  };
}

async function saveNativeYouTubeCuesToDb(videoId: string, cues: VideoCaptionCue[]): Promise<void> {
  try {
    await executeQuery(
      `INSERT INTO public.video_captions_cache (video_id, window_start, cues_json, source, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (video_id, window_start)
       DO UPDATE SET cues_json = EXCLUDED.cues_json, source = EXCLUDED.source, updated_at = NOW()`,
      [videoId, YT_FULL_WINDOW_KEY, JSON.stringify(cues), CACHE_SOURCE_YT]
    );
  } catch {
    // ignore
  }
}

async function readCachedNativeYouTubeCues(videoId: string): Promise<VideoCaptionCue[] | null> {
  try {
    const res: any = await executeQuery(
      `SELECT cues_json
       FROM public.video_captions_cache
       WHERE video_id = $1 AND window_start = $2 AND source = $3
       LIMIT 1`,
      [videoId, YT_FULL_WINDOW_KEY, CACHE_SOURCE_YT]
    );
    if (res.rows?.length > 0) {
      const parsed = JSON.parse(res.rows[0].cues_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Fetches ONLY literal native YouTube captions (never calls Gemini, avoiding 429 quota exhaustion
 * and ensuring 100% parity with YouTube's embed captions whenever a native source is available):
 * 1. PostgreSQL cache (`public.video_captions_cache`)
 * 2. Scraper-populated `public.live.captions` (WebVTT / SRT / json3 / JSON cues)
 * 3. Supadata API (`SUPADATA_API_KEY`)
 * 4. Direct or proxied (`YOUTUBE_PROXY_URL`) YouTube InnerTube `json3`
 */
export async function getVideoCaptions(options: {
  video_id: string;
  start_date?: string | null;
  end_date?: string | null;
  duration?: number | null;
  priority_time?: number | null;
  is_live?: boolean;
  download_all?: boolean;
}): Promise<VideoCaptionsResult> {
  const { video_id, download_all } = options;
  await ensureCaptionsTable();

  // 1. Instant DB cache check
  const cached = await readCachedNativeYouTubeCues(video_id);
  if (cached && cached.length > 0) {
    return {
      cues: cached,
      status: 'complete',
      progress: 100,
      completed_chunks: 1,
      total_chunks: 1,
      duration_sec: Math.ceil(cached[cached.length - 1].end || 0),
      source: 'youtube',
    };
  }

  // 2. Check if scraper already stored VTT / json3 / cues in public.live.captions
  const liveTableRes = await tryReadNativeCaptionsFromLiveTable(video_id);
  if (liveTableRes.cues.length > 0) {
    await saveNativeYouTubeCuesToDb(video_id, liveTableRes.cues);
    return {
      cues: liveTableRes.cues,
      status: 'complete',
      progress: 100,
      completed_chunks: 1,
      total_chunks: 1,
      duration_sec: Math.ceil(liveTableRes.cues[liveTableRes.cues.length - 1].end || 0),
      source: 'youtube',
    };
  }

  // Deduplicate concurrent native/Supadata fetch attempts for the same video_id
  const existingPromise = inFlightNativeFetches.get(video_id);

  // Passive GET without download_all returns downloading if active, or idle otherwise
  if (!download_all) {
    if (existingPromise) {
      return {
        cues: [],
        status: 'downloading',
        progress: 25,
        completed_chunks: 0,
        total_chunks: 1,
        duration_sec: 0,
      };
    }
    return {
      cues: [],
      status: 'idle',
      progress: 0,
      completed_chunks: 0,
      total_chunks: 1,
      duration_sec: 0,
    };
  }

  if (existingPromise) {
    return existingPromise;
  }

  const fetchPromise = (async (): Promise<VideoCaptionsResult> => {
    const diagnostics: CaptionAttemptDiagnostic[] = [liveTableRes.diagnostic];

    // 3. Try Supadata universal `/v1/transcript` (`mode=native`) if SUPADATA_API_KEY / SUPADATA_KEY is configured
    const supadataRes = await tryFetchSupadataYouTubeCaptions(video_id);
    diagnostics.push(supadataRes.diagnostic);
    if (supadataRes.cues.length > 0) {
      await saveNativeYouTubeCuesToDb(video_id, supadataRes.cues);
      return {
        cues: supadataRes.cues,
        status: 'complete',
        progress: 100,
        completed_chunks: 1,
        total_chunks: 1,
        duration_sec: Math.ceil(supadataRes.cues[supadataRes.cues.length - 1].end || 0),
        source: 'youtube',
      };
    }

    // 4. Try direct or proxied YouTube InnerTube json3
    const ytProbe = await probeAndFetchNativeYouTubeCaptions(video_id);
    diagnostics.push(ytProbe.diagnostic);
    if (ytProbe.cues.length > 0) {
      await saveNativeYouTubeCuesToDb(video_id, ytProbe.cues);
      return {
        cues: ytProbe.cues,
        status: 'complete',
        progress: 100,
        completed_chunks: 1,
        total_chunks: 1,
        duration_sec: Math.ceil(ytProbe.cues[ytProbe.cues.length - 1].end || 0),
        source: 'youtube',
      };
    }

    const reason: VideoCaptionsResult['reason'] =
      ytProbe.playability === 'timedtext_failed'
        ? 'timedtext_failed'
        : ytProbe.playability === 'unavailable'
        ? 'video_unavailable'
        : ytProbe.playability === 'blocked'
        ? 'youtube_ip_blocked'
        : supadataRes.diagnostic.status === 'error'
        ? 'supadata_error'
        : 'no_captions';

    const errorDetail = diagnostics.map((d) => d.detail).join(' | ');
    console.warn(`[videoCaptions] Unable to obtain captions for ${video_id} (${reason}): ${errorDetail}`);

    return {
      cues: [],
      status: 'unavailable',
      progress: 100,
      completed_chunks: 0,
      total_chunks: 0,
      duration_sec: 0,
      reason,
      error_detail: errorDetail,
      diagnostics,
    };
  })();

  inFlightNativeFetches.set(video_id, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    inFlightNativeFetches.delete(video_id);
  }
}

/**
 * Batch-checks which video_ids already have saved captions in PostgreSQL
 * (`public.video_captions_cache` or `public.live.captions`).
 */
export async function findVideoIdsWithSavedCaptions(videoIds: string[]): Promise<Set<string>> {
  const result = new Set<string>();
  const cleanIds = Array.from(new Set(videoIds.map((v) => String(v || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return result;

  const p = getPool();
  if (!p) return result;

  try {
    const cacheRes: any = await executeQuery(
      `SELECT DISTINCT video_id
       FROM public.video_captions_cache
       WHERE video_id = ANY($1)
         AND window_start = $2
         AND source = $3
         AND cues_json IS NOT NULL
         AND cues_json <> ''
         AND cues_json <> '[]'`,
      [cleanIds, YT_FULL_WINDOW_KEY, CACHE_SOURCE_YT]
    );
    for (const row of cacheRes.rows || []) {
      if (row.video_id) result.add(String(row.video_id));
    }
  } catch {
    // ignore if table does not exist yet
  }

  const remaining = cleanIds.filter((id) => !result.has(id));
  if (remaining.length > 0) {
    try {
      const liveRes: any = await executeQuery(
        `SELECT DISTINCT video_id
         FROM public.live
         WHERE video_id = ANY($1)
           AND captions IS NOT NULL
           AND captions <> ''`,
        [remaining]
      );
      for (const row of liveRes.rows || []) {
        if (row.video_id) result.add(String(row.video_id));
      }
    } catch {
      // ignore if captions column does not exist
    }
  }

  return result;
}

