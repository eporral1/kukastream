import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { execFile } from 'child_process';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { promisify } from 'util';
import { Innertube, ClientType } from 'youtubei.js';
import { getPool, executeQuery } from './serverDb.ts';
import { getVideoCaptions, VideoCaptionCue } from './serverVideoCaptions.ts';
import { utcToArgentinaWallClockMs } from './dateFilter.ts';
import {
  ensureYouTubeJsEvaluator,
  mintYouTubePoTokens,
  getStoredYouTubeOAuthTokens,
  buildYouTubeJsOAuth2Tokens,
  saveYouTubeOAuthTokens,
  getEffectiveYouTubeCookies,
  buildYouTubeAuthHeaders,
  createYouTubeProxyFetch,
} from './serverYouTubeAuth.ts';

const execFileAsync = promisify(execFile);

export interface DetectedAd {
  id: string;
  brand: string;
  category: string;
  ad_type: 'PNT' | 'Spot / Tanda' | 'Auspicio' | 'Mención / Chivo' | 'Banner / Zócalo';
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  excerpt: string;
  confidence: 'alta' | 'media';
  clock_offset_sec?: number;
  source?: 'transcript' | 'video_frames';
}

export interface VideoAdsAnalysisResult {
  video_id: string;
  total_ads: number;
  unique_brands: string[];
  total_ad_seconds: number;
  caption_cues_analyzed: number;
  ads: DetectedAd[];
  engine: 'openai' | 'gemini' | 'heuristic';
  model?: string;
  cached?: boolean;
  clock_offset_sec?: number;
  timestamp_offset_sec?: number;
  analyzed_at: string;
}

const CACHE_VERSION = 'ads_v1';
let adsTableInitialized = false;
const inFlightAnalyses = new Map<string, Promise<VideoAdsAnalysisResult>>();
const inFlightControllers = new Map<string, AbortController>();

export function cancelVideoAdsAnalysis(videoId: string): boolean {
  const cleanId = String(videoId || '').trim();
  if (!cleanId) return false;
  let cancelledAny = false;
  for (const [key, controller] of inFlightControllers.entries()) {
    if (key === cleanId || key.startsWith(`${cleanId}:`)) {
      controller.abort();
      inFlightControllers.delete(key);
      inFlightAnalyses.delete(key);
      cancelledAny = true;
    }
  }
  return cancelledAny;
}

async function ensureAdsTable(): Promise<void> {
  if (adsTableInitialized) return;
  const p = getPool();
  if (!p) return;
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
      `ALTER TABLE public.video_ads_cache ADD COLUMN IF NOT EXISTS version VARCHAR(32) NOT NULL DEFAULT 'ads_v1';`
    );
    await executeQuery(
      `ALTER TABLE public.video_ads_cache ADD COLUMN IF NOT EXISTS clock_offset_sec INTEGER NOT NULL DEFAULT 0;`
    );
    adsTableInitialized = true;
  } catch (err) {
    console.warn('[adDetector] Could not ensure video_ads_cache table:', err);
  }
}

function formatSecLabel(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface CompactBlock {
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * Compacts thousands of overlapping YouTube ASR cues into clean ~18-second timestamped lines
 * so an entire 2-3 hour broadcast fits comfortably in ONE single Gemini text call.
 */
function buildCompactTranscriptBlocks(cues: VideoCaptionCue[]): CompactBlock[] {
  if (!cues || cues.length === 0) return [];

  const blocks: CompactBlock[] = [];
  let curStart = cues[0].start;
  let curEnd = cues[0].end;
  let curTexts: string[] = [];

  for (const cue of cues) {
    const clean = String(cue.text || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;

    if (curTexts.length > 0 && cue.start - curStart >= 18) {
      blocks.push({
        startSec: Math.floor(curStart),
        endSec: Math.ceil(curEnd),
        text: curTexts.join(' '),
      });
      curStart = cue.start;
      curEnd = cue.end;
      curTexts = [clean];
    } else {
      curEnd = Math.max(curEnd, cue.end);
      curTexts.push(clean);
    }
  }

  if (curTexts.length > 0) {
    blocks.push({
      startSec: Math.floor(curStart),
      endSec: Math.ceil(curEnd),
      text: curTexts.join(' '),
    });
  }

  return blocks;
}

function serializeBlocksForPrompt(blocks: CompactBlock[]): string {
  return blocks
    .map((b) => `[${b.startSec}s | ${formatSecLabel(b.startSec)}] ${b.text}`)
    .join('\n');
}

function normalizeAdType(raw: string): DetectedAd['ad_type'] {
  const s = String(raw || '').toLowerCase();
  if (s.includes('banner') || s.includes('zocalo') || s.includes('zócalo') || s.includes('lower') || s.includes('pantalla')) {
    return 'Banner / Zócalo';
  }
  if (s.includes('spot') || s.includes('tanda')) return 'Spot / Tanda';
  if (s.includes('auspic')) return 'Auspicio';
  if (s.includes('menci') || s.includes('chivo')) return 'Mención / Chivo';
  return 'PNT';
}

/*
 * ============================================================================
 * [COMENTADO] Código anterior para detectar PNTs con Gemini + fallback heurístico.
 * Reemplazado por detección inteligente con OpenAI API (`detectAdsWithOpenAI`)
 * con reconstrucción de subtítulos rotos y sincronismo fino de timestamps.
 * ============================================================================
 *
 * function detectAdsHeuristically(blocks: CompactBlock[]): DetectedAd[] {
 *   ...
 * }
 *
 * // Ordered from the highest-capability / deepest-reasoning Gemini models down to fast fallbacks
 * const AD_DETECTOR_CANDIDATE_MODELS = [
 *   'gemini-4-carbon',
 *   'gemini-4-neon',
 *   'gemini-4-argon',
 *   'gemini-3.1-pro-preview',
 *   'gemini-2.5-pro',
 *   'gemini-4-hydrogen',
 *   'gemini-3-flash-preview',
 *   'gemini-2.5-flash',
 *   'gemini-3.1-flash-lite',
 * ];
 *
 * async function detectAdsWithGemini(
 *   blocks: CompactBlock[],
 *   videoTitle?: string,
 *   signal?: AbortSignal
 * ): Promise<{ ads: DetectedAd[]; model: string } | null> {
 *   const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
 *   if (!apiKey) return null;
 *   const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
 *   ...
 * }
 */

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error('ANALYSIS_ABORTED'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new Error('ANALYSIS_ABORTED'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/*
 * [COMENTADO] Modelos de OpenAI para detección de PNTs:
 * const OPENAI_PNT_DEFAULT_MODELS = [
 *   'gpt-4.1-mini',
 *   'gpt-4o-mini',
 *   'gpt-4.1-nano',
 *   'gpt-4.1',
 * ];
 */
// Ordered from highest-capability Gemini Flash down to lighter / higher-quota fallbacks
const GEMINI_PNT_DEFAULT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
];

const geminiModelCooldownUntil = new Map<string, number>();
const geminiUnavailableModels = new Set<string>();

function extractGeminiErrorDetails(err: any): { msg: string; status: number | null } {
  const rawStatus = err?.status ?? err?.code ?? err?.error?.code;
  const numStatus = Number(rawStatus);
  const status = Number.isFinite(numStatus) && numStatus >= 100 && numStatus < 600 ? numStatus : null;
  const msg = String(err?.message || err);
  return { msg, status };
}

function isHardQuotaExhaustedError(msg: string): boolean {
  return /PerDay|daily|limit:\s*0|quotaValue["']?\s*:\s*["']?0\b|free_tier|billing|exceeded your current quota|QUOTA_EXCEEDED/i.test(
    msg
  );
}

function isModelUnavailableError(msg: string, status?: number | null): boolean {
  return (
    status === 404 ||
    /\b404\b|NOT_FOUND|not found|not supported|deprecated|no longer available/i.test(msg)
  );
}

function markGeminiModelQuotaExhausted(
  model: string,
  errMsg: string,
  localQuotaExhausted: Set<string>
): void {
  localQuotaExhausted.add(model);
  const cooldownMs = isHardQuotaExhaustedError(errMsg) ? 30 * 60 * 1000 : 3 * 60 * 1000;
  geminiModelCooldownUntil.set(model, Date.now() + cooldownMs);
}

function buildGeminiModelsToTry(
  candidateModels: string[],
  workingModel: string | null,
  permanentlyFailedModels: Set<string>,
  quotaExhaustedModels: Set<string>
): string[] {
  const now = Date.now();
  const primary: string[] = [];
  const cooledDown: string[] = [];

  const isUnavailable = (m: string) =>
    permanentlyFailedModels.has(m) || geminiUnavailableModels.has(m);

  const isOnCooldown = (m: string) => {
    if (quotaExhaustedModels.has(m)) return true;
    const until = geminiModelCooldownUntil.get(m);
    if (!until) return false;
    if (now >= until) {
      geminiModelCooldownUntil.delete(m);
      return false;
    }
    return true;
  };

  const orderedCandidates: string[] = [];
  if (workingModel && !isUnavailable(workingModel) && !isOnCooldown(workingModel)) {
    orderedCandidates.push(workingModel);
  }
  for (const candidate of candidateModels) {
    if (!orderedCandidates.includes(candidate)) {
      orderedCandidates.push(candidate);
    }
  }

  for (const m of orderedCandidates) {
    if (isUnavailable(m)) continue;
    if (isOnCooldown(m)) {
      cooledDown.push(m);
    } else {
      primary.push(m);
    }
  }

  if (primary.length > 0) return primary;
  if (cooledDown.length > 0) return cooledDown;
  return [...candidateModels];
}

interface TimedWord {
  t: number;
  raw: string;
  norm: string;
}

interface MicroBlock {
  startSec: number;
  endSec: number;
  promptLine: string;
}

function normalizeMatchToken(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen <= 2) return 0;
  if ((a.startsWith(b) || b.startsWith(a)) && Math.min(a.length, b.length) >= 3) {
    return Math.min(a.length, b.length) / maxLen;
  }
  const dist = levenshteinDistance(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Sorts and cleans raw YouTube cues, removing duplicate rolling VTT lines while preserving word timestamps.
 */
function cleanAndDedupeCues(rawCues: VideoCaptionCue[]): VideoCaptionCue[] {
  const sorted = [...rawCues]
    .filter((c) => c && String(c.text || '').trim().length > 0)
    .sort((a, b) => a.start - b.start);

  const cleaned: VideoCaptionCue[] = [];
  for (const cue of sorted) {
    const cleanText = String(cue.text || '').replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;
    const prev = cleaned[cleaned.length - 1];
    if (
      prev &&
      Math.abs(cue.start - prev.start) <= 1.5 &&
      normalizeMatchToken(cleanText) === normalizeMatchToken(prev.text)
    ) {
      if ((cue.words?.length || 0) > (prev.words?.length || 0)) {
        cleaned[cleaned.length - 1] = { ...cue, text: cleanText };
      }
      continue;
    }
    cleaned.push({ ...cue, text: cleanText });
  }
  return cleaned;
}

/**
 * Builds ~14s transcript paragraphs with inline `[XXXs]` markers every ~2 seconds
 * so OpenAI sees full surrounding context (fixing broken ASR words) AND exact micro-timestamps.
 */
function buildMicroTimestampedBlocks(cues: VideoCaptionCue[]): MicroBlock[] {
  if (!cues.length) return [];

  const blocks: MicroBlock[] = [];
  let blockStart = cues[0].start;
  let blockEnd = cues[0].end;
  let lastTagSec = Math.floor(cues[0].start);
  let parts: string[] = [];

  for (const cue of cues) {
    const text = cue.text;
    if (!text) continue;

    if (parts.length > 0 && cue.start - blockStart >= 16) {
      blocks.push({
        startSec: Math.floor(blockStart),
        endSec: Math.ceil(blockEnd),
        promptLine: `[${Math.floor(blockStart)}s] ${parts.join(' ')}`,
      });
      blockStart = cue.start;
      blockEnd = cue.end;
      lastTagSec = Math.floor(cue.start);
      parts = [text];
      continue;
    }

    const cueSec = Math.floor(cue.start);
    if (parts.length > 0 && cueSec - lastTagSec >= 5) {
      parts.push(`[${cueSec}s] ${text}`);
      lastTagSec = cueSec;
    } else {
      parts.push(text);
    }
    blockEnd = Math.max(blockEnd, cue.end);
  }

  if (parts.length > 0) {
    blocks.push({
      startSec: Math.floor(blockStart),
      endSec: Math.ceil(blockEnd),
      promptLine: `[${Math.floor(blockStart)}s] ${parts.join(' ')}`,
    });
  }

  return blocks;
}

/**
 * Flattens all cues into an ordered word timeline using native per-word `tOffsetMs` when present,
 * or proportional character-offset interpolation within `[cue.start, cue.end]` otherwise.
 */
function buildWordTimeline(cues: VideoCaptionCue[]): TimedWord[] {
  const words: TimedWord[] = [];
  for (const cue of cues) {
    if (Array.isArray(cue.words) && cue.words.length > 0) {
      for (const w of cue.words) {
        const piece = String(w.w || '').trim();
        if (!piece) continue;
        for (const sub of piece.split(/\s+/)) {
          const norm = normalizeMatchToken(sub);
          if (!norm) continue;
          words.push({
            t: Math.max(0, Number(w.t) || cue.start),
            raw: sub,
            norm,
          });
        }
      }
      continue;
    }

    const txt = cue.text;
    const totalLen = Math.max(1, txt.length);
    const dur = Math.max(0.4, cue.end - cue.start);
    const regex = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(txt)) !== null) {
      const sub = m[0];
      const norm = normalizeMatchToken(sub);
      if (!norm) continue;
      const ratio = m.index / totalLen;
      words.push({
        t: Number((cue.start + ratio * dur).toFixed(2)),
        raw: sub,
        norm,
      });
    }
  }
  return words;
}

function lowerBoundTimedWord(words: TimedWord[], targetSec: number): number {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].t < targetSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Snaps an OpenAI-detected ad's `start_sec` and `end_sec` onto the exact spoken word/cue timestamp
 * using `anchor_phrase` and normalized `brand` tokens in a tight local search window.
 */
function refineAdTimestampsWithCues(params: {
  rawStartSec: number;
  rawEndSec: number;
  brand: string;
  anchorPhrase: string;
  wordTimeline: TimedWord[];
  minSec: number;
  maxSec: number;
}): { startSec: number; endSec: number } {
  const { rawStartSec, rawEndSec, brand, anchorPhrase, wordTimeline, minSec, maxSec } = params;
  const clampedStart = Math.max(minSec, Math.min(maxSec, Math.round(rawStartSec)));
  let refinedStart = clampedStart;

  if (wordTimeline.length > 0) {
    const searchFrom = Math.max(minSec, clampedStart - 12);
    const searchTo = Math.min(maxSec, Math.max(clampedStart + 20, Math.min(rawEndSec + 4, clampedStart + 24)));
    const startIdx = lowerBoundTimedWord(wordTimeline, searchFrom);
    const endIdx = lowerBoundTimedWord(wordTimeline, searchTo);

    const anchorTokens = anchorPhrase
      .split(/\s+/)
      .map(normalizeMatchToken)
      .filter((t) => t.length >= 2);
    const brandTokens = brand
      .split(/\s+/)
      .map(normalizeMatchToken)
      .filter((t) => t.length >= 2);

    let bestAnchorScore = 0;
    let bestAnchorTime: number | null = null;

    if (anchorTokens.length >= 2) {
      for (let i = startIdx; i < endIdx; i++) {
        let matched = 0;
        let simSum = 0;
        let wPtr = i;
        const limit = Math.min(endIdx, i + anchorTokens.length + 4);

        for (let aIdx = 0; aIdx < anchorTokens.length && wPtr < limit; aIdx++) {
          const target = anchorTokens[aIdx];
          let localBest = 0;
          let localPos = -1;
          for (let look = wPtr; look < Math.min(limit, wPtr + 3); look++) {
            const sim = tokenSimilarity(wordTimeline[look].norm, target);
            if (sim >= 0.72 && sim > localBest) {
              localBest = sim;
              localPos = look;
              if (sim === 1) break;
            }
          }
          if (localPos !== -1) {
            matched += 1;
            simSum += localBest;
            wPtr = localPos + 1;
          }
        }

        const coverage = matched / anchorTokens.length;
        if (matched >= 2 && coverage >= 0.55) {
          const proximityBonus = 1 - Math.min(1, Math.abs(wordTimeline[i].t - clampedStart) / 30) * 0.12;
          const score = (simSum / anchorTokens.length) * coverage * proximityBonus;
          if (score > bestAnchorScore) {
            bestAnchorScore = score;
            bestAnchorTime = wordTimeline[i].t;
          }
        }
      }
    }

    if (bestAnchorTime !== null) {
      refinedStart = Math.max(minSec, Math.min(maxSec, Math.floor(bestAnchorTime)));
    } else if (brandTokens.length > 0) {
      // Fallback: locate the brand mention (including split words like "merca pago" / "bet son") near rawStartSec
      const joinedBrand = brandTokens.join('');
      let bestBrandTime: number | null = null;
      let bestBrandSim = 0;

      for (let i = startIdx; i < endIdx; i++) {
        const w1 = wordTimeline[i].norm;
        const w2 = i + 1 < endIdx ? wordTimeline[i + 1].norm : '';
        const combined2 = w1 + w2;
        const simSingle = brandTokens.length === 1 ? tokenSimilarity(w1, joinedBrand) : 0;
        const simPair = tokenSimilarity(combined2, joinedBrand);
        const sim = Math.max(simSingle, simPair);

        if (sim >= 0.78 && sim > bestBrandSim) {
          bestBrandSim = sim;
          bestBrandTime = wordTimeline[i].t;
        }
      }

      if (bestBrandTime !== null) {
        // Step back slightly (~2s) if the host used a short lead-in ("gracias a...", "nos acompaña...") right before the brand
        const leadWindowStart = Math.max(minSec, bestBrandTime - 4);
        const leadIdx = lowerBoundTimedWord(wordTimeline, leadWindowStart);
        let snapT = bestBrandTime;
        const leadStarters = new Set(['gracias', 'presenta', 'auspicia', 'acompana', 'momento', 'pedilo', 'descarga', 'entra', 'che']);
        for (let k = leadIdx; k < endIdx && wordTimeline[k].t < bestBrandTime; k++) {
          if (leadStarters.has(wordTimeline[k].norm)) {
            snapT = wordTimeline[k].t;
            break;
          }
        }
        refinedStart = Math.max(minSec, Math.min(maxSec, Math.floor(snapT)));
      }
    }
  }

  const rawDuration = Math.max(6, Math.round(rawEndSec) - clampedStart);
  const refinedEnd = Math.max(
    refinedStart + 5,
    Math.min(maxSec + 10, Math.max(Math.round(rawEndSec), refinedStart + Math.min(rawDuration, 180)))
  );

  return { startSec: refinedStart, endSec: refinedEnd };
}

/**
 * Runs Gemini (@google/genai) over micro-timestamped YouTube captions to detect PNTs,
 * sponsors, spots, and mentions, repairing broken ASR phrases/brands and snapping timestamps
 * to exact cue/word timing.
 */
async function detectAdsWithGemini(
  rawCues: VideoCaptionCue[],
  videoTitle?: string,
  signal?: AbortSignal
): Promise<{ ads: DetectedAd[]; model: string }> {
  if (signal?.aborted) {
    throw new Error('ANALYSIS_ABORTED');
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'No hay una clave GEMINI_API_KEY configurada en Secrets (ni en variables de entorno de Vercel) para detectar PNTs con Gemini.'
    );
  }

  const cues = cleanAndDedupeCues(rawCues);
  const blocks = buildMicroTimestampedBlocks(cues);
  const wordTimeline = buildWordTimeline(cues);
  const envModel = (process.env.GEMINI_ADS_MODEL || '').trim();
  const candidateModels = Array.from(
    new Set([...(envModel ? [envModel] : []), ...GEMINI_PNT_DEFAULT_MODELS])
  );

  if (blocks.length === 0) {
    return { ads: [], model: candidateModels[0] };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  // Partition into large chunks (~180,000 chars) with a 3-block overlap so most broadcasts finish in 1-2 calls
  const MAX_CHUNK_CHARS = 180000;
  const OVERLAP_BLOCKS = 3;
  const segments: MicroBlock[][] = [];
  let startBlockIdx = 0;

  while (startBlockIdx < blocks.length) {
    const curSeg: MicroBlock[] = [];
    let curChars = 0;
    let i = startBlockIdx;
    while (i < blocks.length) {
      const lineLen = blocks[i].promptLine.length + 1;
      if (curSeg.length > 0 && curChars + lineLen > MAX_CHUNK_CHARS) {
        break;
      }
      curSeg.push(blocks[i]);
      curChars += lineLen;
      i += 1;
    }
    segments.push(curSeg);
    if (i >= blocks.length) break;
    startBlockIdx = Math.max(startBlockIdx + 1, i - OVERLAP_BLOCKS);
  }

  let workingModel: string | null = null;
  const permanentlyFailedModels = new Set<string>();
  const quotaExhaustedModels = new Set<string>();
  const allAds: DetectedAd[] = [];
  const modelErrors: string[] = [];

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      ads: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            brand: { type: Type.STRING },
            category: { type: Type.STRING },
            ad_type: {
              type: Type.STRING,
              enum: ['PNT', 'Spot / Tanda', 'Auspicio', 'Mención / Chivo'],
            },
            start_sec: { type: Type.INTEGER },
            end_sec: { type: Type.INTEGER },
            anchor_phrase: { type: Type.STRING },
            excerpt: { type: Type.STRING },
            confidence: { type: Type.STRING, enum: ['alta', 'media'] },
          },
          required: [
            'brand',
            'category',
            'ad_type',
            'start_sec',
            'end_sec',
            'anchor_phrase',
            'excerpt',
            'confidence',
          ],
        },
      },
    },
    required: ['ads'],
  };

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    if (signal?.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    const segBlocks = segments[segIdx];
    const transcriptText = segBlocks.map((b) => b.promptLine).join('\n');
    const minSec = segBlocks[0].startSec;
    const maxSec = segBlocks[segBlocks.length - 1].endSec;

    const systemPrompt = `Sos un auditor experto en pauta publicitaria y PNT (publicidad no tradicional) de programas de streaming y radio de Argentina.
Tu tarea tiene dos pilares críticos:
1) RECONSTRUIR SUBTÍTULOS ROTOS: los subtítulos automáticos de YouTube suelen llegar cortados, sin puntuación, con palabras partidas o distorsionadas fonéticamente. Usá tu criterio lingüístico y el contexto publicitario (cuotas, código de descuento, QR, app, link en la descripción, nos acompaña, gracias a, presenta, envíos) para completar frases truncadas e identificar correctamente la marca real (ej: "bet son"/"ver son" -> Betsson; "merca pago"/"mercado pablo" -> Mercado Pago; "u ala"/"guala" -> Ualá; "be play"/"display" en contexto de apuestas -> bplay; "pedilo ya"/"pido ya" -> PedidosYa; "este la artois" -> Stella Artois; "personal pei" -> Personal Pay; "naranja equis" -> Naranja X; "cetro hogar" -> Cetrogar; "fabrega" en contexto de electro -> Frávega; "tuenti"/"cuenta dni"/"modo"/"macro"/"galicia"/"codere"/"betwarrior"/"quilmes"/"heineken"/"shell"/"axion"/"speed"/"mostaza"/"tiendamia"/"despegar"/"osde"/"swiss medical").
2) SINCRONISMO EXACTO DE TIMESTAMP: cada línea incluye marcas inline [XXXs] cada ~5 segundos y al inicio del bloque. Debés ubicar start_sec en el segundo EXACTO [XXXs] donde comienza la mención publicitaria o introducción del sponsor (NUNCA al principio del bloque si antes estaban hablando de otro tema), y copiar en anchor_phrase las primeras 3 a 7 palabras literales del subtítulo justo donde arranca esa mención.`;

    const userPrompt = `Analizá el siguiente tramo de transcripción (${minSec}s a ${maxSec}s)${
      videoTitle ? ` del programa "${videoTitle}"` : ''
    } y detectá TODOS los anuncios comerciales reales (PNT, auspicios, spots/tandas, menciones comerciales/chivos, códigos de descuento, QR promocionales, sorteos con marca o pauta oficial).

REGLAS ESTRICTAS:
1. NO marques noticias, columnas periodísticas, economía, política ni charlas cotidianas donde se nombre una empresa sin intención publicitaria (ej: hablar en una noticia sobre YPF, Aerolíneas Argentinas, Banco Central o Mercado Libre NO es un anuncio).
2. "brand": nombre limpio y normalizado de la marca real (corrigiendo errores fonéticos del subtítulo roto).
3. "category": rubro breve (Fintech / Bancos, Apuestas, Delivery, Bebidas, Telecomunicaciones, Retail, Salud, Automotriz, Turismo, Gobierno / Pauta, Eventos / Shows, Tecnología, Alimentos, Energía / Combustible, Otros).
4. "ad_type": exactamente uno de "PNT", "Spot / Tanda", "Auspicio", "Mención / Chivo".
5. "start_sec": entero en segundos sacado de la etiqueta [XXXs] más cercana al inicio REAL del anuncio (entre ${minSec} y ${maxSec}).
6. "end_sec": entero en segundos sacado de la etiqueta [XXXs] donde termina el anuncio (mayor que start_sec).
7. "anchor_phrase": copiá textualmente (sin corregir errores de ortografía) entre 3 y 7 palabras consecutivas tal como figuran en el subtítulo justo en el arranque de la mención o donde nombran la marca, para alinear el timestamp al segundo exacto.
8. "excerpt": frase publicitaria breve (máx. 180 caracteres), completando y corrigiendo si el subtítulo vino medio roto para que se lea claro el mensaje de la marca.
9. "confidence": "alta" o "media".
10. Si no hay ningún anuncio en este tramo, devolvé {"ads": []}.

TRANSCRIPCIÓN:
${transcriptText}`;

    const modelsToTry = buildGeminiModelsToTry(
      candidateModels,
      workingModel,
      permanentlyFailedModels,
      quotaExhaustedModels
    );

    let segSuccess = false;

    for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
      const model = modelsToTry[mIdx];
      const hasFallback = mIdx < modelsToTry.length - 1;
      const maxAttempts = hasFallback ? 2 : 3;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (signal?.aborted) {
          throw new Error('ANALYSIS_ABORTED');
        }

        try {
          const isGemini4 = /^gemini-4-/i.test(model);
          const response = await raceWithAbort(
            ai.models.generateContent({
              model,
              contents: userPrompt,
              config: {
                systemInstruction: systemPrompt,
                responseMimeType: 'application/json',
                responseSchema,
                ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
              },
            }),
            signal
          );

          const rawText = String(response.text || '').trim();
          if (!rawText) {
            modelErrors.push(`${model}: respuesta vacía`);
            break;
          }

          const cleanedJson = rawText
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
          const parsed = JSON.parse(cleanedJson);
          const list: any[] = Array.isArray(parsed?.ads) ? parsed.ads : [];
          workingModel = model;
          segSuccess = true;

          for (let i = 0; i < list.length; i++) {
            const item = list[i];
            const brand = String(item?.brand || '').trim();
            const excerpt = String(item?.excerpt || '').replace(/\s+/g, ' ').trim();
            const anchorPhrase = String(item?.anchor_phrase || '').replace(/\s+/g, ' ').trim();
            if (!brand || !excerpt) continue;

            const aligned = refineAdTimestampsWithCues({
              rawStartSec: Number(item.start_sec ?? minSec),
              rawEndSec: Number(item.end_sec ?? Number(item.start_sec ?? minSec) + 20),
              brand,
              anchorPhrase,
              wordTimeline,
              minSec,
              maxSec,
            });

            allAds.push({
              id: `ad-${segIdx}-${i}-${aligned.startSec}`,
              brand,
              category: String(item.category || 'Otros').trim(),
              ad_type: normalizeAdType(item.ad_type),
              start_sec: aligned.startSec,
              end_sec: aligned.endSec,
              duration_sec: Math.max(5, aligned.endSec - aligned.startSec),
              excerpt: excerpt.slice(0, 220),
              confidence: String(item.confidence || '').toLowerCase() === 'media' ? 'media' : 'alta',
              source: 'transcript',
            });
          }
          break;
        } catch (err: any) {
          if (signal?.aborted || err?.message === 'ANALYSIS_ABORTED') {
            throw new Error('ANALYSIS_ABORTED');
          }
          const { msg: errMsg, status: errStatus } = extractGeminiErrorDetails(err);
          if (/API_KEY_INVALID|PERMISSION_DENIED|\b401\b/i.test(errMsg) || errStatus === 401 || errStatus === 403) {
            throw new Error(
              `Gemini API Key inválida o rechazada (${errMsg.slice(0, 180)}). Verificá GEMINI_API_KEY en Settings > Secrets.`
            );
          }

          if (isModelUnavailableError(errMsg, errStatus)) {
            permanentlyFailedModels.add(model);
            geminiUnavailableModels.add(model);
            if (workingModel === model) workingModel = null;
            modelErrors.push(`${model}: ${errMsg.slice(0, 160)}`);
            console.warn(`[adDetector/Gemini] ${model} unavailable on seg ${segIdx}: ${errMsg.slice(0, 180)}`);
            break;
          }

          if (isQuotaOrRateLimitError(errMsg, errStatus)) {
            if (hasFallback) {
              markGeminiModelQuotaExhausted(model, errMsg, quotaExhaustedModels);
              if (workingModel === model) workingModel = null;
              modelErrors.push(`${model} (sin quota): ${errMsg.slice(0, 140)}`);
              console.warn(
                `[adDetector/Gemini] ${model} quota/rate-limit on seg ${segIdx}, falling back to lower model: ${modelsToTry[mIdx + 1]}`
              );
              break;
            }
            if (attempt < maxAttempts && !isHardQuotaExhaustedError(errMsg)) {
              const backoffMs = attempt * 1500 + Math.floor(Math.random() * 400);
              console.warn(
                `[adDetector/Gemini] ${model} (last model) rate-limited on seg ${segIdx}, retrying in ${backoffMs}ms...`
              );
              await sleepWithAbort(backoffMs, signal);
              continue;
            }
            markGeminiModelQuotaExhausted(model, errMsg, quotaExhaustedModels);
            if (workingModel === model) workingModel = null;
            modelErrors.push(`${model} (sin quota): ${errMsg.slice(0, 140)}`);
            break;
          }

          if (isServerOverloadedError(errMsg) && attempt < maxAttempts) {
            const backoffMs = attempt * 1200 + Math.floor(Math.random() * 400);
            console.warn(
              `[adDetector/Gemini] ${model} transient error on seg ${segIdx}, retrying in ${backoffMs}ms...`
            );
            await sleepWithAbort(backoffMs, signal);
            continue;
          }

          modelErrors.push(`${model}: ${errMsg.slice(0, 160)}`);
          if (workingModel === model) workingModel = null;
          console.warn(`[adDetector/Gemini] ${model} failed on seg ${segIdx}:`, errMsg.slice(0, 180));
          break;
        }
      }

      if (segSuccess) break;
    }

    if (!segSuccess) {
      const detail = modelErrors.slice(-4).join(' | ');
      throw new Error(
        detail
          ? `No se pudieron detectar PNTs con Gemini: ${detail}`
          : 'No se pudieron detectar PNTs con Gemini en este tramo.'
      );
    }
  }

  // Deduplicate overlapping chunk hits & sort chronologically
  allAds.sort((a, b) => a.start_sec - b.start_sec);
  const deduped: DetectedAd[] = [];
  for (const ad of allAds) {
    const prev = deduped[deduped.length - 1];
    const prevKey = prev ? normalizeBrandKey(prev.brand) : '';
    const curKey = normalizeBrandKey(ad.brand);
    const sameBrand =
      Boolean(prevKey && curKey) &&
      (prevKey === curKey || prevKey.includes(curKey) || curKey.includes(prevKey));
    if (prev && sameBrand && ad.start_sec <= prev.end_sec + 25) {
      prev.start_sec = Math.min(prev.start_sec, ad.start_sec);
      prev.end_sec = Math.max(prev.end_sec, ad.end_sec);
      prev.duration_sec = Math.max(5, prev.end_sec - prev.start_sec);
      if (ad.confidence === 'alta') prev.confidence = 'alta';
      if (ad.excerpt.length > prev.excerpt.length) prev.excerpt = ad.excerpt;
    } else {
      deduped.push({
        ...ad,
        id: `ad-${deduped.length}-${ad.start_sec}`,
      });
    }
  }

  return { ads: deduped, model: workingModel || candidateModels[0] };
}

/*
 * ============================================================================
 * [COMENTADO] Implementación con OpenAI para detectar PNTs en subtítulos.
 * Se dejó comentada a pedido para volver a usar Gemini (@google/genai).
 * ============================================================================
async function detectAdsWithOpenAI(
  rawCues: VideoCaptionCue[],
  videoTitle?: string,
  signal?: AbortSignal
): Promise<{ ads: DetectedAd[]; model: string }> {
  if (signal?.aborted) {
    throw new Error('ANALYSIS_ABORTED');
  }

  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'No hay una clave OPENAI_API_KEY configurada en Secrets (ni en variables de entorno de Vercel) para detectar PNTs con OpenAI.'
    );
  }

  const cues = cleanAndDedupeCues(rawCues);
  const blocks = buildMicroTimestampedBlocks(cues);
  const wordTimeline = buildWordTimeline(cues);
  if (blocks.length === 0) {
    return { ads: [], model: (process.env.OPENAI_MODEL || '').trim() || OPENAI_PNT_DEFAULT_MODELS[0] };
  }

  // Partition into large chunks (~180,000 chars) with a 3-block overlap so most broadcasts finish in 1-2 calls
  const MAX_CHUNK_CHARS = 180000;
  const OVERLAP_BLOCKS = 3;
  const segments: MicroBlock[][] = [];
  let startBlockIdx = 0;

  while (startBlockIdx < blocks.length) {
    const curSeg: MicroBlock[] = [];
    let curChars = 0;
    let i = startBlockIdx;
    while (i < blocks.length) {
      const lineLen = blocks[i].promptLine.length + 1;
      if (curSeg.length > 0 && curChars + lineLen > MAX_CHUNK_CHARS) {
        break;
      }
      curSeg.push(blocks[i]);
      curChars += lineLen;
      i += 1;
    }
    segments.push(curSeg);
    if (i >= blocks.length) break;
    startBlockIdx = Math.max(startBlockIdx + 1, i - OVERLAP_BLOCKS);
  }

  const envModel = (process.env.OPENAI_MODEL || '').trim();
  const candidateModels = Array.from(
    new Set([...(envModel ? [envModel] : []), ...OPENAI_PNT_DEFAULT_MODELS])
  );

  let workingModel: string | null = null;
  const permanentlyFailedModels = new Set<string>();
  const allAds: DetectedAd[] = [];
  const modelErrors: string[] = [];

  const jsonSchemaFormat = {
    type: 'json_schema',
    json_schema: {
      name: 'pnt_ads_detection',
      strict: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ads'],
        properties: {
          ads: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: [
                'brand',
                'category',
                'ad_type',
                'start_sec',
                'end_sec',
                'anchor_phrase',
                'excerpt',
                'confidence',
              ],
              properties: {
                brand: { type: 'string' },
                category: { type: 'string' },
                ad_type: {
                  type: 'string',
                  enum: ['PNT', 'Spot / Tanda', 'Auspicio', 'Mención / Chivo'],
                },
                start_sec: { type: 'integer' },
                end_sec: { type: 'integer' },
                anchor_phrase: { type: 'string' },
                excerpt: { type: 'string' },
                confidence: { type: 'string', enum: ['alta', 'media'] },
              },
            },
          },
        },
      },
    },
  };

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    if (signal?.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    const segBlocks = segments[segIdx];
    const transcriptText = segBlocks.map((b) => b.promptLine).join('\n');
    const minSec = segBlocks[0].startSec;
    const maxSec = segBlocks[segBlocks.length - 1].endSec;

    const systemPrompt = `Sos un auditor experto en pauta publicitaria y PNT (publicidad no tradicional) de programas de streaming y radio de Argentina.
Tu tarea tiene dos pilares críticos:
1) RECONSTRUIR SUBTÍTULOS ROTOS: los subtítulos automáticos de YouTube suelen llegar cortados, sin puntuación, con palabras partidas o distorsionadas fonéticamente. Usá tu criterio lingüístico y el contexto publicitario (cuotas, código de descuento, QR, app, link en la descripción, nos acompaña, gracias a, presenta, envíos) para completar frases truncadas e identificar correctamente la marca real (ej: "bet son"/"ver son" -> Betsson; "merca pago"/"mercado pablo" -> Mercado Pago; "u ala"/"guala" -> Ualá; "be play"/"display" en contexto de apuestas -> bplay; "pedilo ya"/"pido ya" -> PedidosYa; "este la artois" -> Stella Artois; "personal pei" -> Personal Pay; "naranja equis" -> Naranja X; "cetro hogar" -> Cetrogar; "fabrega" en contexto de electro -> Frávega; "tuenti"/"cuenta dni"/"modo"/"macro"/"galicia"/"codere"/"betwarrior"/"quilmes"/"heineken"/"shell"/"axion"/"speed"/"mostaza"/"tiendamia"/"despegar"/"osde"/"swiss medical").
2) SINCRONISMO EXACTO DE TIMESTAMP: cada línea incluye marcas inline [XXXs] cada ~5 segundos y al inicio del bloque. Debés ubicar start_sec en el segundo EXACTO [XXXs] donde comienza la mención publicitaria o introducción del sponsor (NUNCA al principio del bloque si antes estaban hablando de otro tema), y copiar en anchor_phrase las primeras 3 a 7 palabras literales del subtítulo justo donde arranca esa mención.`;

    const userPrompt = `Analizá el siguiente tramo de transcripción (${minSec}s a ${maxSec}s)${
      videoTitle ? ` del programa "${videoTitle}"` : ''
    } y detectá TODOS los anuncios comerciales reales (PNT, auspicios, spots/tandas, menciones comerciales/chivos, códigos de descuento, QR promocionales, sorteos con marca o pauta oficial).

REGLAS ESTRICTAS:
1. NO marques noticias, columnas periodísticas, economía, política ni charlas cotidianas donde se nombre una empresa sin intención publicitaria (ej: hablar en una noticia sobre YPF, Aerolíneas Argentinas, Banco Central o Mercado Libre NO es un anuncio).
2. "brand": nombre limpio y normalizado de la marca real (corrigiendo errores fonéticos del subtítulo roto).
3. "category": rubro breve (Fintech / Bancos, Apuestas, Delivery, Bebidas, Telecomunicaciones, Retail, Salud, Automotriz, Turismo, Gobierno / Pauta, Eventos / Shows, Tecnología, Alimentos, Energía / Combustible, Otros).
4. "ad_type": exactamente uno de "PNT", "Spot / Tanda", "Auspicio", "Mención / Chivo".
5. "start_sec": entero en segundos sacado de la etiqueta [XXXs] más cercana al inicio REAL del anuncio (entre ${minSec} y ${maxSec}).
6. "end_sec": entero en segundos sacado de la etiqueta [XXXs] donde termina el anuncio (mayor que start_sec).
7. "anchor_phrase": copiá textualmente (sin corregir errores de ortografía) entre 3 y 7 palabras consecutivas tal como figuran en el subtítulo justo en el arranque de la mención o donde nombran la marca, para alinear el timestamp al segundo exacto.
8. "excerpt": frase publicitaria breve (máx. 180 caracteres), completando y corrigiendo si el subtítulo vino medio roto para que se lea claro el mensaje de la marca.
9. "confidence": "alta" o "media".
10. Si no hay ningún anuncio en este tramo, devolvé {"ads": []}.

TRANSCRIPCIÓN:
${transcriptText}`;

    const modelsToTry: string[] = [];
    if (workingModel && !permanentlyFailedModels.has(workingModel)) {
      modelsToTry.push(workingModel);
    }
    for (const candidate of candidateModels) {
      if (!modelsToTry.includes(candidate) && !permanentlyFailedModels.has(candidate)) {
        modelsToTry.push(candidate);
      }
    }
    if (modelsToTry.length === 0) {
      modelsToTry.push(...candidateModels);
    }

    let segSuccess = false;

    for (const model of modelsToTry) {
      if (signal?.aborted) {
        throw new Error('ANALYSIS_ABORTED');
      }

      const tryCallOpenAI = async (useStrictSchema: boolean) => {
        const reqCtrl = new AbortController();
        const timeoutTimer = setTimeout(() => reqCtrl.abort(), 120_000);
        const onParentAbort = () => reqCtrl.abort();
        if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

        try {
          const isReasoningModel = /^(o[134]|gpt-5)/i.test(model);
          const payload: Record<string, any> = {
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            response_format: useStrictSchema ? jsonSchemaFormat : { type: 'json_object' },
          };
          if (!isReasoningModel) {
            payload.temperature = 0.1;
          }

          const resp = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(payload),
            signal: reqCtrl.signal,
          });
          const rawBody = await resp.text().catch(() => '');
          return { status: resp.status, ok: resp.ok, rawBody };
        } finally {
          clearTimeout(timeoutTimer);
          if (signal) signal.removeEventListener('abort', onParentAbort);
        }
      };

      try {
        let res = await tryCallOpenAI(true);
        if (signal?.aborted) {
          throw new Error('ANALYSIS_ABORTED');
        }

        // Fallback to json_object if a specific model rejects json_schema strict mode
        if (!res.ok && res.status === 400 && /response_format|json_schema/i.test(res.rawBody)) {
          res = await tryCallOpenAI(false);
        }

        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const errJson = JSON.parse(res.rawBody);
            if (errJson?.error?.message) {
              errMsg = `HTTP ${res.status}: ${errJson.error.message}`;
            }
          } catch {
            if (res.rawBody) errMsg = `HTTP ${res.status}: ${res.rawBody.slice(0, 180)}`;
          }

          if (res.status === 401) {
            throw new Error(`OpenAI API Key inválida o rechazada (${errMsg}). Verificá OPENAI_API_KEY en Secrets / Vercel.`);
          }

          modelErrors.push(`${model}: ${errMsg}`);
          if (res.status === 404 || res.status === 403 || /model.*not found|does not exist/i.test(errMsg)) {
            permanentlyFailedModels.add(model);
          }
          if (workingModel === model) workingModel = null;
          console.warn(`[adDetector/OpenAI] ${model} failed on seg ${segIdx}: ${errMsg}`);
          continue;
        }

        const data = JSON.parse(res.rawBody);
        const contentText = String(data?.choices?.[0]?.message?.content || '').trim();
        if (!contentText) {
          modelErrors.push(`${model}: respuesta vacía`);
          continue;
        }

        const parsed = JSON.parse(contentText);
        const list: any[] = Array.isArray(parsed?.ads) ? parsed.ads : [];
        workingModel = model;
        segSuccess = true;

        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const brand = String(item?.brand || '').trim();
          const excerpt = String(item?.excerpt || '').replace(/\s+/g, ' ').trim();
          const anchorPhrase = String(item?.anchor_phrase || '').replace(/\s+/g, ' ').trim();
          if (!brand || !excerpt) continue;

          const aligned = refineAdTimestampsWithCues({
            rawStartSec: Number(item.start_sec ?? minSec),
            rawEndSec: Number(item.end_sec ?? Number(item.start_sec ?? minSec) + 20),
            brand,
            anchorPhrase,
            wordTimeline,
            minSec,
            maxSec,
          });

          allAds.push({
            id: `ad-${segIdx}-${i}-${aligned.startSec}`,
            brand,
            category: String(item.category || 'Otros').trim(),
            ad_type: normalizeAdType(item.ad_type),
            start_sec: aligned.startSec,
            end_sec: aligned.endSec,
            duration_sec: Math.max(5, aligned.endSec - aligned.startSec),
            excerpt: excerpt.slice(0, 220),
            confidence: String(item.confidence || '').toLowerCase() === 'media' ? 'media' : 'alta',
            source: 'transcript',
          });
        }
        break;
      } catch (err: any) {
        if (signal?.aborted || err?.message === 'ANALYSIS_ABORTED') {
          throw new Error('ANALYSIS_ABORTED');
        }
        if (/OpenAI API Key inválida/i.test(String(err?.message || ''))) {
          throw err;
        }
        const msg = err?.name === 'AbortError' ? 'timeout >120s' : String(err?.message || err);
        modelErrors.push(`${model}: ${msg.slice(0, 160)}`);
        if (workingModel === model) workingModel = null;
        console.warn(`[adDetector/OpenAI] ${model} error on seg ${segIdx}:`, msg.slice(0, 180));
      }
    }

    if (!segSuccess) {
      const detail = modelErrors.slice(-4).join(' | ');
      throw new Error(
        detail
          ? `No se pudieron detectar PNTs con OpenAI: ${detail}`
          : 'No se pudieron detectar PNTs con OpenAI en este tramo.'
      );
    }
  }

  // Deduplicate overlapping chunk hits & sort chronologically
  allAds.sort((a, b) => a.start_sec - b.start_sec);
  const deduped: DetectedAd[] = [];
  for (const ad of allAds) {
    const prev = deduped[deduped.length - 1];
    const prevKey = prev ? normalizeBrandKey(prev.brand) : '';
    const curKey = normalizeBrandKey(ad.brand);
    const sameBrand =
      Boolean(prevKey && curKey) &&
      (prevKey === curKey || prevKey.includes(curKey) || curKey.includes(prevKey));
    if (prev && sameBrand && ad.start_sec <= prev.end_sec + 25) {
      prev.start_sec = Math.min(prev.start_sec, ad.start_sec);
      prev.end_sec = Math.max(prev.end_sec, ad.end_sec);
      prev.duration_sec = Math.max(5, prev.end_sec - prev.start_sec);
      if (ad.confidence === 'alta') prev.confidence = 'alta';
      if (ad.excerpt.length > prev.excerpt.length) prev.excerpt = ad.excerpt;
    } else {
      deduped.push({
        ...ad,
        id: `ad-${deduped.length}-${ad.start_sec}`,
      });
    }
  }

  return { ads: deduped, model: workingModel || candidateModels[0] };
}
*/

function finalizeResult(
  videoId: string,
  ads: DetectedAd[],
  cueCount: number,
  engine: 'openai' | 'gemini' | 'heuristic',
  model?: string,
  clockOffsetSec = 0
): VideoAdsAnalysisResult {
  const uniqueBrands = Array.from(
    new Set(ads.map((a) => a.brand).filter((b) => b && b !== 'Anunciante / PNT detectado'))
  );
  const totalAdSeconds = ads.reduce((sum, a) => sum + (Number(a.duration_sec) || 0), 0);

  return {
    video_id: videoId,
    total_ads: ads.length,
    unique_brands: uniqueBrands,
    total_ad_seconds: totalAdSeconds,
    caption_cues_analyzed: cueCount,
    ads,
    engine,
    model,
    cached: false,
    clock_offset_sec: Math.round(Number(clockOffsetSec) || 0),
    analyzed_at: new Date().toISOString(),
  };
}

const videoWriteQueues = new Map<string, Promise<unknown>>();

/**
 * Serializes all read-modify-write updates on `public.video_ads_cache` for a given `videoId`
 * so rapid or concurrent offset clicks never overwrite each other in PostgreSQL.
 */
function withVideoWriteLock<T>(videoId: string, fn: () => Promise<T>): Promise<T> {
  const key = String(videoId || '').trim();
  const prev = videoWriteQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  videoWriteQueues.set(
    key,
    next.finally(() => {
      if (videoWriteQueues.get(key) === next) {
        videoWriteQueues.delete(key);
      }
    })
  );
  return next;
}

/**
 * Fast read-only lookup of a cached PNT/ad analysis and its saved clock_offset_sec from PostgreSQL.
 */
export async function getCachedVideoAds(videoId: string): Promise<VideoAdsAnalysisResult | null> {
  await ensureAdsTable();
  try {
    const pending = videoWriteQueues.get(String(videoId || '').trim());
    if (pending) {
      await pending.catch(() => {});
    }
    const cachedRes: any = await executeQuery(
      `SELECT result_json, engine, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
       FROM public.video_ads_cache
       WHERE video_id = $1
       LIMIT 1`,
      [videoId]
    );
    if (cachedRes.rows?.length > 0) {
      const row = cachedRes.rows[0];
      const parsed = JSON.parse(row.result_json);
      if (parsed && Array.isArray(parsed.ads)) {
        const colOffset = Math.round(Number(row.clock_offset_sec) || 0);
        const jsonOffset = Math.round(Number(parsed.clock_offset_sec) || 0);
        const savedOffset = colOffset !== 0 ? colOffset : jsonOffset;
        return {
          ...parsed,
          clock_offset_sec: savedOffset,
          cached: true,
        };
      }
    }
  } catch {
    // ignore cache read error
  }
  return null;
}

/**
 * Persists a new manual clock_offset_sec (in seconds) on an already-cached PNT analysis row.
 */
export async function updateVideoAdsClockOffset(
  videoId: string,
  clockOffsetSec: number
): Promise<{ updated: boolean; clock_offset_sec: number }> {
  await ensureAdsTable();
  const safeOffset = Math.round(Number(clockOffsetSec) || 0);
  return withVideoWriteLock(videoId, async () => {
    try {
      const existing: any = await executeQuery(
        `SELECT result_json FROM public.video_ads_cache WHERE video_id = $1 LIMIT 1`,
        [videoId]
      );
      if (!existing.rows?.length) {
        return { updated: false, clock_offset_sec: safeOffset };
      }

      let updatedJson = existing.rows[0].result_json;
      try {
        const parsed = JSON.parse(updatedJson);
        if (parsed && typeof parsed === 'object') {
          parsed.clock_offset_sec = safeOffset;
          updatedJson = JSON.stringify(parsed);
        }
      } catch {
        // keep original json if parse fails
      }

      await executeQuery(
        `UPDATE public.video_ads_cache
         SET clock_offset_sec = $2, result_json = $3, updated_at = NOW()
         WHERE video_id = $1`,
        [videoId, safeOffset, updatedJson]
      );
      return { updated: true, clock_offset_sec: safeOffset };
    } catch (err) {
      console.warn('[adDetector] Could not update clock_offset_sec:', err);
      return { updated: false, clock_offset_sec: safeOffset };
    }
  });
}

/**
 * Shifts `public.live.start_date` for a given video_id by an integer number of hours (e.g. -1 or +1)
 * and returns the newly persisted ISO timestamp.
 */
export async function adjustStreamStartDateHours(
  videoId: string,
  deltaHours: number
): Promise<{ updated: boolean; start_date: string | null }> {
  const cleanVideoId = String(videoId || '').trim();
  const safeDelta = Math.max(-24, Math.min(24, Math.round(Number(deltaHours) || 0)));
  if (!cleanVideoId || safeDelta === 0) {
    return { updated: false, start_date: null };
  }

  return withVideoWriteLock(cleanVideoId, async () => {
    const res: any = await executeQuery(
      `WITH updated AS (
         UPDATE public.live
         SET start_date = start_date + ($2 * INTERVAL '1 hour')
         WHERE video_id = $1
           AND start_date IS NOT NULL
         RETURNING start_date, scrape_date
       )
       SELECT start_date
       FROM updated
       ORDER BY scrape_date DESC
       LIMIT 1`,
      [cleanVideoId, safeDelta]
    );

    if (res.rows?.length > 0 && res.rows[0].start_date) {
      return {
        updated: true,
        start_date: new Date(res.rows[0].start_date).toISOString(),
      };
    }

    return { updated: false, start_date: null };
  });
}

/**
 * Updates fields on a single detected ad inside `public.video_ads_cache.result_json`
 * (video start_sec/end_sec, individual clock_offset_sec, and/or brand name),
 * and optionally syncs global `clock_offset_sec` atomically in the same DB write.
 */
export async function updateSingleAd(
  videoId: string,
  adId: string,
  patch: {
    start_sec?: number;
    end_sec?: number;
    clock_offset_sec?: number | null;
    brand?: string;
    global_clock_offset_sec?: number;
  }
): Promise<{
  updated: boolean;
  ad_id: string;
  ad?: DetectedAd;
  unique_brands?: string[];
  clock_offset_sec?: number;
}> {
  await ensureAdsTable();

  return withVideoWriteLock(videoId, async () => {
    try {
      const existing: any = await executeQuery(
        `SELECT result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
         FROM public.video_ads_cache
         WHERE video_id = $1
         LIMIT 1`,
        [videoId]
      );
      if (!existing.rows?.length) {
        return { updated: false, ad_id: adId };
      }

      const row = existing.rows[0];
      const parsed = JSON.parse(row.result_json) as VideoAdsAnalysisResult;
      if (!parsed || !Array.isArray(parsed.ads)) {
        return { updated: false, ad_id: adId };
      }

      let updatedAd: DetectedAd | undefined;
      parsed.ads = parsed.ads.map((ad) => {
        if (ad.id !== adId) return ad;

        const next: DetectedAd = { ...ad };

        if (patch.start_sec !== undefined && Number.isFinite(Number(patch.start_sec))) {
          const safeStart = Math.max(0, Math.round(Number(patch.start_sec)));
          const origDuration = Math.max(
            5,
            Number(ad.duration_sec) || Math.max(5, ad.end_sec - ad.start_sec)
          );
          const safeEnd =
            patch.end_sec !== undefined && Number.isFinite(Number(patch.end_sec))
              ? Math.max(safeStart + 5, Math.round(Number(patch.end_sec)))
              : safeStart + origDuration;
          next.start_sec = safeStart;
          next.end_sec = safeEnd;
          next.duration_sec = Math.max(5, safeEnd - safeStart);
        } else if (patch.end_sec !== undefined && Number.isFinite(Number(patch.end_sec))) {
          const safeEnd = Math.max(next.start_sec + 5, Math.round(Number(patch.end_sec)));
          next.end_sec = safeEnd;
          next.duration_sec = Math.max(5, safeEnd - next.start_sec);
        }

        if (patch.clock_offset_sec === null) {
          delete next.clock_offset_sec;
        } else if (patch.clock_offset_sec !== undefined && Number.isFinite(Number(patch.clock_offset_sec))) {
          const safeClockOffset = Math.round(Number(patch.clock_offset_sec));
          if (safeClockOffset === 0) {
            delete next.clock_offset_sec;
          } else {
            next.clock_offset_sec = safeClockOffset;
          }
        }

        if (patch.brand !== undefined) {
          const cleanBrand = String(patch.brand).trim().slice(0, 120);
          if (cleanBrand.length > 0) {
            next.brand = cleanBrand;
          }
        }

        updatedAd = next;
        return next;
      });

      if (!updatedAd) {
        return { updated: false, ad_id: adId };
      }

      const resolvedGlobalOffset =
        patch.global_clock_offset_sec !== undefined &&
        Number.isFinite(Number(patch.global_clock_offset_sec))
          ? Math.round(Number(patch.global_clock_offset_sec))
          : Math.round(Number(row.clock_offset_sec ?? parsed.clock_offset_sec ?? 0) || 0);

      parsed.clock_offset_sec = resolvedGlobalOffset;
      parsed.unique_brands = Array.from(
        new Set(
          parsed.ads
            .map((a) => String(a.brand || '').trim())
            .filter((b) => b && b !== 'Anunciante / PNT detectado')
        )
      );
      parsed.total_ad_seconds = parsed.ads.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0);

      await executeQuery(
        `UPDATE public.video_ads_cache
         SET result_json = $2, clock_offset_sec = $3, updated_at = NOW()
         WHERE video_id = $1`,
        [videoId, JSON.stringify(parsed), resolvedGlobalOffset]
      );

      return {
        updated: true,
        ad_id: adId,
        ad: updatedAd,
        unique_brands: parsed.unique_brands,
        clock_offset_sec: resolvedGlobalOffset,
      };
    } catch (err) {
      console.warn('[adDetector] Could not update single ad:', err);
      return { updated: false, ad_id: adId };
    }
  });
}

export async function updateSingleAdTimestamp(
  videoId: string,
  adId: string,
  startSec: number,
  endSec?: number
): Promise<{ updated: boolean; ad_id: string; start_sec: number; end_sec: number }> {
  const res = await updateSingleAd(videoId, adId, { start_sec: startSec, end_sec: endSec });
  return {
    updated: res.updated,
    ad_id: adId,
    start_sec: res.ad?.start_sec ?? Math.max(0, Math.round(Number(startSec) || 0)),
    end_sec: res.ad?.end_sec ?? Math.max(5, Math.round(Number(endSec ?? startSec + 15))),
  };
}

/**
 * Shifts all detected ads' video timestamps (start_sec / end_sec) by `deltaSec` (or resets `timestamp_offset_sec` to 0)
 * atomically inside `public.video_ads_cache.result_json`.
 */
export async function shiftAllAdsTimestamps(
  videoId: string,
  deltaSec: number,
  reset = false
): Promise<{
  updated: boolean;
  timestamp_offset_sec: number;
  ads?: DetectedAd[];
  total_ad_seconds?: number;
}> {
  await ensureAdsTable();

  return withVideoWriteLock(videoId, async () => {
    try {
      const existing: any = await executeQuery(
        `SELECT result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
         FROM public.video_ads_cache
         WHERE video_id = $1
         LIMIT 1`,
        [videoId]
      );
      if (!existing.rows?.length) {
        return { updated: false, timestamp_offset_sec: 0 };
      }

      const row = existing.rows[0];
      const parsed = JSON.parse(row.result_json) as VideoAdsAnalysisResult;
      if (!parsed || !Array.isArray(parsed.ads)) {
        return { updated: false, timestamp_offset_sec: 0 };
      }

      const prevOffset = Math.round(Number(parsed.timestamp_offset_sec) || 0);
      const appliedShift = reset ? -prevOffset : Math.round(Number(deltaSec) || 0);
      const nextOffset = reset ? 0 : prevOffset + appliedShift;

      if (appliedShift !== 0) {
        parsed.ads = parsed.ads.map((ad) => {
          const prevStart = Math.max(0, Number(ad.start_sec) || 0);
          const origDuration = Math.max(
            5,
            Number(ad.duration_sec) || Math.max(5, (Number(ad.end_sec) || prevStart + 15) - prevStart)
          );
          const nextStart = Math.max(0, Math.round(prevStart + appliedShift));
          const actualDelta = nextStart - prevStart;
          const nextEnd = Math.max(
            nextStart + 5,
            Math.round((Number(ad.end_sec) || prevStart + origDuration) + actualDelta)
          );
          return {
            ...ad,
            start_sec: nextStart,
            end_sec: nextEnd,
            duration_sec: Math.max(5, nextEnd - nextStart),
          };
        });
      }

      if (nextOffset === 0) {
        delete parsed.timestamp_offset_sec;
      } else {
        parsed.timestamp_offset_sec = nextOffset;
      }

      parsed.total_ad_seconds = parsed.ads.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0);

      await executeQuery(
        `UPDATE public.video_ads_cache
         SET result_json = $2, updated_at = NOW()
         WHERE video_id = $1`,
        [videoId, JSON.stringify(parsed)]
      );

      return {
        updated: true,
        timestamp_offset_sec: nextOffset,
        ads: parsed.ads,
        total_ad_seconds: parsed.total_ad_seconds,
      };
    } catch (err) {
      console.warn('[adDetector] Could not shift all ad timestamps:', err);
      return { updated: false, timestamp_offset_sec: 0 };
    }
  });
}

/**
 * Removes a single detected ad / PNT from public.video_ads_cache.result_json
 * and recalculates total_ads, total_ad_seconds, and unique_brands.
 */
export async function deleteSingleAd(
  videoId: string,
  adId: string
): Promise<{
  deleted: boolean;
  ad_id: string;
  total_ads?: number;
  total_ad_seconds?: number;
  unique_brands?: string[];
}> {
  await ensureAdsTable();

  return withVideoWriteLock(videoId, async () => {
    try {
      const existing: any = await executeQuery(
        `SELECT result_json FROM public.video_ads_cache WHERE video_id = $1 LIMIT 1`,
        [videoId]
      );
      if (!existing.rows?.length) {
        return { deleted: false, ad_id: adId };
      }

      const parsed = JSON.parse(existing.rows[0].result_json) as VideoAdsAnalysisResult;
      if (!parsed || !Array.isArray(parsed.ads)) {
        return { deleted: false, ad_id: adId };
      }

      const prevCount = parsed.ads.length;
      parsed.ads = parsed.ads.filter((ad) => ad.id !== adId);
      if (parsed.ads.length === prevCount) {
        return { deleted: false, ad_id: adId };
      }

      parsed.total_ads = parsed.ads.length;
      parsed.unique_brands = Array.from(
        new Set(
          parsed.ads
            .map((a) => String(a.brand || '').trim())
            .filter((b) => b && b !== 'Anunciante / PNT detectado')
        )
      );
      parsed.total_ad_seconds = parsed.ads.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0);

      await executeQuery(
        `UPDATE public.video_ads_cache
         SET result_json = $2, updated_at = NOW()
         WHERE video_id = $1`,
        [videoId, JSON.stringify(parsed)]
      );

      return {
        deleted: true,
        ad_id: adId,
        total_ads: parsed.total_ads,
        total_ad_seconds: parsed.total_ad_seconds,
        unique_brands: parsed.unique_brands,
      };
    } catch (err) {
      console.warn('[adDetector] Could not delete single ad:', err);
      throw err;
    }
  });
}

/**
 * Deletes the cached commercial ad measurement for a video_id from PostgreSQL
 * so the broadcast is removed from /brands and resets to unmeasured state.
 */
export async function deleteVideoAdsCache(
  videoId: string
): Promise<{ deleted: boolean; video_id: string }> {
  await ensureAdsTable();
  try {
    const res: any = await executeQuery(
      `DELETE FROM public.video_ads_cache WHERE video_id = $1`,
      [videoId]
    );
    return { deleted: (res?.rowCount || 0) > 0, video_id: videoId };
  } catch (err) {
    console.warn('[adDetector] Could not delete video_ads_cache row:', err);
    throw err;
  }
}

/**
 * Detects commercial ads / PNTs / sponsors in a YouTube broadcast using its native YouTube captions
 * (from public.video_captions_cache / SUPADATA_API_KEY / public.live.captions), cached in PostgreSQL
 * together with the manual real-clock offset (clock_offset_sec).
 */
export async function detectVideoAds(options: {
  video_id: string;
  force?: boolean;
  start_date?: string | null;
  end_date?: string | null;
  video_title?: string;
  clock_offset_sec?: number | null;
  save_offset?: boolean;
}): Promise<VideoAdsAnalysisResult> {
  const {
    video_id,
    force = false,
    start_date,
    end_date,
    video_title,
    clock_offset_sec,
    save_offset = false,
  } = options;
  await ensureAdsTable();

  const hasExplicitOffset =
    clock_offset_sec !== undefined &&
    clock_offset_sec !== null &&
    Number.isFinite(Number(clock_offset_sec));
  const requestedOffset = hasExplicitOffset ? Math.round(Number(clock_offset_sec)) : 0;

  // 1. Check PostgreSQL cache first (unless force re-analyze requested)
  let previousSavedOffset: number | null = null;
  try {
    const cachedRes: any = await executeQuery(
      `SELECT result_json, engine, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
       FROM public.video_ads_cache
       WHERE video_id = $1 AND version = $2
       LIMIT 1`,
      [video_id, CACHE_VERSION]
    );
    if (cachedRes.rows?.length > 0) {
      const row = cachedRes.rows[0];
      previousSavedOffset = Math.round(Number(row.clock_offset_sec) || 0);
      if (!force) {
        const parsed = JSON.parse(row.result_json);
        if (parsed && Array.isArray(parsed.ads)) {
          // If the user explicitly adjusted the offset before clicking analyze, persist it too
          if (save_offset && hasExplicitOffset && requestedOffset !== previousSavedOffset) {
            await updateVideoAdsClockOffset(video_id, requestedOffset);
            return { ...parsed, clock_offset_sec: requestedOffset, cached: true };
          }
          return { ...parsed, clock_offset_sec: previousSavedOffset, cached: true };
        }
      }
    }
  } catch {
    // ignore cache read error
  }

  // On force re-analysis, preserve existing offset if caller didn't explicitly send one
  const effectiveOffset = hasExplicitOffset
    ? requestedOffset
    : previousSavedOffset !== null
    ? previousSavedOffset
    : 0;

  const dedupeKey = `${video_id}:${force ? 'force' : 'normal'}`;
  const existing = inFlightAnalyses.get(dedupeKey);
  if (existing) return existing;

  const controller = new AbortController();
  const signal = controller.signal;
  inFlightControllers.set(dedupeKey, controller);

  const promise = (async (): Promise<VideoAdsAnalysisResult> => {
    if (signal.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    // 2. Fetch the video's native YouTube captions (reuses public.video_captions_cache instantly!)
    const captionData = await raceWithAbort(
      getVideoCaptions({
        video_id,
        start_date,
        end_date,
        download_all: true,
      }),
      signal
    );

    if (signal.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    if (!captionData.cues || captionData.cues.length === 0) {
      const detailSuffix = captionData.error_detail
        ? ` Detalle exacto: ${captionData.error_detail}`
        : '';
      throw new Error(
        (captionData.reason === 'youtube_ip_blocked'
          ? 'No se pudieron obtener los subtítulos nativos de YouTube para analizar anuncios (verificá SUPADATA_API_KEY o YOUTUBE_PROXY_URL).'
          : captionData.reason === 'supadata_error'
          ? 'Error al obtener subtítulos desde Supadata para analizar anuncios.'
          : captionData.reason === 'timedtext_failed'
          ? 'YouTube reportó pistas de subtítulos pero falló la descarga de timedtext.'
          : captionData.reason === 'video_unavailable'
          ? 'El video no está disponible en YouTube para obtener subtítulos.'
          : 'Este video no tiene subtítulos disponibles para analizar anuncios.') + detailSuffix
      );
    }

    /*
     * [COMENTADO] Flujo con OpenAI para detectar PNTs en subtítulos:
     * const openAiResult = await detectAdsWithOpenAI(captionData.cues, video_title, signal);
     */

    // 3. Analyze with Gemini over micro-timestamped captions (reconstructs broken ASR subtitles & aligns timestamps)
    const geminiResult = await detectAdsWithGemini(captionData.cues, video_title, signal);

    if (signal.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    const result = await withVideoWriteLock(video_id, async () => {
      let existingFrameAds: DetectedAd[] = [];
      try {
        const existingRow: any = await executeQuery(
          `SELECT result_json FROM public.video_ads_cache WHERE video_id = $1 LIMIT 1`,
          [video_id]
        );
        if (existingRow.rows?.length > 0) {
          const prevParsed = JSON.parse(existingRow.rows[0].result_json) as VideoAdsAnalysisResult;
          if (Array.isArray(prevParsed?.ads)) {
            existingFrameAds = prevParsed.ads.filter(
              (ad) => ad.source === 'video_frames' || String(ad.id || '').startsWith('frame-')
            );
          }
        }
      } catch {
        // ignore read error
      }

      const mergedAds = mergeAdsPreservingExisting(geminiResult.ads, existingFrameAds).ads;
      const built = finalizeResult(
        video_id,
        mergedAds,
        captionData.cues.length,
        'gemini',
        geminiResult.model,
        effectiveOffset
      );

      if (!signal.aborted) {
        try {
          await executeQuery(
            `INSERT INTO public.video_ads_cache (video_id, result_json, engine, version, clock_offset_sec, updated_at)
             VALUES ($1, $2, 'gemini', $3, $4, NOW())
             ON CONFLICT (video_id)
             DO UPDATE SET
               result_json = EXCLUDED.result_json,
               engine = EXCLUDED.engine,
               version = EXCLUDED.version,
               clock_offset_sec = EXCLUDED.clock_offset_sec,
               updated_at = NOW()`,
            [video_id, JSON.stringify(built), CACHE_VERSION, effectiveOffset]
          );
        } catch {
          // ignore cache write error
        }
      }
      return built;
    });

    return result;
  })();

  inFlightAnalyses.set(dedupeKey, promise);
  try {
    return await promise;
  } finally {
    inFlightAnalyses.delete(dedupeKey);
    if (inFlightControllers.get(dedupeKey) === controller) {
      inFlightControllers.delete(dedupeKey);
    }
  }
}

/*
 * [COMENTADO] Modelos de OpenAI usados anteriormente para detección de banners en frames:
 * const OPENAI_FRAME_DEFAULT_MODELS = [
 *   'gpt-4.1-mini',
 *   'gpt-4o-mini',
 *   'gpt-4.1-nano',
 * ];
 */
const GEMINI_FRAME_DEFAULT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
];

function normalizeBrandKey(brand: string): string {
  return String(brand || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Merges newly detected ads into `baseAds` without ever deleting or altering any existing entry in `baseAds`.
 * Only non-duplicate ads (not overlapping an existing entry of the same brand within ±25s) are added.
 */
function mergeAdsPreservingExisting(
  baseAds: DetectedAd[],
  incomingAds: DetectedAd[]
): { ads: DetectedAd[]; addedCount: number } {
  const result: DetectedAd[] = [...baseAds];
  let addedCount = 0;

  const sortedIncoming = [...incomingAds].sort((a, b) => a.start_sec - b.start_sec);

  for (const cand of sortedIncoming) {
    const normBrand = normalizeBrandKey(cand.brand);
    if (!normBrand) continue;

    const overlappingExisting = result.find((existing) => {
      const existingBrand = normalizeBrandKey(existing.brand);
      if (!existingBrand) return false;
      const sameBrand =
        existingBrand === normBrand ||
        existingBrand.includes(normBrand) ||
        normBrand.includes(existingBrand);
      if (!sameBrand) return false;
      return existing.start_sec <= cand.end_sec + 25 && cand.start_sec <= existing.end_sec + 25;
    });

    if (overlappingExisting) {
      // If both came from video_frames in the same scan, extend end_sec smoothly without touching transcript ads
      if (
        overlappingExisting.source === 'video_frames' &&
        cand.source === 'video_frames' &&
        !baseAds.includes(overlappingExisting)
      ) {
        overlappingExisting.end_sec = Math.max(overlappingExisting.end_sec, cand.end_sec);
        overlappingExisting.duration_sec = Math.max(
          5,
          overlappingExisting.end_sec - overlappingExisting.start_sec
        );
      }
      continue;
    }

    result.push(cand);
    addedCount += 1;
  }

  result.sort((a, b) => a.start_sec - b.start_sec);
  return { ads: result, addedCount };
}

function parseIsoOrSqlTimestampSec(value?: string | Date | null): number | null {
  if (!value) return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : Math.floor(value.getTime() / 1000);
  }
  const str = String(value).trim();
  if (!str) return null;
  const parsed = Date.parse(str.replace(' ', 'T'));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

async function resolveVideoDurationSec(
  videoId: string,
  hintDurationSec?: number | null,
  startDate?: string | null,
  endDate?: string | null
): Promise<number> {
  let maxSec = 0;
  if (typeof hintDurationSec === 'number' && Number.isFinite(hintDurationSec) && hintDurationSec > 60) {
    maxSec = Math.max(maxSec, Math.round(hintDurationSec));
  }

  const s1Raw = parseIsoOrSqlTimestampSec(startDate);
  const s1Gmt3Ms = startDate ? utcToArgentinaWallClockMs(startDate) : null;
  const s1Gmt3 = s1Gmt3Ms !== null ? Math.floor(s1Gmt3Ms / 1000) : null;
  const s2 = parseIsoOrSqlTimestampSec(endDate);
  if (s2 !== null) {
    // Prefer GMT-3 converted start_date when end_date is in Argentina time (public.minute/scrape_date)
    const candidateStart =
      s1Gmt3 !== null && s2 > s1Gmt3 + 60 && s2 - s1Gmt3 <= 18000
        ? s1Gmt3
        : s1Raw !== null && s2 > s1Raw + 60 && s2 - s1Raw <= 18000
        ? s1Raw
        : null;
    if (candidateStart !== null) {
      maxSec = Math.max(maxSec, s2 - candidateStart);
    }
  }

  try {
    const capRes: any = await executeQuery(
      `SELECT cues_json FROM public.video_captions_cache WHERE video_id = $1 LIMIT 1`,
      [videoId]
    );
    if (capRes.rows?.length > 0) {
      const cues = JSON.parse(capRes.rows[0].cues_json);
      if (Array.isArray(cues) && cues.length > 0) {
        const lastEnd = Number(cues[cues.length - 1]?.end || 0);
        if (Number.isFinite(lastEnd) && lastEnd > 60) {
          maxSec = Math.max(maxSec, Math.ceil(lastEnd));
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    const minuteRes: any = await executeQuery(
      `SELECT MIN(scrape_date) AS min_s, MAX(scrape_date) AS max_e
       FROM public.minute
       WHERE video_id = $1`,
      [videoId]
    );
    if (minuteRes.rows?.length > 0) {
      const tMin = parseIsoOrSqlTimestampSec(minuteRes.rows[0].min_s);
      const tMax = parseIsoOrSqlTimestampSec(minuteRes.rows[0].max_e);
      if (tMin !== null && tMax !== null && tMax > tMin + 60 && tMax - tMin <= 18000) {
        maxSec = Math.max(maxSec, tMax - tMin);
      }
    }
  } catch {
    // ignore
  }

  try {
    const liveRes: any = await executeQuery(
      `SELECT MIN(start_date) AS min_s, MAX(scrape_date) AS max_e
       FROM public.live
       WHERE video_id = $1`,
      [videoId]
    );
    if (liveRes.rows?.length > 0) {
      const tMinGmt3Ms = liveRes.rows[0].min_s ? utcToArgentinaWallClockMs(liveRes.rows[0].min_s) : null;
      const tMin = tMinGmt3Ms !== null ? Math.floor(tMinGmt3Ms / 1000) : null;
      const tMax = parseIsoOrSqlTimestampSec(liveRes.rows[0].max_e);
      if (tMin !== null && tMax !== null && tMax > tMin + 60 && tMax - tMin <= 18000) {
        maxSec = Math.max(maxSec, tMax - tMin);
      }
    }
  } catch {
    // ignore
  }

  if (maxSec <= 0) {
    return 5400; // Default 90-minute scan if exact duration metadata isn't available
  }
  return Math.max(120, Math.min(14400, maxSec));
}

function pickBestDirectUrlFromRawFormats(data: any): string | null {
  const formats: any[] = [
    ...(data?.streamingData?.formats || []),
    ...(data?.streamingData?.adaptiveFormats || []),
  ].filter((f) => f?.url && String(f?.mimeType || '').startsWith('video/'));

  if (formats.length > 0) {
    // Prefer 480p or 720p MP4 so bottom-strip banner text stays crisp yet fast to sample
    formats.sort((a, b) => {
      const score = (f: any) => {
        const h = Number(f.height || 0);
        const mp4 = String(f.mimeType || '').includes('mp4') ? 1000 : 0;
        if (h >= 480 && h <= 720) return mp4 + 500 + h;
        if (h > 720) return mp4 + 200;
        return mp4 + h;
      };
      return score(b) - score(a);
    });
    return String(formats[0].url);
  }
  if (data?.streamingData?.hlsManifestUrl) {
    return String(data.streamingData.hlsManifestUrl);
  }
  return null;
}

function extractRawNParam(fmt: any): string {
  try {
    const raw = fmt?.url || fmt?.signature_cipher || fmt?.cipher || '';
    if (!raw) return '';
    const sp = new URLSearchParams(String(raw));
    const innerUrl = sp.get('url') || String(raw);
    return new URL(innerUrl).searchParams.get('n') || '';
  } catch {
    return '';
  }
}

async function pickDecipheredUrlFromYouTubeJsInfo(
  yt: Innertube,
  info: any,
  poTokens?: { sessionPoToken?: string; contentPoToken?: string } | null
): Promise<{ urls: string[]; baseUrls: string[]; note: string }> {
  const urls: string[] = [];
  const baseUrls: string[] = [];
  const pushUrl = (u?: string | null) => {
    const clean = String(u || '').trim();
    if (clean && /^https?:\/\//i.test(clean) && !urls.includes(clean)) {
      urls.push(clean);
    }
  };
  const pushBase = (u?: string | null) => {
    const clean = String(u || '').trim();
    if (clean && /^https?:\/\//i.test(clean) && !baseUrls.includes(clean)) {
      baseUrls.push(clean);
    }
  };

  const rawFormats: any[] = info?.streaming_data?.formats || [];
  const rawAdaptive: any[] = info?.streaming_data?.adaptive_formats || [];
  const sampleAdap = rawAdaptive.find((f) => f?.has_video) || rawAdaptive[0];
  const adapInfo = sampleAdap
    ? `adapSample(itag=${sampleAdap.itag},hasU=${Boolean(sampleAdap.url)},hasSC=${Boolean(sampleAdap.signature_cipher)},hasC=${Boolean(sampleAdap.cipher)},mime=${String(sampleAdap.mime_type || '').split(';')[0]})`
    : 'adapSample=none';
  const allFormats: any[] = [...rawFormats, ...rawAdaptive].filter(
    (f) => f?.has_video && (f?.url || f?.signature_cipher || f?.cipher)
  );

  const decipherErrors: string[] = [];
  const urlNotes: string[] = [];

  if (allFormats.length > 0) {
    allFormats.sort((a, b) => {
      const score = (f: any) => {
        const h = Number(f.height || 0);
        const mp4 = String(f.mime_type || '').includes('mp4') ? 1000 : 0;
        const hasAudio = f.has_audio ? 200 : 0;
        if (h >= 480 && h <= 720) return mp4 + hasAudio + 500 + h;
        if (h > 720) return mp4 + hasAudio + 200;
        return mp4 + hasAudio + h;
      };
      return score(b) - score(a);
    });

    for (const fmt of allFormats.slice(0, 6)) {
      try {
        const rawN = extractRawNParam(fmt);
        const dec = yt.session?.player ? await fmt.decipher(yt.session.player) : fmt.url;
        if (dec && /^https?:\/\//i.test(String(dec))) {
          const decStr = String(dec);
          let nVal = '';
          let cVal = '';
          let paramKeys = '';
          try {
            const parsed = new URL(decStr);
            nVal = parsed.searchParams.get('n') || '';
            cVal = parsed.searchParams.get('c') || '';
            paramKeys = Array.from(parsed.searchParams.keys())
              .filter((k) => ['c', 'cver', 'n', 'sig', 'lsig', 's', 'sp', 'pot', 'sabr', 'gcr', 'sparams'].includes(k))
              .join('+');
          } catch {
            // ignore URL parse
          }
          if (nVal.startsWith('enhanced_except_')) {
            decipherErrors.push(`nsig_failed(${fmt.itag}): ${nVal.slice(0, 28)}`);
            continue;
          }
          const cpn = String(info?.cpn || '').trim();
          let baseUrl = decStr;
          if (cpn && !/[?&]cpn=/.test(baseUrl)) {
            baseUrl += `${baseUrl.includes('?') ? '&' : '?'}cpn=${encodeURIComponent(cpn)}`;
          }
          pushBase(baseUrl);
          const potVal = poTokens?.contentPoToken || poTokens?.sessionPoToken;
          let finalUrl = baseUrl;
          if (potVal && !/[?&]pot=/.test(finalUrl)) {
            finalUrl += `${finalUrl.includes('?') ? '&' : '?'}pot=${encodeURIComponent(potVal)}`;
          }
          const nSummary = rawN && nVal && rawN !== nVal ? `${rawN}->${nVal}` : nVal || 'none';
          urlNotes.push(
            `itag=${fmt.itag}(c=${cVal || '?'},n=${nSummary},k=${paramKeys},sc=${Boolean(fmt.signature_cipher)},live=${Boolean(info?.basic_info?.is_live)},pid=${yt.session?.player?.player_id || '?'})`
          );
          pushUrl(finalUrl);
          if (urls.length >= 3) break;
        }
      } catch (err: any) {
        decipherErrors.push(String(err?.message || err).slice(0, 80));
        if (fmt.url && /^https?:\/\//i.test(String(fmt.url)) && !fmt.signature_cipher && !fmt.cipher) {
          pushBase(String(fmt.url));
          pushUrl(String(fmt.url));
        }
      }
    }
  }

  if (info?.streaming_data?.hls_manifest_url) {
    const hls = String(info.streaming_data.hls_manifest_url);
    pushBase(hls);
    pushUrl(hls);
  }

  const note =
    urls.length > 0
      ? `raw=${rawFormats.length}+${rawAdaptive.length}, ${adapInfo}, match=${allFormats.length}, urls=${urls.length} [${urlNotes.join(',')}]${info?.streaming_data?.hls_manifest_url ? ', hls=si' : ''}`
      : `raw=${rawFormats.length}+${rawAdaptive.length}, ${adapInfo}, match=${allFormats.length}, hls=${info?.streaming_data?.hls_manifest_url ? 'si' : 'no'}${
          decipherErrors.length > 0 ? `, err=${decipherErrors[0]}` : ''
        }`;

  return { urls, baseUrls, note };
}

async function probeStreamCandidateUrl(
  url: string,
  userAgent?: string,
  dispatcher?: any,
  omitOriginHeaders = false
): Promise<{ ok: boolean; status: number | string }> {
  const isM3u8 = /\.m3u8(\?|$)|\/manifest\/hls_/i.test(url);
  const streamHeaders: Record<string, string> = {
    Accept: '*/*',
  };
  if (!omitOriginHeaders) {
    streamHeaders.Origin = 'https://www.youtube.com';
    streamHeaders.Referer = 'https://www.youtube.com/';
  }
  if (userAgent) streamHeaders['User-Agent'] = userAgent;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const headers: Record<string, string> = { ...streamHeaders };
    if (!isM3u8) headers.Range = 'bytes=0-1023';
    const opts: any = { headers, signal: ctrl.signal };
    if (dispatcher) opts.dispatcher = dispatcher;
    const resp = await fetch(url, opts);
    clearTimeout(timer);
    if (resp.status < 400) {
      return { ok: true, status: resp.status };
    }
    // Retry using YouTube's &range=0-1023 query parameter instead of HTTP Range header
    if (!isM3u8) {
      const rangeUrl = `${url}${url.includes('?') ? '&' : '?'}range=0-1023`;
      const ctrl2 = new AbortController();
      const timer2 = setTimeout(() => ctrl2.abort(), 4500);
      try {
        const opts2: any = { headers: streamHeaders, signal: ctrl2.signal };
        if (dispatcher) opts2.dispatcher = dispatcher;
        const resp2 = await fetch(rangeUrl, opts2);
        clearTimeout(timer2);
        if (resp2.status < 400) {
          return { ok: true, status: `${resp.status}/q${resp2.status}` };
        }
        return { ok: false, status: `${resp.status}/q${resp2.status}` };
      } catch (e2: any) {
        clearTimeout(timer2);
        return { ok: false, status: `${resp.status}/${e2?.name === 'AbortError' ? 'timeout' : 'err'}` };
      }
    }
    return { ok: false, status: resp.status };
  } catch (err: any) {
    clearTimeout(timer);
    return { ok: false, status: err?.name === 'AbortError' ? 'timeout' : String(err?.message || err).slice(0, 60) };
  }
}

async function resolveDirectStreamUrlViaInnerTube(videoId: string): Promise<{
  url: string | null;
  urls: string[];
  diagnostics: string[];
  needsAuth: boolean;
}> {
  ensureYouTubeJsEvaluator();
  const diagnostics: string[] = [];
  const verifiedUrls: string[] = [];
  const fallbackUrls: string[] = [];
  const addFallback = (list: string[]) => {
    for (const u of list) {
      if (u && !fallbackUrls.includes(u)) fallbackUrls.push(u);
    }
  };
  let sawLoginRequired = false;
  let dispatcher: any = undefined;
  const proxyUrl = (process.env.YOUTUBE_PROXY_URL || '').trim();
  if (proxyUrl) {
    try {
      const undiciMod: any = await import('undici');
      if (undiciMod?.ProxyAgent) {
        dispatcher = new undiciMod.ProxyAgent(proxyUrl);
      }
    } catch {
      // ignore
    }
  }
  const proxyFetch = await createYouTubeProxyFetch();
  const poTokens = await mintYouTubePoTokens(videoId);
  if (poTokens) {
    diagnostics.push(`BotGuard poToken: OK`);
  } else {
    diagnostics.push(`BotGuard poToken: unavailable`);
  }

  // Helper to probe candidate base URLs across no-pot / sessionPot / contentPot / plain headers
  const probeUrlMatrix = async (
    baseUrls: string[],
    ua?: string
  ): Promise<{ working: string[]; summary: string }> => {
    const working: string[] = [];
    const statuses: string[] = [];
    for (const base of baseUrls.slice(0, 2)) {
      const variants: Array<{ label: string; u: string; noOrigin?: boolean }> = [
        { label: 'noPot', u: base },
      ];
      if (poTokens?.sessionPoToken && !/[?&]pot=/.test(base)) {
        variants.push({
          label: 'sPot',
          u: `${base}${base.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poTokens.sessionPoToken)}`,
        });
      }
      if (poTokens?.contentPoToken && !/[?&]pot=/.test(base)) {
        variants.push({
          label: 'cPot',
          u: `${base}${base.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poTokens.contentPoToken)}`,
        });
      }
      variants.push({ label: 'plain', u: base, noOrigin: true });

      for (const v of variants) {
        const pr = await probeStreamCandidateUrl(v.u, v.noOrigin ? undefined : ua, dispatcher, v.noOrigin);
        statuses.push(`${v.label}=${pr.status}`);
        if (pr.ok) {
          working.push(v.u);
          break;
        }
      }
      if (working.length > 0) break;
    }
    return { working, summary: statuses.join(',') };
  };

  // Helper: fetch live TVHTML5 clientVersion & player_id from youtube.com/tv (cached 10 min)
  const getLiveTvClientConfig = async (): Promise<{
    clientVersion: string;
    playerId?: string;
    visitorData?: string;
  }> => {
    const tvUa = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
    const g: any = globalThis as any;
    const cached = g.__ytLiveTvConfigCache;
    if (cached && Date.now() < cached.expiresAt) {
      return cached.value;
    }
    let clientVersion = '7.20261206.19.00';
    let playerId: string | undefined;
    let visitorData: string | undefined;
    try {
      const f = proxyFetch || fetch;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const resp = await f('https://www.youtube.com/tv', {
        headers: {
          'User-Agent': tvUa,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (resp.ok) {
        const html = await resp.text();
        const verM = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
        if (verM?.[1]) clientVersion = verM[1];
        const playerM = html.match(/"jsUrl"\s*:\s*"\/s\/player\/([a-zA-Z0-9_-]+)\//);
        if (playerM?.[1]) playerId = playerM[1];
        const vdM = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/) || html.match(/"visitorData"\s*:\s*"([^"]+)"/);
        if (vdM?.[1]) visitorData = vdM[1];
      }
    } catch {
      // keep fallback version
    }
    const value = { clientVersion, playerId, visitorData };
    g.__ytLiveTvConfigCache = { value, expiresAt: Date.now() + 10 * 60 * 1000 };
    return value;
  };

  // 1) Try stored YouTube OAuth2 (TV Device Sign-In) across clean TV & OAuth-compatible clients
  try {
    const oauthTokens = await getStoredYouTubeOAuthTokens();
    if (oauthTokens) {
      const tvUa = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
      const liveTv = await getLiveTvClientConfig();
      const oauthAttempts: Array<{
        label: string;
        ct: ClientType;
        clientArg?: 'TV_EMBEDDED' | 'TV_SIMPLY' | 'WEB' | 'ANDROID';
        isTv: boolean;
        usePo: boolean;
        useLiveTvVersion?: boolean;
        ua?: string;
      }> = [
        { label: `TV(OAuth+Live-${liveTv.clientVersion})`, ct: ClientType.TV, isTv: true, usePo: false, useLiveTvVersion: true, ua: tvUa },
        { label: `TV(OAuth+Live+PO)`, ct: ClientType.TV, isTv: true, usePo: true, useLiveTvVersion: true, ua: tvUa },
        { label: 'TV_EMBEDDED(OAuth)', ct: ClientType.TV_EMBEDDED, clientArg: 'TV_EMBEDDED', isTv: true, usePo: true, ua: tvUa },
        { label: 'TV_SIMPLY(OAuth)', ct: ClientType.TV_SIMPLY, clientArg: 'TV_SIMPLY', isTv: true, usePo: false, ua: tvUa },
        { label: 'WEB(OAuth+PO)', ct: ClientType.WEB, clientArg: 'WEB', isTv: false, usePo: true },
      ];

      for (const att of oauthAttempts) {
        try {
          const visitorForAtt = att.usePo && poTokens?.visitorData
            ? poTokens.visitorData
            : att.isTv && liveTv.visitorData
              ? liveTv.visitorData
              : undefined;
          const yt = await Innertube.create({
            retrieve_player: true,
            generate_session_locally: true,
            retrieve_innertube_config: false,
            client_type: att.ct,
            ...(att.isTv && liveTv.playerId ? { player_id: liveTv.playerId } : {}),
            ...(att.isTv ? { user_agent: tvUa } : {}),
            ...(visitorForAtt ? { visitor_data: visitorForAtt } : {}),
            ...(att.usePo && poTokens?.sessionPoToken ? { po_token: poTokens.sessionPoToken } : {}),
            ...(proxyFetch ? { fetch: proxyFetch as any } : {}),
          });

          if (att.isTv && yt.session?.context?.client) {
            const cc: any = yt.session.context.client;
            if (att.useLiveTvVersion && liveTv.clientVersion) {
              cc.clientVersion = liveTv.clientVersion;
            }
            cc.userAgent = tvUa;
            cc.platform = 'TV';
            cc.osName = 'Linux';
            cc.osVersion = '';
            delete cc.browserName;
            delete cc.browserVersion;
            delete cc.mainAppWebInfo;
            delete cc.configInfo;
            yt.session.user_agent = tvUa;
          }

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

          const basicOpts: any = {};
          if (att.clientArg) basicOpts.client = att.clientArg;
          if (att.usePo && (poTokens?.contentPoToken || poTokens?.sessionPoToken)) {
            basicOpts.po_token = poTokens.contentPoToken || poTokens.sessionPoToken;
          }
          const info = await yt.getBasicInfo(videoId, Object.keys(basicOpts).length > 0 ? basicOpts : undefined);
          const status = String(info?.playability_status?.status || 'UNKNOWN').toUpperCase();
          const reason = String(info?.playability_status?.reason || '').trim();
          const picked = await pickDecipheredUrlFromYouTubeJsInfo(yt, info, poTokens);
          if (picked.baseUrls.length > 0) {
            addFallback(picked.urls);
            const mat = await probeUrlMatrix(picked.baseUrls, att.ua);
            diagnostics.push(`${att.label}: OK (${picked.note}) -> CDN=[${mat.summary}]`);
            if (mat.working.length > 0) {
              verifiedUrls.push(...mat.working);
              return {
                url: verifiedUrls[0],
                urls: verifiedUrls,
                diagnostics,
                needsAuth: false,
              };
            }
            continue;
          }
          if (status === 'LOGIN_REQUIRED') sawLoginRequired = true;
          diagnostics.push(`${att.label}: ${status}${reason ? ` - ${reason}` : ''} (${picked.note})`);
        } catch (err: any) {
          diagnostics.push(`${att.label}: ${String(err?.message || err).slice(0, 120)}`);
        }
      }
    }
  } catch (err: any) {
    diagnostics.push(`OAuth load error: ${String(err?.message || err).slice(0, 100)}`);
  }

  // 2) Try fresh WEB / MWEB with BotGuard PO Token (and optional stored cookies)
  const cookiesRes = await getEffectiveYouTubeCookies();
  const webClients: Array<{ label: string; ct: ClientType; cookie?: string }> = [];
  if (cookiesRes.parsed) {
    webClients.push(
      { label: 'WEB(Cookies)', ct: ClientType.WEB, cookie: cookiesRes.parsed.cookieHeader },
      { label: 'MWEB(Cookies)', ct: ClientType.MWEB, cookie: cookiesRes.parsed.cookieHeader },
      { label: 'TVHTML5(Cookies)', ct: ClientType.TV, cookie: cookiesRes.parsed.cookieHeader }
    );
  }
  if (poTokens) {
    webClients.push(
      { label: 'WEB(poToken)', ct: ClientType.WEB },
      { label: 'MWEB(poToken)', ct: ClientType.MWEB },
      { label: 'WEB_EMBED(poToken)', ct: ClientType.WEB_EMBEDDED }
    );
  }

  for (const wc of webClients) {
    try {
      const yt = await Innertube.create({
        retrieve_player: true,
        generate_session_locally: true,
        client_type: wc.ct,
        ...(wc.cookie ? { cookie: wc.cookie } : {}),
        ...(poTokens?.visitorData ? { visitor_data: poTokens.visitorData } : {}),
        ...(poTokens?.sessionPoToken ? { po_token: poTokens.sessionPoToken } : {}),
        ...(proxyFetch ? { fetch: proxyFetch as any } : {}),
      });
      const info = await yt.getBasicInfo(videoId);
      const status = String(info?.playability_status?.status || 'UNKNOWN').toUpperCase();
      const reason = String(info?.playability_status?.reason || '').trim();
      const picked = await pickDecipheredUrlFromYouTubeJsInfo(yt, info, poTokens);
      if (picked.baseUrls.length > 0) {
        addFallback(picked.urls);
        const mat = await probeUrlMatrix(picked.baseUrls);
        diagnostics.push(`${wc.label}: OK (${picked.note}) -> CDN=[${mat.summary}]`);
        if (mat.working.length > 0) {
          return {
            url: mat.working[0],
            urls: mat.working,
            diagnostics,
            needsAuth: false,
          };
        }
        continue;
      }
      if (status === 'LOGIN_REQUIRED') sawLoginRequired = true;
      diagnostics.push(`${wc.label}: ${status}${reason ? ` - ${reason}` : ''} (${picked.note})`);
    } catch (err: any) {
      diagnostics.push(`${wc.label}: ${String(err?.message || err).slice(0, 120)}`);
    }
  }

  if (cookiesRes.parsed) {
    const parsedCookies = cookiesRes.parsed;
    // Raw authenticated WEB fallback (in case youtubei.js parser hits an unexpected node)
    try {
      const authHeaders = buildYouTubeAuthHeaders(parsedCookies, videoId);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), proxyUrl ? 8000 : 5000);
      const opts: any = {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-YouTube-Client-Name': '1',
          'X-YouTube-Client-Version': '2.20250201.00.00',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: '2.20250201.00.00',
              hl: 'es',
              gl: 'AR',
            },
          },
          videoId,
        }),
        signal: ctrl.signal,
      };
      if (dispatcher) opts.dispatcher = dispatcher;
      const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', opts);
      clearTimeout(timer);
      if (resp.ok) {
        const data: any = await resp.json().catch(() => null);
        const rawUrl = pickBestDirectUrlFromRawFormats(data);
        if (rawUrl) {
          addFallback([rawUrl]);
          const pr = await probeStreamCandidateUrl(rawUrl, undefined, dispatcher);
          diagnostics.push(`WEB_RAW(Cookies): OK -> CDN=${pr.status}`);
          if (pr.ok) {
            return {
              url: rawUrl,
              urls: [rawUrl],
              diagnostics,
              needsAuth: false,
            };
          }
        }
      }
    } catch {
      // ignore
    }
  } else if (cookiesRes.rawError) {
    diagnostics.push(`Cookies: ${cookiesRes.rawError}`);
  }

  // 3) Unauthenticated InnerTube fallbacks (ANDROID / IOS / ANDROID_VR)
  const clients = [
    {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
    },
    {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X)',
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
      const timer = setTimeout(() => controller.abort(), proxyUrl ? 8000 : 3500);
      const opts: any = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': c.ua },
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
      if (dispatcher) opts.dispatcher = dispatcher;

      const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', opts);
      clearTimeout(timer);
      if (!resp.ok) {
        diagnostics.push(`${c.clientName}: HTTP ${resp.status}`);
        continue;
      }
      const data: any = await resp.json().catch(() => null);
      const rawUrl = pickBestDirectUrlFromRawFormats(data);
      if (rawUrl) {
        addFallback([rawUrl]);
        const pr = await probeStreamCandidateUrl(rawUrl, c.ua, dispatcher);
        diagnostics.push(`${c.clientName}: OK -> CDN=${pr.status}`);
        if (pr.ok) {
          return {
            url: rawUrl,
            urls: [rawUrl],
            diagnostics,
            needsAuth: false,
          };
        }
        continue;
      }
      const status = String(data?.playabilityStatus?.status || 'UNKNOWN').toUpperCase();
      const reason = String(data?.playabilityStatus?.reason || '').trim();
      if (status === 'LOGIN_REQUIRED') sawLoginRequired = true;
      diagnostics.push(`${c.clientName}: ${status}${reason ? ` (${reason})` : ''}`);
    } catch (err: any) {
      diagnostics.push(`${c.clientName}: ${err?.name === 'AbortError' ? 'timeout' : String(err?.message || err).slice(0, 80)}`);
    }
  }

  return {
    url: fallbackUrls[0] || null,
    urls: fallbackUrls,
    diagnostics,
    needsAuth: sawLoginRequired || fallbackUrls.length === 0,
  };
}

export async function testYouTubeStreamAccess(videoId = '79pxuu-OGL8'): Promise<{
  ok: boolean;
  video_id: string;
  diagnostics: string[];
  needs_auth: boolean;
}> {
  const safeId = /^[A-Za-z0-9_-]{6,32}$/.test(videoId) ? videoId : '79pxuu-OGL8';
  const res = await resolveDirectStreamUrlViaInnerTube(safeId);
  const ok = res.diagnostics.some((d) => /-> CDN=?(?:\[[^\]]*=\b20[06]\b|\[[^\]]*\b20[06]\b|\b20[06]\b)/.test(d));
  return {
    ok,
    video_id: safeId,
    diagnostics: res.diagnostics,
    needs_auth: res.needsAuth,
  };
}

let cachedFfmpegBinary: string | null = null;

async function ensureExecutableFfmpeg(candidatePath: string): Promise<string | null> {
  try {
    await fs.access(candidatePath, fs.constants.F_OK);
  } catch {
    return null;
  }
  try {
    await fs.access(candidatePath, fs.constants.X_OK);
    return candidatePath;
  } catch {
    // Try setting executable bit in place; if read-only (e.g., AWS Lambda /var/task), copy to /tmp
    try {
      await fs.chmod(candidatePath, 0o755);
      await fs.access(candidatePath, fs.constants.X_OK);
      return candidatePath;
    } catch {
      try {
        const tmpBin = path.join(os.tmpdir(), 'ffmpeg-static-bin');
        await fs.copyFile(candidatePath, tmpBin);
        await fs.chmod(tmpBin, 0o755);
        await fs.access(tmpBin, fs.constants.X_OK);
        return tmpBin;
      } catch {
        return null;
      }
    }
  }
}

async function resolveFfmpegBinary(): Promise<string> {
  if (cachedFfmpegBinary) {
    if (cachedFfmpegBinary === 'ffmpeg') return cachedFfmpegBinary;
    try {
      await fs.access(cachedFfmpegBinary, fs.constants.X_OK);
      return cachedFfmpegBinary;
    } catch {
      cachedFfmpegBinary = null;
    }
  }

  let ffmpegStaticPath: any = null;
  try {
    ffmpegStaticPath = await import('ffmpeg-static');
  } catch {
    ffmpegStaticPath = null;
  }

  const rawStatic =
    typeof ffmpegStaticPath === 'string'
      ? ffmpegStaticPath
      : ffmpegStaticPath?.default && typeof ffmpegStaticPath.default === 'string'
        ? String(ffmpegStaticPath.default)
        : '';

  const fileCandidates = [
    (process.env.FFMPEG_PATH || '').trim(),
    (process.env.FFMPEG_BIN || '').trim(),
    rawStatic,
    path.resolve(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg'),
    '/var/task/node_modules/ffmpeg-static/ffmpeg',
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ].filter(Boolean);

  for (const candidate of fileCandidates) {
    const usable = await ensureExecutableFfmpeg(candidate);
    if (usable) {
      cachedFfmpegBinary = usable;
      return usable;
    }
  }

  cachedFfmpegBinary = 'ffmpeg';
  return 'ffmpeg';
}

async function startStreamRelayProxy(
  targetUrl: string,
  userAgent: string,
  dispatcher?: any
): Promise<{ localUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    try {
      const headers: Record<string, string> = {
        Accept: '*/*',
        'User-Agent': userAgent,
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
      };
      if (req.headers.range) {
        headers.Range = String(req.headers.range);
      }
      const opts: any = { method: req.method || 'GET', headers };
      if (dispatcher) opts.dispatcher = dispatcher;
      const upstream = await fetch(targetUrl, opts);
      const outHeaders: Record<string, string> = {};
      for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const val = upstream.headers.get(key);
        if (val) outHeaders[key] = val;
      }
      res.writeHead(upstream.status, outHeaders);
      if (upstream.body && req.method !== 'HEAD') {
        const nodeStream = Readable.fromWeb(upstream.body as any);
        nodeStream.on('error', () => res.destroy());
        nodeStream.pipe(res);
      } else {
        res.end();
      }
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  return {
    localUrl: `http://127.0.0.1:${addr.port}/video.mp4`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * Extracts bottom-strip (lower ~35%, scaled to minimum legible 640px width) JPEG frames
 * every `stepSec` seconds across `[winStart, winEnd)`.
 * On 16:9 streams this yields ~640x124 px crops (~130 OpenAI vision tokens/frame in gpt-4.1-mini).
 */
async function extractFfmpegFramesForWindow(
  streamUrl: string,
  winStart: number,
  winEnd: number,
  stepSec: number,
  signal?: AbortSignal
): Promise<{ frames: Array<{ sec: number; base64: string }>; errorDetail?: string }> {
  const ffmpegBin = await resolveFfmpegBinary();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ytframes-'));
  const frames: Array<{ sec: number; base64: string }> = [];
  let lastFfmpegError = '';
  const streamUa = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
  const isLocalOrFile = /^http:\/\/127\.0\.0\.1|^file:|\//i.test(streamUrl) && !/^https:\/\//i.test(streamUrl);
  let relay: { localUrl: string; close: () => Promise<void> } | null = null;
  let activeInputUrl = streamUrl;
  let usingRelay = false;

  const formatExecErr = (err: any): string => {
    const rawStderr = String(err?.stderr || '').trim().replace(/\s+/g, ' ');
    if (rawStderr) return rawStderr.slice(-240);
    const rawMsg = String(err?.message || '').trim().replace(/\s+/g, ' ');
    return rawMsg.slice(-240);
  };

  const runSingleFrame = async (inputUrl: string, sec: number, outFile: string, passHttpHeaders: boolean) => {
    const args: string[] = ['-loglevel', 'error', '-y'];
    if (passHttpHeaders && /^https?:\/\//i.test(inputUrl) && !inputUrl.startsWith('http://127.0.0.1')) {
      args.push(
        '-user_agent',
        streamUa,
        '-headers',
        'Origin: https://www.youtube.com\r\nReferer: https://www.youtube.com/\r\n'
      );
    }
    args.push(
      '-ss',
      String(sec),
      '-i',
      inputUrl,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-2,crop=iw:trunc(ih*0.35/2)*2:0:ih-trunc(ih*0.35/2)*2',
      '-q:v',
      '4',
      outFile
    );
    await execFileAsync(ffmpegBin, args, { timeout: 15000 });
  };

  try {
    const timestamps: number[] = [];
    for (let t = winStart; t < winEnd; t += stepSec) {
      timestamps.push(Math.floor(t));
    }
    for (let i = 0; i < timestamps.length; i++) {
      if (signal?.aborted) throw new Error('ANALYSIS_ABORTED');
      const sec = timestamps[i];
      const outFile = path.resolve(tmpDir, `frame_${i}.jpg`);
      if (!outFile.startsWith(tmpDir + path.sep)) continue;
      try {
        await runSingleFrame(activeInputUrl, sec, outFile, !usingRelay && !isLocalOrFile);
        const buf = await fs.readFile(outFile);
        if (buf.length > 0) {
          frames.push({ sec, base64: buf.toString('base64') });
        }
      } catch (err: any) {
        if (err?.code === 'ENOENT' || err?.code === 'EACCES') {
          cachedFfmpegBinary = null;
          throw new Error('FFMPEG_NOT_AVAILABLE');
        }
        const detail = formatExecErr(err);
        if (detail) lastFfmpegError = detail;

        // If direct ffmpeg fails on frame 0 over HTTPS (e.g. TLS/IPv6/CDN header mismatch), retry via Node fetch relay
        if (frames.length === 0 && !usingRelay && /^https:\/\//i.test(streamUrl)) {
          try {
            let dispatcher: any = undefined;
            const proxyUrl = (process.env.YOUTUBE_PROXY_URL || '').trim();
            if (proxyUrl) {
              const undiciMod: any = await import('undici');
              if (undiciMod?.ProxyAgent) dispatcher = new undiciMod.ProxyAgent(proxyUrl);
            }
            relay = await startStreamRelayProxy(streamUrl, streamUa, dispatcher);
            activeInputUrl = relay.localUrl;
            usingRelay = true;
            await runSingleFrame(activeInputUrl, sec, outFile, false);
            const buf = await fs.readFile(outFile);
            if (buf.length > 0) {
              frames.push({ sec, base64: buf.toString('base64') });
              continue;
            }
          } catch (relayErr: any) {
            const rDetail = formatExecErr(relayErr);
            if (rDetail) lastFfmpegError = `relay: ${rDetail}`;
          }
        }

        // Skip unreadable timestamp (e.g. past actual video end)
        if (frames.length === 0 && i >= 2) break;
      }
    }
  } finally {
    if (relay) {
      await relay.close().catch(() => {});
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  return { frames, errorDetail: lastFfmpegError || undefined };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('ANALYSIS_ABORTED'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error('ANALYSIS_ABORTED'));
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function isQuotaOrRateLimitError(msg: string, status?: number | null): boolean {
  return (
    status === 429 ||
    /\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit|too many requests|exceeded your current quota/i.test(
      msg
    )
  );
}

function isServerOverloadedError(msg: string): boolean {
  return /\b(503|502|504|500)\b|UNAVAILABLE|high demand|overloaded|temporarily unavailable|econnreset|etimedout|fetch failed|deadline exceeded|timeout/i.test(
    msg
  );
}

/*
 * ============================================================================
 * [COMENTADO] Código anterior para analizar frames de video con Gemini (fileUri / inlineData).
 * Reemplazado por OpenAI Vision (`gpt-4.1-mini`) sobre franja inferior a 640px cada 30s.
 * ============================================================================
 *
 * function isModelUnavailableError(msg: string): boolean { ... }
 * function isTransientGeminiError(msg: string): boolean { ... }
 *
 * const ai = new GoogleGenAI({ apiKey, ... });
 * // callWindowWithModel using ai.models.generateContent({ model, contents: [{ fileData: { fileUri }, videoMetadata: { fps: 0.1 } }] })
 * // or fallback extractFfmpegFramesForWindow(..., 15, signal) with scale=960:-2
 */

/**
 * Inspects visual video bottom-strip frames (640px width, lower 35%, sampled every 30s)
 * with Gemini (@google/genai) to find on-screen banner / lower-third ("zócalo") commercial ads,
 * merges them into `public.video_ads_cache` WITHOUT deleting any existing transcription-detected ads,
 * and persists the combined list.
 */
export async function detectVideoFrameAds(options: {
  video_id: string;
  start_date?: string | null;
  end_date?: string | null;
  duration_sec?: number | null;
  video_title?: string;
  clock_offset_sec?: number | null;
  scan_start_sec?: number | null;
  scan_end_sec?: number | null;
}): Promise<VideoAdsAnalysisResult & { added_frame_ads_count: number }> {
  const {
    video_id,
    start_date,
    end_date,
    duration_sec,
    video_title,
    clock_offset_sec,
    scan_start_sec,
    scan_end_sec,
  } = options;
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(video_id)) {
    throw new Error('Identificador de video inválido.');
  }
  await ensureAdsTable();

  /*
   * [COMENTADO] Clave OpenAI usada anteriormente para frames:
   * const apiKey = (process.env.OPENAI_API_KEY || '').trim();
   * if (!apiKey) {
   *   throw new Error('No hay una clave OPENAI_API_KEY configurada en Secrets (ni en variables de entorno de Vercel) para analizar frames de video con OpenAI.');
   * }
   */
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'No hay una clave GEMINI_API_KEY configurada en Secrets (ni en variables de entorno de Vercel) para analizar frames de video con Gemini.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const dedupeKey = `${video_id}:frames`;
  const existing = inFlightAnalyses.get(dedupeKey);
  if (existing) {
    const res = await existing;
    return { ...res, added_frame_ads_count: 0 };
  }

  const controller = new AbortController();
  const signal = controller.signal;
  inFlightControllers.set(dedupeKey, controller);

  const promise = (async (): Promise<VideoAdsAnalysisResult & { added_frame_ads_count: number }> => {
    if (signal.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    let channelBrandKey = '';
    let channelDisplayName = '';
    try {
      const chRes: any = await executeQuery(
        `SELECT c.channel_name, c.channel
         FROM public.live l
         JOIN public.channels c ON l.channel_id = c.channel_id
         WHERE l.video_id = $1
         LIMIT 1`,
        [video_id]
      );
      if (chRes.rows?.length > 0) {
        channelDisplayName = String(chRes.rows[0].channel_name || '').trim();
        channelBrandKey = normalizeBrandKey(channelDisplayName);
      }
    } catch {
      // ignore channel lookup error
    }

    const totalDurationSec = await resolveVideoDurationSec(
      video_id,
      duration_sec,
      start_date,
      end_date
    );

    const rangeStart =
      typeof scan_start_sec === 'number' && Number.isFinite(scan_start_sec) && scan_start_sec >= 0
        ? Math.floor(scan_start_sec)
        : 0;
    const rangeEnd =
      typeof scan_end_sec === 'number' && Number.isFinite(scan_end_sec) && scan_end_sec > rangeStart
        ? Math.min(totalDurationSec, Math.ceil(scan_end_sec))
        : totalDurationSec;

    const streamResolution = await resolveDirectStreamUrlViaInnerTube(video_id);
    if (!streamResolution.url) {
      const diagSummary = streamResolution.diagnostics.slice(-3).join(' | ');
      const err: any = new Error(
        streamResolution.needsAuth
          ? `YouTube pidió iniciar sesión para confirmar que no sos un bot. Conectá tu cuenta de YouTube con el botón "Conectar YouTube" o configurá YOUTUBE_PROXY_URL.${diagSummary ? ` (${diagSummary})` : ''}`
          : `No se pudo obtener la URL directa del stream de YouTube para extraer frames. Probá conectando tu cuenta de YouTube o configurando YOUTUBE_PROXY_URL.${diagSummary ? ` (${diagSummary})` : ''}`
      );
      err.needs_youtube_auth = true;
      throw err;
    }
    const streamCandidates =
      streamResolution.urls.length > 0 ? streamResolution.urls : [streamResolution.url];
    let activeStreamUrl = streamCandidates[0];

    const FRAME_STEP_SEC = 30;
    const WINDOW_SEC = 900; // 15-minute slices (~30 bottom-strip frames per OpenAI request)
    const windows: Array<{ start: number; end: number; idx: number }> = [];
    for (let s = rangeStart; s < rangeEnd; s += WINDOW_SEC) {
      windows.push({ start: s, end: Math.min(rangeEnd, s + WINDOW_SEC), idx: windows.length });
    }
    if (windows.length === 0) {
      windows.push({ start: rangeStart, end: Math.max(rangeStart + 120, rangeEnd), idx: 0 });
    }

    /*
     * [COMENTADO] Configuración de modelos y json_schema de OpenAI para frames:
     * const envFrameModel = (process.env.OPENAI_FRAMES_MODEL || '').trim();
     * const candidateModels = Array.from(new Set([...(envFrameModel ? [envFrameModel] : []), ...OPENAI_FRAME_DEFAULT_MODELS]));
     */
    const envFrameModel = (process.env.GEMINI_FRAMES_MODEL || '').trim();
    const candidateModels = Array.from(
      new Set([...(envFrameModel ? [envFrameModel] : []), ...GEMINI_FRAME_DEFAULT_MODELS])
    );

    const frameResponseSchema = {
      type: Type.OBJECT,
      properties: {
        ads: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              brand: { type: Type.STRING },
              category: { type: Type.STRING },
              ad_type: {
                type: Type.STRING,
                enum: ['Banner / Zócalo', 'Auspicio', 'Spot / Tanda', 'PNT', 'Mención / Chivo'],
              },
              start_sec: { type: Type.INTEGER },
              end_sec: { type: Type.INTEGER },
              excerpt: { type: Type.STRING },
              confidence: { type: Type.STRING, enum: ['alta', 'media'] },
            },
            required: ['brand', 'category', 'ad_type', 'start_sec', 'end_sec', 'excerpt', 'confidence'],
          },
        },
      },
      required: ['ads'],
    };

    const systemPrompt = `Sos un auditor experto en publicidad visual de programas de streaming y radio de Argentina${
      video_title ? ` (programa: "${video_title}"` : ''
    }${channelDisplayName ? `${video_title ? ', canal: ' : ' (canal: '}"${channelDisplayName}")` : video_title ? ')' : ''}.
Recibís recortes únicamente de la FRANJA INFERIOR de la pantalla (los últimos ~35% inferiores en 640px de ancho) muestreados cada 30 segundos.
Tu única tarea es detectar banners, zócalos ("lower thirds"), logos comerciales, QR promocionales o sobreimpresos de sponsors/anunciantes visibles en esa franja inferior.`;

    const buildWindowPrompt = (winStart: number, winEnd: number) =>
      `Analizá los recortes de franja inferior entre ${winStart}s y ${winEnd}s (${formatSecLabel(
        winStart
      )} a ${formatSecLabel(winEnd)}) buscando EXCLUSIVAMENTE anuncios comerciales visibles en pantalla:

QUÉ BUSCAR:
- Banners inferiores / zócalos con logos o textos de marcas, bancos, billeteras virtuales, apuestas, bebidas, telecomunicaciones, retail, delivery, apps o pauta oficial.
- Sobreimpresos comerciales ("Presenta...", "Auspicia...", recuadros de sponsor, códigos QR promocionales, links o descuentos en banner).

REGLAS ESTRICTAS:
1. NO marques el logo/nombre del propio canal${channelDisplayName ? ` ("${channelDisplayName}")` : ''} ni zócalos puramente periodísticos o títulos del debate si no promocionan un anunciante externo.
2. "start_sec" y "end_sec": enteros en SEGUNDOS ABSOLUTOS del video (entre ${winStart} y ${winEnd}). Si un mismo banner aparece en varios frames consecutivos cada 30s (ej. 120s y 150s), unificalo en un solo intervalo desde la primera aparición hasta ~15-30s después de la última aparición visible (nunca todo el bloque si no estuvo visible).
3. "brand": nombre limpio y normalizado de la marca visible en el banner/zócalo.
4. "category": rubro breve (Fintech / Bancos, Apuestas, Delivery, Bebidas, Telecomunicaciones, Retail, Salud, Automotriz, Turismo, Gobierno / Pauta, Eventos / Shows, Tecnología, Otros).
5. "ad_type": usá "Banner / Zócalo" para zócalos y banners en pantalla (o "Auspicio" / "Spot / Tanda" / "PNT" si corresponde).
6. "excerpt": texto o descripción corta del logo/mensaje visible en la franja inferior (máx. 180 caracteres).
7. "confidence": "alta" o "media".
8. Si no hay ningún banner ni anunciante comercial en este tramo, devolvé {"ads": []}.`;

    let workingModel: string | null = null;
    const permanentlyFailedModels = new Set<string>();
    const quotaExhaustedModels = new Set<string>();
    const detectedFrameAds: DetectedAd[] = [];
    const modelErrors: string[] = [];
    let lastErrorMessage = '';
    let succeededAnyWindow = false;

    const processWindow = async (win: { start: number; end: number; idx: number }): Promise<boolean> => {
      if (signal.aborted) throw new Error('ANALYSIS_ABORTED');
      const { start: winStart, end: winEnd, idx: wIdx } = win;

      let extractRes = await extractFfmpegFramesForWindow(
        activeStreamUrl,
        winStart,
        winEnd,
        FRAME_STEP_SEC,
        signal
      );

      if (extractRes.frames.length === 0 && wIdx === 0 && streamCandidates.length > 1) {
        for (const fallbackUrl of streamCandidates.slice(1)) {
          const retryRes = await extractFfmpegFramesForWindow(
            fallbackUrl,
            winStart,
            winEnd,
            FRAME_STEP_SEC,
            signal
          );
          if (retryRes.frames.length > 0) {
            activeStreamUrl = fallbackUrl;
            extractRes = retryRes;
            break;
          }
          if (retryRes.errorDetail) extractRes.errorDetail = retryRes.errorDetail;
        }
      }

      const frames = extractRes.frames;
      if (frames.length === 0) {
        if (wIdx === 0) {
          lastErrorMessage = extractRes.errorDetail
            ? `ffmpeg no pudo extraer frames (${extractRes.errorDetail}).`
            : 'ffmpeg no pudo extraer ningún frame válido del stream.';
        }
        return false;
      }

      const parts: any[] = [];
      for (const fr of frames) {
        parts.push({
          text: `Frame en ${fr.sec}s (${formatSecLabel(fr.sec)}):`,
        });
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: fr.base64,
          },
        });
      }
      parts.push({
        text: buildWindowPrompt(winStart, winEnd),
      });

      const modelsToTry = buildGeminiModelsToTry(
        candidateModels,
        workingModel,
        permanentlyFailedModels,
        quotaExhaustedModels
      );

      for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
        const model = modelsToTry[mIdx];
        const hasFallback = mIdx < modelsToTry.length - 1;
        const maxAttempts = hasFallback ? 2 : 3;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (signal.aborted) throw new Error('ANALYSIS_ABORTED');

          /*
           * [COMENTADO] Llamada a OpenAI Vision (`https://api.openai.com/v1/chat/completions`) reemplazada por Gemini:
           * const resp = await fetch('https://api.openai.com/v1/chat/completions', {
           *   method: 'POST',
           *   headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
           *   body: JSON.stringify({ model, messages: [...], response_format: jsonSchemaFormat }),
           * });
           */
          try {
            const isGemini4 = /^gemini-4-/i.test(model);
            const response = await raceWithAbort(
              ai.models.generateContent({
                model,
                contents: { parts },
                config: {
                  systemInstruction: systemPrompt,
                  responseMimeType: 'application/json',
                  responseSchema: frameResponseSchema,
                  ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
                },
              }),
              signal
            );

            const rawText = String(response.text || '').trim();
            if (!rawText) {
              modelErrors.push(`${model}: respuesta vacía`);
              break;
            }

            const cleanedJson = rawText
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/i, '')
              .trim();
            const parsed = JSON.parse(cleanedJson);
            const list: any[] = Array.isArray(parsed?.ads) ? parsed.ads : [];
            workingModel = model;
            succeededAnyWindow = true;

            for (let i = 0; i < list.length; i++) {
              const item = list[i];
              const brand = String(item?.brand || '').trim();
              const excerpt = String(item?.excerpt || '').replace(/\s+/g, ' ').trim();
              if (!brand || !excerpt) continue;

              const normItemBrand = normalizeBrandKey(brand);
              if (
                channelBrandKey &&
                (normItemBrand === channelBrandKey ||
                  (channelBrandKey.length >= 4 && normItemBrand.includes(channelBrandKey)))
              ) {
                continue;
              }

              let startSec = Math.round(Number(item.start_sec ?? winStart));
              if (startSec < winStart && winStart > 0 && startSec <= WINDOW_SEC) {
                startSec = winStart + startSec;
              }
              startSec = Math.max(winStart, Math.min(winEnd, startSec));
              let endSec = Math.round(Number(item.end_sec ?? startSec + 20));
              if (endSec < winStart && winStart > 0 && endSec <= WINDOW_SEC) {
                endSec = winStart + endSec;
              }
              endSec = Math.max(startSec + 15, Math.min(winEnd + 30, endSec));

              const rawAdType = String(item.ad_type || '').trim();
              const adType: DetectedAd['ad_type'] = rawAdType
                ? normalizeAdType(rawAdType)
                : 'Banner / Zócalo';

              detectedFrameAds.push({
                id: `frame-${wIdx}-${i}-${startSec}`,
                brand,
                category: String(item.category || 'Publicidad en pantalla').trim(),
                ad_type: adType,
                start_sec: startSec,
                end_sec: endSec,
                duration_sec: Math.max(10, endSec - startSec),
                excerpt: excerpt.slice(0, 220),
                confidence: String(item.confidence || '').toLowerCase() === 'media' ? 'media' : 'alta',
                source: 'video_frames',
              });
            }

            return true;
          } catch (err: any) {
            if (signal.aborted || err?.message === 'ANALYSIS_ABORTED') {
              throw new Error('ANALYSIS_ABORTED');
            }
            const { msg, status: errStatus } = extractGeminiErrorDetails(err);
            if (/API_KEY_INVALID|PERMISSION_DENIED|\b401\b/i.test(msg) || errStatus === 401 || errStatus === 403) {
              throw new Error(
                `Gemini API Key inválida o rechazada (${msg.slice(0, 180)}). Verificá GEMINI_API_KEY en Settings > Secrets.`
              );
            }
            lastErrorMessage = msg;
            if (isModelUnavailableError(msg, errStatus)) {
              permanentlyFailedModels.add(model);
              geminiUnavailableModels.add(model);
              if (workingModel === model) workingModel = null;
              modelErrors.push(`${model}: ${msg.slice(0, 160)}`);
              break;
            }
            if (isQuotaOrRateLimitError(msg, errStatus)) {
              if (hasFallback) {
                markGeminiModelQuotaExhausted(model, msg, quotaExhaustedModels);
                if (workingModel === model) workingModel = null;
                modelErrors.push(`${model} (sin quota): ${msg.slice(0, 140)}`);
                console.warn(
                  `[frameAdDetector/Gemini] ${model} quota/rate-limit on ${winStart}-${winEnd}s, falling back to lower model: ${modelsToTry[mIdx + 1]}`
                );
                break;
              }
              if (attempt < maxAttempts && !isHardQuotaExhaustedError(msg)) {
                const backoffMs = attempt * 1500 + Math.floor(Math.random() * 400);
                console.warn(
                  `[frameAdDetector/Gemini] ${model} (last model) rate-limited on ${winStart}-${winEnd}s, retrying in ${backoffMs}ms...`
                );
                await sleepWithAbort(backoffMs, signal);
                continue;
              }
              markGeminiModelQuotaExhausted(model, msg, quotaExhaustedModels);
              if (workingModel === model) workingModel = null;
              modelErrors.push(`${model} (sin quota): ${msg.slice(0, 140)}`);
              break;
            }
            if (isServerOverloadedError(msg) && attempt < maxAttempts) {
              const backoffMs = attempt * 1200 + Math.floor(Math.random() * 400);
              console.warn(
                `[frameAdDetector/Gemini] ${model} transient error on ${winStart}-${winEnd}s, retrying in ${backoffMs}ms...`
              );
              await sleepWithAbort(backoffMs, signal);
              continue;
            }
            modelErrors.push(`${model}: ${msg.slice(0, 160)}`);
            if (workingModel === model) workingModel = null;
            console.warn(`[frameAdDetector/Gemini] ${model} failed on ${winStart}-${winEnd}s:`, msg.slice(0, 200));
            break;
          }
        }
      }

      return false;
    };

    // Process window 0 first to fail fast if ffmpeg/YouTube/Gemini cannot inspect frames
    try {
      const firstDone = await processWindow(windows[0]);
      if (!firstDone) {
        const detail = modelErrors.length > 0 ? modelErrors.join(' | ') : lastErrorMessage;
        throw new Error(
          detail
            ? `No se pudieron analizar los frames del video con Gemini: ${detail.slice(0, 420)}`
            : 'No se pudieron analizar los frames del video con Gemini.'
        );
      }

      // Scan remaining 15-minute windows in bounded parallel batches of 3
      const CONCURRENCY = 3;
      for (let startIdx = 1; startIdx < windows.length; startIdx += CONCURRENCY) {
        if (signal.aborted) throw new Error('ANALYSIS_ABORTED');
        const batch = windows.slice(startIdx, startIdx + CONCURRENCY);
        const batchResults = await Promise.all(batch.map((w) => processWindow(w)));
        if (!batchResults.some(Boolean) && succeededAnyWindow) {
          break;
        }
      }
    } catch (err: any) {
      if (err?.message === 'FFMPEG_NOT_AVAILABLE') {
        throw new Error(
          'No se encontró el binario ffmpeg en el servidor para extraer la franja inferior de los frames.'
        );
      }
      throw err;
    }

    const usedModel = workingModel || candidateModels[0];

    // Coalesce consecutive 30s frame hits of the same brand across frames/window boundaries
    detectedFrameAds.sort((a, b) => a.start_sec - b.start_sec);
    const coalescedFrameAds: DetectedAd[] = [];
    for (const ad of detectedFrameAds) {
      const prev = coalescedFrameAds[coalescedFrameAds.length - 1];
      const prevKey = prev ? normalizeBrandKey(prev.brand) : '';
      const curKey = normalizeBrandKey(ad.brand);
      const sameBrand =
        Boolean(prevKey && curKey) &&
        (prevKey === curKey || prevKey.includes(curKey) || curKey.includes(prevKey));
      if (prev && sameBrand && ad.start_sec <= prev.end_sec + 40) {
        prev.end_sec = Math.max(prev.end_sec, ad.end_sec);
        prev.duration_sec = Math.max(10, prev.end_sec - prev.start_sec);
        if (ad.confidence === 'alta') prev.confidence = 'alta';
        if (ad.excerpt.length > prev.excerpt.length) prev.excerpt = ad.excerpt;
      } else {
        coalescedFrameAds.push({ ...ad });
      }
    }

    // Atomically merge detected frame banner ads into existing public.video_ads_cache WITHOUT deleting existing transcript ads
    return withVideoWriteLock(video_id, async () => {
      let existingResult: VideoAdsAnalysisResult | null = null;
      let savedOffset =
        clock_offset_sec !== undefined &&
        clock_offset_sec !== null &&
        Number.isFinite(Number(clock_offset_sec))
          ? Math.round(Number(clock_offset_sec))
          : 0;

      try {
        const existingRow: any = await executeQuery(
          `SELECT result_json, COALESCE(clock_offset_sec, 0) AS clock_offset_sec
           FROM public.video_ads_cache
           WHERE video_id = $1
           LIMIT 1`,
          [video_id]
        );
        if (existingRow.rows?.length > 0) {
          const row = existingRow.rows[0];
          const colOffset = Math.round(Number(row.clock_offset_sec) || 0);
          if (colOffset !== 0) savedOffset = colOffset;
          const parsed = JSON.parse(row.result_json) as VideoAdsAnalysisResult;
          if (parsed && Array.isArray(parsed.ads)) {
            existingResult = parsed;
            if (colOffset === 0 && typeof parsed.clock_offset_sec === 'number') {
              savedOffset = Math.round(parsed.clock_offset_sec);
            }
          }
        }
      } catch {
        // ignore read error
      }

      const preservedExistingAds: DetectedAd[] = Array.isArray(existingResult?.ads)
        ? existingResult.ads
        : [];

      const { ads: mergedAds, addedCount } = mergeAdsPreservingExisting(
        preservedExistingAds,
        coalescedFrameAds
      );

      const preservedEngine: 'openai' | 'gemini' | 'heuristic' =
        existingResult?.engine ?? 'gemini';

      const mergedResult = finalizeResult(
        video_id,
        mergedAds,
        existingResult?.caption_cues_analyzed ?? 0,
        preservedEngine,
        usedModel,
        savedOffset
      );

      await executeQuery(
        `INSERT INTO public.video_ads_cache (video_id, result_json, engine, version, clock_offset_sec, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (video_id)
         DO UPDATE SET
           result_json = EXCLUDED.result_json,
           engine = EXCLUDED.engine,
           version = EXCLUDED.version,
           clock_offset_sec = EXCLUDED.clock_offset_sec,
           updated_at = NOW()`,
        [video_id, JSON.stringify(mergedResult), preservedEngine, CACHE_VERSION, savedOffset]
      );

      return {
        ...mergedResult,
        added_frame_ads_count: addedCount,
      };
    });
  })();

  inFlightAnalyses.set(dedupeKey, promise);
  try {
    return await promise;
  } finally {
    inFlightAnalyses.delete(dedupeKey);
    if (inFlightControllers.get(dedupeKey) === controller) {
      inFlightControllers.delete(dedupeKey);
    }
  }
}
