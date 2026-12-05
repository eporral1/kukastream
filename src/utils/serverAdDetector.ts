import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { getPool, executeQuery } from './serverDb.ts';
import { getVideoCaptions, VideoCaptionCue } from './serverVideoCaptions.ts';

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
  engine: 'gemini' | 'heuristic';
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

/**
 * Smart deterministic Spanish PNT / Sponsor fallback detector over exact timestamped captions
 * (used only if Gemini is unavailable or temporarily hits 429 Free Tier quota).
 */
function detectAdsHeuristically(blocks: CompactBlock[]): DetectedAd[] {
  const STRONG_PHRASES: RegExp[] = [
    /\bcuotas sin inter[eé]s\b/i,
    /\bc[oó]digo de descuento\b/i,
    /\bcon el c[oó]digo\b/i,
    /\bdescarg[aá] la app\b/i,
    /\bbajate la app\b/i,
    /\blink en la descripci[oó]n\b/i,
    /\benlace en la descripci[oó]n\b/i,
    /\bescane[aá] el qr\b/i,
    /\bqr en pantalla\b/i,
    /\bpromoci[oó]n v[aá]lida\b/i,
    /\bbases y condiciones\b/i,
    /\btope de reintegro\b/i,
    /\b\d{1,2}\s*%\s*(de descuento|off|de reintegro)\b/i,
    /\benv[ií]o gratis\b/i,
    /\bauspicia(n|do)?\b/i,
    /\bnos acompa[ñn]a(n)?\b/i,
    /\bgracias a (nuestros amigos de|la gente de)\b/i,
    /\b\.com\.ar\b/i,
    /\bwww\.[a-z0-9-]+\./i,
    /\bpedilo por\b/i,
    /\bcon tu tarjeta\b/i,
    /\babr[ií] tu cuenta\b/i,
  ];

  const KNOWN_SPONSORS: Array<{ pattern: RegExp; brand: string; category: string }> = [
    { pattern: /\bmercado\s*pago\b/i, brand: 'Mercado Pago', category: 'Fintech / Bancos' },
    { pattern: /\bmodo\b/i, brand: 'MODO', category: 'Fintech / Bancos' },
    { pattern: /\bbanco\s*(macro|galicia|santander|bbva|naci[oó]n|provincia|ciudad|patagonia|supervielle|hipotecario|icbc)\b/i, brand: 'Banco', category: 'Fintech / Bancos' },
    { pattern: /\bnaranja\s*x\b/i, brand: 'Naranja X', category: 'Fintech / Bancos' },
    { pattern: /\bual[aá]\b/i, brand: 'Ualá', category: 'Fintech / Bancos' },
    { pattern: /\bpersonal\s*pay\b/i, brand: 'Personal Pay', category: 'Fintech / Bancos' },
    { pattern: /\bpedidos\s*ya\b/i, brand: 'PedidosYa', category: 'Delivery' },
    { pattern: /\brappi\b/i, brand: 'Rappi', category: 'Delivery' },
    { pattern: /\bbetsson\b/i, brand: 'Betsson', category: 'Apuestas' },
    { pattern: /\bcodere\b/i, brand: 'Codere', category: 'Apuestas' },
    { pattern: /\bbplay\b/i, brand: 'bplay', category: 'Apuestas' },
    { pattern: /\bbetwarrior\b/i, brand: 'BetWarrior', category: 'Apuestas' },
    { pattern: /\b1xbet\b/i, brand: '1xBet', category: 'Apuestas' },
    { pattern: /\bquilmes\b/i, brand: 'Quilmes', category: 'Bebidas' },
    { pattern: /\bbrahma\b/i, brand: 'Brahma', category: 'Bebidas' },
    { pattern: /\bheineken\b/i, brand: 'Heineken', category: 'Bebidas' },
    { pattern: /\bstella\s*artois\b/i, brand: 'Stella Artois', category: 'Bebidas' },
    { pattern: /\bcoca[\s-]*cola\b/i, brand: 'Coca-Cola', category: 'Bebidas' },
    { pattern: /\bspeed\s*unlimited\b/i, brand: 'Speed Unlimited', category: 'Bebidas' },
    { pattern: /\bshell\b/i, brand: 'Shell', category: 'Energía / Combustible' },
    { pattern: /\baxion\b/i, brand: 'Axion Energy', category: 'Energía / Combustible' },
    { pattern: /\bflow\b/i, brand: 'Flow', category: 'Telecomunicaciones' },
    { pattern: /\btelecentro\b/i, brand: 'Telecentro', category: 'Telecomunicaciones' },
    { pattern: /\bmovistar\b/i, brand: 'Movistar', category: 'Telecomunicaciones' },
    { pattern: /\bclaro\b/i, brand: 'Claro', category: 'Telecomunicaciones' },
    { pattern: /\bfr[aá]vega\b/i, brand: 'Frávega', category: 'Retail' },
    { pattern: /\bcetrog?ar\b/i, brand: 'Cetrogar', category: 'Retail' },
    { pattern: /\bdespegar\b/i, brand: 'Despegar', category: 'Turismo' },
    { pattern: /\balmundo\b/i, brand: 'Almundo', category: 'Turismo' },
    { pattern: /\bswiss\s*medical\b/i, brand: 'Swiss Medical', category: 'Salud' },
    { pattern: /\bosde\b/i, brand: 'OSDE', category: 'Salud' },
    { pattern: /\bgaleno\b/i, brand: 'Galeno', category: 'Salud' },
    { pattern: /\btiendamia\b/i, brand: 'Tiendamia', category: 'E-commerce' },
    { pattern: /\bsamsung\b/i, brand: 'Samsung', category: 'Tecnología' },
    { pattern: /\bmotorola\b/i, brand: 'Motorola', category: 'Tecnología' },
  ];

  const hits: Array<{
    startSec: number;
    endSec: number;
    brand: string;
    category: string;
    excerpt: string;
    score: number;
  }> = [];

  for (const b of blocks) {
    const phraseMatches = STRONG_PHRASES.filter((rx) => rx.test(b.text)).length;
    let matchedSponsor: { brand: string; category: string } | null = null;

    for (const sp of KNOWN_SPONSORS) {
      const m = b.text.match(sp.pattern);
      if (m) {
        matchedSponsor = {
          brand: sp.brand === 'Banco' ? m[0].replace(/\s+/g, ' ').trim() : sp.brand,
          category: sp.category,
        };
        break;
      }
    }

    // Require strong commercial call-to-action OR sponsor + commercial cue
    if (phraseMatches >= 2 || (matchedSponsor && phraseMatches >= 1)) {
      hits.push({
        startSec: b.startSec,
        endSec: b.endSec,
        brand: matchedSponsor ? matchedSponsor.brand : 'Anunciante / PNT detectado',
        category: matchedSponsor ? matchedSponsor.category : 'Publicidad / PNT',
        excerpt: b.text.slice(0, 220),
        score: phraseMatches + (matchedSponsor ? 2 : 0),
      });
    }
  }

  // Merge adjacent hits within 40 seconds into a single ad block
  const merged: DetectedAd[] = [];
  for (const h of hits) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      h.startSec - prev.end_sec <= 40 &&
      (prev.brand === h.brand ||
        prev.brand === 'Anunciante / PNT detectado' ||
        h.brand === 'Anunciante / PNT detectado')
    ) {
      prev.end_sec = Math.max(prev.end_sec, h.endSec);
      prev.duration_sec = Math.max(5, Math.round(prev.end_sec - prev.start_sec));
      if (prev.brand === 'Anunciante / PNT detectado' && h.brand !== 'Anunciante / PNT detectado') {
        prev.brand = h.brand;
        prev.category = h.category;
      }
    } else {
      merged.push({
        id: `heur-${merged.length}-${h.startSec}`,
        brand: h.brand,
        category: h.category,
        ad_type: 'PNT',
        start_sec: h.startSec,
        end_sec: Math.max(h.startSec + 10, h.endSec),
        duration_sec: Math.max(10, Math.round(h.endSec - h.startSec)),
        excerpt: h.excerpt,
        confidence: h.score >= 3 ? 'alta' : 'media',
      });
    }
  }

  return merged;
}

// Ordered from the highest-capability / deepest-reasoning Gemini models down to fast fallbacks
const AD_DETECTOR_CANDIDATE_MODELS = [
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3.1-pro-preview',
  'gemini-2.5-pro',
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite',
];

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

/**
 * Runs Gemini text analysis (per segment if > 90k chars) over the native YouTube captions
 * to detect every real commercial ad, PNT, sponsorship, promo code, or spot.
 * Starts with the best available model and automatically switches to the next model on error.
 */
async function detectAdsWithGemini(
  blocks: CompactBlock[],
  videoTitle?: string,
  signal?: AbortSignal
): Promise<{ ads: DetectedAd[]; model: string } | null> {
  if (signal?.aborted) {
    throw new Error('ANALYSIS_ABORTED');
  }
  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
  if (!apiKey) return null;

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  // Partition into chunks of max ~90,000 chars (most 2-hour streams fit in 1 single call!)
  const segments: CompactBlock[][] = [];
  let curSeg: CompactBlock[] = [];
  let curChars = 0;

  for (const b of blocks) {
    const lineLen = b.text.length + 22;
    if (curSeg.length > 0 && curChars + lineLen > 90000) {
      segments.push(curSeg);
      curSeg = [b];
      curChars = lineLen;
    } else {
      curSeg.push(b);
      curChars += lineLen;
    }
  }
  if (curSeg.length > 0) segments.push(curSeg);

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
            ad_type: { type: Type.STRING },
            start_sec: { type: Type.INTEGER },
            end_sec: { type: Type.INTEGER },
            excerpt: { type: Type.STRING },
            confidence: { type: Type.STRING },
          },
          required: ['brand', 'category', 'ad_type', 'start_sec', 'end_sec', 'excerpt', 'confidence'],
        },
      },
    },
    required: ['ads'],
  };

  let workingModel: string | null = null;
  const permanentlyFailedModels = new Set<string>();
  const allAds: DetectedAd[] = [];

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    if (signal?.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    const segBlocks = segments[segIdx];
    const transcriptText = serializeBlocksForPrompt(segBlocks);
    const minSec = segBlocks[0].startSec;
    const maxSec = segBlocks[segBlocks.length - 1].endSec;

    const prompt = `Sos un auditor experto en pauta publicitaria y PNT (publicidad no tradicional) de programas de streaming y radio de Argentina.
Analizá la siguiente transcripción oficial de YouTube con marcas de tiempo en segundos ([123s | 02:03]) ${
      videoTitle ? `del programa "${videoTitle}"` : ''
    }.

Tu objetivo es detectar TODOS los anuncios comerciales reales presentes en el texto:
- PNT (publicidad no tradicional leída en vivo por los conductores).
- Auspicios / Presentaciones ("este bloque es presentado por...", "nos acompaña...", "gracias a...").
- Spots / Tandas comerciales grabadas.
- Menciones comerciales / Chivos / Códigos de descuento / Links o QR promocionales / Sorteos con marca / Pauta oficial de gobiernos o municipios.

REGLAS ESTRICTAS PARA EVITAR FALSOS POSITIVOS:
1. NO marques noticias, análisis periodísticos, política ni charlas cotidianas donde se mencione una empresa o entidad de pasada (por ejemplo: hablar en una noticia de YPF, Aerolíneas, Banco Central, Mercado Libre o un político NO es publicidad).
2. Solo incluí casos donde haya una clara intención publicitaria, promocional, agradecimiento de sponsor o llamado a la acción comercial.
3. "start_sec" y "end_sec" deben ser números enteros en segundos exactos sacados de los prefijos [XXXs | ...] del bloque donde empieza y termina cada anuncio (entre ${minSec} y ${maxSec}).
4. "brand": nombre limpio y normalizado de la marca o anunciante (ej: "Banco Macro", "PedidosYa", "Betsson", "Quilmes", "Gobierno de la Provincia de Buenos Aires").
5. "category": rubro breve (ej: "Fintech / Bancos", "Apuestas", "Delivery", "Bebidas", "Telecomunicaciones", "Retail", "Salud", "Automotriz", "Turismo", "Gobierno / Pauta", "Eventos / Shows", "Tecnología", "Otros").
6. "ad_type": exactamente uno de "PNT", "Spot / Tanda", "Auspicio", "Mención / Chivo".
7. "excerpt": cita literal breve (máximo 180 caracteres) sacada del caption que demuestra el anuncio.
8. "confidence": "alta" o "media".
9. Si realmente no hay ningún anuncio en este tramo, devolvé {"ads": []}.

TRANSCRIPCIÓN:
${transcriptText}`;

    // Build ordered retry list: try the currently working model first (if any), followed by all other candidate models in priority order
    const modelsToTry: string[] = [];
    if (workingModel && !permanentlyFailedModels.has(workingModel)) {
      modelsToTry.push(workingModel);
    }
    for (const candidate of AD_DETECTOR_CANDIDATE_MODELS) {
      if (!modelsToTry.includes(candidate) && !permanentlyFailedModels.has(candidate)) {
        modelsToTry.push(candidate);
      }
    }
    // If every candidate was marked failed earlier, still try the full list as a last resort
    if (modelsToTry.length === 0) {
      modelsToTry.push(...AD_DETECTOR_CANDIDATE_MODELS);
    }

    let segSuccess = false;

    for (const model of modelsToTry) {
      if (signal?.aborted) {
        throw new Error('ANALYSIS_ABORTED');
      }
      try {
        const isGemini4 = model.startsWith('gemini-4-');
        const resp = await raceWithAbort(
          ai.models.generateContent({
            model,
            contents: prompt,
            config: isGemini4
              ? {
                  responseMimeType: 'application/json',
                  responseSchema,
                }
              : {
                  responseMimeType: 'application/json',
                  responseSchema,
                  temperature: 0.1,
                },
          }),
          signal
        );

        if (signal?.aborted) {
          throw new Error('ANALYSIS_ABORTED');
        }

        const rawText = resp?.text || '';
        if (!rawText) {
          console.warn(`[adDetector] ${model} returned empty text on seg ${segIdx}, trying next model...`);
          continue;
        }

        const parsed = JSON.parse(rawText);
        const list: any[] = Array.isArray(parsed?.ads) ? parsed.ads : [];
        workingModel = model;
        segSuccess = true;

        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const brand = String(item?.brand || '').trim();
          const excerpt = String(item?.excerpt || '').replace(/\s+/g, ' ').trim();
          if (!brand || !excerpt) continue;

          const startSec = Math.max(0, Math.round(Number(item.start_sec || 0)));
          const endSec = Math.max(startSec + 5, Math.round(Number(item.end_sec || startSec + 20)));

          allAds.push({
            id: `ad-${segIdx}-${i}-${startSec}`,
            brand,
            category: String(item.category || 'Otros').trim(),
            ad_type: normalizeAdType(item.ad_type),
            start_sec: startSec,
            end_sec: endSec,
            duration_sec: Math.max(5, endSec - startSec),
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
        const msg = String(err?.message || '');
        const isQuota = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
        const isNotFoundOrUnsupported =
          msg.includes('404') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('403') ||
          msg.includes('PERMISSION_DENIED') ||
          msg.toLowerCase().includes('not supported') ||
          msg.toLowerCase().includes('not found');
        if (isNotFoundOrUnsupported) {
          permanentlyFailedModels.add(model);
        }
        if (workingModel === model) {
          workingModel = null;
        }
        console.warn(
          `[adDetector] ${model} failed (${isQuota ? '429 quota' : 'error'}) on seg ${segIdx}, switching to next model:`,
          msg.slice(0, 160)
        );
      }
    }

    if (!segSuccess) {
      return null; // Fall back cleanly to heuristic if all models failed
    }
  }

  // Deduplicate & sort chronologically
  allAds.sort((a, b) => a.start_sec - b.start_sec);
  const deduped: DetectedAd[] = [];
  for (const ad of allAds) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      prev.brand.toLowerCase() === ad.brand.toLowerCase() &&
      ad.start_sec <= prev.end_sec + 20
    ) {
      prev.end_sec = Math.max(prev.end_sec, ad.end_sec);
      prev.duration_sec = Math.max(5, prev.end_sec - prev.start_sec);
    } else {
      deduped.push(ad);
    }
  }

  return { ads: deduped, model: workingModel || AD_DETECTOR_CANDIDATE_MODELS[0] };
}

function finalizeResult(
  videoId: string,
  ads: DetectedAd[],
  cueCount: number,
  engine: 'gemini' | 'heuristic',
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
      throw new Error(
        captionData.reason === 'youtube_ip_blocked'
          ? 'No se pudieron obtener los subtítulos nativos de YouTube para analizar anuncios (verificá SUPADATA_API_KEY o YOUTUBE_PROXY_URL).'
          : 'Este video no tiene subtítulos disponibles para analizar anuncios.'
      );
    }

    const blocks = buildCompactTranscriptBlocks(captionData.cues);

    // 3. Analyze with Gemini over the compact timestamped captions (tries best available model first, switches on error)
    const geminiResult = await detectAdsWithGemini(blocks, video_title, signal);

    if (signal.aborted) {
      throw new Error('ANALYSIS_ABORTED');
    }

    let result: VideoAdsAnalysisResult;
    if (geminiResult) {
      result = await withVideoWriteLock(video_id, async () => {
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
    } else {
      // Graceful fallback if all Gemini models fail
      const heuristicAds = detectAdsHeuristically(blocks);
      result = finalizeResult(
        video_id,
        heuristicAds,
        captionData.cues.length,
        'heuristic',
        undefined,
        effectiveOffset
      );
    }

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

// Ordered from highest-capability non-paid-locked model down to smaller / lighter fallback models
const FRAME_AD_CANDIDATE_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite',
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

  const s1 = parseIsoOrSqlTimestampSec(startDate);
  const s2 = parseIsoOrSqlTimestampSec(endDate);
  if (s1 !== null && s2 !== null && s2 > s1 + 60 && s2 - s1 <= 18000) {
    maxSec = Math.max(maxSec, s2 - s1);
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
    const liveRes: any = await executeQuery(
      `SELECT MIN(COALESCE(video_start_date, start_date)) AS min_s, MAX(scrape_date) AS max_e
       FROM public.live
       WHERE video_id = $1`,
      [videoId]
    );
    if (liveRes.rows?.length > 0) {
      const tMin = parseIsoOrSqlTimestampSec(liveRes.rows[0].min_s);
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

async function resolveDirectStreamUrlViaInnerTube(videoId: string): Promise<string | null> {
  let dispatcher: any = undefined;
  const proxyUrl = process.env.YOUTUBE_PROXY_URL;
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
      if (!resp.ok) continue;
      const data: any = await resp.json().catch(() => null);
      const formats: any[] = [
        ...(data?.streamingData?.formats || []),
        ...(data?.streamingData?.adaptiveFormats || []),
      ].filter((f) => f?.url && String(f?.mimeType || '').startsWith('video/'));

      if (formats.length > 0) {
        // Prefer 480p or 720p MP4 so banner text is crisp yet fast to sample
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
    } catch {
      // try next client
    }
  }
  return null;
}

async function extractFfmpegFramesForWindow(
  streamUrl: string,
  winStart: number,
  winEnd: number,
  stepSec: number,
  signal?: AbortSignal
): Promise<Array<{ sec: number; base64: string }>> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ytframes-'));
  const frames: Array<{ sec: number; base64: string }> = [];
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
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            String(sec),
            '-i',
            streamUrl,
            '-frames:v',
            '1',
            '-vf',
            'scale=960:-2',
            '-q:v',
            '4',
            outFile,
          ],
          { timeout: 15000 }
        );
        const buf = await fs.readFile(outFile);
        if (buf.length > 0) {
          frames.push({ sec, base64: buf.toString('base64') });
        }
      } catch {
        // Skip unreadable timestamp (e.g. past actual video end)
        if (frames.length === 0 && i >= 2) break;
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  return frames;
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

function isQuotaOrRateLimitError(msg: string): boolean {
  return /\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit|too many requests/i.test(msg);
}

function isModelUnavailableError(msg: string): boolean {
  return /\b(404|403|401)\b|NOT_FOUND|PERMISSION_DENIED|not found|not supported|deprecated|no longer available/i.test(
    msg
  );
}

function isServerOverloadedError(msg: string): boolean {
  return /\b(503|502|504|500)\b|UNAVAILABLE|high demand|overloaded|temporarily unavailable|econnreset|etimedout|fetch failed|deadline exceeded/i.test(
    msg
  );
}

function isTransientGeminiError(msg: string): boolean {
  return isQuotaOrRateLimitError(msg) || isServerOverloadedError(msg);
}

/**
 * Inspects visual video frames with Gemini to find on-screen banner / lower-third ("zócalo")
 * commercial ads, merges them into `public.video_ads_cache` WITHOUT deleting any existing
 * transcription-detected ads, and persists the combined list.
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

  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('No hay una clave GEMINI_API_KEY configurada en el servidor para analizar frames de video.');
  }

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

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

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
              ad_type: { type: Type.STRING },
              start_sec: { type: Type.INTEGER },
              end_sec: { type: Type.INTEGER },
              excerpt: { type: Type.STRING },
              confidence: { type: Type.STRING },
            },
            required: ['brand', 'category', 'ad_type', 'start_sec', 'end_sec', 'excerpt', 'confidence'],
          },
        },
      },
      required: ['ads'],
    };

    const WINDOW_SEC = 1800; // 30-minute slices balance sharp frame reading with fast completion
    const windows: Array<{ start: number; end: number; idx: number }> = [];
    for (let s = rangeStart; s < rangeEnd; s += WINDOW_SEC) {
      windows.push({ start: s, end: Math.min(rangeEnd, s + WINDOW_SEC), idx: windows.length });
    }
    if (windows.length === 0) {
      windows.push({ start: rangeStart, end: Math.max(rangeStart + 120, rangeEnd), idx: 0 });
    }

    let workingModel: string | null = null;
    const permanentlyFailedModels = new Set<string>();
    const detectedFrameAds: DetectedAd[] = [];
    const modelErrors: string[] = [];
    let lastErrorMessage = '';
    let directStreamUrlPromise: Promise<string | null> | null = null;
    let succeededAnyWindow = false;

    const getDirectStreamUrl = () => {
      if (!directStreamUrlPromise) {
        directStreamUrlPromise = resolveDirectStreamUrlViaInnerTube(video_id);
      }
      return directStreamUrlPromise;
    };

    const buildPromptForWindow = (winStart: number, winEnd: number) => `Sos un auditor experto en publicidad visual de programas de streaming de Argentina${
      video_title ? ` (programa: "${video_title}"` : ''
    }${channelDisplayName ? `${video_title ? ', canal: ' : ' (canal: '}"${channelDisplayName}")` : video_title ? ')' : ''}.
Inspeccioná cuidadosamente los FRAMES DE VIDEO correspondientes al intervalo ${winStart}s–${winEnd}s (${formatSecLabel(
      winStart
    )} a ${formatSecLabel(winEnd)}) buscando EXCLUSIVAMENTE anuncios comerciales mostrados EN PANTALLA:

QUÉ BUSCAR EN LOS FRAMES:
- Banners inferiores / Zócalos ("lower thirds") con logos o textos de marcas, bancos, billeteras virtuales, apuestas, bebidas, telecomunicaciones, retail, delivery, apps o pauta oficial.
- Sobreimpresos en pantalla ("Presenta...", "Auspicia...", recuadros de sponsor, códigos QR promocionales, links o descuentos en banner).
- Placas comerciales o tandas mostradas visualmente.

REGLAS ESTRICTAS:
1. NO marques el logo o watermark del propio canal${channelDisplayName ? ` ("${channelDisplayName}")` : ''} ni zócalos puramente periodísticos/de tema de conversación si no muestran un anunciante comercial externo.
2. "start_sec" y "end_sec" deben ser números enteros en SEGUNDOS ABSOLUTOS desde el inicio completo del video (entre ${winStart} y ${winEnd}) reflejando con precisión cuándo aparece y desaparece el banner (sin abarcar todo el bloque de 30 minutos salvo que sea real).
3. "brand": nombre limpio y normalizado de la marca o anunciante visible en el banner/zócalo.
4. "category": rubro breve (ej: "Fintech / Bancos", "Apuestas", "Delivery", "Bebidas", "Telecomunicaciones", "Retail", "Salud", "Automotriz", "Turismo", "Gobierno / Pauta", "Eventos / Shows", "Tecnología", "Otros").
5. "ad_type": usá "Banner / Zócalo" para zócalos y banners en pantalla (o "Auspicio" / "Spot / Tanda" / "PNT" si es una placa o sobreimpreso distinto).
6. "excerpt": transcripción exacta o descripción corta del texto/logo visible en el banner o zócalo (máx. 180 caracteres).
7. "confidence": "alta" o "media".
8. Si no se visualiza ningún banner ni anuncio comercial en este tramo, devolvé {"ads": []}.`;

    const callWindowWithModel = async (
      model: string,
      winStart: number,
      winEnd: number,
      ffmpegFramesCacheRef: { value: Array<{ sec: number; base64: string }> | null }
    ) => {
      const config: any = {
        responseMimeType: 'application/json',
        responseSchema,
      };
      if (model === 'gemini-4-hydrogen') {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.MEDIUM };
      }

      // Attempt 1: Native YouTube URL video frame inspection with videoMetadata clipping
      try {
        return await raceWithAbort(
          ai.models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    fileData: {
                      fileUri: `https://www.youtube.com/watch?v=${video_id}`,
                    },
                    videoMetadata: {
                      startOffset: `${winStart}s`,
                      endOffset: `${winEnd}s`,
                      fps: 0.1,
                    },
                  },
                  {
                    text: buildPromptForWindow(winStart, winEnd),
                  },
                ],
              },
            ],
            config,
          }),
          signal
        );
      } catch (uriErr: any) {
        if (signal.aborted || uriErr?.message === 'ANALYSIS_ABORTED') {
          throw new Error('ANALYSIS_ABORTED');
        }
        const uriMsg = String(uriErr?.message || '');
        // For transient 503/429 server load, let the retry wrapper retry fileUri rather than prematurely falling back
        if (isTransientGeminiError(uriMsg)) {
          throw uriErr;
        }
        // Otherwise try direct stream extraction via InnerTube + ffmpeg if available
        const streamUrl = await getDirectStreamUrl();
        if (streamUrl) {
          if (!ffmpegFramesCacheRef.value) {
            ffmpegFramesCacheRef.value = await extractFfmpegFramesForWindow(
              streamUrl,
              winStart,
              winEnd,
              15,
              signal
            );
          }
          if (ffmpegFramesCacheRef.value.length > 0) {
            const frameParts: any[] = [];
            for (const fr of ffmpegFramesCacheRef.value) {
              frameParts.push({ text: `Frame en ${fr.sec}s (${formatSecLabel(fr.sec)}):` });
              frameParts.push({
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: fr.base64,
                },
              });
            }
            frameParts.push({ text: buildPromptForWindow(winStart, winEnd) });
            return await raceWithAbort(
              ai.models.generateContent({
                model,
                contents: [{ role: 'user', parts: frameParts }],
                config,
              }),
              signal
            );
          }
        }
        throw uriErr;
      }
    };

    const processWindow = async (win: { start: number; end: number; idx: number }): Promise<boolean> => {
      if (signal.aborted) throw new Error('ANALYSIS_ABORTED');
      const { start: winStart, end: winEnd, idx: wIdx } = win;

      const modelsToTry: string[] = [];
      if (workingModel && !permanentlyFailedModels.has(workingModel)) {
        modelsToTry.push(workingModel);
      }
      for (const candidate of FRAME_AD_CANDIDATE_MODELS) {
        if (!modelsToTry.includes(candidate) && !permanentlyFailedModels.has(candidate)) {
          modelsToTry.push(candidate);
        }
      }
      // If all models were marked temporarily unavailable earlier, try the lightest models once after a brief pause
      if (modelsToTry.length === 0) {
        await sleepWithAbort(2000, signal);
        modelsToTry.push('gemini-2.5-flash', 'gemini-3.1-flash-lite');
      }

      const ffmpegFramesCacheRef: { value: Array<{ sec: number; base64: string }> | null } = {
        value: null,
      };

      for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
        const model = modelsToTry[mIdx];
        const hasSmallerFallback = mIdx < modelsToTry.length - 1;
        if (signal.aborted) throw new Error('ANALYSIS_ABORTED');

        // Retry at most once fast on 503 if a smaller fallback exists, or up to 3 attempts on the final model
        const maxAttempts = hasSmallerFallback ? 2 : 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (signal.aborted) throw new Error('ANALYSIS_ABORTED');
          try {
            const resp = await callWindowWithModel(model, winStart, winEnd, ffmpegFramesCacheRef);
            if (signal.aborted) throw new Error('ANALYSIS_ABORTED');

            const rawText = resp?.text || '';
            if (!rawText) break;

            const parsed = JSON.parse(rawText);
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
              let endSec = Math.round(Number(item.end_sec ?? startSec + 15));
              if (endSec < winStart && winStart > 0 && endSec <= WINDOW_SEC) {
                endSec = winStart + endSec;
              }
              endSec = Math.max(startSec + 5, Math.min(winEnd + 30, endSec));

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
                duration_sec: Math.max(5, endSec - startSec),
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
            const msg = String(err?.message || '');
            lastErrorMessage = msg;

            const isQuota = isQuotaOrRateLimitError(msg);
            const isUnavailable = isModelUnavailableError(msg);
            const isOverloaded = isServerOverloadedError(msg);

            // Switch immediately to smaller model if quota is exhausted or model is unavailable
            if ((isQuota || isUnavailable) && hasSmallerFallback) {
              permanentlyFailedModels.add(model);
              if (workingModel === model) workingModel = null;
              if (modelErrors.length < 10) {
                modelErrors.push(`${model}: ${msg.slice(0, 140)}`);
              }
              console.warn(
                `[frameAdDetector] ${model} ${isQuota ? 'quota/rate limit (429)' : 'unavailable'}, switching immediately to smaller model (${modelsToTry[mIdx + 1]})...`
              );
              break;
            }

            // Brief retry for 503/network glitches, then switch to smaller fallback
            if ((isOverloaded || isQuota) && attempt < maxAttempts) {
              const backoffMs = attempt * 900 + Math.floor(Math.random() * 400);
              console.warn(
                `[frameAdDetector] ${model} transient error (attempt ${attempt}/${maxAttempts}) on ${winStart}-${winEnd}s, retrying in ${backoffMs}ms...`
              );
              await sleepWithAbort(backoffMs, signal);
              continue;
            }

            if (modelErrors.length < 10) {
              modelErrors.push(`${model}: ${msg.slice(0, 140)}`);
            }
            if (isUnavailable || isQuota || isOverloaded) {
              permanentlyFailedModels.add(model);
            }
            if (workingModel === model) {
              workingModel = null;
            }
            console.warn(
              `[frameAdDetector] ${model} failed on window ${winStart}-${winEnd}s:`,
              msg.slice(0, 240)
            );
            break;
          }
        }
      }

      return false;
    };

    // Process window 0 first to confirm model availability & fast-fail if Gemini cannot inspect the video
    const firstDone = await processWindow(windows[0]);
    if (!firstDone) {
      const detail = modelErrors.length > 0 ? modelErrors.join(' | ') : lastErrorMessage;
      throw new Error(
        detail
          ? `No se pudieron analizar los frames del video con Gemini: ${detail.slice(0, 420)}`
          : 'No se pudieron analizar los frames del video con Gemini.'
      );
    }

    // Scan remaining windows in bounded parallel batches of 3 to stay fast & avoid HTTP timeouts
    const CONCURRENCY = 3;
    for (let startIdx = 1; startIdx < windows.length; startIdx += CONCURRENCY) {
      if (signal.aborted) throw new Error('ANALYSIS_ABORTED');
      const batch = windows.slice(startIdx, startIdx + CONCURRENCY);
      const batchResults = await Promise.all(batch.map((w) => processWindow(w)));
      // If a whole batch past window 0 fails cleanly (e.g. past actual video duration), stop scanning further
      if (!batchResults.some(Boolean) && succeededAnyWindow) {
        break;
      }
    }

    const usedModel = workingModel || FRAME_AD_CANDIDATE_MODELS[0];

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
        detectedFrameAds
      );

      const mergedResult = finalizeResult(
        video_id,
        mergedAds,
        existingResult?.caption_cues_analyzed ?? 0,
        'gemini',
        usedModel,
        savedOffset
      );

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
        [video_id, JSON.stringify(mergedResult), CACHE_VERSION, savedOffset]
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
