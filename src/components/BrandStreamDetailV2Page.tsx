import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import {
  AlertCircle,
  RefreshCw,
  Clock,
  Play,
  Pencil,
  Check,
  X,
  Trash2,
  Square,
  ScanSearch,
  Film,
  Youtube,
  Menu,
  Calendar,
  Sparkles,
  CheckCircle2,
  Eye,
  Heart,
  MessageSquare,
  Users,
} from 'lucide-react';
import { Stream, MinuteDataPoint } from '../types';
import { formatNumber } from '../data/mockData';
import {
  formatArgentinaDateTime,
  formatUtcToArgentinaDateTime,
  resolveAlignedStreamStartMs,
  shiftDbTimestampByHours,
  utcToArgentinaWallClockMs,
} from '../utils/dateFilter';
import { StreamLineChart } from './StreamLineChart';
import { VideoAdsAnalysis, DetectedAdItem, AdAudienceSnapshot } from './VideoAdsPanel';
import { YouTubeSignInModal } from './YouTubeSignInModal';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';
import { CHANNEL_ADMIN_TOKEN, hasChannelAdminToken } from '../utils/channelAdminToken';

interface BrandStreamDetailResponse {
  stream_key: string;
  stream: Stream & {
    video_start_date?: string;
    superchats_total?: number;
    superchats_count?: number;
    data?: MinuteDataPoint[];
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
  ads_analysis: VideoAdsAnalysis;
  full_ads_analysis?: VideoAdsAnalysis;
  audience_timeline_points: MinuteDataPoint[];
}

interface NormalizedMeasurement {
  tMs: number;
  viewers: number;
  label: string;
}

interface BrandStreamDetailV2PageProps {
  streamKey: string;
  initialBrand?: string;
  initialSeekSec?: number;
  onBack: () => void;
  onNavigate: (path: string) => void;
  onNavigateChannel: (channelHandle: string) => void;
  onNavigateContact: (reason?: string) => void;
}

const NAV_ITEMS = [
  { label: 'Home', path: '/v2/', isActive: true },
  { label: 'Marcas', path: '/v2/brands/ranking', isActive: false },
  { label: 'Ranking en vivo', path: '/v2/ranking', isActive: false },
  { label: 'Canales', path: '/v2/channels', isActive: false },
  { label: 'Streams', path: '/streams', isActive: false },
  { label: 'Superchats', path: '/superchats', isActive: false },
  { label: 'Face-Off', path: '/face-off', isActive: false },
];

let nextYtV2WidgetId = 5000;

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

function formatSignedOffset(offsetSec: number): string {
  if (!offsetSec) return '0s';
  const sign = offsetSec > 0 ? '+' : '-';
  const abs = Math.abs(Math.round(offsetSec));
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  if (hrs > 0) {
    if (mins > 0 && secs > 0) return `${sign}${hrs}h${mins}m${secs}s`;
    if (mins > 0) return `${sign}${hrs}h${mins}m`;
    if (secs > 0) return `${sign}${hrs}h${secs}s`;
    return `${sign}${hrs}h`;
  }
  if (mins > 0 && secs > 0) return `${sign}${mins}m${secs}s`;
  if (mins > 0) return `${sign}${mins}m`;
  return `${sign}${secs}s`;
}

function normalizeMatchText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function findFirstMatchingAd(
  ads: DetectedAdItem[] | undefined | null,
  brandQuery?: string
): DetectedAdItem | null {
  const normQuery = normalizeMatchText(brandQuery || '');
  if (!normQuery || !Array.isArray(ads) || ads.length === 0) return null;

  const pickEarliest = (matches: DetectedAdItem[]) => {
    if (matches.length === 0) return null;
    return [...matches].sort((a, b) => a.start_sec - b.start_sec)[0];
  };

  const exact = pickEarliest(ads.filter((a) => normalizeMatchText(a.brand) === normQuery));
  if (exact) return exact;
  const startsWith = pickEarliest(
    ads.filter((a) => normalizeMatchText(a.brand).startsWith(normQuery))
  );
  if (startsWith) return startsWith;
  return pickEarliest(ads.filter((a) => normalizeMatchText(a.brand).includes(normQuery)));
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

function formatShortClockFromMs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatFullClockFromMs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function sortTimelineChronologically<T extends { scrape_date: string; raw_date?: string }>(
  data: T[]
): T[] {
  if (!data || data.length <= 1) return data;

  const hasRawDates = data.some((d) => d.raw_date);
  if (hasRawDates) {
    return [...data].sort((a, b) => {
      const timeA = a.raw_date ? new Date(a.raw_date).getTime() : 0;
      const timeB = b.raw_date ? new Date(b.raw_date).getTime() : 0;
      return timeA - timeB;
    });
  }

  let splitIndex = -1;
  for (let i = 0; i < data.length - 1; i++) {
    const parseHour = (str: string) => parseInt(str.split(':')[0], 10);
    const hCurrent = parseHour(data[i].scrape_date);
    const hNext = parseHour(data[i + 1].scrape_date);
    if (hCurrent < 12 && hNext >= 18) {
      splitIndex = i + 1;
      break;
    }
  }

  if (splitIndex > 0) {
    return [...data.slice(splitIndex), ...data.slice(0, splitIndex)];
  }
  return data;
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

function isIframeCrossOriginLoaded(iframe: HTMLIFrameElement): boolean {
  try {
    const cw = iframe.contentWindow;
    if (!cw) return false;
    const href = cw.location.href;
    if (!href || href === 'about:blank' || href.startsWith(window.location.origin)) {
      return false;
    }
    return false;
  } catch {
    return true;
  }
}

function getAdTypePillClasses(adType: DetectedAdItem['ad_type'] | string): string {
  switch (adType) {
    case 'PNT':
      return 'bg-[#FFE3D1] text-[#7A2A00]';
    case 'Mención / Chivo':
      return 'bg-white border border-[#111111] text-[#111111]';
    case 'Auspicio':
      return 'bg-[#0E0E0E] text-white';
    case 'Banner / Zócalo':
      return 'bg-[#FFF1E8] text-[#B33F00] border border-[#FF6A13]/40';
    default:
      return 'bg-[#F1EEE9] text-[#111111]';
  }
}

export const BrandStreamDetailV2Page: React.FC<BrandStreamDetailV2PageProps> = ({
  streamKey,
  initialBrand,
  initialSeekSec,
  onBack,
  onNavigate,
  onNavigateChannel,
  onNavigateContact,
}) => {
  const [detail, setDetail] = useState<BrandStreamDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [isAdminMode, setIsAdminMode] = useState<boolean>(() => hasChannelAdminToken());
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  // Admin & analysis state
  const [adjustingStartDate, setAdjustingStartDate] = useState<boolean>(false);
  const [adsAnalysis, setAdsAnalysis] = useState<VideoAdsAnalysis | null>(null);
  const [clockOffsetSec, setClockOffsetSec] = useState<number>(0);
  const [adsLoading, setAdsLoading] = useState<boolean>(false);
  const [frameAnalyzing, setFrameAnalyzing] = useState<boolean>(false);
  const [frameNotice, setFrameNotice] = useState<string | null>(null);
  const [adsError, setAdsError] = useState<string | null>(null);
  const [deletingAds, setDeletingAds] = useState<boolean>(false);
  const [confirmingDeleteAll, setConfirmingDeleteAll] = useState<boolean>(false);
  const [confirmDeleteAdId, setConfirmDeleteAdId] = useState<string | null>(null);
  const [editingBrandAdId, setEditingBrandAdId] = useState<string | null>(null);
  const [editingBrandValue, setEditingBrandValue] = useState<string>('');
  const [showYouTubeAuthModal, setShowYouTubeAuthModal] = useState<boolean>(false);

  // Side panel filter & selection state
  const [selectedBrandFilter, setSelectedBrandFilter] = useState<string>('');
  const [brandSearchText, setBrandSearchText] = useState<string>('');
  const [selectedAdId, setSelectedAdId] = useState<string | null>(null);

  // Player state
  const [currentTime, setCurrentTime] = useState<number>(
    typeof initialSeekSec === 'number' && Number.isFinite(initialSeekSec) && initialSeekSec >= 0
      ? Math.floor(initialSeekSec)
      : 0
  );
  const [videoDuration, setVideoDuration] = useState<number>(0);

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const playerInstanceRef = useRef<any>(null);
  const isPlayerReadyRef = useRef<boolean>(false);
  const pendingSeekSecRef = useRef<number | null>(
    typeof initialSeekSec === 'number' && Number.isFinite(initialSeekSec) && initialSeekSec >= 0
      ? Math.floor(initialSeekSec)
      : null
  );
  const initialStartTargetSecRef = useRef<number | null>(pendingSeekSecRef.current);
  const desiredSeekRef = useRef<{ sec: number; retriesLeft: number; expiresAt: number } | null>(null);
  const seekVerifyTimerRef = useRef<number | null>(null);
  const playVerifyTimerRef = useRef<number | null>(null);
  const adsAbortControllerRef = useRef<AbortController | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const hasManualOffsetRef = useRef<boolean>(false);
  const adsAnalysisRef = useRef<VideoAdsAnalysis | null>(adsAnalysis);
  adsAnalysisRef.current = adsAnalysis;
  const clockOffsetSecRef = useRef<number>(clockOffsetSec);
  clockOffsetSecRef.current = clockOffsetSec;
  const appliedInitialSelectRef = useRef<string>('');
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const selectedItemRef = useRef<HTMLDivElement | null>(null);
  const videoEmbedWrapperRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const syncToken = () => setIsAdminMode(hasChannelAdminToken());
    syncToken();
    window.addEventListener('popstate', syncToken);
    return () => window.removeEventListener('popstate', syncToken);
  }, []);

  const fetchDetail = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/brands?key=${encodeURIComponent(streamKey)}`, {
        headers: { 'X-App-Client': 'streamingargy' },
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && data?.stream) {
        const typed = data as BrandStreamDetailResponse;
        setDetail(typed);
        const fullOrScoped = typed.full_ads_analysis || typed.ads_analysis || null;
        adsAnalysisRef.current = fullOrScoped;
        setAdsAnalysis(fullOrScoped);
        const savedOffset =
          typeof fullOrScoped?.clock_offset_sec === 'number' &&
          Number.isFinite(fullOrScoped.clock_offset_sec)
            ? Math.round(fullOrScoped.clock_offset_sec)
            : 0;
        clockOffsetSecRef.current = savedOffset;
        setClockOffsetSec(savedOffset);
        hasManualOffsetRef.current = false;
        trackEvent('view_brand_stream_detail', {
          stream_key: typed.stream_key,
          channel: typed.channel?.channel,
          ads_count: typed.ads_analysis?.total_ads || 0,
          version: 'v2',
        });
      } else {
        setError(data?.error || 'No se encontró la emisión auditada solicitada.');
      }
    } catch (err: any) {
      setError(err?.message || 'Error de conexión al cargar el detalle de la emisión.');
    } finally {
      setIsLoading(false);
    }
  }, [streamKey]);

  useEffect(() => {
    appliedInitialSelectRef.current = '';
    setSelectedAdId(null);
    setSelectedBrandFilter('');
    setBrandSearchText('');
    setFrameNotice(null);
    setAdsError(null);
    fetchDetail();
  }, [fetchDetail]);

  const videoId = detail?.stream?.video_id || '';
  const isEternal = Boolean(
    detail?.channel?.type === 'eternal' || detail?.stream?.type === 'eternal'
  );
  const startDateIsUtc = !isEternal;
  const startDate = detail?.stream?.start_date || null;
  const videoStartDate = detail?.stream?.video_start_date || null;
  const endDate = detail?.stream?.scrape_date || null;

  const chartData = useMemo(() => {
    if (!detail?.stream?.data?.length) return [];
    return sortTimelineChronologically(detail.stream.data);
  }, [detail]);

  const audienceTimeline = useMemo(() => {
    if (detail?.audience_timeline_points?.length) {
      return sortTimelineChronologically(detail.audience_timeline_points);
    }
    return chartData;
  }, [detail, chartData]);

  const eternalMinuteWindow = useMemo(
    () => computeEternalMinuteWindow(isEternal, detail?.stream?.data, startDate, endDate),
    [isEternal, detail?.stream?.data, startDate, endDate]
  );

  const eternalVideoOriginMs = useMemo(
    () =>
      isEternal ? resolveEternalVideoOriginMs(videoStartDate, startDate, audienceTimeline) : null,
    [isEternal, videoStartDate, startDate, audienceTimeline]
  );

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

  useEffect(() => {
    if (!detail?.stream) return;
    const chLabel = detail.channel?.channel_name || detail.stream.channel_name || 'Canal';
    const title = detail.stream.video_title || 'Emisión auditada';
    const adsCount = displayedAdsAnalysis?.total_ads ?? detail.ads_analysis?.total_ads ?? 0;
    updateSeoMeta({
      title: `${SITE_NAME} – ${chLabel} · ${adsCount} anuncios medidos`,
      description: `Auditoría de ${adsCount} anuncios en "${title}" (${chLabel}) con promedio de ${formatNumber(detail.stream.avg_viewers || 0)} espectadores.`,
    });
  }, [detail, displayedAdsAnalysis?.total_ads]);

  const resolveStartTimestampMs = useCallback(
    (dateStr?: string | null, firstMeasurementMs: number | null = null): number | null => {
      if (!dateStr) return null;
      if (firstMeasurementMs !== null) {
        return resolveAlignedStreamStartMs(dateStr, startDateIsUtc, firstMeasurementMs);
      }
      return startDateIsUtc ? utcToArgentinaWallClockMs(dateStr) : parseDbTimestampMs(dateStr);
    },
    [startDateIsUtc]
  );

  const normalizedMeasurements = useMemo<NormalizedMeasurement[]>(() => {
    if (!audienceTimeline || audienceTimeline.length === 0) return [];

    const parsedStartMs =
      resolveStartTimestampMs(videoStartDate) ?? resolveStartTimestampMs(startDate);
    const items: NormalizedMeasurement[] = [];
    let lastResolvedMs: number | null = parsedStartMs;

    for (const pt of audienceTimeline) {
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
  }, [audienceTimeline, videoStartDate, startDate, resolveStartTimestampMs]);

  const firstMeasurementMs =
    normalizedMeasurements.length > 0 ? normalizedMeasurements[0].tMs : null;

  const getAudienceAtSecond = useCallback(
    (offsetSeconds: number, extraClockOffsetSec = 0): AdAudienceSnapshot & { shortClockLabel: string | null } => {
      const startMs =
        resolveStartTimestampMs(videoStartDate, firstMeasurementMs) ??
        resolveStartTimestampMs(startDate, firstMeasurementMs) ??
        firstMeasurementMs;

      if (startMs === null) {
        return {
          clockTimeLabel: null,
          shortClockLabel: null,
          viewers: null,
          isInterpolated: false,
        };
      }

      const targetMs =
        startMs +
        Math.round((offsetSeconds + clockOffsetSec + (Number(extraClockOffsetSec) || 0)) * 1000);
      const clockTimeLabel = formatFullClockFromMs(targetMs);
      const shortClockLabel = formatShortClockFromMs(targetMs);

      if (normalizedMeasurements.length === 0) {
        return { clockTimeLabel, shortClockLabel, viewers: null, isInterpolated: false };
      }

      const first = normalizedMeasurements[0];
      const last = normalizedMeasurements[normalizedMeasurements.length - 1];

      if (targetMs <= first.tMs) {
        return {
          clockTimeLabel,
          shortClockLabel,
          viewers: Math.round(first.viewers),
          isInterpolated: false,
          clampedEdge: targetMs < first.tMs ? 'before' : null,
        };
      }
      if (targetMs >= last.tMs) {
        return {
          clockTimeLabel,
          shortClockLabel,
          viewers: Math.round(last.viewers),
          isInterpolated: false,
          clampedEdge: targetMs > last.tMs ? 'after' : null,
        };
      }

      for (let i = 0; i < normalizedMeasurements.length - 1; i++) {
        const p0 = normalizedMeasurements[i];
        const p1 = normalizedMeasurements[i + 1];
        if (targetMs >= p0.tMs && targetMs <= p1.tMs) {
          const span = p1.tMs - p0.tMs;
          if (span <= 0 || targetMs === p0.tMs) {
            return {
              clockTimeLabel,
              shortClockLabel,
              viewers: Math.round(p0.viewers),
              isInterpolated: false,
            };
          }
          if (targetMs === p1.tMs) {
            return {
              clockTimeLabel,
              shortClockLabel,
              viewers: Math.round(p1.viewers),
              isInterpolated: false,
            };
          }
          const ratio = (targetMs - p0.tMs) / span;
          return {
            clockTimeLabel,
            shortClockLabel,
            viewers: Math.round(p0.viewers + (p1.viewers - p0.viewers) * ratio),
            isInterpolated: true,
          };
        }
      }

      return {
        clockTimeLabel,
        shortClockLabel,
        viewers: Math.round(last.viewers),
        isInterpolated: false,
      };
    },
    [
      videoStartDate,
      startDate,
      resolveStartTimestampMs,
      firstMeasurementMs,
      normalizedMeasurements,
      clockOffsetSec,
    ]
  );

  // YouTube player seek helpers
  const verifySeekApplied = useCallback(() => {
    const desired = desiredSeekRef.current;
    const p = playerInstanceRef.current;
    if (!desired || !p || !isPlayerReadyRef.current) return;
    if (Date.now() > desired.expiresAt) {
      desiredSeekRef.current = null;
      return;
    }
    const actual = typeof p.getCurrentTime === 'function' ? Number(p.getCurrentTime()) : NaN;
    if (!Number.isNaN(actual) && Math.abs(actual - desired.sec) <= 4) {
      desiredSeekRef.current = null;
      return;
    }
    if (desired.retriesLeft > 0) {
      desired.retriesLeft -= 1;
      try {
        p.seekTo?.(desired.sec, true);
        p.playVideo?.();
      } catch {
        // ignore
      }
    }
  }, []);

  const performReadyPlayerSeek = useCallback(
    (targetSec: number, autoPlay = true) => {
      const p = playerInstanceRef.current;
      const safeSec = Math.max(0, Math.floor(Number(targetSec) || 0));
      setCurrentTime(safeSec);
      if (!p || !isPlayerReadyRef.current) {
        pendingSeekSecRef.current = safeSec;
        return;
      }

      desiredSeekRef.current = {
        sec: safeSec,
        retriesLeft: 3,
        expiresAt: Date.now() + 4000,
      };

      if (playVerifyTimerRef.current !== null) {
        window.clearTimeout(playVerifyTimerRef.current);
        playVerifyTimerRef.current = null;
      }
      if (seekVerifyTimerRef.current !== null) {
        window.clearTimeout(seekVerifyTimerRef.current);
        seekVerifyTimerRef.current = null;
      }

      try {
        const state = typeof p.getPlayerState === 'function' ? Number(p.getPlayerState()) : -1;
        if (autoPlay) {
          p.seekTo?.(safeSec, true);
          p.playVideo?.();
          playVerifyTimerRef.current = window.setTimeout(() => {
            playVerifyTimerRef.current = null;
            const active = playerInstanceRef.current;
            if (!active) return;
            const st = typeof active.getPlayerState === 'function' ? Number(active.getPlayerState()) : -1;
            if (st !== 1 && st !== 3) {
              active.playVideo?.();
            }
          }, state === 2 ? 120 : 280);
          seekVerifyTimerRef.current = window.setTimeout(() => {
            verifySeekApplied();
            seekVerifyTimerRef.current = window.setTimeout(() => {
              seekVerifyTimerRef.current = null;
              verifySeekApplied();
            }, 850);
          }, 550);
        } else if (state === 1 || state === 2) {
          p.seekTo?.(safeSec, true);
        } else {
          p.cueVideoAt?.(safeSec);
        }
      } catch {
        // ignore
      }
    },
    [verifySeekApplied]
  );

  // Mount native YouTube postMessage iframe player
  useEffect(() => {
    isPlayerReadyRef.current = false;
    desiredSeekRef.current = null;
    const container = playerContainerRef.current;
    if (!videoId || !container) return;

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

    const widgetId = nextYtV2WidgetId++;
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
      cc_load_policy: '0',
      hl: 'es',
      playsinline: '1',
      enablejsapi: '1',
      iv_load_policy: '3',
      origin: window.location.origin,
      widgetid: String(widgetId),
    });
    if (initialStartTargetSecRef.current !== null && initialStartTargetSecRef.current > 0) {
      embedParams.set('start', String(Math.floor(initialStartTargetSecRef.current)));
    }
    if (window !== window.top && document.referrer) {
      embedParams.set('widget_referrer', document.referrer.slice(0, 256));
    }

    iframe.id = `yt-v2-player-${widgetId}`;
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${embedParams.toString()}`;
    iframe.title = detail?.stream?.video_title || 'Reproductor de emisión en YouTube';
    iframe.className = 'absolute inset-0 w-full h-full border-0';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.allowFullscreen = true;

    const postToYouTube = (payload: Record<string, unknown>) => {
      if (!isMounted || !iframe.isConnected) return false;
      const cw = iframe.contentWindow;
      if (!cw) return false;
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
        setCurrentTime(t);
      }
      const d = Number(playerInfo.duration) || 0;
      if (!isNaN(d) && d > 0) {
        setVideoDuration((prev) => (prev === d ? prev : d));
      }
    };

    const startFastPolling = () => {
      if (fastPollTimer !== null) return;
      fastPollTimer = window.setInterval(readPlayerState, 250);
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
          if (typeof info.playerState === 'number') {
            const prevState = playerInfo.playerState;
            playerInfo.playerState = info.playerState;
            if (info.playerState === 1) {
              if (prevState !== 1) verifySeekApplied();
              startFastPolling();
            } else {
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
            verifySeekApplied();
            readPlayerState();
            startFastPolling();
          } else {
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
  }, [videoId, detail?.stream?.video_title, performReadyPlayerSeek, verifySeekApplied]);

  // Select initial ad based on ?brand= / ?t= or default to first ad
  const adsList = useMemo(() => displayedAdsAnalysis?.ads || [], [displayedAdsAnalysis]);

  useEffect(() => {
    if (adsList.length === 0) return;
    const key = `${streamKey}::${initialBrand || ''}::${initialSeekSec ?? ''}`;
    if (appliedInitialSelectRef.current === key && selectedAdId && adsList.some((a) => a.id === selectedAdId)) {
      return;
    }
    appliedInitialSelectRef.current = key;

    let initialAd: DetectedAdItem | null = null;
    if (typeof initialSeekSec === 'number' && Number.isFinite(initialSeekSec)) {
      initialAd = adsList.reduce((best, cur) =>
        Math.abs(cur.start_sec - initialSeekSec) < Math.abs(best.start_sec - initialSeekSec)
          ? cur
          : best
      );
    }
    if (!initialAd && initialBrand) {
      initialAd = findFirstMatchingAd(adsList, initialBrand);
    }
    if (!initialAd) {
      initialAd = adsList[0];
    }

    if (initialAd) {
      setSelectedAdId(initialAd.id);
      if (initialBrand || typeof initialSeekSec === 'number') {
        const seekTarget =
          typeof initialSeekSec === 'number' ? Math.max(0, Math.floor(initialSeekSec)) : Math.max(0, Math.floor(initialAd.start_sec));
        initialStartTargetSecRef.current = seekTarget;
        performReadyPlayerSeek(seekTarget, false);
      }
    }
  }, [adsList, streamKey, initialBrand, initialSeekSec, selectedAdId, performReadyPlayerSeek]);

  // Admin mutation helpers (identical API contracts to BrandStreamDetailPage + StreamVideoWithCaptions)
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

  const handleAdjustStartDate = useCallback(
    async (deltaHours: -1 | 1) => {
      if (!isAdminMode || adjustingStartDate || !detail?.stream?.video_id) return;
      const vid = detail.stream.video_id;
      const prevStartDate = detail.stream.start_date;
      const prevVideoStartDate = detail.stream.video_start_date;
      const optimisticStartDate =
        shiftDbTimestampByHours(prevStartDate || detail.stream.scrape_date, deltaHours) ||
        prevStartDate;
      const optimisticVideoStartDate = isEternal
        ? prevVideoStartDate
        : shiftDbTimestampByHours(prevVideoStartDate || prevStartDate, deltaHours) ||
          prevVideoStartDate;

      setAdjustingStartDate(true);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              stream: {
                ...prev.stream,
                start_date: optimisticStartDate || prev.stream.start_date,
                video_start_date: optimisticVideoStartDate,
              },
            }
          : prev
      );

      try {
        const res = await fetch('/api/detect-ads', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-App-Client': 'streamingargy',
            'X-Admin-Token': CHANNEL_ADMIN_TOKEN,
          },
          body: JSON.stringify({
            action: 'adjust_start_date',
            video_id: vid,
            delta_hours: deltaHours,
            admin_token: CHANNEL_ADMIN_TOKEN,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'No se pudo actualizar start_date.');
        }
        if (data.updated && data.start_date && !isEternal) {
          setDetail((prev) =>
            prev
              ? {
                  ...prev,
                  stream: {
                    ...prev.stream,
                    start_date: String(data.start_date),
                    video_start_date: String(data.start_date),
                  },
                }
              : prev
          );
        }
      } catch (err) {
        console.warn('[BrandStreamDetailV2Page] Error adjusting start_date:', err);
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                stream: {
                  ...prev.stream,
                  start_date: prevStartDate,
                  video_start_date: prevVideoStartDate,
                },
              }
            : prev
        );
      } finally {
        setAdjustingStartDate(false);
      }
    },
    [isAdminMode, adjustingStartDate, detail, isEternal]
  );

  const handleAdjustGlobalClockOffset = useCallback(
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

      if (videoId) {
        enqueueDbPatch({
          video_id: videoId,
          clock_offset_sec: next,
        });
      }
    },
    [videoId, enqueueDbPatch]
  );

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
                Number(ad.duration_sec) ||
                  Math.max(5, (Number(ad.end_sec) || prevStart + 15) - prevStart)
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
          ? { video_id: videoId, reset_timestamps_offset: true }
          : { video_id: videoId, shift_timestamps_delta: appliedShift }
      );
    },
    [videoId, enqueueDbPatch]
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
        Number(targetAd.duration_sec) ||
          Math.max(5, (Number(targetAd.end_sec) || prevStart + 15) - prevStart)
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
            ? { ...ad, clock_offset_sec: nextOffset === 0 ? undefined : nextOffset }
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
          headers: { 'X-App-Client': 'streamingargy' },
        }
      ).catch(() => {});
    },
    [videoId]
  );

  const handleStopAnalyzeAds = useCallback(() => {
    if (adsAbortControllerRef.current) {
      adsAbortControllerRef.current.abort();
      adsAbortControllerRef.current = null;
    }
    setAdsLoading(false);
    setFrameAnalyzing(false);
    setAdsError(null);
    if (videoId) {
      fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
        },
        body: JSON.stringify({ video_id: videoId, action: 'cancel' }),
      }).catch(() => {});
    }
  }, [videoId]);

  const handleAnalyzeAds = useCallback(
    async (force = false) => {
      if (!videoId || adsLoading || !isAdminMode) return;
      if (adsAbortControllerRef.current) {
        adsAbortControllerRef.current.abort();
      }
      const controller = new AbortController();
      adsAbortControllerRef.current = controller;
      setAdsLoading(true);
      setAdsError(null);
      setFrameNotice(null);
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
            start_date: startDate,
            end_date: endDate,
            video_title: detail?.stream?.video_title || undefined,
            clock_offset_sec: clockOffsetSecRef.current,
            save_offset: hasManualOffsetRef.current || force,
          }),
        });
        if (controller.signal.aborted) return;
        const data = await res.json().catch(() => null);
        if (controller.signal.aborted || data?.cancelled) return;
        if (res.ok && data?.success) {
          adsAnalysisRef.current = data as VideoAdsAnalysis;
          setAdsAnalysis(data as VideoAdsAnalysis);
          if (typeof data.clock_offset_sec === 'number' && !hasManualOffsetRef.current) {
            clockOffsetSecRef.current = data.clock_offset_sec;
            setClockOffsetSec(data.clock_offset_sec);
          }
        } else {
          setAdsError(data?.error || 'No se pudieron detectar anuncios en este video.');
        }
      } catch (err: any) {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setAdsError(err?.message || 'Error de conexión al analizar anuncios.');
      } finally {
        if (adsAbortControllerRef.current === controller) {
          adsAbortControllerRef.current = null;
          setAdsLoading(false);
        }
      }
    },
    [videoId, adsLoading, isAdminMode, startDate, endDate, detail?.stream?.video_title]
  );

  const handleAnalyzeVideoFrames = useCallback(async () => {
    if (!videoId || adsLoading || frameAnalyzing || !isAdminMode) return;
    if (adsAbortControllerRef.current) {
      adsAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    adsAbortControllerRef.current = controller;
    setFrameAnalyzing(true);
    setFrameNotice(null);
    setAdsError(null);

    let resolvedDuration = videoDuration;
    const p = playerInstanceRef.current;
    if ((!resolvedDuration || resolvedDuration <= 0) && isPlayerReadyRef.current && p?.getDuration) {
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
          start_date: startDate,
          end_date: endDate,
          duration_sec: resolvedDuration > 0 ? Math.round(resolvedDuration) : null,
          video_title: detail?.stream?.video_title || undefined,
          clock_offset_sec: clockOffsetSecRef.current,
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
            ? `Se sumaron ${added} ${added === 1 ? 'anuncio visual' : 'anuncios visuales'} en pantalla${modelSuffix}.`
            : `Frames analizados${modelSuffix}: no se encontraron nuevos banners fuera de los ya registrados.`
        );
      } else {
        setAdsError(data?.error || 'No se pudieron analizar los frames de video.');
      }
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      setAdsError(err?.message || 'Error de conexión al analizar frames del video.');
    } finally {
      if (adsAbortControllerRef.current === controller) {
        adsAbortControllerRef.current = null;
        setFrameAnalyzing(false);
      }
    }
  }, [
    videoId,
    adsLoading,
    frameAnalyzing,
    isAdminMode,
    videoDuration,
    startDate,
    endDate,
    detail?.stream?.video_title,
  ]);

  const handleDeleteAllAds = useCallback(async () => {
    if (!videoId || deletingAds || !isAdminMode) return;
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
        setSelectedAdId(null);
        setConfirmingDeleteAll(false);
      } else {
        setAdsError(data?.error || 'No se pudo borrar la medición de anuncios.');
      }
    } catch (err: any) {
      setAdsError(err?.message || 'Error de conexión al borrar la medición.');
    } finally {
      setDeletingAds(false);
    }
  }, [videoId, deletingAds, isAdminMode]);

  // Derived brand counts, filtered ads, selected ad, timeline duration
  const brandCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const ad of adsList) {
      map.set(ad.brand, (map.get(ad.brand) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [adsList]);

  const effectiveSelectedBrand = useMemo(() => {
    if (!selectedBrandFilter) return '';
    return brandCounts.some(([b]) => b === selectedBrandFilter) ? selectedBrandFilter : '';
  }, [selectedBrandFilter, brandCounts]);

  const filteredAds = useMemo(() => {
    const q = brandSearchText.trim().toLowerCase();
    return adsList.filter((ad) => {
      if (effectiveSelectedBrand && ad.brand !== effectiveSelectedBrand) return false;
      if (!q) return true;
      return (
        (ad.brand || '').toLowerCase().includes(q) ||
        (ad.ad_type || '').toLowerCase().includes(q) ||
        (ad.category || '').toLowerCase().includes(q) ||
        (ad.excerpt || '').toLowerCase().includes(q)
      );
    });
  }, [adsList, effectiveSelectedBrand, brandSearchText]);

  const selectedAd = useMemo(() => {
    if (adsList.length === 0) return null;
    if (selectedAdId) {
      const exact = adsList.find((a) => a.id === selectedAdId);
      if (exact) return exact;
    }
    return filteredAds[0] || adsList[0];
  }, [adsList, filteredAds, selectedAdId]);

  const selectedAdAudience = useMemo(() => {
    if (!selectedAd) return null;
    return getAudienceAtSecond(selectedAd.start_sec, Number(selectedAd.clock_offset_sec || 0));
  }, [selectedAd, getAudienceAtSecond]);

  const timelineTotalSec = useMemo(() => {
    const maxAdEnd = adsList.reduce(
      (max, ad) => Math.max(max, Number(ad.end_sec || ad.start_sec || 0)),
      0
    );
    const measSpanSec =
      normalizedMeasurements.length >= 2
        ? Math.round(
            (normalizedMeasurements[normalizedMeasurements.length - 1].tMs -
              normalizedMeasurements[0].tMs) /
              1000
          )
        : 0;
    return Math.max(videoDuration || 0, maxAdEnd + 60, measSpanSec, 600);
  }, [videoDuration, adsList, normalizedMeasurements]);

  const chartLabels = useMemo(() => chartData.map((d) => d.scrape_date), [chartData]);
  const chartViewers = useMemo(() => chartData.map((d) => d.concurrent_viewers), [chartData]);
  const chartLikes = useMemo(() => chartData.map((d) => d.likes), [chartData]);
  const chartComments = useMemo(() => chartData.map((d) => d.comments_count), [chartData]);

  const alignEmbedWithRightPanel = useCallback(() => {
    const videoEl = videoEmbedWrapperRef.current;
    if (!videoEl || typeof window === 'undefined') return;

    let targetTop = 16;
    const asideEl = rightPanelRef.current;
    if (asideEl) {
      const style = window.getComputedStyle(asideEl);
      if (style.position === 'sticky') {
        const parsedTop = parseFloat(style.top);
        if (Number.isFinite(parsedTop)) {
          targetTop = parsedTop;
        }
      }
    }

    const videoRect = videoEl.getBoundingClientRect();
    if (Math.abs(videoRect.top - targetTop) <= 8) {
      return;
    }

    const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const desiredScrollY = Math.max(
      0,
      Math.min(maxScrollY, window.scrollY + videoRect.top - targetTop)
    );
    if (Math.abs(window.scrollY - desiredScrollY) <= 8) {
      return;
    }

    window.scrollTo({ top: desiredScrollY, behavior: 'smooth' });
  }, []);

  const handleSelectAd = useCallback(
    (ad: DetectedAdItem, shouldAlignEmbed = false) => {
      setSelectedAdId(ad.id);
      performReadyPlayerSeek(ad.start_sec, true);
      if (shouldAlignEmbed) {
        alignEmbedWithRightPanel();
      }
    },
    [performReadyPlayerSeek, alignEmbedWithRightPanel]
  );

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const needsYouTubeAuthHint = Boolean(
    adsError && /youtube|iniciar sesión|bot|stream|cookies|YOUTUBE_PROXY_URL/i.test(adsError)
  );

  const effectiveTimestampOffset = Math.round(Number(adsAnalysis?.timestamp_offset_sec || 0) || 0);
  const formattedEmissionDate = detail
    ? isEternal
      ? formatArgentinaDateTime(detail.stream.start_date || detail.stream.scrape_date)
      : formatUtcToArgentinaDateTime(detail.stream.start_date || detail.stream.scrape_date)
    : '';
  const isStreamLive = detail?.stream?.live === 'live';

  return (
    <div className="min-h-screen bg-[#F7F5F2] text-[#111111] font-['Outfit',system-ui,sans-serif] antialiased selection:bg-[#FFF1E8] selection:text-[#B33F00]">
      <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 pt-4 pb-16">
        {/* TOP PILL NAVBAR */}
        <header className="relative">
          <nav
            aria-label="Navegación principal"
            className="flex items-center justify-between gap-4 bg-[#0E0E0E] rounded-full py-2.5 pr-3 pl-5 sm:pl-7"
          >
            <a
              href="/v2/"
              onClick={(e) => handleNavClick(e, '/v2/')}
              className="flex items-center gap-2.5 text-white font-bold text-[19px] sm:text-[20px] tracking-[-0.01em] whitespace-nowrap shrink-0"
            >
              <span
                aria-hidden="true"
                className="w-[26px] h-[26px] rounded-full bg-[#FF6A13] inline-block shrink-0 shadow-[inset_0_0_0_7px_#FF6A13,inset_0_0_0_10px_#0E0E0E]"
              />
              <span>StreamingArgy</span>
            </a>

            <div className="hidden lg:flex items-center gap-1.5 text-[15px]">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.path}
                  href={item.path}
                  onClick={(e) => handleNavClick(e, item.path)}
                  className={
                    item.isActive
                      ? 'bg-[#FF6A13] text-white font-semibold px-[18px] py-2.5 rounded-full whitespace-nowrap'
                      : 'text-[#dddddd] hover:text-white px-4 py-2.5 rounded-full transition-colors whitespace-nowrap'
                  }
                >
                  {item.label}
                </a>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <a
                href="/contacto?motivo=reporte"
                onClick={(e) => {
                  e.preventDefault();
                  trackEvent('brands_nav_cta_contact');
                  onNavigateContact('Reporte de audiencia');
                }}
                className="hidden sm:inline-flex items-center justify-center bg-white hover:bg-[#FFF1E8] text-[#111111] font-semibold text-[15px] px-[22px] py-3 rounded-full transition-colors whitespace-nowrap shrink-0"
              >
                Solicitar reporte
              </a>

              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
                aria-expanded={mobileMenuOpen}
                className="lg:hidden inline-flex items-center justify-center w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
              >
                {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          </nav>

          {mobileMenuOpen && (
            <div className="lg:hidden mt-3 bg-[#0E0E0E] rounded-[28px] p-4 border border-white/10 flex flex-col gap-1.5 shadow-lg">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.path}
                  href={item.path}
                  onClick={(e) => handleNavClick(e, item.path)}
                  className={
                    item.isActive
                      ? 'bg-[#FF6A13] text-white font-semibold px-4 py-2.5 rounded-full text-[15px]'
                      : 'text-[#dddddd] hover:text-white hover:bg-white/10 px-4 py-2.5 rounded-full text-[15px] transition-colors'
                  }
                >
                  {item.label}
                </a>
              ))}
              <a
                href="/contacto?motivo=reporte"
                onClick={(e) => {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  onNavigateContact('Reporte de audiencia');
                }}
                className="sm:hidden mt-2 text-center bg-white text-[#111111] font-semibold text-[15px] px-5 py-3 rounded-full"
              >
                Solicitar reporte
              </a>
            </div>
          )}
        </header>

        {/* LOADING STATE */}
        {isLoading && !detail && (
          <div className="pt-7 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_480px] gap-7 items-start animate-pulse">
            <div className="space-y-4">
              <div className="h-10 w-44 rounded-full bg-white" />
              <div className="h-12 w-3/4 rounded-2xl bg-white" />
              <div className="aspect-video w-full rounded-[28px] bg-[#E4E0DA]" />
              <div className="h-24 w-full rounded-[24px] bg-white" />
              <div className="h-36 w-full rounded-[28px] bg-white" />
            </div>
            <div className="h-[640px] rounded-[32px] bg-[#F1EEE9] p-5 space-y-3">
              <div className="h-8 w-48 rounded-full bg-white" />
              <div className="h-10 w-full rounded-full bg-white" />
              <div className="h-24 w-full rounded-[18px] bg-white" />
              <div className="h-24 w-full rounded-[18px] bg-white" />
              <div className="h-24 w-full rounded-[18px] bg-white" />
            </div>
          </div>
        )}

        {/* ERROR STATE */}
        {error && !detail && (
          <div className="mt-8 p-6 bg-white border border-[#B42318]/30 rounded-[28px] text-[#B42318] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-[16px] font-medium">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{error}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={fetchDetail}
                className="inline-flex items-center gap-1.5 bg-[#0E0E0E] text-white text-[14px] font-semibold px-4 py-2.5 rounded-full cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Reintentar</span>
              </button>
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center bg-[#F1EEE9] text-[#111111] text-[14px] font-semibold px-4 py-2.5 rounded-full cursor-pointer"
              >
                ← Volver al inicio
              </button>
            </div>
          </div>
        )}

        {/* MAIN 2-COLUMN CONTENT */}
        {detail && (
          <main className="pt-7 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_480px] gap-7 items-start">
            {/* LEFT COLUMN */}
            <div className="min-w-0">
              {/* Back Pill */}
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <a
                  href="/v2/"
                  onClick={(e) => {
                    e.preventDefault();
                    onBack();
                  }}
                  className="inline-flex items-center gap-2 font-medium text-[15px] sm:text-[16px] bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] rounded-full px-[18px] py-2.5 transition-colors cursor-pointer"
                >
                  ← Volver a marcas
                </a>

                {Number(detail.stream.superchats_total) > 0 && (
                  <span className="inline-flex items-center bg-[#FFF1E8] text-[#B33F00] font-semibold text-[13px] px-3.5 py-1.5 rounded-full tabular-nums">
                    Superchats: ${formatNumber(Number(detail.stream.superchats_total))} ARS
                  </span>
                )}
              </div>

              {/* Channel + Live Badge + Date + Admin +/-1h */}
              <div className="flex items-center gap-3 flex-wrap mt-5">
                {isStreamLive && (
                  <span className="bg-[#B42318] text-white font-bold text-[12px] px-2.5 py-1 rounded-full tracking-wide">
                    EN VIVO
                  </span>
                )}

                <a
                  href={`/v2/channel/${detail.channel.channel}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateChannel(detail.channel.channel);
                  }}
                  className="inline-flex items-center gap-2 font-semibold text-[18px] text-[#111111] hover:text-[#CC4700] underline decoration-[#111111]/40 underline-offset-4 transition-colors"
                >
                  {detail.channel.thumb && (
                    <img
                      src={detail.channel.thumb}
                      alt={detail.channel.channel_name}
                      className="w-7 h-7 rounded-full object-cover border border-[#E4E0DA] shrink-0"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  )}
                  <span>{detail.channel.channel_name}</span>
                </a>

                {formattedEmissionDate && (
                  <span className="inline-flex items-center gap-1.5 text-[14px] text-[#555555]">
                    <Calendar className="w-3.5 h-3.5 text-[#777777]" />
                    <span>{formattedEmissionDate}</span>
                  </span>
                )}

                {isAdminMode && detail.stream.video_id && (
                  <span className="inline-flex items-center rounded-full border border-[#E4E0DA] bg-white overflow-hidden font-mono text-[12px] font-semibold">
                    <button
                      type="button"
                      disabled={adjustingStartDate}
                      onClick={() => handleAdjustStartDate(-1)}
                      title="Restar 1 hora al start_date"
                      className="px-2.5 py-1 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      -1h
                    </button>
                    <button
                      type="button"
                      disabled={adjustingStartDate}
                      onClick={() => handleAdjustStartDate(1)}
                      title="Sumar 1 hora al start_date"
                      className="px-2.5 py-1 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] border-l border-[#E4E0DA] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      +1h
                    </button>
                  </span>
                )}
              </div>

              {/* Stream Title */}
              <h1 className="mt-2.5 mb-4 text-[28px] sm:text-[36px] xl:text-[40px] leading-[1.08] font-bold tracking-[-0.02em] text-[#111111]">
                {detail.stream.video_title}
              </h1>

              {/* YOUTUBE EMBED */}
              <div
                ref={videoEmbedWrapperRef}
                className="relative aspect-video bg-[#0E0E0E] rounded-[28px] overflow-hidden"
              >
                <div ref={playerContainerRef} className="absolute inset-0 w-full h-full" />
              </div>

              {/* TIMELINE STRIP */}
              <div className="mt-4 bg-white rounded-[24px] px-5 py-4 sm:px-[22px] sm:py-[18px]">
                <div className="flex justify-between items-center gap-3 text-[12px] sm:text-[13px] tracking-[0.06em] uppercase text-[#555555] font-medium">
                  <span>Línea de tiempo · cada marca es un anuncio</span>
                  <span className="tabular-nums shrink-0">
                    00:00 → {formatOffsetTime(timelineTotalSec)}
                  </span>
                </div>

                <div className="relative h-9 mt-2.5 bg-[#F1EEE9] rounded-full overflow-hidden">
                  {/* Playhead progress */}
                  {currentTime > 0 && timelineTotalSec > 0 && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-y-0 left-0 bg-[#E4E0DA]/70 pointer-events-none"
                      style={{
                        width: `${Math.min(100, Math.max(0, (currentTime / timelineTotalSec) * 100)).toFixed(2)}%`,
                      }}
                    />
                  )}

                  {adsList.map((ad) => {
                    const leftPct = Math.min(
                      99.2,
                      Math.max(0.4, (Number(ad.start_sec || 0) / timelineTotalSec) * 100)
                    );
                    const isSelected = selectedAd?.id === ad.id;
                    return (
                      <button
                        key={ad.id}
                        type="button"
                        onClick={() => handleSelectAd(ad)}
                        title={`${ad.brand} · ${formatOffsetTime(ad.start_sec)}`}
                        aria-label={`Ir a ${ad.brand} en ${formatOffsetTime(ad.start_sec)}`}
                        style={{ left: `${leftPct.toFixed(2)}%` }}
                        className={`absolute top-1.5 bottom-1.5 -translate-x-1/2 rounded-[2px] transition-all cursor-pointer ${
                          isSelected
                            ? 'w-1.5 bg-[#0E0E0E] z-20 ring-2 ring-[#FF6A13]'
                            : 'w-1 bg-[#CC4700] hover:bg-[#0E0E0E] hover:w-1.5 z-10'
                        }`}
                      />
                    );
                  })}
                </div>
              </div>

              {/* SELECTED AD SPOTLIGHT CARD */}
              {selectedAd && (
                <div className="mt-4 bg-white border-2 border-[#E4E0DA] rounded-[28px] px-6 py-5 sm:px-7 sm:py-6 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-5 items-center">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="text-[12px] sm:text-[13px] font-semibold tracking-[0.06em] uppercase text-[#555555]">
                        Anuncio seleccionado
                      </span>
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[12px] font-medium ${getAdTypePillClasses(
                          selectedAd.ad_type
                        )}`}
                      >
                        {selectedAd.ad_type}
                      </span>
                      {selectedAd.category && (
                        <span className="inline-block rounded-full bg-[#F7F5F2] text-[#555555] px-2.5 py-0.5 text-[12px] font-medium">
                          {selectedAd.category}
                        </span>
                      )}
                      {selectedAd.duration_sec > 0 && (
                        <span className="text-[12px] font-mono text-[#666666] tabular-nums">
                          ~{selectedAd.duration_sec}s
                        </span>
                      )}
                    </div>

                    <div className="text-[32px] sm:text-[42px] font-bold leading-[1.05] tracking-[-0.02em] text-[#111111] mt-2.5 break-words">
                      {selectedAd.brand}
                    </div>

                    <div className="mt-2.5 text-[16px] sm:text-[18px] text-[#444444]">
                      {selectedAdAudience?.shortClockLabel && (
                        <b className="text-[#B33F00] text-[20px] sm:text-[22px] font-bold tabular-nums mr-1.5">
                          {selectedAdAudience.shortClockLabel} hs
                        </b>
                      )}
                      <span className="tabular-nums">
                        · minuto {formatOffsetTime(selectedAd.start_sec)} del video
                      </span>
                    </div>

                    {selectedAd.excerpt && (
                      <p className="mt-2.5 text-[14px] leading-[1.4] text-[#555555] italic line-clamp-2">
                        “{selectedAd.excerpt}”
                      </p>
                    )}
                  </div>

                  <div className="sm:text-right shrink-0">
                    <div className="text-[52px] sm:text-[68px] font-bold leading-none tracking-[-0.03em] text-[#B33F00] tabular-nums">
                      {selectedAdAudience?.viewers !== null &&
                      selectedAdAudience?.viewers !== undefined
                        ? formatNumber(selectedAdAudience.viewers)
                        : '—'}
                    </div>
                    <div className="text-[15px] sm:text-[16px] text-[#444444] mt-1.5">
                      espectadores en ese momento
                    </div>
                  </div>
                </div>
              )}

              {/* 4 KPI CARDS */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
                <div className="bg-white rounded-[20px] px-5 py-4">
                  <div className="text-[30px] sm:text-[34px] font-semibold leading-none text-[#111111] tabular-nums">
                    {formatNumber(displayedAdsAnalysis?.total_ads ?? adsList.length)}
                  </div>
                  <div className="mt-1.5 text-[15px] text-[#444444]">anuncios</div>
                </div>

                <div className="bg-white rounded-[20px] px-5 py-4">
                  <div className="text-[30px] sm:text-[34px] font-semibold leading-none text-[#111111] tabular-nums">
                    {formatNumber(displayedAdsAnalysis?.unique_brands?.length ?? brandCounts.length)}
                  </div>
                  <div className="mt-1.5 text-[15px] text-[#444444]">marcas únicas</div>
                </div>

                <div className="bg-white rounded-[20px] px-5 py-4">
                  <div className="text-[30px] sm:text-[34px] font-semibold leading-none text-[#111111] tabular-nums">
                    {formatNumber(detail.stream.avg_viewers || detail.stream.concurrent_viewers || 0)}
                  </div>
                  <div className="mt-1.5 text-[15px] text-[#444444]">espectadores prom.</div>
                </div>

                <div className="bg-white rounded-[20px] px-5 py-4">
                  <div className="text-[30px] sm:text-[34px] font-semibold leading-none text-[#111111] tabular-nums">
                    {formatNumber(detail.stream.max_users || detail.stream.avg_viewers || 0)}
                  </div>
                  <div className="mt-1.5 text-[15px] text-[#444444]">pico</div>
                </div>
              </div>

              {/* Secondary engagement metrics strip */}
              {(Number(detail.stream.max_likes || detail.stream.current_likes || 0) > 0 ||
                Number(detail.stream.comments_count || 0) > 0 ||
                Number(detail.stream.unique_commentators || 0) > 0) && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 bg-white border border-[#E4E0DA] rounded-full px-3.5 py-1.5 text-[13px] font-medium text-[#444444] tabular-nums">
                    <Heart className="w-3.5 h-3.5 text-[#CC4700]" />
                    <span>
                      {formatNumber(detail.stream.max_likes || detail.stream.current_likes || 0)}{' '}
                      likes
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 bg-white border border-[#E4E0DA] rounded-full px-3.5 py-1.5 text-[13px] font-medium text-[#444444] tabular-nums">
                    <MessageSquare className="w-3.5 h-3.5 text-[#CC4700]" />
                    <span>{formatNumber(detail.stream.comments_count || 0)} mensajes</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 bg-white border border-[#E4E0DA] rounded-full px-3.5 py-1.5 text-[13px] font-medium text-[#444444] tabular-nums">
                    <Users className="w-3.5 h-3.5 text-[#CC4700]" />
                    <span>
                      {formatNumber(detail.stream.unique_commentators || 0)} usuarios chat
                    </span>
                  </span>
                </div>
              )}

              {/* ADMIN TOKEN PANEL (only rendered when admin token is active) */}
              {isAdminMode && (
                <section
                  aria-label="Controles de administración"
                  className="mt-4 bg-white border border-[#E4E0DA] rounded-[24px] p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-block w-2 h-2 rounded-full bg-[#FF6A13]" />
                      <span className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[#555555]">
                        Herramientas admin
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {(adsLoading || frameAnalyzing) ? (
                        <button
                          type="button"
                          onClick={handleStopAnalyzeAds}
                          className="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3.5 py-1.5 rounded-full bg-[#B42318] text-white hover:bg-[#961c12] transition-colors cursor-pointer"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          <span>Detener análisis</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingDeleteAll(false);
                              handleAnalyzeVideoFrames();
                            }}
                            disabled={deletingAds}
                            className="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3.5 py-1.5 rounded-full bg-[#FFF1E8] hover:bg-[#FFE3D1] text-[#B33F00] border border-[#FF6A13]/30 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <ScanSearch className="w-3.5 h-3.5" />
                            <span>Analizar banners (video)</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingDeleteAll(false);
                              handleAnalyzeAds(true);
                            }}
                            disabled={deletingAds}
                            className="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3.5 py-1.5 rounded-full bg-[#0E0E0E] hover:bg-[#2a2a2a] text-white transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {adsAnalysis ? (
                              <RefreshCw className="w-3.5 h-3.5" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            <span>{adsAnalysis ? 'Re-analizar' : 'Analizar anuncios'}</span>
                          </button>

                          {adsAnalysis &&
                            (confirmingDeleteAll ? (
                              <div className="inline-flex items-center gap-1.5 text-[12px]">
                                <span className="font-semibold text-[#B42318]">
                                  ¿Borrar de /brands?
                                </span>
                                <button
                                  type="button"
                                  disabled={deletingAds}
                                  onClick={handleDeleteAllAds}
                                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full font-semibold bg-[#B42318] text-white hover:bg-[#961c12] cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>{deletingAds ? 'Borrando...' : 'Sí, borrar'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingAds}
                                  onClick={() => setConfirmingDeleteAll(false)}
                                  className="px-3 py-1 rounded-full border border-[#E4E0DA] bg-white text-[#111111] font-medium cursor-pointer"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={deletingAds}
                                onClick={() => setConfirmingDeleteAll(true)}
                                className="inline-flex items-center gap-1.5 text-[13px] font-semibold px-3.5 py-1.5 rounded-full bg-white hover:bg-[#FEF2F2] text-[#B42318] border border-[#B42318]/30 transition-colors cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Borrar medición</span>
                              </button>
                            ))}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Global Clock Offset */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#F1EEE9] text-[13px]">
                    <div className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-[#CC4700] shrink-0" />
                      <span className="font-semibold text-[#111111]">Offset general de horario:</span>
                      <span className="font-mono text-[12px] font-bold px-2 py-0.5 rounded-full bg-[#F1EEE9] text-[#111111] tabular-nums min-w-[48px] text-center">
                        {formatSignedOffset(clockOffsetSec)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <div className="inline-flex items-center rounded-full border border-[#E4E0DA] bg-[#F7F5F2] overflow-hidden font-mono text-[11px] font-semibold">
                        {[
                          { delta: -3600, label: '-1h' },
                          { delta: -60, label: '-1m' },
                          { delta: -10, label: '-10s' },
                          { delta: 10, label: '+10s' },
                          { delta: 60, label: '+1m' },
                          { delta: 3600, label: '+1h' },
                        ].map((btn, idx) => (
                          <button
                            key={btn.label}
                            type="button"
                            onClick={() => handleAdjustGlobalClockOffset(btn.delta)}
                            className={`px-2.5 py-1 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] transition-colors cursor-pointer ${
                              idx > 0 ? 'border-l border-[#E4E0DA]' : ''
                            }`}
                          >
                            {btn.label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={clockOffsetSec === 0}
                        onClick={() => handleAdjustGlobalClockOffset(null)}
                        className="font-mono text-[11px] font-semibold px-2.5 py-1 rounded-full border border-[#E4E0DA] bg-white text-[#111111] hover:bg-[#F1EEE9] disabled:opacity-40 cursor-pointer disabled:cursor-default"
                      >
                        Reset
                      </button>
                    </div>
                  </div>

                  {/* Global Timestamp Offset */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#F1EEE9] text-[13px]">
                    <div className="flex items-center gap-2">
                      <Play className="w-3.5 h-3.5 fill-current text-[#CC4700] shrink-0" />
                      <span className="font-semibold text-[#111111]">
                        Offset general de timestamps:
                      </span>
                      <span className="font-mono text-[12px] font-bold px-2 py-0.5 rounded-full bg-[#F1EEE9] text-[#111111] tabular-nums min-w-[48px] text-center">
                        {formatSignedOffset(effectiveTimestampOffset)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <div className="inline-flex items-center rounded-full border border-[#E4E0DA] bg-[#F7F5F2] overflow-hidden font-mono text-[11px] font-semibold">
                        {[
                          { delta: -3600, label: '-1h' },
                          { delta: -60, label: '-1m' },
                          { delta: -10, label: '-10s' },
                          { delta: -1, label: '-1s' },
                          { delta: 1, label: '+1s' },
                          { delta: 10, label: '+10s' },
                          { delta: 60, label: '+1m' },
                          { delta: 3600, label: '+1h' },
                        ].map((btn, idx) => (
                          <button
                            key={btn.label}
                            type="button"
                            onClick={() => handleAdjustGlobalTimestampOffset(btn.delta)}
                            className={`px-2 py-1 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] transition-colors cursor-pointer ${
                              idx > 0 ? 'border-l border-[#E4E0DA]' : ''
                            }`}
                          >
                            {btn.label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={effectiveTimestampOffset === 0}
                        onClick={() => handleAdjustGlobalTimestampOffset(null)}
                        className="font-mono text-[11px] font-semibold px-2.5 py-1 rounded-full border border-[#E4E0DA] bg-white text-[#111111] hover:bg-[#F1EEE9] disabled:opacity-40 cursor-pointer disabled:cursor-default"
                      >
                        Reset
                      </button>
                    </div>
                  </div>

                  {/* Admin Feedback Notices */}
                  {(adsLoading || frameAnalyzing) && (
                    <div className="flex items-center gap-2 rounded-[16px] bg-[#FFF1E8] text-[#B33F00] px-4 py-2.5 text-[13px] font-medium">
                      <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                      <span>
                        {frameAnalyzing
                          ? 'Analizando frames de video en busca de banners y zócalos...'
                          : 'Analizando subtítulos para detectar anuncios y PNTs...'}
                      </span>
                    </div>
                  )}

                  {!frameAnalyzing && frameNotice && (
                    <div className="flex items-center gap-2 rounded-[16px] bg-[#ECFDF3] text-[#067647] px-4 py-2.5 text-[13px] font-medium">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{frameNotice}</span>
                    </div>
                  )}

                  {!frameAnalyzing && adsError && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[16px] bg-[#FEF2F2] text-[#B42318] px-4 py-2.5 text-[13px] font-medium">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{adsError}</span>
                      </div>
                      {needsYouTubeAuthHint && (
                        <button
                          type="button"
                          onClick={() => setShowYouTubeAuthModal(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#B42318] text-white text-[12px] font-semibold cursor-pointer"
                        >
                          <Youtube className="w-3.5 h-3.5" />
                          <span>Conectar YouTube</span>
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* MINUTE-BY-MINUTE AUDIENCE CHART */}
              {chartLabels.length > 0 && (
                <section className="mt-4 bg-white rounded-[24px] p-5 sm:p-6">
                  <div className="flex items-center justify-between gap-3 mb-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.06em] text-[#555555]">
                      <Eye className="w-4 h-4 text-[#CC4700]" />
                      <span>Evolución de la audiencia minuto a minuto</span>
                    </div>
                  </div>
                  <StreamLineChart
                    labels={chartLabels}
                    viewers={chartViewers}
                    likes={chartLikes}
                    comments={chartComments}
                    height={240}
                  />
                </section>
              )}
            </div>

            {/* RIGHT COLUMN: STICKY ADS PANEL */}
            <aside
              ref={rightPanelRef}
              aria-label="Anuncios detectados"
              className="lg:sticky lg:top-4 h-[75vh] lg:h-[calc(100vh-32px)] min-h-[560px] flex flex-col bg-[#F1EEE9] rounded-[32px] p-5"
            >
              <div className="flex justify-between items-baseline gap-3">
                <h2 className="text-[24px] sm:text-[26px] font-bold text-[#111111] leading-tight">
                  Anuncios y PNTs
                </h2>
                <span className="text-[14px] text-[#444444] tabular-nums shrink-0">
                  {filteredAds.length} de {adsList.length}
                </span>
              </div>

              <p className="mt-1.5 text-[14px] sm:text-[15px] leading-[1.4] text-[#444444]">
                Filtrá por marca. Cada anuncio muestra la hora del día y cuánta gente miraba. Tocá
                uno para ir a ese momento.
              </p>

              {/* Brand Filter Chips */}
              {brandCounts.length > 0 && (
                <div
                  className="flex gap-1.5 overflow-x-auto pb-2 mt-3.5 shrink-0"
                  role="group"
                  aria-label="Filtrar por marca"
                >
                  <button
                    type="button"
                    aria-pressed={effectiveSelectedBrand === ''}
                    onClick={() => setSelectedBrandFilter('')}
                    className={`flex-none whitespace-nowrap h-9 px-3.5 rounded-full border text-[14px] font-medium transition-colors cursor-pointer ${
                      effectiveSelectedBrand === ''
                        ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
                        : 'bg-white text-[#1a1a1a] border-[#E4E0DA] hover:bg-[#FAF7F3]'
                    }`}
                  >
                    Todas · {adsList.length}
                  </button>

                  {brandCounts.map(([brand, count]) => {
                    const isPressed = effectiveSelectedBrand === brand;
                    return (
                      <button
                        key={brand}
                        type="button"
                        aria-pressed={isPressed}
                        onClick={() => setSelectedBrandFilter(isPressed ? '' : brand)}
                        className={`flex-none whitespace-nowrap h-9 px-3.5 rounded-full border text-[14px] font-medium transition-colors cursor-pointer ${
                          isPressed
                            ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
                            : 'bg-white text-[#1a1a1a] border-[#E4E0DA] hover:bg-[#FAF7F3]'
                        }`}
                      >
                        {brand} · {count}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Search Brand Input */}
              <label className="block mt-2.5 shrink-0">
                <span className="sr-only">Buscar marca</span>
                <input
                  type="search"
                  value={brandSearchText}
                  onChange={(e) => setBrandSearchText(e.target.value)}
                  placeholder="Buscar marca…"
                  className="w-full h-[42px] rounded-full border border-[#E4E0DA] px-[18px] text-[15px] bg-white text-[#111111] placeholder:text-[#777777] focus:outline-none focus:border-[#0E0E0E] transition-colors"
                />
              </label>

              {/* Scrollable Ads List */}
              <div
                ref={listContainerRef}
                className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 mt-3.5 pr-1"
              >
                {filteredAds.length === 0 ? (
                  <div className="bg-white rounded-[18px] p-6 text-center text-[15px] text-[#555555]">
                    {adsList.length === 0
                      ? 'Esta emisión no tiene anuncios detectados.'
                      : 'No hay anuncios con ese filtro.'}
                  </div>
                ) : (
                  filteredAds.map((ad) => {
                    const isSelected = selectedAd?.id === ad.id;
                    const audience = getAudienceAtSecond(
                      ad.start_sec,
                      Number(ad.clock_offset_sec || 0)
                    );
                    const isEditing = editingBrandAdId === ad.id;

                    return (
                      <div
                        key={ad.id}
                        ref={isSelected ? selectedItemRef : undefined}
                        role="button"
                        tabIndex={0}
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={(e) => {
                          const target = e.target as HTMLElement | null;
                          if (target?.closest('button, input, a')) return;
                          handleSelectAd(ad, true);
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectAd(ad, true);
                          }
                        }}
                        className={`w-full rounded-[18px] px-4 py-3.5 border-2 transition-colors cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E0E0E] ${
                          isSelected
                            ? 'bg-[#FFF1E8] border-[#CC4700]'
                            : 'bg-white border-transparent hover:bg-[#FAF7F3] hover:border-[#E4E0DA]'
                        }`}
                      >
                        <div className="grid grid-cols-[78px_minmax(0,1fr)_auto] gap-3 items-center">
                          {/* Time Column */}
                          <span>
                            <span
                              className={`flex items-center gap-1.5 text-[20px] sm:text-[22px] font-bold leading-none tabular-nums ${
                                isSelected ? 'text-[#B33F00]' : 'text-[#111111]'
                              }`}
                            >
                              <svg
                                width="10"
                                height="10"
                                viewBox="0 0 10 10"
                                aria-hidden="true"
                                className="flex-none"
                              >
                                <path d="M1 0l9 5-9 5z" fill="currentColor" />
                              </svg>
                              <span>
                                {audience.shortClockLabel || formatOffsetTime(ad.start_sec)}
                              </span>
                            </span>
                            <span className="block text-[12px] text-[#555555] mt-1.5 tabular-nums">
                              min {formatOffsetTime(ad.start_sec)}
                            </span>
                          </span>

                          {/* Brand & Type Column */}
                          <span className="flex flex-col gap-1.5 items-start min-w-0">
                            {isEditing ? (
                              <div
                                className="flex items-center gap-1 w-full"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="text"
                                  value={editingBrandValue}
                                  onChange={(e) => setEditingBrandValue(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      const trimmed = editingBrandValue.trim();
                                      setEditingBrandAdId(null);
                                      if (trimmed && trimmed !== ad.brand) {
                                        handleRenameAdBrand(ad.id, trimmed);
                                      }
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingBrandAdId(null);
                                    }
                                  }}
                                  autoFocus
                                  maxLength={120}
                                  aria-label="Editar nombre de marca"
                                  className="min-w-0 flex-1 text-[14px] font-semibold px-2 py-0.5 rounded-lg border border-[#0E0E0E] bg-white text-[#111111] outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const trimmed = editingBrandValue.trim();
                                    setEditingBrandAdId(null);
                                    if (trimmed && trimmed !== ad.brand) {
                                      handleRenameAdBrand(ad.id, trimmed);
                                    }
                                  }}
                                  className="p-1 rounded-md bg-[#0E0E0E] text-white cursor-pointer"
                                  title="Guardar nombre"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingBrandAdId(null)}
                                  className="p-1 rounded-md border border-[#E4E0DA] bg-white text-[#111111] cursor-pointer"
                                  title="Cancelar"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <span className="flex items-center gap-1.5 max-w-full">
                                <b className="text-[19px] sm:text-[21px] font-bold leading-[1.15] tracking-[-0.01em] text-[#111111] truncate">
                                  {ad.brand}
                                </b>
                                {isAdminMode && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setEditingBrandAdId(ad.id);
                                      setEditingBrandValue(ad.brand || '');
                                    }}
                                    title="Editar nombre de marca"
                                    aria-label={`Editar marca ${ad.brand}`}
                                    className="p-1 rounded-full text-[#777777] hover:text-[#111111] hover:bg-black/5 cursor-pointer shrink-0"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                )}
                              </span>
                            )}

                            <span className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-block rounded-full text-[11px] font-medium px-2 py-0.5 ${getAdTypePillClasses(
                                  ad.ad_type
                                )}`}
                              >
                                {ad.ad_type}
                              </span>
                              {(ad.source === 'video_frames' ||
                                String(ad.id || '').startsWith('frame-')) && (
                                <span
                                  className="inline-flex items-center gap-1 rounded-full text-[10px] font-semibold px-2 py-0.5 bg-[#0E0E0E] text-white"
                                  title="Detectado visualmente en frames del video"
                                >
                                  <Film className="w-2.5 h-2.5" />
                                  <span>En pantalla</span>
                                </span>
                              )}
                            </span>
                          </span>

                          {/* Viewers Column */}
                          <span className="text-right shrink-0">
                            <span className="block text-[24px] sm:text-[28px] font-bold leading-none tracking-[-0.01em] text-[#111111] tabular-nums">
                              {audience.viewers !== null && audience.viewers !== undefined
                                ? formatNumber(audience.viewers)
                                : '—'}
                            </span>
                            <span className="block text-[12px] text-[#555555] mt-1">
                              espectadores
                            </span>
                          </span>
                        </div>

                        {/* PER-AD ADMIN CONTROLS (only when admin token is active) */}
                        {isAdminMode && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="mt-2.5 pt-2.5 border-t border-[#E4E0DA] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
                          >
                            {/* Timestamp nudge (-10s/-1s/+1s/+10s) */}
                            <div className="inline-flex items-center gap-1">
                              <span className="text-[#666666] font-sans font-medium mr-0.5">
                                Video:
                              </span>
                              {[-10, -1, 1, 10].map((d) => (
                                <button
                                  key={d}
                                  type="button"
                                  onClick={() => handleAdjustAdTimestamp(ad.id, d)}
                                  className="px-1.5 py-0.5 rounded-md border border-[#E4E0DA] bg-white hover:bg-[#FFF1E8] hover:text-[#B33F00] text-[#111111] font-semibold cursor-pointer"
                                  title={`${d > 0 ? 'Adelantar' : 'Atrasar'} ${Math.abs(d)}s este anuncio`}
                                >
                                  {d > 0 ? `+${d}s` : `${d}s`}
                                </button>
                              ))}
                            </div>

                            {/* Clock offset nudge (-1h/-1m/-10s/+10s/+1m/+1h) */}
                            <div className="inline-flex items-center gap-1">
                              <span className="text-[#666666] font-sans font-medium mr-0.5">
                                Hora:
                              </span>
                              {[
                                { d: -3600, l: '-1h' },
                                { d: -60, l: '-1m' },
                                { d: 60, l: '+1m' },
                                { d: 3600, l: '+1h' },
                              ].map((b) => (
                                <button
                                  key={b.l}
                                  type="button"
                                  onClick={() => handleAdjustAdClockOffset(ad.id, b.d)}
                                  className="px-1.5 py-0.5 rounded-md border border-[#E4E0DA] bg-white hover:bg-[#FFF1E8] hover:text-[#B33F00] text-[#111111] font-semibold cursor-pointer"
                                  title={`Ajustar hora real de este anuncio (${b.l})`}
                                >
                                  {b.l}
                                </button>
                              ))}
                              {Number(ad.clock_offset_sec || 0) !== 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleAdjustAdClockOffset(ad.id, null)}
                                  className="px-1.5 py-0.5 rounded-md border border-[#E4E0DA] bg-[#F1EEE9] text-[#111111] font-semibold cursor-pointer"
                                  title="Resetear offset horario de este anuncio"
                                >
                                  0
                                </button>
                              )}
                            </div>

                            {/* Delete single ad */}
                            <div>
                              {confirmDeleteAdId === ad.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteAdId(null);
                                      handleDeleteSingleAd(ad.id);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#B42318] text-white font-sans font-semibold cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>Borrar</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteAdId(null)}
                                    className="p-0.5 rounded-full border border-[#E4E0DA] bg-white text-[#111111] cursor-pointer"
                                    title="Cancelar"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteAdId(ad.id)}
                                  title="Borrar este anuncio"
                                  aria-label={`Borrar anuncio ${ad.brand}`}
                                  className="p-1 rounded-full border border-[#E4E0DA] bg-white hover:bg-[#FEF2F2] hover:text-[#B42318] text-[#666666] cursor-pointer transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          </main>
        )}
      </div>

      <YouTubeSignInModal
        isOpen={showYouTubeAuthModal}
        onClose={() => setShowYouTubeAuthModal(false)}
        testVideoId={videoId}
      />
    </div>
  );
};
