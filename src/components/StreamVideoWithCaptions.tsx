import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { Subtitles, Play, Pause, RefreshCw, Clock, Users, List, Megaphone, Square, Volume2, VolumeX, Maximize2, CheckCircle2 } from 'lucide-react';
import { MinuteDataPoint } from '../types';
import { formatNumber } from '../data/mockData';
import { resolveAlignedStreamStartMs, utcToArgentinaWallClockMs } from '../utils/dateFilter';
import { VideoAdsPanel, VideoAdsAnalysis, DetectedAdItem } from './VideoAdsPanel';

export interface VideoCaptionWord {
  t: number;
  w: string;
}

export interface VideoCaptionCue {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: VideoCaptionWord[];
  source?: 'youtube' | 'ai';
}

interface RollingCaptionLine {
  id: string;
  start: number;
  end: number;
  text: string;
  words: VideoCaptionWord[];
}

type CaptionDownloadStatus = 'idle' | 'downloading' | 'complete' | 'unavailable';

interface StreamVideoWithCaptionsProps {
  videoId: string;
  videoTitle?: string;
  startDate?: string | null;
  videoStartDate?: string | null;
  startDateIsUtc?: boolean;
  isEternal?: boolean;
  endDate?: string | null;
  isLive?: boolean;
  timelinePoints?: MinuteDataPoint[];
  programTimelinePoints?: MinuteDataPoint[];
  defaultShowAdsPanel?: boolean;
  initialAdsAnalysis?: VideoAdsAnalysis | null;
  hideClockAdjustment?: boolean;
  separateLightAdsPanel?: boolean;
  sideBySideAdsLayout?: boolean;
  scrollableStandaloneAds?: boolean;
  alwaysShowAdsPanel?: boolean;
  hideReanalyze?: boolean;
  allowAdTimestampAdjust?: boolean;
  showVideo?: boolean;
  onRequestShowVideo?: () => void;
  showAds?: boolean;
  onCloseAds?: () => void;
  hideInternalAdsButton?: boolean;
  allowDeleteAds?: boolean;
  allowAnalyzeAds?: boolean;
  allowCaptionDownload?: boolean;
  hideTranscriptButton?: boolean;
  hideSubtitles?: boolean;
  minimalPlayerUi?: boolean;
  initialBrand?: string;
  initialSeekSec?: number;
  transcribeTriggerSeq?: number;
  stopAdsTriggerSeq?: number;
  analyzeFramesTriggerSeq?: number;
  onAdsStateChange?: (state: {
    count: number | null;
    loading: boolean;
    frameAnalyzing?: boolean;
    cacheChecked?: boolean;
  }) => void;
  onCaptionsStateChange?: (state: {
    status: CaptionDownloadStatus;
    count: number;
    progress: number;
    transcriptOpen: boolean;
  }) => void;
}

let nextYtWidgetId = 1;

function normalizeVideoAdBrandText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function findFirstAdByBrand(
  ads: DetectedAdItem[] | undefined | null,
  brandQuery?: string
): DetectedAdItem | null {
  const normQuery = normalizeVideoAdBrandText(brandQuery || '');
  if (!normQuery || !Array.isArray(ads) || ads.length === 0) return null;

  const pickEarliest = (matches: DetectedAdItem[]) => {
    if (matches.length === 0) return null;
    return [...matches].sort((a, b) => a.start_sec - b.start_sec)[0];
  };

  const exact = pickEarliest(ads.filter((a) => normalizeVideoAdBrandText(a.brand) === normQuery));
  if (exact) return exact;
  const startsWith = pickEarliest(
    ads.filter((a) => normalizeVideoAdBrandText(a.brand).startsWith(normQuery))
  );
  if (startsWith) return startsWith;
  return pickEarliest(ads.filter((a) => normalizeVideoAdBrandText(a.brand).includes(normQuery)));
}

function isIframeCrossOriginLoaded(iframe: HTMLIFrameElement): boolean {
  try {
    const cw = iframe.contentWindow;
    if (!cw) return false;
    // Reading cw.location.href succeeds only while the iframe is still same-origin (about:blank).
    // Once https://www.youtube.com/embed/... has committed, reading location.href throws SecurityError.
    const href = cw.location.href;
    if (!href || href === 'about:blank' || href.startsWith(window.location.origin)) {
      return false;
    }
    return false;
  } catch {
    return true;
  }
}

function formatOffsetTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function parseDbTimestampMs(dateStr?: string | null): number | null {
  if (!dateStr) return null;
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

function computeEternalMinuteWindow(
  isEternal: boolean,
  programTimelinePoints?: MinuteDataPoint[],
  startDate?: string | null,
  endDate?: string | null
): { startMs: number; endMs: number } | null {
  if (!isEternal) return null;

  let minMs = Infinity;
  let maxMs = -Infinity;
  if (Array.isArray(programTimelinePoints) && programTimelinePoints.length > 0) {
    for (const pt of programTimelinePoints) {
      const tMs = parseDbTimestampMs(pt?.raw_date);
      if (tMs !== null) {
        if (tMs < minMs) minMs = tMs;
        if (tMs > maxMs) maxMs = tMs;
      }
    }
  }
  if (Number.isFinite(minMs) && Number.isFinite(maxMs) && maxMs >= minMs) {
    return { startMs: minMs, endMs: maxMs };
  }

  const fallbackStart = parseDbTimestampMs(startDate);
  const fallbackEnd = parseDbTimestampMs(endDate);
  if (fallbackStart !== null && fallbackEnd !== null && fallbackEnd >= fallbackStart) {
    return { startMs: fallbackStart, endMs: fallbackEnd };
  }
  return null;
}

function resolveEternalVideoOriginMs(
  videoStartDate?: string | null,
  startDate?: string | null,
  timelinePoints?: MinuteDataPoint[]
): number | null {
  const fromVideoStart = parseDbTimestampMs(videoStartDate);
  if (fromVideoStart !== null) return fromVideoStart;

  let earliestPtMs = Infinity;
  if (Array.isArray(timelinePoints) && timelinePoints.length > 0) {
    for (const pt of timelinePoints) {
      const tMs = parseDbTimestampMs(pt?.raw_date);
      if (tMs !== null && tMs < earliestPtMs) {
        earliestPtMs = tMs;
      }
    }
  }
  if (Number.isFinite(earliestPtMs)) return earliestPtMs;

  return parseDbTimestampMs(startDate);
}

function scopeAdsAnalysisToEternalWindow(
  analysis: VideoAdsAnalysis | null,
  windowRange: { startMs: number; endMs: number } | null,
  videoOriginMs: number | null,
  effectiveClockOffsetSec: number
): VideoAdsAnalysis | null {
  if (!analysis || !windowRange || videoOriginMs === null) return analysis;

  const filteredAds = (analysis.ads || []).filter((ad) => {
    const adMs =
      videoOriginMs +
      Math.round(
        (Number(ad.start_sec || 0) +
          effectiveClockOffsetSec +
          (Number(ad.clock_offset_sec) || 0)) *
          1000
      );
    return adMs >= windowRange.startMs && adMs <= windowRange.endMs;
  });

  const uniqueBrands = Array.from(
    new Set(
      filteredAds
        .map((a) => String(a.brand || '').trim())
        .filter((b) => b && b !== 'Anunciante / PNT detectado')
    )
  );
  const totalAdSeconds = filteredAds.reduce((sum, a) => sum + (Number(a.duration_sec) || 0), 0);

  return {
    ...analysis,
    ads: filteredAds,
    total_ads: filteredAds.length,
    unique_brands: uniqueBrands,
    total_ad_seconds: totalAdSeconds,
  };
}

function formatClockTimeFromMs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatShortClockFromMs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatSignedClockOffset(seconds: number): string {
  if (!seconds) return '0s';
  const sign = seconds > 0 ? '+' : '-';
  const abs = Math.abs(Math.round(seconds));
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  const parts: string[] = [];
  if (hrs > 0) parts.push(`${hrs}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);
  return `${sign}${parts.join('')}`;
}

/**
 * Splits cues into YouTube-sized single lines (~42 chars max) with word-level timestamps
 * so the HTML caption renderer rolls line-by-line and word-by-word just like YouTube's embed.
 */
function buildYouTubeCaptionLines(cues: VideoCaptionCue[]): RollingCaptionLine[] {
  const MAX_LINE_CHARS = 44;
  const lines: RollingCaptionLine[] = [];

  for (const cue of cues) {
    const cleanText = String(cue.text || '').replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    // Build word list with timestamps (native YouTube tOffsetMs if present, else proportional)
    let wordEntries: VideoCaptionWord[] = [];
    if (Array.isArray(cue.words) && cue.words.length > 0) {
      wordEntries = cue.words
        .map((item) => ({ t: Number(item.t), w: String(item.w || '').trim() }))
        .filter((item) => item.w.length > 0);
    } else {
      const tokens = cleanText.split(' ').filter(Boolean);
      const totalChars = Math.max(1, tokens.reduce((sum, w) => sum + w.length + 1, 0));
      const span = Math.max(0.4, cue.end - cue.start);
      let accChars = 0;
      wordEntries = tokens.map((w) => {
        const t = cue.start + (accChars / totalChars) * span;
        accChars += w.length + 1;
        return { t: Number(t.toFixed(2)), w };
      });
    }

    if (wordEntries.length === 0) continue;

    // Group words into YouTube-width lines (<= 44 chars)
    const grouped: VideoCaptionWord[][] = [];
    let currentGroup: VideoCaptionWord[] = [];
    let currentLen = 0;

    for (const entry of wordEntries) {
      const nextLen = currentLen === 0 ? entry.w.length : currentLen + 1 + entry.w.length;
      if (currentGroup.length > 0 && nextLen > MAX_LINE_CHARS) {
        grouped.push(currentGroup);
        currentGroup = [entry];
        currentLen = entry.w.length;
      } else {
        currentGroup.push(entry);
        currentLen = nextLen;
      }
    }
    if (currentGroup.length > 0) {
      grouped.push(currentGroup);
    }

    for (let gIdx = 0; gIdx < grouped.length; gIdx++) {
      const grp = grouped[gIdx];
      const lineStart = grp[0].t;
      const nextGrpStart = gIdx + 1 < grouped.length ? grouped[gIdx + 1][0].t : cue.end;
      const lineEnd = Math.max(lineStart + 0.5, nextGrpStart);
      lines.push({
        id: `${cue.id}-l${gIdx}`,
        start: Number(lineStart.toFixed(2)),
        end: Number(lineEnd.toFixed(2)),
        text: grp.map((x) => x.w).join(' '),
        words: grp,
      });
    }
  }

  lines.sort((a, b) => a.start - b.start);
  return lines;
}

/**
 * Binary search for active YouTube rolling caption line at currentTime in O(log n).
 */
function findActiveLineIndex(lines: RollingCaptionLine[], currentTime: number): number {
  if (lines.length === 0) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].start <= currentTime + 0.15) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return -1;

  const line = lines[candidate];
  if (currentTime <= line.end + 1.8) {
    return candidate;
  }

  return -1;
}

interface NormalizedMeasurement {
  tMs: number;
  viewers: number;
  label: string;
}

interface SyncedAudienceState {
  targetMs: number | null;
  clockTimeLabel: string | null;
  viewers: number | null;
  isInterpolated: boolean;
  clampedEdge?: 'before' | 'after' | null;
  clampedLabel?: string;
  rangeStartLabel?: string;
  rangeEndLabel?: string;
  prevLabel?: string;
  prevViewers?: number;
  nextLabel?: string;
  nextViewers?: number;
}

const MAX_MOUNT_PROBES = 4;
let activeMountProbes = 0;
const pendingMountProbes: Array<() => void> = [];

function scheduleMountProbe(task: () => Promise<void>, isCancelled: () => boolean): void {
  const startNext = () => {
    while (activeMountProbes < MAX_MOUNT_PROBES && pendingMountProbes.length > 0) {
      const next = pendingMountProbes.shift();
      if (next) next();
    }
  };

  const run = () => {
    if (isCancelled()) {
      startNext();
      return;
    }
    activeMountProbes += 1;
    task()
      .catch(() => {})
      .finally(() => {
        activeMountProbes = Math.max(0, activeMountProbes - 1);
        startNext();
      });
  };

  if (activeMountProbes < MAX_MOUNT_PROBES) {
    run();
  } else {
    pendingMountProbes.push(run);
  }
}

export const StreamVideoWithCaptions: React.FC<StreamVideoWithCaptionsProps> = ({
  videoId,
  videoTitle,
  startDate,
  videoStartDate,
  startDateIsUtc = false,
  isEternal = false,
  endDate,
  isLive = false,
  timelinePoints = [],
  programTimelinePoints,
  defaultShowAdsPanel = false,
  initialAdsAnalysis = null,
  hideClockAdjustment = false,
  separateLightAdsPanel = false,
  sideBySideAdsLayout = false,
  scrollableStandaloneAds = false,
  alwaysShowAdsPanel = false,
  hideReanalyze = false,
  allowAdTimestampAdjust = false,
  showVideo,
  onRequestShowVideo,
  showAds,
  onCloseAds,
  hideInternalAdsButton = false,
  allowDeleteAds = false,
  allowAnalyzeAds = false,
  allowCaptionDownload = false,
  hideTranscriptButton = false,
  hideSubtitles = false,
  minimalPlayerUi = false,
  initialBrand,
  initialSeekSec,
  transcribeTriggerSeq = 0,
  stopAdsTriggerSeq = 0,
  analyzeFramesTriggerSeq = 0,
  onAdsStateChange,
  onCaptionsStateChange,
}) => {
  const playerWrapperRef = useRef<HTMLDivElement | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const playerInstanceRef = useRef<any>(null);
  const isPlayerReadyRef = useRef<boolean>(false);
  const seekTimerRef = useRef<number | null>(null);
  const playVerifyTimerRef = useRef<number | null>(null);
  const seekVerifyTimerRef = useRef<number | null>(null);
  const captionsListRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const downloadTriggeredRef = useRef<boolean>(false);
  const eternalMinuteWindow = useMemo(
    () => computeEternalMinuteWindow(isEternal, programTimelinePoints, startDate, endDate),
    [isEternal, programTimelinePoints, startDate, endDate]
  );

  const eternalVideoOriginMs = useMemo(
    () =>
      isEternal ? resolveEternalVideoOriginMs(videoStartDate, startDate, timelinePoints) : null,
    [isEternal, videoStartDate, startDate, timelinePoints]
  );

  const initialTargetFromProps = useMemo(() => {
    if (typeof initialSeekSec === 'number' && Number.isFinite(initialSeekSec) && initialSeekSec >= 0) {
      return Math.floor(initialSeekSec);
    }
    if (initialBrand && initialAdsAnalysis?.ads?.length) {
      const initialClockOffset =
        typeof initialAdsAnalysis.clock_offset_sec === 'number' &&
        Number.isFinite(initialAdsAnalysis.clock_offset_sec)
          ? Math.round(initialAdsAnalysis.clock_offset_sec)
          : 0;
      const scopedInitial = scopeAdsAnalysisToEternalWindow(
        initialAdsAnalysis,
        eternalMinuteWindow,
        eternalVideoOriginMs,
        initialClockOffset
      );
      const matchedAd = findFirstAdByBrand(scopedInitial?.ads, initialBrand);
      if (matchedAd) {
        return Math.max(0, Math.floor(matchedAd.start_sec));
      }
    }
    return null;
  }, [initialSeekSec, initialBrand, initialAdsAnalysis, eternalMinuteWindow, eternalVideoOriginMs]);

  const latestCurrentTimeRef = useRef<number>(initialTargetFromProps ?? 0);
  const initialStartTargetSecRef = useRef<number | null>(initialTargetFromProps);
  const appliedInitialBrandSeekKeyRef = useRef<string>(
    initialTargetFromProps !== null && initialBrand ? `${videoId}::${initialBrand.trim()}` : ''
  );
  const pendingSeekSecRef = useRef<number | null>(
    typeof initialSeekSec === 'number' && Number.isFinite(initialSeekSec) && initialSeekSec >= 0
      ? Math.floor(initialSeekSec)
      : null
  );
  const desiredSeekRef = useRef<{ sec: number; retriesLeft: number; expiresAt: number } | null>(null);
  const adsAbortControllerRef = useRef<AbortController | null>(null);
  const onAdsStateChangeRef = useRef(onAdsStateChange);
  onAdsStateChangeRef.current = onAdsStateChange;
  const onCaptionsStateChangeRef = useRef(onCaptionsStateChange);
  onCaptionsStateChangeRef.current = onCaptionsStateChange;
  const videoTitleRef = useRef(videoTitle);
  videoTitleRef.current = videoTitle;

  const isVideoVisible = showVideo !== undefined ? showVideo : true;

  const [currentTime, setCurrentTime] = useState<number>(() => initialTargetFromProps ?? 0);
  const [videoDuration, setVideoDuration] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const userMutedRef = useRef<boolean>(false);

  // Full downloaded subtitle track (downloaded ONCE per video, then synced purely locally by currentTime)
  const [cues, setCues] = useState<VideoCaptionCue[]>([]);
  const [captionStatus, setCaptionStatus] = useState<CaptionDownloadStatus>('idle');
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [unavailableDetail, setUnavailableDetail] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number>(0);
  const [showTranscriptList, setShowTranscriptList] = useState<boolean>(false);

  // Commercial Ad / PNT Detector state (powered by these exact native YouTube captions)
  const [showAdsPanel, setShowAdsPanel] = useState<boolean>(defaultShowAdsPanel);
  const [adsAnalysis, setAdsAnalysis] = useState<VideoAdsAnalysis | null>(initialAdsAnalysis);
  const [adsLoading, setAdsLoading] = useState<boolean>(false);
  const [frameAnalyzing, setFrameAnalyzing] = useState<boolean>(false);
  const [frameNotice, setFrameNotice] = useState<string | null>(null);
  const [adsError, setAdsError] = useState<string | null>(null);
  const [deletingAds, setDeletingAds] = useState<boolean>(false);
  const [adsCacheChecked, setAdsCacheChecked] = useState<boolean>(Boolean(initialAdsAnalysis));

  const isAdsVisible = alwaysShowAdsPanel
    ? true
    : showAds !== undefined
    ? showAds
    : showAdsPanel;

  // Manual real-clock adjustment in seconds to align DB start_date with the on-screen broadcast clock
  const hasManualOffsetRef = useRef<boolean>(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [clockOffsetSec, setClockOffsetSec] = useState<number>(() => {
    if (typeof initialAdsAnalysis?.clock_offset_sec === 'number' && Number.isFinite(initialAdsAnalysis.clock_offset_sec)) {
      return Math.round(initialAdsAnalysis.clock_offset_sec);
    }
    return 0;
  });
  const clockOffsetSecRef = useRef<number>(clockOffsetSec);
  useEffect(() => {
    clockOffsetSecRef.current = clockOffsetSec;
  }, [clockOffsetSec]);

  const enqueueDbPatch = useCallback((payload: Record<string, unknown>) => {
    saveQueueRef.current = saveQueueRef.current
      .catch(() => {})
      .then(async () => {
        try {
          await fetch('/api/detect-ads', {
            method: 'PATCH',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              'X-App-Client': 'streamingargy',
            },
            body: JSON.stringify(payload),
          });
        } catch {
          // ignore background persistence error
        }
      });
  }, []);

  const persistOffsetToDb = useCallback(
    (nextOffset: number) => {
      if (!videoId) return;
      enqueueDbPatch({
        video_id: videoId,
        clock_offset_sec: nextOffset,
      });
    },
    [videoId, enqueueDbPatch]
  );

  // Per-row individual ad timestamp adjustment (-10s/-1s/+1s/+10s) and clock offset adjustment
  const adsAnalysisRef = useRef<VideoAdsAnalysis | null>(adsAnalysis);
  useEffect(() => {
    adsAnalysisRef.current = adsAnalysis;
  }, [adsAnalysis]);

  // For eternal channels only, scope the displayed ad list to this program's public.minute window
  // while keeping `adsAnalysis` (full video) intact for analysis and edits.
  const displayedAdsAnalysis = useMemo(
    () =>
      scopeAdsAnalysisToEternalWindow(
        adsAnalysis,
        eternalMinuteWindow,
        eternalVideoOriginMs,
        clockOffsetSec
      ),
    [adsAnalysis, eternalMinuteWindow, eternalVideoOriginMs, clockOffsetSec]
  );

  const adjustClockOffset = useCallback(
    (deltaSec: number | null) => {
      hasManualOffsetRef.current = true;
      const prev = clockOffsetSecRef.current;
      const next = deltaSec === null ? 0 : prev + Math.round(deltaSec);
      clockOffsetSecRef.current = next;
      setClockOffsetSec(next);

      if (adsAnalysisRef.current) {
        const nextAnalysis: VideoAdsAnalysis = {
          ...adsAnalysisRef.current,
          clock_offset_sec: next,
        };
        adsAnalysisRef.current = nextAnalysis;
        setAdsAnalysis(nextAnalysis);
      }

      try {
        if (next === 0) {
          window.localStorage.removeItem(`stream_clock_offset_${videoId}`);
        } else {
          window.localStorage.setItem(`stream_clock_offset_${videoId}`, String(next));
        }
      } catch {
        // ignore storage errors
      }
      persistOffsetToDb(next);
    },
    [videoId, persistOffsetToDb]
  );

  const handleAdjustAdTimestamp = useCallback(
    (adId: string, deltaSec: number) => {
      if (!adId || !Number.isFinite(deltaSec)) return;
      const current = adsAnalysisRef.current;
      if (!current || !Array.isArray(current.ads)) return;

      const targetAd = current.ads.find((a) => a.id === adId);
      if (!targetAd) return;

      const prevStart = Number(targetAd.start_sec) || 0;
      const nextStart = Math.max(0, Math.round(prevStart + deltaSec));
      const appliedDelta = nextStart - prevStart;
      const origDuration = Math.max(
        5,
        Number(targetAd.duration_sec) || Math.max(5, (Number(targetAd.end_sec) || prevStart + 15) - prevStart)
      );
      const nextEnd = Math.max(
        nextStart + 5,
        Math.round((Number(targetAd.end_sec) || prevStart + origDuration) + appliedDelta)
      );
      const currentAdClockOffset = Math.round(Number(targetAd.clock_offset_sec) || 0);

      const nextAnalysis: VideoAdsAnalysis = {
        ...current,
        clock_offset_sec: clockOffsetSecRef.current,
        ads: current.ads.map((ad) =>
          ad.id === adId
            ? {
                ...ad,
                start_sec: nextStart,
                end_sec: nextEnd,
                duration_sec: Math.max(5, nextEnd - nextStart),
              }
            : ad
        ),
      };

      adsAnalysisRef.current = nextAnalysis;
      setAdsAnalysis(nextAnalysis);

      if (!videoId) return;
      enqueueDbPatch({
        video_id: videoId,
        ad_id: adId,
        start_sec: nextStart,
        end_sec: nextEnd,
        ad_clock_offset_sec: currentAdClockOffset,
        clock_offset_sec: clockOffsetSecRef.current,
      });
    },
    [videoId, enqueueDbPatch]
  );

  // Global timestamp shift across ALL detected PNTs/ads at once (e.g. trimmed VOD start)
  const handleAdjustGlobalTimestampOffset = useCallback(
    (deltaSec: number | null) => {
      const current = adsAnalysisRef.current;
      if (!current || !Array.isArray(current.ads)) return;

      const prevOffset = Math.round(Number(current.timestamp_offset_sec) || 0);
      const isReset = deltaSec === null;
      const appliedShift = isReset ? -prevOffset : Math.round(Number(deltaSec) || 0);
      const nextOffset = isReset ? 0 : prevOffset + appliedShift;

      const nextAds =
        appliedShift === 0
          ? current.ads
          : current.ads.map((ad) => {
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

      const nextAnalysis: VideoAdsAnalysis = {
        ...current,
        timestamp_offset_sec: nextOffset === 0 ? undefined : nextOffset,
        total_ad_seconds: nextAds.reduce((s, a) => s + (Number(a.duration_sec) || 0), 0),
        ads: nextAds,
      };

      adsAnalysisRef.current = nextAnalysis;
      setAdsAnalysis(nextAnalysis);

      if (!videoId) return;
      enqueueDbPatch(
        isReset
          ? {
              video_id: videoId,
              reset_timestamps_offset: true,
            }
          : {
              video_id: videoId,
              shift_timestamps_delta: appliedShift,
            }
      );
    },
    [videoId, enqueueDbPatch]
  );

  // Per-row individual real-clock adjustment (-1h/-1m/-10s/+10s/+1m/+1h) without moving video seek or global offset
  const handleAdjustAdClockOffset = useCallback(
    (adId: string, deltaSec: number | null) => {
      if (!adId) return;
      const current = adsAnalysisRef.current;
      if (!current || !Array.isArray(current.ads)) return;

      const targetAd = current.ads.find((a) => a.id === adId);
      if (!targetAd) return;

      const prevOffset = Math.round(Number(targetAd.clock_offset_sec) || 0);
      const nextOffset = deltaSec === null ? 0 : prevOffset + Math.round(deltaSec);
      const currentStart = Math.max(0, Math.round(Number(targetAd.start_sec) || 0));
      const currentEnd = Math.max(
        currentStart + 5,
        Math.round(Number(targetAd.end_sec) || currentStart + 15)
      );

      const nextAnalysis: VideoAdsAnalysis = {
        ...current,
        clock_offset_sec: clockOffsetSecRef.current,
        ads: current.ads.map((ad) =>
          ad.id === adId
            ? {
                ...ad,
                clock_offset_sec: nextOffset === 0 ? undefined : nextOffset,
              }
            : ad
        ),
      };

      adsAnalysisRef.current = nextAnalysis;
      setAdsAnalysis(nextAnalysis);

      if (!videoId) return;
      enqueueDbPatch({
        video_id: videoId,
        ad_id: adId,
        start_sec: currentStart,
        end_sec: currentEnd,
        ad_clock_offset_sec: nextOffset,
        clock_offset_sec: clockOffsetSecRef.current,
      });
    },
    [videoId, enqueueDbPatch]
  );

  // Per-row editable brand name persisted to PostgreSQL
  const handleRenameAdBrand = useCallback(
    (adId: string, newBrand: string) => {
      const cleanBrand = String(newBrand || '').trim().slice(0, 120);
      if (!adId || !cleanBrand) return;
      const current = adsAnalysisRef.current;
      if (!current || !Array.isArray(current.ads)) return;

      const nextAds = current.ads.map((ad) =>
        ad.id === adId ? { ...ad, brand: cleanBrand } : ad
      );
      const nextUniqueBrands = Array.from(
        new Set(
          nextAds
            .map((a) => String(a.brand || '').trim())
            .filter((b) => b && b !== 'Anunciante / PNT detectado')
        )
      );
      const nextAnalysis: VideoAdsAnalysis = {
        ...current,
        ads: nextAds,
        unique_brands: nextUniqueBrands,
      };

      adsAnalysisRef.current = nextAnalysis;
      setAdsAnalysis(nextAnalysis);

      if (!videoId) return;
      enqueueDbPatch({
        video_id: videoId,
        ad_id: adId,
        brand: cleanBrand,
        clock_offset_sec: clockOffsetSecRef.current,
      });
    },
    [videoId, enqueueDbPatch]
  );

  // Per-row delete single PNT / ad persisted to PostgreSQL
  const handleDeleteSingleAd = useCallback(
    (adId: string) => {
      if (!adId) return;
      const current = adsAnalysisRef.current;
      if (!current || !Array.isArray(current.ads)) return;

      const nextAds = current.ads.filter((ad) => ad.id !== adId);
      if (nextAds.length === current.ads.length) return;

      const nextUniqueBrands = Array.from(
        new Set(
          nextAds
            .map((a) => String(a.brand || '').trim())
            .filter((b) => b && b !== 'Anunciante / PNT detectado')
        )
      );
      const nextTotalSeconds = nextAds.reduce((sum, a) => sum + (Number(a.duration_sec) || 0), 0);
      const nextAnalysis: VideoAdsAnalysis = {
        ...current,
        ads: nextAds,
        total_ads: nextAds.length,
        total_ad_seconds: nextTotalSeconds,
        unique_brands: nextUniqueBrands,
      };

      adsAnalysisRef.current = nextAnalysis;
      setAdsAnalysis(nextAnalysis);

      if (!videoId) return;
      fetch(
        `/api/detect-ads?video_id=${encodeURIComponent(videoId)}&ad_id=${encodeURIComponent(adId)}`,
        {
          method: 'DELETE',
          headers: {
            'X-App-Client': 'streamingargy',
          },
        }
      ).catch(() => {
        // ignore background persistence error
      });
    },
    [videoId]
  );

  const applyServerCaptionResponse = useCallback((data: any) => {
    if (!data) return;
    if (data.success === false) {
      setCaptionStatus('unavailable');
      setUnavailableReason('request_error');
      setUnavailableDetail(
        typeof data.error_detail === 'string' && data.error_detail.trim()
          ? data.error_detail.trim()
          : typeof data.error === 'string' && data.error.trim()
          ? data.error.trim()
          : 'El servidor devolvió un error al obtener subtítulos.'
      );
      return;
    }
    if (Array.isArray(data.cues)) {
      setCues(data.cues);
    }
    if (data.status) {
      setCaptionStatus(data.status as CaptionDownloadStatus);
    }
    if (data.reason) {
      setUnavailableReason(String(data.reason));
    } else if (data.status === 'complete') {
      setUnavailableReason(null);
    }
    if (typeof data.error_detail === 'string' && data.error_detail.trim()) {
      setUnavailableDetail(data.error_detail.trim());
    } else if (typeof data.error === 'string' && data.error.trim()) {
      setUnavailableDetail(data.error.trim());
    } else if (data.status === 'complete') {
      setUnavailableDetail(null);
    }
    if (typeof data.progress === 'number') {
      setDownloadProgress(data.progress);
    }
  }, []);

  // Poll / read cached track (passes current playhead as priority hint ONLY while one-time download runs)
  const fetchCachedCaptions = useCallback(
    async (withPriorityHint = false) => {
      if (!videoId) return;
      try {
        const params = new URLSearchParams({ video_id: videoId });
        if (startDate) params.set('start_date', startDate);
        if (endDate) params.set('end_date', endDate);
        if (isLive) params.set('is_live', '1');
        if (withPriorityHint && latestCurrentTimeRef.current > 0) {
          params.set('priority_time', String(Math.floor(latestCurrentTimeRef.current)));
        }

        const res = await fetch(`/api/video-captions?${params.toString()}`, {
          headers: { 'X-App-Client': 'streamingargy' },
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data) {
          applyServerCaptionResponse(data);
          if (
            data.status === 'complete' ||
            data.status === 'downloading' ||
            data.status === 'unavailable'
          ) {
            downloadTriggeredRef.current = true;
          }
        }
      } catch (err) {
        console.warn('[StreamVideoWithCaptions] Error reading cached captions:', err);
      }
    },
    [videoId, startDate, endDate, isLive, applyServerCaptionResponse]
  );

  // Trigger ONE single full-video subtitle download (explicitly initiated by admin button)
  const triggerFullCaptionDownloadOnce = useCallback(async (forceRetry = false) => {
    if (!videoId || !allowCaptionDownload) return;
    if (!forceRetry && downloadTriggeredRef.current) return;
    downloadTriggeredRef.current = true;
    setCaptionStatus('downloading');
    setUnavailableReason(null);
    setUnavailableDetail(null);

    let resolvedDuration = videoDuration;
    const p = playerInstanceRef.current;
    if ((!resolvedDuration || resolvedDuration <= 0) && isPlayerReadyRef.current && p && typeof p.getDuration === 'function') {
      try {
        const d = Number(p.getDuration() || 0);
        if (d > 0) {
          resolvedDuration = d;
          setVideoDuration(d);
        }
      } catch {
        // ignore
      }
    }

    try {
      const res = await fetch('/api/video-captions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
        },
        body: JSON.stringify({
          video_id: videoId,
          start_date: startDate || null,
          end_date: endDate || null,
          duration: resolvedDuration > 0 ? Math.round(resolvedDuration) : null,
          priority_time: Math.floor(latestCurrentTimeRef.current || 0),
          is_live: isLive,
          download_all: true,
        }),
      });
      const rawText = await res.text().catch(() => '');
      let data: any = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = null;
        }
      }
      if (res.ok && data && data.success !== false) {
        applyServerCaptionResponse(data);
      } else {
        setCaptionStatus('unavailable');
        setUnavailableReason('request_error');
        setUnavailableDetail(
          data?.error_detail ||
            data?.error ||
            (rawText
              ? `HTTP ${res.status}: ${rawText.slice(0, 220)}`
              : `Error HTTP ${res.status} al solicitar subtítulos`)
        );
      }
    } catch (err: any) {
      console.warn('[StreamVideoWithCaptions] Error starting full caption download:', err);
      setCaptionStatus('unavailable');
      setUnavailableReason('request_error');
      setUnavailableDetail(
        err?.message || 'Error de red o timeout esperando respuesta de /api/video-captions'
      );
    }
  }, [videoId, allowCaptionDownload, startDate, endDate, videoDuration, isLive, applyServerCaptionResponse]);

  const handleStopAnalyzeAds = useCallback(() => {
    if (adsAbortControllerRef.current) {
      adsAbortControllerRef.current.abort();
      adsAbortControllerRef.current = null;
    }
    setAdsLoading(false);
    setFrameAnalyzing(false);
    setAdsError(null);
    if (!adsAnalysisRef.current) {
      setShowAdsPanel(false);
      onCloseAds?.();
    }
    if (videoId) {
      fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
        },
        body: JSON.stringify({
          video_id: videoId,
          action: 'cancel',
        }),
      }).catch(() => {
        // ignore cancel error
      });
    }
  }, [videoId, onCloseAds]);

  const handleAnalyzeAds = useCallback(
    async (force = false) => {
      if (!videoId || adsLoading || !allowAnalyzeAds) return;
      if (adsAbortControllerRef.current) {
        adsAbortControllerRef.current.abort();
      }
      const controller = new AbortController();
      adsAbortControllerRef.current = controller;
      setAdsLoading(true);
      setAdsError(null);
      try {
        const res = await fetch('/api/detect-ads', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-App-Client': 'streamingargy',
          },
          signal: controller.signal,
          body: JSON.stringify({
            video_id: videoId,
            force,
            start_date: startDate || null,
            end_date: endDate || null,
            video_title: videoTitle || undefined,
            clock_offset_sec: clockOffsetSec,
            save_offset: hasManualOffsetRef.current || force,
          }),
        });
        if (controller.signal.aborted) return;
        const data = await res.json().catch(() => null);
        if (controller.signal.aborted || data?.cancelled) return;
        if (res.ok && data?.success) {
          setAdsAnalysis(data as VideoAdsAnalysis);
          if (typeof data.clock_offset_sec === 'number' && !hasManualOffsetRef.current) {
            setClockOffsetSec(data.clock_offset_sec);
            try {
              if (data.clock_offset_sec === 0) {
                window.localStorage.removeItem(`stream_clock_offset_${videoId}`);
              } else {
                window.localStorage.setItem(
                  `stream_clock_offset_${videoId}`,
                  String(data.clock_offset_sec)
                );
              }
            } catch {
              // ignore
            }
          }
          // If captions were downloaded on the server during ad detection, refresh local cues too
          if (cues.length === 0) {
            fetchCachedCaptions(false);
          }
        } else {
          setAdsError(data?.error || 'No se pudieron detectar anuncios en este video.');
        }
      } catch (err: any) {
        if (controller.signal.aborted || err?.name === 'AbortError') {
          return;
        }
        setAdsError(err?.message || 'Error de conexión al analizar anuncios.');
      } finally {
        if (adsAbortControllerRef.current === controller) {
          adsAbortControllerRef.current = null;
          setAdsLoading(false);
        }
      }
    },
    [
      videoId,
      allowAnalyzeAds,
      startDate,
      endDate,
      videoTitle,
      clockOffsetSec,
      adsLoading,
      cues.length,
      fetchCachedCaptions,
    ]
  );

  const handleAnalyzeVideoFrames = useCallback(async () => {
    if (!videoId || adsLoading || frameAnalyzing || !allowAnalyzeAds) return;
    if (adsAbortControllerRef.current) {
      adsAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    adsAbortControllerRef.current = controller;
    setFrameAnalyzing(true);
    setFrameNotice(null);
    setAdsError(null);
    setShowAdsPanel(true);

    let resolvedDuration = videoDuration;
    const p = playerInstanceRef.current;
    if (
      (!resolvedDuration || resolvedDuration <= 0) &&
      isPlayerReadyRef.current &&
      p &&
      typeof p.getDuration === 'function'
    ) {
      try {
        const d = Number(p.getDuration() || 0);
        if (d > 0) resolvedDuration = d;
      } catch {
        // ignore
      }
    }

    try {
      const res = await fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
        },
        signal: controller.signal,
        body: JSON.stringify({
          video_id: videoId,
          action: 'analyze_frames',
          start_date: startDate || null,
          end_date: endDate || null,
          duration_sec: resolvedDuration > 0 ? Math.round(resolvedDuration) : null,
          video_title: videoTitle || undefined,
          clock_offset_sec: clockOffsetSec,
        }),
      });
      if (controller.signal.aborted) return;
      const data = await res.json().catch(() => null);
      if (controller.signal.aborted || data?.cancelled) return;
      if (res.ok && data?.success) {
        adsAnalysisRef.current = data as VideoAdsAnalysis;
        setAdsAnalysis(data as VideoAdsAnalysis);
        const added = Number(data.added_frame_ads_count || 0);
        const modelSuffix = data.model ? ` [${data.model}]` : '';
        setFrameNotice(
          added > 0
            ? `Se sumaron ${added} ${added === 1 ? 'anuncio visual' : 'anuncios visuales'} en pantalla${modelSuffix} (conservando los anuncios de la transcripción).`
            : `Frames analizados${modelSuffix}: no se encontraron nuevos banners o zócalos fuera de los ya registrados.`
        );
      } else {
        setAdsError(data?.error || 'No se pudieron analizar los frames de video.');
      }
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      setAdsError(err?.message || 'Error de conexión al analizar frames del video.');
    } finally {
      if (adsAbortControllerRef.current === controller) {
        adsAbortControllerRef.current = null;
        setFrameAnalyzing(false);
      }
    }
  }, [videoId, adsLoading, frameAnalyzing, allowAnalyzeAds, videoDuration, startDate, endDate, videoTitle, clockOffsetSec]);

  // Delete ad measurement from public.video_ads_cache so it no longer appears in /brands
  const handleDeleteAds = useCallback(async () => {
    if (!videoId || deletingAds) return;
    setDeletingAds(true);
    setAdsError(null);
    try {
      const res = await fetch(`/api/detect-ads?video_id=${encodeURIComponent(videoId)}`, {
        method: 'DELETE',
        headers: { 'X-App-Client': 'streamingargy' },
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        adsAnalysisRef.current = null;
        setAdsAnalysis(null);
        setShowAdsPanel(false);
        onCloseAds?.();
      } else {
        setAdsError(data?.error || 'No se pudo borrar la medición de anuncios.');
      }
    } catch (err: any) {
      setAdsError(err?.message || 'Error de conexión al borrar la medición.');
    } finally {
      setDeletingAds(false);
    }
  }, [videoId, deletingAds, onCloseAds]);

  // Report ads count & loading status upward for external toolbar button
  useEffect(() => {
    onAdsStateChangeRef.current?.({
      count: displayedAdsAnalysis ? displayedAdsAnalysis.total_ads : null,
      loading: adsLoading || frameAnalyzing,
      frameAnalyzing,
      cacheChecked: adsCacheChecked,
    });
  }, [displayedAdsAnalysis, adsLoading, frameAnalyzing, adsCacheChecked]);

  // Report captions / transcription status upward for external admin toolbar button
  useEffect(() => {
    onCaptionsStateChangeRef.current?.({
      status: captionStatus,
      count: cues.length,
      progress: downloadProgress,
      transcriptOpen: showTranscriptList,
    });
  }, [captionStatus, cues.length, downloadProgress, showTranscriptList]);

  // Auto-trigger ad detection when externally toggled open in admin mode and no cached result exists yet
  const prevAdsVisibleRef = useRef<boolean>(isAdsVisible);
  useEffect(() => {
    const wasVisible = prevAdsVisibleRef.current;
    prevAdsVisibleRef.current = isAdsVisible;
    if (!wasVisible && isAdsVisible && !adsAnalysis && !adsLoading && !frameAnalyzing && allowAnalyzeAds && analyzeFramesTriggerSeq === lastAnalyzeFramesSeqRef.current) {
      handleAnalyzeAds(false);
    }
  }, [isAdsVisible, adsAnalysis, adsLoading, frameAnalyzing, allowAnalyzeAds, analyzeFramesTriggerSeq, handleAnalyzeAds]);

  // Handle explicit transcription trigger from parent admin toolbar button
  const lastTranscribeSeqRef = useRef<number>(transcribeTriggerSeq);
  useEffect(() => {
    if (transcribeTriggerSeq === lastTranscribeSeqRef.current) return;
    lastTranscribeSeqRef.current = transcribeTriggerSeq;
    if (transcribeTriggerSeq <= 0 || !allowCaptionDownload) return;

    if (cues.length > 0) {
      if (!isVideoVisible) {
        onRequestShowVideo?.();
        setShowTranscriptList(true);
      } else {
        setShowTranscriptList((prev) => !prev);
      }
      return;
    }

    if (captionStatus !== 'downloading') {
      if (!isVideoVisible) {
        onRequestShowVideo?.();
      }
      triggerFullCaptionDownloadOnce(true);
    }
  }, [
    transcribeTriggerSeq,
    allowCaptionDownload,
    cues.length,
    captionStatus,
    isVideoVisible,
    onRequestShowVideo,
    triggerFullCaptionDownloadOnce,
  ]);

  // Handle explicit frame banner analysis trigger from parent admin toolbar button
  const lastAnalyzeFramesSeqRef = useRef<number>(analyzeFramesTriggerSeq);
  useEffect(() => {
    if (analyzeFramesTriggerSeq === lastAnalyzeFramesSeqRef.current) return;
    lastAnalyzeFramesSeqRef.current = analyzeFramesTriggerSeq;
    if (analyzeFramesTriggerSeq <= 0 || !allowAnalyzeAds) return;
    handleAnalyzeVideoFrames();
  }, [analyzeFramesTriggerSeq, allowAnalyzeAds, handleAnalyzeVideoFrames]);

  // Handle explicit stop ad analysis trigger from parent admin toolbar button
  const lastStopAdsSeqRef = useRef<number>(stopAdsTriggerSeq);
  useEffect(() => {
    if (stopAdsTriggerSeq === lastStopAdsSeqRef.current) return;
    lastStopAdsSeqRef.current = stopAdsTriggerSeq;
    if (stopAdsTriggerSeq <= 0 || !allowAnalyzeAds) return;
    handleStopAnalyzeAds();
  }, [stopAdsTriggerSeq, allowAnalyzeAds, handleStopAnalyzeAds]);

  // 1. On mount / videoId change: load any already-cached full subtitle track AND cached PNT analysis + saved clock_offset_sec
  useEffect(() => {
    let cancelled = false;
    downloadTriggeredRef.current = false;
    hasManualOffsetRef.current = false;
    setCues([]);
    setCaptionStatus('idle');
    setUnavailableReason(null);
    setUnavailableDetail(null);
    setDownloadProgress(0);
    adsAnalysisRef.current = initialAdsAnalysis || null;
    setAdsAnalysis(initialAdsAnalysis || null);
    setAdsCacheChecked(Boolean(initialAdsAnalysis));
    setAdsError(null);
    setShowAdsPanel(Boolean(defaultShowAdsPanel));
    if (typeof initialAdsAnalysis?.clock_offset_sec === 'number' && Number.isFinite(initialAdsAnalysis.clock_offset_sec)) {
      const initialOffset = Math.round(initialAdsAnalysis.clock_offset_sec);
      clockOffsetSecRef.current = initialOffset;
      setClockOffsetSec(initialOffset);
    } else {
      clockOffsetSecRef.current = 0;
      setClockOffsetSec(0);
    }
    if (!hideSubtitles) {
      scheduleMountProbe(() => fetchCachedCaptions(false), () => cancelled);
    }

    // Hydrate cached PNT analysis + DB-persisted clock_offset_sec if already analyzed (skip if parent already hydrated it)
    if (videoId && !initialAdsAnalysis) {
      scheduleMountProbe(
        () =>
          fetch(`/api/detect-ads?video_id=${encodeURIComponent(videoId)}&cache_only=1`, {
            headers: { 'X-App-Client': 'streamingargy' },
          })
            .then((r) => r.json())
            .then((data) => {
              if (cancelled) return;
              setAdsCacheChecked(true);
              if (!data?.success || !data?.found) return;
              adsAnalysisRef.current = data as VideoAdsAnalysis;
              setAdsAnalysis(data as VideoAdsAnalysis);
              if (typeof data.clock_offset_sec === 'number' && !hasManualOffsetRef.current) {
                const dbOffset = Math.round(data.clock_offset_sec);
                clockOffsetSecRef.current = dbOffset;
                setClockOffsetSec(dbOffset);
                try {
                  if (dbOffset === 0) {
                    window.localStorage.removeItem(`stream_clock_offset_${videoId}`);
                  } else {
                    window.localStorage.setItem(
                      `stream_clock_offset_${videoId}`,
                      String(dbOffset)
                    );
                  }
                } catch {
                  // ignore
                }
              }
            })
            .catch(() => {
              if (!cancelled) setAdsCacheChecked(true);
            }),
        () => cancelled
      );
    }

    return () => {
      cancelled = true;
    };
  }, [fetchCachedCaptions, videoId, defaultShowAdsPanel, initialAdsAnalysis, hideSubtitles]);

  // Captions are loaded from DB cache on mount; fresh transcription downloads are ONLY triggered explicitly via admin button.

  // 3. While the ONE-TIME download is in progress, poll every 2.5s until complete
  useEffect(() => {
    if (captionStatus !== 'downloading') return;
    const timer = window.setInterval(() => {
      fetchCachedCaptions(true);
    }, 2500);
    return () => clearInterval(timer);
  }, [captionStatus, fetchCachedCaptions]);

  const verifySeekApplied = useCallback(() => {
    const target = desiredSeekRef.current;
    if (!target) return;
    if (Date.now() > target.expiresAt || target.retriesLeft <= 0) {
      desiredSeekRef.current = null;
      return;
    }

    const p = playerInstanceRef.current;
    if (!p || !isPlayerReadyRef.current) return;

    try {
      const state = typeof p.getPlayerState === 'function' ? Number(p.getPlayerState()) : -1;
      const actualSec = typeof p.getCurrentTime === 'function' ? Number(p.getCurrentTime()) : NaN;

      // Only verify once playback is active (1 = PLAYING) so we never interrupt mid-buffering seek
      if (state === 1 && !Number.isNaN(actualSec)) {
        if (Math.abs(actualSec - target.sec) <= 5) {
          desiredSeekRef.current = null;
          return;
        }
        target.retriesLeft -= 1;
        if (typeof p.seekTo === 'function') {
          p.seekTo(target.sec, true);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const performReadyPlayerSeek = useCallback(
    (targetSec: number, scrollIntoView = false) => {
      const safeSec = Math.max(0, Number(targetSec) || 0);
      initialStartTargetSecRef.current = null;
      desiredSeekRef.current = {
        sec: safeSec,
        retriesLeft: 4,
        expiresAt: Date.now() + 9000,
      };

      const pNow = playerInstanceRef.current;
      if (!pNow || !isPlayerReadyRef.current) {
        pendingSeekSecRef.current = safeSec;
        return;
      }

      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current);
        seekTimerRef.current = null;
      }
      if (playVerifyTimerRef.current !== null) {
        window.clearTimeout(playVerifyTimerRef.current);
        playVerifyTimerRef.current = null;
      }
      if (seekVerifyTimerRef.current !== null) {
        window.clearTimeout(seekVerifyTimerRef.current);
        seekVerifyTimerRef.current = null;
      }

      try {
        const initialState =
          typeof pNow.getPlayerState === 'function' ? Number(pNow.getPlayerState()) : -1;

        // Call seekTo synchronously within the user's click event so Chrome preserves user-activation
        if (!userMutedRef.current) {
          if (typeof pNow.unMute === 'function') {
            pNow.unMute();
          }
          if (typeof pNow.setVolume === 'function') {
            pNow.setVolume(100);
          }
          setIsMuted(false);
        }
        if (typeof pNow.seekTo === 'function') {
          pNow.seekTo(safeSec, true);
        }
        if (scrollIntoView) {
          playerContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }

        // Give unstarted/cued YouTube player time to process seekTo before calling playVideo
        // (calling playVideo too soon on -1/5 frequently resets the start position to 0:00)
        if (initialState === -1 || initialState === 5 || initialState === 2) {
          const playDelayMs = initialState === 2 ? 100 : 260;
          playVerifyTimerRef.current = window.setTimeout(() => {
            playVerifyTimerRef.current = null;
            const activePlayer = playerInstanceRef.current;
            if (!activePlayer) return;
            try {
              if (!userMutedRef.current) {
                activePlayer.unMute?.();
                setIsMuted(false);
              }
              const state =
                typeof activePlayer.getPlayerState === 'function'
                  ? Number(activePlayer.getPlayerState())
                  : -1;
              if (state !== 1 && state !== 3 && typeof activePlayer.playVideo === 'function') {
                activePlayer.playVideo();
              }
            } catch {
              // ignore
            }
          }, playDelayMs);
        }

        // Verify after playback starts that YouTube actually landed on safeSec
        seekVerifyTimerRef.current = window.setTimeout(() => {
          verifySeekApplied();
          seekVerifyTimerRef.current = window.setTimeout(() => {
            seekVerifyTimerRef.current = null;
            verifySeekApplied();
          }, 850);
        }, 550);
      } catch {
        // ignore
      }
    },
    [verifySeekApplied]
  );

  // Initialize YouTube embed iframe directly via native postMessage bridge (no www-widgetapi.js)
  // so postMessage is NEVER sent before YouTube's cross-origin document is active.
  useEffect(() => {
    isPlayerReadyRef.current = false;
    desiredSeekRef.current = null;
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current);
      seekTimerRef.current = null;
    }
    if (playVerifyTimerRef.current !== null) {
      window.clearTimeout(playVerifyTimerRef.current);
      playVerifyTimerRef.current = null;
    }
    if (seekVerifyTimerRef.current !== null) {
      window.clearTimeout(seekVerifyTimerRef.current);
      seekVerifyTimerRef.current = null;
    }

    if (!isVideoVisible) {
      if (playerInstanceRef.current && typeof playerInstanceRef.current.destroy === 'function') {
        try {
          playerInstanceRef.current.destroy();
        } catch {
          // ignore
        }
        playerInstanceRef.current = null;
      }
      if (playerContainerRef.current) {
        playerContainerRef.current.innerHTML = '';
      }
      setIsPlaying(false);
      return;
    }

    const container = playerContainerRef.current;
    if (!container) return;

    if (playerInstanceRef.current && typeof playerInstanceRef.current.destroy === 'function') {
      try {
        playerInstanceRef.current.destroy();
      } catch {
        // ignore
      }
      playerInstanceRef.current = null;
    }
    container.innerHTML = '';

    let isMounted = true;
    let fastPollTimer: number | null = null;
    let handshakePollTimer: number | null = null;
    let confirmedYoutubeOrigin = false;
    let listenersSubscribed = false;

    const widgetId = nextYtWidgetId++;
    const playerInfo = {
      currentTime: 0,
      currentTimeUpdatedAtMs: 0,
      playbackRate: 1,
      playerState: -1,
      duration: 0,
    };

    const iframe = document.createElement('iframe');
    const embedParams = new URLSearchParams({
      rel: '0',
      cc_load_policy: hideSubtitles ? '0' : '1',
      hl: 'es',
      playsinline: '1',
      enablejsapi: '1',
      iv_load_policy: '3',
      mute: '0',
      origin: window.location.origin,
      widgetid: String(widgetId),
    });
    if (minimalPlayerUi) {
      embedParams.set('controls', '0');
      embedParams.set('modestbranding', '1');
    }
    if (initialStartTargetSecRef.current !== null && initialStartTargetSecRef.current > 0) {
      embedParams.set('start', String(Math.floor(initialStartTargetSecRef.current)));
    }
    if (window !== window.top && document.referrer) {
      embedParams.set('widget_referrer', document.referrer.slice(0, 256));
    }
    iframe.id = `yt-player-${widgetId}`;
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${embedParams.toString()}`;
    iframe.title = videoTitleRef.current || 'YouTube video player';
    iframe.className = 'w-full h-full border-0';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.allowFullscreen = true;

    const postToYouTube = (payload: Record<string, unknown>) => {
      if (!isMounted || !iframe.isConnected) return false;
      const cw = iframe.contentWindow;
      if (!cw) return false;
      // Never call postMessage(..., 'https://www.youtube.com') unless we have either
      // received a real message from https://www.youtube.com OR verified cross-origin commit
      if (!confirmedYoutubeOrigin && !isIframeCrossOriginLoaded(iframe)) {
        return false;
      }
      try {
        cw.postMessage(
          JSON.stringify({ ...payload, id: widgetId, channel: 'widget' }),
          'https://www.youtube.com'
        );
        return true;
      } catch {
        return false;
      }
    };

    const getInterpolatedTime = (): number => {
      let t = Number(playerInfo.currentTime) || 0;
      if (playerInfo.playerState === 1 && playerInfo.currentTimeUpdatedAtMs > 0) {
        const elapsedSec = (Date.now() - playerInfo.currentTimeUpdatedAtMs) / 1000;
        const rate = Number(playerInfo.playbackRate) || 1;
        if (elapsedSec > 0) {
          t += Math.min(elapsedSec * rate, 1);
        }
      }
      return t;
    };

    const readPlayerState = () => {
      if (!isMounted || !isPlayerReadyRef.current) return;
      const t = getInterpolatedTime();
      if (!isNaN(t) && t >= 0) {
        const activeDesired = desiredSeekRef.current;
        if (
          activeDesired &&
          Date.now() <= activeDesired.expiresAt &&
          t < 2 &&
          activeDesired.sec > 8
        ) {
          return;
        }
        const initialTarget = initialStartTargetSecRef.current;
        if (
          initialTarget !== null &&
          initialTarget > 0 &&
          playerInfo.playerState === -1 &&
          t < 2
        ) {
          return;
        }
        if (playerInfo.playerState === 1 || t >= 2) {
          initialStartTargetSecRef.current = null;
        }
        latestCurrentTimeRef.current = t;
        setCurrentTime(t);
      }
      const d = Number(playerInfo.duration) || 0;
      if (!isNaN(d) && d > 0) {
        setVideoDuration((prev) => (prev === d ? prev : d));
      }
    };

    const startFastPolling = () => {
      if (fastPollTimer !== null) return;
      fastPollTimer = window.setInterval(readPlayerState, 100);
    };

    const stopFastPolling = () => {
      if (fastPollTimer !== null) {
        clearInterval(fastPollTimer);
        fastPollTimer = null;
      }
    };

    const bridgePlayer = {
      seekTo: (seconds: number, allowSeekAhead = true) => {
        const sec = Math.max(0, Number(seconds) || 0);
        postToYouTube({ event: 'command', func: 'seekTo', args: [sec, Boolean(allowSeekAhead)] });
      },
      cueVideoAt: (seconds: number) => {
        const sec = Math.max(0, Math.floor(Number(seconds) || 0));
        postToYouTube({
          event: 'command',
          func: 'cueVideoById',
          args: [{ videoId, startSeconds: sec }],
        });
      },
      playVideo: () => {
        postToYouTube({ event: 'command', func: 'playVideo', args: [] });
      },
      pauseVideo: () => {
        postToYouTube({ event: 'command', func: 'pauseVideo', args: [] });
      },
      mute: () => {
        postToYouTube({ event: 'command', func: 'mute', args: [] });
      },
      unMute: () => {
        postToYouTube({ event: 'command', func: 'unMute', args: [] });
      },
      setVolume: (volume: number) => {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(volume) || 100)));
        postToYouTube({ event: 'command', func: 'setVolume', args: [clamped] });
      },
      getCurrentTime: () => getInterpolatedTime(),
      getDuration: () => Number(playerInfo.duration) || 0,
      getPlayerState: () => Number(playerInfo.playerState),
      destroy: () => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      },
    };
    playerInstanceRef.current = bridgePlayer;

    const sendHandshake = () => {
      if (!postToYouTube({ event: 'listening' })) return false;
      if (!listenersSubscribed) {
        listenersSubscribed = true;
        postToYouTube({ event: 'command', func: 'addEventListener', args: ['onReady'] });
        postToYouTube({ event: 'command', func: 'addEventListener', args: ['onStateChange'] });
      }
      return true;
    };

    const markPlayerReady = () => {
      if (!isMounted) return;
      if (handshakePollTimer !== null) {
        window.clearInterval(handshakePollTimer);
        handshakePollTimer = null;
      }
      const wasReady = isPlayerReadyRef.current;
      isPlayerReadyRef.current = true;
      if (!wasReady && !userMutedRef.current) {
        bridgePlayer.unMute();
        setIsMuted(false);
      }
      readPlayerState();
      if (!wasReady && pendingSeekSecRef.current !== null) {
        const seekTarget = pendingSeekSecRef.current;
        pendingSeekSecRef.current = null;
        performReadyPlayerSeek(seekTarget, false);
      }
    };

    const handleWindowMessage = (event: MessageEvent) => {
      if (!isMounted || event.origin !== 'https://www.youtube.com') return;
      if (!iframe.contentWindow || event.source !== iframe.contentWindow) return;

      confirmedYoutubeOrigin = true;

      let msg: any = null;
      try {
        msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      const evtName = msg.event;
      const info = msg.info;

      if (evtName === 'readyToListen') {
        sendHandshake();
        return;
      }

      if (evtName === 'initialDelivery' || evtName === 'infoDelivery') {
        if (info && typeof info === 'object') {
          if (typeof info.currentTime === 'number' && !Number.isNaN(info.currentTime)) {
            playerInfo.currentTime = info.currentTime;
            playerInfo.currentTimeUpdatedAtMs = Date.now();
          }
          if (typeof info.playbackRate === 'number' && info.playbackRate > 0) {
            playerInfo.playbackRate = info.playbackRate;
          }
          if (typeof info.duration === 'number' && info.duration > 0) {
            playerInfo.duration = info.duration;
          }
          if (typeof info.muted === 'boolean') {
            if (info.muted && !userMutedRef.current) {
              postToYouTube({ event: 'command', func: 'unMute', args: [] });
              setIsMuted(false);
            } else {
              setIsMuted(info.muted);
            }
          }
          if (typeof info.playerState === 'number') {
            const prevState = playerInfo.playerState;
            playerInfo.playerState = info.playerState;
            if (info.playerState === 1) {
              setIsPlaying(true);
              if (prevState !== 1) {
                verifySeekApplied();
              }
              startFastPolling();
            } else {
              setIsPlaying(false);
              stopFastPolling();
            }
          }
        }
        if (evtName === 'initialDelivery') {
          markPlayerReady();
        } else {
          readPlayerState();
        }
        return;
      }

      if (evtName === 'onReady') {
        markPlayerReady();
        return;
      }

      if (evtName === 'onStateChange') {
        const state = Number(info);
        if (!Number.isNaN(state)) {
          playerInfo.playerState = state;
          if (state === 1) {
            setIsPlaying(true);
            verifySeekApplied();
            readPlayerState();
            startFastPolling();
          } else {
            setIsPlaying(false);
            stopFastPolling();
            readPlayerState();
          }
        }
      }
    };

    const onIframeLoad = () => {
      if (!isMounted || isPlayerReadyRef.current) return;
      if (isIframeCrossOriginLoaded(iframe)) {
        sendHandshake();
      }
      if (handshakePollTimer === null) {
        let attempts = 0;
        handshakePollTimer = window.setInterval(() => {
          attempts += 1;
          if (!isMounted || isPlayerReadyRef.current || attempts >= 20) {
            if (handshakePollTimer !== null) {
              window.clearInterval(handshakePollTimer);
              handshakePollTimer = null;
            }
            return;
          }
          if (confirmedYoutubeOrigin || isIframeCrossOriginLoaded(iframe)) {
            sendHandshake();
          }
        }, 300);
      }
    };

    window.addEventListener('message', handleWindowMessage);
    iframe.addEventListener('load', onIframeLoad);
    container.appendChild(iframe);

    return () => {
      isMounted = false;
      isPlayerReadyRef.current = false;
      desiredSeekRef.current = null;
      window.removeEventListener('message', handleWindowMessage);
      iframe.removeEventListener('load', onIframeLoad);
      if (handshakePollTimer !== null) {
        window.clearInterval(handshakePollTimer);
        handshakePollTimer = null;
      }
      stopFastPolling();
      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current);
        seekTimerRef.current = null;
      }
      if (playVerifyTimerRef.current !== null) {
        window.clearTimeout(playVerifyTimerRef.current);
        playVerifyTimerRef.current = null;
      }
      if (seekVerifyTimerRef.current !== null) {
        window.clearTimeout(seekVerifyTimerRef.current);
        seekVerifyTimerRef.current = null;
      }
      if (playerInstanceRef.current && typeof playerInstanceRef.current.destroy === 'function') {
        try {
          playerInstanceRef.current.destroy();
        } catch {
          // ignore
        }
        playerInstanceRef.current = null;
      }
      if (container) {
        container.innerHTML = '';
      }
    };
  }, [videoId, isVideoVisible, hideSubtitles, minimalPlayerUi, performReadyPlayerSeek, verifySeekApplied]);

  // When ?brand=xxx is passed (and ?t= is not), automatically select and cue the first measurement timestamp of that brand
  useEffect(() => {
    const trimmed = (initialBrand || '').trim();
    if (!trimmed || !displayedAdsAnalysis?.ads?.length) return;
    if (typeof initialSeekSec === 'number' && Number.isFinite(initialSeekSec) && initialSeekSec >= 0) {
      return;
    }
    const applyKey = `${videoId}::${trimmed}`;
    if (appliedInitialBrandSeekKeyRef.current === applyKey) return;

    const firstAd = findFirstAdByBrand(displayedAdsAnalysis.ads, trimmed);
    if (!firstAd) return;

    appliedInitialBrandSeekKeyRef.current = applyKey;
    const targetSec = Math.max(0, Math.floor(firstAd.start_sec));
    initialStartTargetSecRef.current = targetSec;
    latestCurrentTimeRef.current = targetSec;
    setCurrentTime(targetSec);

    const p = playerInstanceRef.current;
    if (p && isPlayerReadyRef.current) {
      const state = typeof p.getPlayerState === 'function' ? Number(p.getPlayerState()) : -1;
      if (state === 1 || state === 2) {
        p.seekTo?.(targetSec, true);
      } else {
        p.cueVideoAt?.(targetSec);
      }
    }
  }, [initialBrand, initialSeekSec, displayedAdsAnalysis, videoId]);

  // Build YouTube-width rolling caption lines once whenever downloaded cues update
  const captionLines = useMemo(() => buildYouTubeCaptionLines(cues), [cues]);

  // Compute exact YouTube-style 2-line rolling caption display for currentTime
  const activeLineIndex = useMemo(
    () => findActiveLineIndex(captionLines, currentTime),
    [captionLines, currentTime]
  );

  const rollingWindow = useMemo<{ topLine: string | null; bottomLine: string | null }>(() => {
    if (activeLineIndex < 0) {
      return { topLine: null, bottomLine: null };
    }

    const activeLine = captionLines[activeLineIndex];
    const prevLine = activeLineIndex > 0 ? captionLines[activeLineIndex - 1] : null;

    // Progressive word reveal on bottom line (just like YouTube embed auto-captions)
    const visibleWords = activeLine.words
      .filter((w, idx) => idx === 0 || w.t <= currentTime + 0.15)
      .map((w) => w.w)
      .join(' ');

    // Keep previous line on Line 1 if it finished recently (< 4.5s ago)
    const showTopLine =
      prevLine && currentTime - prevLine.end <= 4.5 ? prevLine.text : null;

    return {
      topLine: showTopLine,
      bottomLine: visibleWords || activeLine.text,
    };
  }, [captionLines, activeLineIndex, currentTime]);

  const resolveStartTimestampMs = useCallback(
    (dateStr?: string | null, firstMeasurementMs: number | null = null): number | null => {
      if (!dateStr) return null;
      if (firstMeasurementMs !== null) {
        return resolveAlignedStreamStartMs(dateStr, startDateIsUtc, firstMeasurementMs);
      }
      return startDateIsUtc
        ? utcToArgentinaWallClockMs(dateStr)
        : parseDbTimestampMs(dateStr);
    },
    [startDateIsUtc]
  );

  // Normalize timeline measurements for start_date + offset linear interpolation
  const normalizedMeasurements = useMemo<NormalizedMeasurement[]>(() => {
    if (!timelinePoints || timelinePoints.length === 0) return [];

    const parsedStartMs = resolveStartTimestampMs(videoStartDate) ?? resolveStartTimestampMs(startDate);
    const items: NormalizedMeasurement[] = [];
    let lastResolvedMs: number | null = parsedStartMs;

    for (const pt of timelinePoints) {
      const viewers = Number(pt.concurrent_viewers);
      if (isNaN(viewers)) continue;

      let tMs = parseDbTimestampMs(pt.raw_date);

      if (tMs === null && pt.scrape_date && /^\d{1,2}:\d{2}/.test(pt.scrape_date)) {
        const [hh, mm] = pt.scrape_date.split(':').map((n) => parseInt(n, 10) || 0);
        const baseRef = lastResolvedMs ?? parsedStartMs ?? Date.now();
        const baseDate = new Date(baseRef);
        let candidate = Date.UTC(
          baseDate.getUTCFullYear(),
          baseDate.getUTCMonth(),
          baseDate.getUTCDate(),
          hh,
          mm,
          0
        );
        if (lastResolvedMs !== null && candidate < lastResolvedMs - 6 * 3600 * 1000) {
          candidate += 24 * 3600 * 1000;
        }
        tMs = candidate;
      }

      if (tMs !== null) {
        lastResolvedMs = tMs;
        items.push({
          tMs,
          viewers,
          label: formatShortClockFromMs(tMs),
        });
      }
    }

    items.sort((a, b) => a.tMs - b.tMs);

    const deduped: NormalizedMeasurement[] = [];
    for (const item of items) {
      if (deduped.length > 0 && deduped[deduped.length - 1].tMs === item.tMs) {
        deduped[deduped.length - 1] = item;
      } else {
        deduped.push(item);
      }
    }

    return deduped;
  }, [timelinePoints, videoStartDate, startDate, resolveStartTimestampMs]);

  const firstMeasurementMs =
    normalizedMeasurements.length > 0 ? normalizedMeasurements[0].tMs : null;

  // Reusable mathematical linear interpolation helper anchored to the aligned stream start (GMT-3) + global & optional per-ad clock sync
  const computeSyncedAudienceAtTime = useCallback(
    (offsetSeconds: number, extraClockOffsetSec = 0): SyncedAudienceState => {
      const startMs =
        resolveStartTimestampMs(videoStartDate, firstMeasurementMs) ??
        resolveStartTimestampMs(startDate, firstMeasurementMs) ??
        firstMeasurementMs;

      if (startMs === null) {
        return { targetMs: null, clockTimeLabel: null, viewers: null, isInterpolated: false };
      }

      const targetMs =
        startMs + Math.round((offsetSeconds + clockOffsetSec + (Number(extraClockOffsetSec) || 0)) * 1000);
      const clockTimeLabel = formatClockTimeFromMs(targetMs);

      if (normalizedMeasurements.length === 0) {
        return { targetMs, clockTimeLabel, viewers: null, isInterpolated: false };
      }

      const first = normalizedMeasurements[0];
      const last = normalizedMeasurements[normalizedMeasurements.length - 1];

      if (targetMs < first.tMs) {
        return {
          targetMs,
          clockTimeLabel,
          viewers: Math.round(first.viewers),
          isInterpolated: false,
          clampedEdge: 'before',
          clampedLabel: first.label,
          rangeStartLabel: first.label,
          rangeEndLabel: last.label,
        };
      }

      if (targetMs === first.tMs) {
        return {
          targetMs,
          clockTimeLabel,
          viewers: Math.round(first.viewers),
          isInterpolated: false,
          clampedEdge: null,
        };
      }

      if (targetMs > last.tMs) {
        return {
          targetMs,
          clockTimeLabel,
          viewers: Math.round(last.viewers),
          isInterpolated: false,
          clampedEdge: 'after',
          clampedLabel: last.label,
          rangeStartLabel: first.label,
          rangeEndLabel: last.label,
        };
      }

      if (targetMs === last.tMs) {
        return {
          targetMs,
          clockTimeLabel,
          viewers: Math.round(last.viewers),
          isInterpolated: false,
          clampedEdge: null,
        };
      }

      for (let i = 0; i < normalizedMeasurements.length - 1; i++) {
        const p0 = normalizedMeasurements[i];
        const p1 = normalizedMeasurements[i + 1];

        if (targetMs >= p0.tMs && targetMs <= p1.tMs) {
          const span = p1.tMs - p0.tMs;
          if (span <= 0 || targetMs === p0.tMs) {
            return { targetMs, clockTimeLabel, viewers: Math.round(p0.viewers), isInterpolated: false };
          }
          if (targetMs === p1.tMs) {
            return { targetMs, clockTimeLabel, viewers: Math.round(p1.viewers), isInterpolated: false };
          }

          const ratio = (targetMs - p0.tMs) / span;
          const interpolatedViewers = Math.round(p0.viewers + (p1.viewers - p0.viewers) * ratio);

          return {
            targetMs,
            clockTimeLabel,
            viewers: interpolatedViewers,
            isInterpolated: true,
            prevLabel: p0.label,
            prevViewers: Math.round(p0.viewers),
            nextLabel: p1.label,
            nextViewers: Math.round(p1.viewers),
          };
        }
      }

      return { targetMs, clockTimeLabel, viewers: Math.round(last.viewers), isInterpolated: false };
    },
    [videoStartDate, startDate, resolveStartTimestampMs, firstMeasurementMs, normalizedMeasurements, clockOffsetSec]
  );

  // Sync start_date + currentTime and linearly interpolate viewers between surrounding measurements
  const syncedAudience = useMemo<SyncedAudienceState>(
    () => computeSyncedAudienceAtTime(currentTime),
    [computeSyncedAudienceAtTime, currentTime]
  );

  // Auto-scroll transcript list if open
  useEffect(() => {
    if (!showTranscriptList || !activeItemRef.current || !captionsListRef.current) return;
    const container = captionsListRef.current;
    const item = activeItemRef.current;
    const containerRect = container.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();

    const offsetInsideContainer =
      itemRect.top - containerRect.top + container.scrollTop - containerRect.height / 2 + itemRect.height / 2;

    container.scrollTo({
      top: Math.max(0, offsetInsideContainer),
      behavior: 'smooth',
    });
  }, [activeLineIndex, showTranscriptList]);

  const handleSeekToSecond = useCallback(
    (sec: number) => {
      const targetSec = Math.max(0, Number(sec) || 0);
      latestCurrentTimeRef.current = targetSec;
      setCurrentTime(targetSec);

      if (!isVideoVisible) {
        pendingSeekSecRef.current = targetSec;
        onRequestShowVideo?.();
        return;
      }

      performReadyPlayerSeek(targetSec, false);
    },
    [isVideoVisible, onRequestShowVideo, performReadyPlayerSeek]
  );

  const handleSeekToLine = (line: RollingCaptionLine) => {
    handleSeekToSecond(line.start);
  };

  const handleTogglePlayPause = useCallback(() => {
    const p = playerInstanceRef.current;
    if (!p) return;
    if (isPlaying) {
      p.pauseVideo?.();
      setIsPlaying(false);
    } else {
      if (!userMutedRef.current) {
        p.unMute?.();
        p.setVolume?.(100);
        setIsMuted(false);
      }
      p.playVideo?.();
      setIsPlaying(true);
    }
  }, [isPlaying]);

  const handleToggleMute = useCallback(() => {
    const p = playerInstanceRef.current;
    if (!p) return;
    if (isMuted) {
      userMutedRef.current = false;
      p.unMute?.();
      p.setVolume?.(100);
      setIsMuted(false);
    } else {
      userMutedRef.current = true;
      p.mute?.();
      setIsMuted(true);
    }
  }, [isMuted]);

  const handleToggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      playerWrapperRef.current?.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const handleToggleAdsPanel = () => {
    const nextOpen = !showAdsPanel;
    setShowAdsPanel(nextOpen);
    if (nextOpen) {
      setShowTranscriptList(false);
      if (!adsAnalysis && !adsLoading && allowAnalyzeAds) {
        handleAnalyzeAds(false);
      }
    }
  };

  if (!isVideoVisible && !isAdsVisible) {
    return null;
  }

  const isSideBySideActive =
    sideBySideAdsLayout && separateLightAdsPanel && isVideoVisible && isAdsVisible;

  return (
      <div
        className={
          isSideBySideActive
            ? 'grid grid-cols-1 lg:grid-cols-12 gap-5 items-start'
            : 'space-y-5'
        }
      >
        {isVideoVisible && (
        <div
          ref={playerWrapperRef}
          className={`space-y-0 rounded-xl overflow-hidden border border-gray-800 bg-[#0f0f0f] shadow-sm ${
            isSideBySideActive ? 'lg:col-span-7 lg:sticky lg:top-20' : ''
          }`}
        >
          {/* Embedded YouTube Player (above chart) */}
          <div className="relative w-full aspect-video bg-black">
            <div ref={playerContainerRef} className="w-full h-full" />
          </div>

          {/* YouTube-Identical 2-Line Rolling Closed-Caption Stage directly attached below the video */}
          {!hideSubtitles && (cues.length > 0 || captionStatus === 'downloading' || allowCaptionDownload) && (
            <div className="px-4 py-3.5 min-h-[78px] flex flex-col items-center justify-center text-center bg-[#0f0f0f] border-t border-white/10">
              {rollingWindow.bottomLine ? (
                <div className="flex flex-col items-center justify-center gap-0.5 max-w-3xl">
                  {rollingWindow.topLine && (
                    <span className="inline-block bg-black/90 text-white/90 text-[15px] sm:text-[18px] font-normal leading-[1.35] px-2.5 py-0.5 rounded-[3px]">
                      {rollingWindow.topLine}
                    </span>
                  )}
                  <span className="inline-block bg-black/90 text-white text-[15px] sm:text-[18px] font-normal leading-[1.35] px-2.5 py-0.5 rounded-[3px]">
                    {rollingWindow.bottomLine}
                  </span>
                </div>
              ) : captionStatus === 'downloading' ? (
                <div className="inline-flex items-center gap-2 text-xs text-gray-300 bg-black/75 px-3 py-1 rounded">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-white/80" />
                  <span>Cargando subtítulos del video ({downloadProgress}%)...</span>
                </div>
              ) : captionStatus === 'unavailable' ? (
                <div className="flex flex-col items-center justify-center gap-2 text-xs text-gray-300 max-w-3xl">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <span className="text-amber-300 font-medium">
                      {unavailableReason === 'youtube_ip_blocked'
                        ? 'YouTube bloqueó el acceso directo desde este servidor.'
                        : unavailableReason === 'supadata_error'
                        ? 'Error en Supadata al obtener subtítulos.'
                        : unavailableReason === 'timedtext_failed'
                        ? 'YouTube detectó pistas de subtítulos pero falló la descarga de timedtext.'
                        : unavailableReason === 'video_unavailable'
                        ? 'Video no disponible en YouTube para obtener subtítulos.'
                        : unavailableReason === 'request_error'
                        ? 'Error al consultar /api/video-captions.'
                        : isLive
                        ? 'Subtítulos en HTML disponibles una vez finalizada y archivada la transmisión en vivo.'
                        : 'No se pudieron obtener subtítulos para este video.'}
                    </span>
                    {allowCaptionDownload && (
                      <button
                        type="button"
                        onClick={() => triggerFullCaptionDownloadOnce(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Reintentar transcripción</span>
                      </button>
                    )}
                  </div>
                  {unavailableDetail && (
                    <div className="w-full rounded bg-black/70 border border-white/10 px-2.5 py-1.5 text-left font-mono text-[11px] text-rose-300 break-words select-all">
                      {unavailableDetail}
                    </div>
                  )}
                </div>
              ) : captionStatus === 'complete' ? (
                <span className="text-xs text-gray-500"> </span>
              ) : allowCaptionDownload ? (
                <div className="flex flex-wrap items-center justify-center gap-2.5 text-xs text-gray-400">
                  <Subtitles className="w-4 h-4 text-gray-500" />
                  <span>Sin transcripción cargada todavía.</span>
                  <button
                    type="button"
                    onClick={() => triggerFullCaptionDownloadOnce(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-white/10 hover:bg-white/20 text-white border border-white/20 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    <Subtitles className="w-3.5 h-3.5" />
                    <span>Hacer transcripción</span>
                  </button>
                </div>
              ) : null}
            </div>
          )}

          {/* External slim scrubber & playback controls when YouTube UI is hidden */}
          {minimalPlayerUi && (
            <div className="px-3.5 pt-2.5 pb-1.5 bg-[#111318] border-t border-white/10 space-y-2">
              {videoDuration > 0 && (
                <div className="flex items-center gap-2.5">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor(videoDuration))}
                    value={Math.min(Math.floor(currentTime), Math.max(1, Math.floor(videoDuration)))}
                    onChange={(e) => handleSeekToSecond(Number(e.target.value))}
                    aria-label="Línea de tiempo del video"
                    className="w-full h-1.5 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-amber-400"
                  />
                </div>
              )}
              <div className="flex items-center justify-between gap-2 text-xs text-gray-200">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleTogglePlayPause}
                    aria-label={isPlaying ? 'Pausar video' : 'Reproducir video'}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                  >
                    {isPlaying ? (
                      <Pause className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSeekToSecond(Math.max(0, currentTime - 10))}
                    className="px-2 py-1 rounded-md bg-white/5 hover:bg-white/15 text-[11px] font-mono font-semibold text-gray-300 hover:text-white transition-colors cursor-pointer"
                    title="Retroceder 10 segundos"
                  >
                    -10s
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSeekToSecond(currentTime + 10)}
                    className="px-2 py-1 rounded-md bg-white/5 hover:bg-white/15 text-[11px] font-mono font-semibold text-gray-300 hover:text-white transition-colors cursor-pointer"
                    title="Adelantar 10 segundos"
                  >
                    +10s
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={isMuted ? 'Activar sonido' : 'Silenciar'}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-white/5 hover:bg-white/15 text-gray-300 hover:text-white transition-colors cursor-pointer"
                  >
                    {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  </button>
                  <span className="ml-1 font-mono text-[11px] text-gray-300 tabular-nums">
                    {formatOffsetTime(currentTime)}
                    {videoDuration > 0 ? ` / ${formatOffsetTime(videoDuration)}` : ''}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleToggleFullscreen}
                  aria-label="Pantalla completa"
                  className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-white/5 hover:bg-white/15 text-gray-300 hover:text-white transition-colors cursor-pointer"
                  title="Pantalla completa"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Slim Sync & Audience Bar underneath the captions */}
          <div className="px-3.5 py-1.5 bg-gray-900/95 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300">
            <div className="flex items-center gap-2.5 flex-wrap">
              {!minimalPlayerUi && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-gray-200 bg-black/50 px-2 py-0.5 rounded">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isPlaying ? 'bg-red-500 animate-pulse' : 'bg-gray-500'
                    }`}
                  />
                  <span>{formatOffsetTime(currentTime)}</span>
                </span>
              )}

              {syncedAudience.clockTimeLabel && (
                <div className="inline-flex items-center gap-1.5 flex-wrap">
                  <span
                    className="inline-flex items-center gap-1 text-[11px] text-gray-300 font-mono"
                    title="Hora real de transmisión"
                  >
                    <Clock className="w-3 h-3 text-gray-500" />
                    <span>{syncedAudience.clockTimeLabel} hs</span>
                  </span>

                  {!hideClockAdjustment && (() => {
                    const baseStartMs =
                      resolveStartTimestampMs(videoStartDate, firstMeasurementMs) ??
                      resolveStartTimestampMs(startDate, firstMeasurementMs) ??
                      firstMeasurementMs;
                    const effectiveStartMs =
                      baseStartMs !== null ? baseStartMs + Math.round(clockOffsetSec * 1000) : null;
                    return effectiveStartMs !== null ? (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-300 bg-emerald-950/60 border border-emerald-500/30 px-1.5 py-0.5 rounded"
                        title={
                          clockOffsetSec !== 0
                            ? `Base DB: ${formatClockTimeFromMs(baseStartMs!)} (${formatSignedClockOffset(clockOffsetSec)})`
                            : 'Start time de la emisión (DB)'
                        }
                      >
                        Start: {formatClockTimeFromMs(effectiveStartMs)}
                      </span>
                    ) : null;
                  })()}

                  {!hideClockAdjustment && (
                    <div
                      className="inline-flex items-center bg-black/50 border border-white/10 rounded overflow-hidden font-mono text-[10px]"
                      title="Ajustar horario real para sincronizar con el reloj en pantalla (actualiza captions, PNTs y audiencia)"
                    >
                      <button
                        type="button"
                        onClick={() => adjustClockOffset(-3600)}
                        className="px-1.5 py-0.5 text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                        title="Restar 1 hora"
                      >
                        -1h
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustClockOffset(-60)}
                        className="px-1.5 py-0.5 text-gray-400 hover:text-white hover:bg-white/10 border-l border-white/10 transition-colors cursor-pointer"
                        title="Restar 1 minuto"
                      >
                        -1m
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustClockOffset(-10)}
                        className="px-1.5 py-0.5 text-gray-400 hover:text-white hover:bg-white/10 border-l border-white/10 transition-colors cursor-pointer"
                        title="Restar 10 segundos"
                      >
                        -10s
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustClockOffset(10)}
                        className="px-1.5 py-0.5 text-gray-400 hover:text-white hover:bg-white/10 border-l border-white/10 transition-colors cursor-pointer"
                        title="Sumar 10 segundos"
                      >
                        +10s
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustClockOffset(60)}
                        className="px-1.5 py-0.5 text-gray-400 hover:text-white hover:bg-white/10 border-l border-white/10 transition-colors cursor-pointer"
                        title="Sumar 1 minuto"
                      >
                        +1m
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustClockOffset(3600)}
                        className="px-1.5 py-0.5 text-gray-400 hover:text-white hover:bg-white/10 border-l border-white/10 transition-colors cursor-pointer"
                        title="Sumar 1 hora"
                      >
                        +1h
                      </button>
                    </div>
                  )}
                </div>
              )}

              {syncedAudience.viewers !== null && (
                <span
                  className="inline-flex items-center gap-1.5 text-[11px] text-blue-200 bg-blue-600/20 border border-blue-500/30 px-2 py-0.5 rounded"
                  title={
                    syncedAudience.isInterpolated &&
                    syncedAudience.prevLabel &&
                    syncedAudience.nextLabel
                      ? `Interpolación lineal entre ${syncedAudience.prevLabel} (${formatNumber(syncedAudience.prevViewers || 0)}) y ${syncedAudience.nextLabel} (${formatNumber(syncedAudience.nextViewers || 0)})`
                      : 'Espectadores registrados en este instante'
                  }
                >
                  <Users className="w-3 h-3 text-blue-400 shrink-0" />
                  <strong className="text-white tabular-nums">
                    {formatNumber(syncedAudience.viewers)}
                  </strong>
                  <span className="text-blue-200/80">usuarios en ese momento</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {captionStatus === 'downloading' && (
                <span className="inline-flex items-center gap-1 text-[11px] text-gray-400 font-mono">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>{downloadProgress}%</span>
                </span>
              )}

              {!alwaysShowAdsPanel &&
                !hideInternalAdsButton &&
                (allowAnalyzeAds || (displayedAdsAnalysis && displayedAdsAnalysis.total_ads > 0)) && (
                  <>
                    <button
                      type="button"
                      onClick={handleToggleAdsPanel}
                      className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded border transition-colors cursor-pointer ${
                        isAdsVisible
                          ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                          : 'bg-gray-800 text-amber-300 border-amber-500/30 hover:bg-amber-500/15 hover:text-amber-200'
                      }`}
                    >
                      <Megaphone className="w-3 h-3" />
                      <span>
                        {adsLoading
                          ? 'Analizando anuncios...'
                          : displayedAdsAnalysis
                          ? `Anuncios (${displayedAdsAnalysis.total_ads})`
                          : 'Analizar ads'}
                      </span>
                    </button>
                    {adsLoading && allowAnalyzeAds && (
                      <button
                        type="button"
                        onClick={handleStopAnalyzeAds}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border bg-rose-950/70 hover:bg-rose-900 text-rose-200 border-rose-500/40 transition-colors cursor-pointer"
                        title="Detener análisis de anuncios"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" />
                        <span>Detener análisis</span>
                      </button>
                    )}
                  </>
                )}

              {!hideSubtitles &&
                !hideTranscriptButton &&
                (captionLines.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !showTranscriptList;
                      setShowTranscriptList(next);
                      if (next && !separateLightAdsPanel) setShowAdsPanel(false);
                    }}
                    className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                      showTranscriptList
                        ? 'bg-white/15 text-white border-white/30'
                        : 'bg-emerald-950/70 text-emerald-200 border-emerald-600/60 hover:bg-emerald-900/80 hover:text-white'
                    }`}
                    title="Captions guardados en caché"
                  >
                    {showTranscriptList ? (
                      <List className="w-3 h-3" />
                    ) : (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    )}
                    <span>{showTranscriptList ? 'Ocultar transcripción' : 'Transcripción (Captions ✓)'}</span>
                  </button>
                ) : allowCaptionDownload && captionStatus !== 'downloading' ? (
                  <button
                    type="button"
                    onClick={() => triggerFullCaptionDownloadOnce(true)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border bg-gray-800 text-gray-200 border-gray-700 hover:text-white hover:bg-gray-700 transition-colors cursor-pointer"
                  >
                    <Subtitles className="w-3 h-3" />
                    <span>Transcribir</span>
                  </button>
                ) : null)}
            </div>
          </div>

          {/* Synchronized Ad / PNT Detector Panel (inline dark fallback when not separated) */}
          {!separateLightAdsPanel && isAdsVisible && (
            <VideoAdsPanel
              videoId={videoId}
              analysis={displayedAdsAnalysis}
              loading={adsLoading}
              error={adsError}
              activeTimeSec={currentTime}
              onAnalyze={(force) => handleAnalyzeAds(Boolean(force))}
              onAnalyzeFrames={allowAnalyzeAds ? handleAnalyzeVideoFrames : undefined}
              frameAnalyzing={frameAnalyzing}
              frameNotice={frameNotice}
              onStopAnalyze={allowAnalyzeAds ? handleStopAnalyzeAds : undefined}
              onSeekToSecond={handleSeekToSecond}
              getAudienceAtSecond={computeSyncedAudienceAtTime}
              variant="dark"
              hideReanalyze={hideReanalyze || !allowAnalyzeAds}
              onAdjustAdTimestamp={allowAdTimestampAdjust ? handleAdjustAdTimestamp : undefined}
              onAdjustAdClockOffset={allowAdTimestampAdjust ? handleAdjustAdClockOffset : undefined}
              globalClockOffsetSec={clockOffsetSec}
              onAdjustGlobalClockOffset={
                !hideClockAdjustment && allowAdTimestampAdjust ? adjustClockOffset : undefined
              }
              globalTimestampOffsetSec={adsAnalysis?.timestamp_offset_sec ?? 0}
              onAdjustGlobalTimestampOffset={
                !hideClockAdjustment && allowAdTimestampAdjust
                  ? handleAdjustGlobalTimestampOffset
                  : undefined
              }
              onRenameAdBrand={allowAdTimestampAdjust ? handleRenameAdBrand : undefined}
              onDeleteSingleAd={allowAdTimestampAdjust ? handleDeleteSingleAd : undefined}
              onDeleteAds={allowDeleteAds ? handleDeleteAds : undefined}
              deletingAds={deletingAds}
              initialBrand={initialBrand}
              isVideoPlaying={isPlaying}
            />
          )}

          {/* Optional Expandable Full Synchronized Transcript */}
          {!hideSubtitles && showTranscriptList && captionLines.length > 0 && (
            <div
              ref={captionsListRef}
              className="max-h-48 overflow-y-auto divide-y divide-gray-800/80 bg-gray-950 border-t border-white/10"
            >
              {captionLines.map((line, idx) => {
                const isActive = idx === activeLineIndex;
                return (
                  <button
                    key={line.id}
                    ref={isActive ? activeItemRef : null}
                    type="button"
                    onClick={() => handleSeekToLine(line)}
                    className={`w-full text-left px-3.5 py-2 flex items-start gap-3 transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-blue-600/25 text-white font-semibold border-l-2 border-blue-400'
                        : 'hover:bg-gray-900 text-gray-300'
                    }`}
                  >
                    <span
                      className={`inline-flex items-center gap-1 font-mono text-[11px] px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                        isActive
                          ? 'bg-blue-500 text-white font-bold'
                          : 'bg-gray-800 text-gray-400'
                      }`}
                    >
                      {isActive ? <Play className="w-2.5 h-2.5 fill-current" /> : null}
                      <span>{formatOffsetTime(line.start)}</span>
                    </span>
                    <span className="text-xs sm:text-sm leading-snug flex-1">{line.text}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        )}

        {/* Separated White-Background / Black-Text Ads List (used on /channel/xxx and /brands/xxx) */}
        {separateLightAdsPanel && isAdsVisible && (
          <div
            className={`bg-white text-black rounded-xl border border-gray-200 shadow-xs overflow-hidden ${
              isSideBySideActive ? 'lg:col-span-5' : ''
            }`}
          >
            <VideoAdsPanel
              videoId={videoId}
              analysis={displayedAdsAnalysis}
              loading={adsLoading}
              error={adsError}
              activeTimeSec={currentTime}
              onAnalyze={(force) => handleAnalyzeAds(Boolean(force))}
              onAnalyzeFrames={allowAnalyzeAds ? handleAnalyzeVideoFrames : undefined}
              frameAnalyzing={frameAnalyzing}
              frameNotice={frameNotice}
              onStopAnalyze={allowAnalyzeAds ? handleStopAnalyzeAds : undefined}
              onSeekToSecond={(sec) => {
                handleSeekToSecond(sec);
                if (isVideoVisible && !isSideBySideActive) {
                  const wrapperRect = playerWrapperRef.current?.getBoundingClientRect();
                  const isCaptionsOrVideoInView =
                    wrapperRect &&
                    wrapperRect.bottom > 60 &&
                    wrapperRect.top < window.innerHeight - 60;
                  if (!scrollableStandaloneAds || !isCaptionsOrVideoInView) {
                    playerContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }
                }
              }}
              getAudienceAtSecond={computeSyncedAudienceAtTime}
              variant="light"
              hideReanalyze={hideReanalyze || !allowAnalyzeAds}
              standalone={true}
              scrollableSidePanel={isSideBySideActive}
              scrollableStandalone={scrollableStandaloneAds && !isSideBySideActive}
              onAdjustAdTimestamp={allowAdTimestampAdjust ? handleAdjustAdTimestamp : undefined}
              onAdjustAdClockOffset={allowAdTimestampAdjust ? handleAdjustAdClockOffset : undefined}
              globalClockOffsetSec={clockOffsetSec}
              onAdjustGlobalClockOffset={
                !hideClockAdjustment && allowAdTimestampAdjust ? adjustClockOffset : undefined
              }
              globalTimestampOffsetSec={adsAnalysis?.timestamp_offset_sec ?? 0}
              onAdjustGlobalTimestampOffset={
                !hideClockAdjustment && allowAdTimestampAdjust
                  ? handleAdjustGlobalTimestampOffset
                  : undefined
              }
              onRenameAdBrand={allowAdTimestampAdjust ? handleRenameAdBrand : undefined}
              onDeleteSingleAd={allowAdTimestampAdjust ? handleDeleteSingleAd : undefined}
              onDeleteAds={allowDeleteAds ? handleDeleteAds : undefined}
              deletingAds={deletingAds}
              initialBrand={initialBrand}
              isVideoPlaying={isPlaying}
            />
          </div>
        )}
      </div>
  );
};
