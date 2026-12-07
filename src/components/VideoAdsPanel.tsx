import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Megaphone,
  RefreshCw,
  Play,
  ExternalLink,
  Clock,
  Users,
  Tag,
  AlertCircle,
  Sparkles,
  CheckCircle2,
  Pencil,
  Check,
  X,
  Trash2,
  Square,
  ScanSearch,
  Film,
  Youtube,
} from 'lucide-react';
import { motion } from 'motion/react';
import { formatNumber } from '../data/mockData';
import { YouTubeSignInModal } from './YouTubeSignInModal';

function estimateTwoLineBrandCount(
  brandCounts: Array<[string, number]>,
  totalAds: number,
  availableWidth: number
): number {
  if (brandCounts.length <= 1) return brandCounts.length;
  const width = Math.max(260, availableWidth || 480);
  const GAP = 6;
  const estimateBtnWidth = (label: string) => Math.ceil(label.length * 6.9 + 24);
  const todasWidth = estimateBtnWidth(`Todas (${totalAds})`);

  // 1. Check if all brands fit in 2 lines without needing a "Ver más" button
  let line = 1;
  let lineUsed = todasWidth;
  let allFit = true;
  for (const [brand, count] of brandCounts) {
    const w = estimateBtnWidth(`${brand} (${count})`);
    if (lineUsed + GAP + w <= width) {
      lineUsed += GAP + w;
    } else if (line === 1) {
      line = 2;
      lineUsed = w;
    } else {
      allFit = false;
      break;
    }
  }
  if (allFit) return brandCounts.length;

  // 2. Simulate 2 lines reserving space at the end of line 2 for the "Ver más" button
  const verMasReserve = estimateBtnWidth('Ver más (+99)') + GAP;
  line = 1;
  lineUsed = todasWidth;
  let fitCount = 0;

  for (const [brand, count] of brandCounts) {
    const w = estimateBtnWidth(`${brand} (${count})`);
    const maxLineWidth = line === 2 ? Math.max(110, width - verMasReserve) : width;
    if (lineUsed + GAP + w <= maxLineWidth) {
      lineUsed += GAP + w;
      fitCount++;
    } else if (line === 1) {
      line = 2;
      const line2Max = Math.max(110, width - verMasReserve);
      if (w <= line2Max) {
        lineUsed = w;
        fitCount++;
      } else {
        break;
      }
    } else {
      break;
    }
  }

  return Math.max(1, fitCount);
}

export interface DetectedAdItem {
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

export interface VideoAdsAnalysis {
  video_id: string;
  total_ads: number;
  unique_brands: string[];
  total_ad_seconds: number;
  caption_cues_analyzed: number;
  ads: DetectedAdItem[];
  engine: 'openai' | 'gemini' | 'heuristic';
  model?: string;
  cached?: boolean;
  clock_offset_sec?: number;
  timestamp_offset_sec?: number;
  analyzed_at: string;
}

export interface AdAudienceSnapshot {
  clockTimeLabel: string | null;
  viewers: number | null;
  isInterpolated: boolean;
  clampedEdge?: 'before' | 'after' | null;
  clampedLabel?: string;
  rangeStartLabel?: string;
  rangeEndLabel?: string;
}

interface VideoAdsPanelProps {
  videoId: string;
  analysis: VideoAdsAnalysis | null;
  loading: boolean;
  error: string | null;
  activeTimeSec?: number;
  onAnalyze: (force?: boolean) => void;
  onAnalyzeFrames?: () => void;
  frameAnalyzing?: boolean;
  frameNotice?: string | null;
  onStopAnalyze?: () => void;
  onSeekToSecond?: (sec: number) => void;
  getAudienceAtSecond?: (sec: number, extraClockOffsetSec?: number) => AdAudienceSnapshot | null;
  variant?: 'dark' | 'light';
  hideReanalyze?: boolean;
  standalone?: boolean;
  scrollableSidePanel?: boolean;
  scrollableStandalone?: boolean;
  onAdjustAdTimestamp?: (adId: string, deltaSec: number) => void;
  onAdjustAdClockOffset?: (adId: string, deltaSec: number | null) => void;
  globalClockOffsetSec?: number;
  onAdjustGlobalClockOffset?: (deltaSec: number | null) => void;
  globalTimestampOffsetSec?: number;
  onAdjustGlobalTimestampOffset?: (deltaSec: number | null) => void;
  onRenameAdBrand?: (adId: string, newBrand: string) => void;
  onDeleteSingleAd?: (adId: string) => void;
  onDeleteAds?: () => void;
  deletingAds?: boolean;
  initialBrand?: string;
  isVideoPlaying?: boolean;
}

function normalizeAdBrandText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function findFirstMatchingAdId(ads: DetectedAdItem[] | undefined | null, query?: string): string | null {
  const normQuery = normalizeAdBrandText(query || '');
  if (!normQuery || !Array.isArray(ads) || ads.length === 0) return null;

  const pickEarliestId = (matches: DetectedAdItem[]) => {
    if (matches.length === 0) return null;
    return [...matches].sort((a, b) => a.start_sec - b.start_sec)[0].id;
  };

  const exact = pickEarliestId(ads.filter((a) => normalizeAdBrandText(a.brand) === normQuery));
  if (exact) return exact;
  const startsWith = pickEarliestId(
    ads.filter((a) => normalizeAdBrandText(a.brand).startsWith(normQuery))
  );
  if (startsWith) return startsWith;
  return pickEarliestId(ads.filter((a) => normalizeAdBrandText(a.brand).includes(normQuery)));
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

function formatTotalDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec || 0));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export const VideoAdsPanel: React.FC<VideoAdsPanelProps> = ({
  videoId,
  analysis,
  loading,
  error,
  activeTimeSec,
  onAnalyze,
  onAnalyzeFrames,
  frameAnalyzing = false,
  frameNotice = null,
  onStopAnalyze,
  onSeekToSecond,
  getAudienceAtSecond,
  variant = 'light',
  hideReanalyze = false,
  standalone = false,
  scrollableSidePanel = false,
  scrollableStandalone = false,
  onAdjustAdTimestamp,
  onAdjustAdClockOffset,
  globalClockOffsetSec,
  onAdjustGlobalClockOffset,
  globalTimestampOffsetSec,
  onAdjustGlobalTimestampOffset,
  onRenameAdBrand,
  onDeleteSingleAd,
  onDeleteAds,
  deletingAds = false,
  initialBrand,
  isVideoPlaying = false,
}) => {
  const [selectedBrand, setSelectedBrand] = useState<string>('ALL');
  const [showAllBrandTags, setShowAllBrandTags] = useState<boolean>(false);
  const [brandRowWidth, setBrandRowWidth] = useState<number>(480);
  const [collapsedBrandLimit, setCollapsedBrandLimit] = useState<number>(6);
  const [hasUserTriggeredSeek, setHasUserTriggeredSeek] = useState<boolean>(false);
  const brandTagsContainerRef = useRef<HTMLDivElement | null>(null);
  const adsListContainerRef = useRef<HTMLDivElement | null>(null);
  const initialMatchedAdRef = useRef<HTMLDivElement | null>(null);
  const scrolledInitialBrandKeyRef = useRef<string>('');
  const [editingBrandAdId, setEditingBrandAdId] = useState<string | null>(null);
  const [editingBrandValue, setEditingBrandValue] = useState<string>('');
  const [confirmingDelete, setConfirmingDelete] = useState<boolean>(false);
  const [confirmDeleteAdId, setConfirmDeleteAdId] = useState<string | null>(null);
  const [showYouTubeAuthModal, setShowYouTubeAuthModal] = useState<boolean>(false);
  const isDark = variant === 'dark';
  const isScrollableLight = !isDark && (scrollableSidePanel || scrollableStandalone);
  const needsYouTubeAuthHint = Boolean(
    error && /youtube|iniciar sesión|bot|stream|cookies|YOUTUBE_PROXY_URL/i.test(error)
  );

  useEffect(() => {
    setShowAllBrandTags(false);
    setHasUserTriggeredSeek(false);
    scrolledInitialBrandKeyRef.current = '';
  }, [videoId, initialBrand]);

  const brandCounts = useMemo(() => {
    if (!analysis?.ads) return [];
    const map = new Map<string, number>();
    for (const ad of analysis.ads) {
      map.set(ad.brand, (map.get(ad.brand) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [analysis]);

  const initialMatchedAdId = useMemo(
    () => findFirstMatchingAdId(analysis?.ads, initialBrand),
    [analysis?.ads, initialBrand]
  );

  useEffect(() => {
    const trimmed = (initialBrand || '').trim();
    if (!trimmed || !initialMatchedAdId) return;
    const scrollKey = `${videoId}::${trimmed}::${initialMatchedAdId}`;
    if (scrolledInitialBrandKeyRef.current === scrollKey) return;
    scrolledInitialBrandKeyRef.current = scrollKey;

    const timer = window.setTimeout(() => {
      const container = adsListContainerRef.current;
      const target = initialMatchedAdRef.current;
      if (!target) return;
      if (container && container.scrollHeight > container.clientHeight) {
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const nextTop =
          container.scrollTop +
          (targetRect.top - containerRect.top) -
          Math.max(0, (container.clientHeight - targetRect.height) / 3);
        container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [initialBrand, initialMatchedAdId, videoId]);

  const effectiveSelectedBrand = useMemo(() => {
    if (selectedBrand === 'ALL') return 'ALL';
    return brandCounts.some(([b]) => b === selectedBrand) ? selectedBrand : 'ALL';
  }, [selectedBrand, brandCounts]);

  useEffect(() => {
    const el = brandTagsContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) {
        setBrandRowWidth((prev) => (Math.abs(prev - w) > 4 ? w : prev));
      }
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(el);
      return () => observer.disconnect();
    }
  }, [brandCounts.length]);

  useEffect(() => {
    const estimated = estimateTwoLineBrandCount(
      brandCounts,
      analysis?.total_ads || 0,
      brandRowWidth
    );
    setCollapsedBrandLimit(estimated);
  }, [brandCounts, analysis?.total_ads, brandRowWidth]);

  // Enforce strictly <= 2 rows in the DOM when collapsed so tags + "Ver más" never wrap to a 3rd line
  useLayoutEffect(() => {
    if (showAllBrandTags) return;
    const container = brandTagsContainerRef.current;
    if (!container) return;
    const children = Array.from(container.children) as HTMLElement[];
    if (children.length <= 2) return;
    const rowTops = new Set<number>();
    for (const child of children) {
      rowTops.add(Math.round(child.offsetTop / 6));
    }
    if (rowTops.size > 2 && collapsedBrandLimit > 1) {
      setCollapsedBrandLimit((prev) => Math.max(1, prev - 1));
    }
  }, [showAllBrandTags, collapsedBrandLimit, brandCounts, brandRowWidth, effectiveSelectedBrand]);

  const visibleBrandCounts = useMemo(() => {
    if (showAllBrandTags || collapsedBrandLimit >= brandCounts.length) {
      return brandCounts;
    }
    const sliced = brandCounts.slice(0, collapsedBrandLimit);
    if (
      effectiveSelectedBrand !== 'ALL' &&
      !sliced.some(([b]) => b === effectiveSelectedBrand)
    ) {
      const selectedEntry = brandCounts.find(([b]) => b === effectiveSelectedBrand);
      if (selectedEntry && sliced.length > 0) {
        return [...sliced.slice(0, Math.max(0, sliced.length - 1)), selectedEntry];
      }
    }
    return sliced;
  }, [showAllBrandTags, collapsedBrandLimit, brandCounts, effectiveSelectedBrand]);

  const hiddenBrandTagsCount = Math.max(0, brandCounts.length - visibleBrandCounts.length);

  const filteredAds = useMemo(() => {
    if (!analysis?.ads) return [];
    if (effectiveSelectedBrand === 'ALL') return analysis.ads;
    return analysis.ads.filter((a) => a.brand === effectiveSelectedBrand);
  }, [analysis, effectiveSelectedBrand]);

  const startEditingBrand = (ad: DetectedAdItem) => {
    setEditingBrandAdId(ad.id);
    setEditingBrandValue(ad.brand || '');
  };

  const commitEditingBrand = (ad: DetectedAdItem) => {
    const trimmed = editingBrandValue.trim();
    setEditingBrandAdId(null);
    if (trimmed && trimmed !== ad.brand && onRenameAdBrand) {
      if (selectedBrand === ad.brand) {
        setSelectedBrand(trimmed);
      }
      onRenameAdBrand(ad.id, trimmed);
    }
  };

  const cancelEditingBrand = () => {
    setEditingBrandAdId(null);
    setEditingBrandValue('');
  };

  const getAdTypeStyle = (adType: DetectedAdItem['ad_type']) => {
    if (isDark) {
      switch (adType) {
        case 'Banner / Zócalo':
          return 'bg-indigo-500/20 text-indigo-200 border-indigo-400/30';
        case 'Spot / Tanda':
          return 'bg-purple-500/20 text-purple-200 border-purple-400/30';
        case 'Auspicio':
          return 'bg-emerald-500/20 text-emerald-200 border-emerald-400/30';
        case 'Mención / Chivo':
          return 'bg-sky-500/20 text-sky-200 border-sky-400/30';
        default:
          return 'bg-amber-500/20 text-amber-200 border-amber-400/30';
      }
    }
    switch (adType) {
      case 'Banner / Zócalo':
        return 'bg-indigo-100 text-indigo-800 border-indigo-200';
      case 'Spot / Tanda':
        return 'bg-purple-100 text-purple-800 border-purple-200';
      case 'Auspicio':
        return 'bg-emerald-100 text-emerald-800 border-emerald-200';
      case 'Mención / Chivo':
        return 'bg-sky-100 text-sky-800 border-sky-200';
      default:
        return 'bg-amber-100 text-amber-800 border-amber-200';
    }
  };

  // Loading state (full screen only when no existing ads list is displayed yet)
  if (loading || (frameAnalyzing && !analysis)) {
    return (
      <div
        className={`px-4 py-8 flex flex-col items-center justify-center text-center gap-3 ${
          isDark ? 'bg-gray-950 text-gray-300 border-t border-white/10' : 'bg-white text-gray-600'
        }`}
      >
        <RefreshCw className={`w-6 h-6 animate-spin ${isDark ? 'text-amber-400' : 'text-amber-600'}`} />
        <div className="space-y-1">
          <p className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>
            {frameAnalyzing
              ? 'Analizando frames de video para detectar banners y zócalos...'
              : 'Analizando subtítulos para detectar anuncios y PNTs...'}
          </p>
          <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
            {frameAnalyzing
              ? 'Inspeccionando cuadros de video en busca de zócalos inferiores, placas y banners comerciales en pantalla.'
              : 'Escaneando menciones comerciales, auspicios, tandas y códigos promocionales en el transcript de YouTube.'}
          </p>
        </div>
        {onStopAnalyze && (
          <button
            type="button"
            onClick={onStopAnalyze}
            className={`mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
              isDark
                ? 'bg-rose-950/70 hover:bg-rose-900 text-rose-200 border-rose-500/40'
                : 'bg-red-50 hover:bg-red-100 text-red-700 border-red-300'
            }`}
            title="Detener el análisis de anuncios en curso"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Detener análisis</span>
          </button>
        )}
      </div>
    );
  }

  // Error state (full screen only when no existing ads analysis is loaded)
  if (error && !analysis) {
    return (
      <>
        <div
          className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            isDark
              ? 'bg-gray-950 border-t border-white/10 text-rose-200'
              : 'bg-rose-50/60 border border-rose-200 rounded-xl m-4 text-rose-800'
          }`}
        >
          <div className="flex items-start gap-2.5 text-xs sm:text-sm">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
            <span>{error}</span>
          </div>
          {!hideReanalyze && (
            <div className="flex items-center gap-2 flex-wrap shrink-0">
              {needsYouTubeAuthHint && (
                <button
                  type="button"
                  onClick={() => setShowYouTubeAuthModal(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer transition-colors bg-red-600 hover:bg-red-700 text-white"
                >
                  <Youtube className="w-3.5 h-3.5" />
                  <span>Conectar YouTube</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onAnalyze(true)}
                className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg cursor-pointer transition-colors ${
                  isDark
                    ? 'bg-gray-800 hover:bg-gray-700 text-white border border-gray-700'
                    : 'bg-white hover:bg-rose-100 text-rose-700 border border-rose-300'
                }`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
              {onAnalyzeFrames && (
                <button
                  type="button"
                  onClick={onAnalyzeFrames}
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg cursor-pointer transition-colors ${
                    isDark
                      ? 'bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-400/40'
                      : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-300'
                  }`}
                >
                  <ScanSearch className="w-3.5 h-3.5" />
                  <span>Analizar frames</span>
                </button>
              )}
            </div>
          )}
        </div>
        <YouTubeSignInModal
          isOpen={showYouTubeAuthModal}
          onClose={() => setShowYouTubeAuthModal(false)}
          testVideoId={videoId}
        />
      </>
    );
  }

  // Initial empty (not yet analyzed) state
  if (!analysis) {
    return (
      <div
        className={`px-4 py-8 flex flex-col items-center justify-center text-center gap-3 ${
          isDark ? 'bg-gray-950 text-gray-300 border-t border-white/10' : 'bg-white text-gray-600'
        }`}
      >
        <div
          className={`w-10 h-10 rounded-xl flex items-center justify-center ${
            isDark ? 'bg-amber-500/15 text-amber-400' : 'bg-amber-100 text-amber-700'
          }`}
        >
          <Megaphone className="w-5 h-5" />
        </div>
        <div className="space-y-1 max-w-md">
          <p className={`text-sm font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}>
            Detector de Anuncios y PNTs
          </p>
          <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
            {hideReanalyze
              ? 'Esta emisión todavía no cuenta con una medición de anuncios.'
              : 'Detecta automáticamente marcas, auspicios, PNTs y tandas comerciales a partir de los subtítulos sincronizados de YouTube.'}
          </p>
        </div>
        {!hideReanalyze && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => onAnalyze(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold bg-amber-500 hover:bg-amber-600 text-gray-950 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Analizar anuncios ahora</span>
            </button>
            {onAnalyzeFrames && (
              <button
                type="button"
                onClick={onAnalyzeFrames}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  isDark
                    ? 'bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border-indigo-400/40'
                    : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-300'
                }`}
                title="Analizar frames de video buscando zócalos y banners en pantalla"
              >
                <ScanSearch className="w-3.5 h-3.5" />
                <span>Analizar banners (video)</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={
        isDark
          ? 'bg-gray-950 border-t border-white/10 text-gray-200'
          : scrollableSidePanel
          ? 'bg-white text-black p-4 sm:p-5 flex flex-col max-h-[560px] lg:max-h-[calc(100vh-140px)]'
          : scrollableStandalone
          ? 'bg-white text-black p-5 sm:p-6 flex flex-col max-h-[640px] lg:max-h-[min(740px,75vh)]'
          : standalone
          ? 'bg-white text-black p-5 sm:p-6 space-y-4'
          : 'flex-1 overflow-y-auto bg-white text-black p-4 sm:p-5 space-y-4'
      }
    >
      {/* Header Summary Bar */}
      <div
        className={
          isDark
            ? 'px-3.5 py-2.5 bg-gray-900/70 border-b border-white/10 flex flex-wrap items-center justify-between gap-2'
            : scrollableSidePanel
            ? 'pb-3 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 bg-white shrink-0'
            : scrollableStandalone
            ? 'pb-3.5 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 bg-white shrink-0'
            : 'pb-3.5 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 bg-white'
        }
      >
        <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm">
          <span
            className={`inline-flex items-center gap-1.5 font-bold ${
              isDark ? 'text-amber-300' : 'text-black'
            }`}
          >
            <Megaphone className={`w-4 h-4 ${isDark ? '' : 'text-amber-600'}`} />
            <span>
              {analysis.total_ads}{' '}
              {analysis.total_ads === 1 ? 'anuncio detectado' : 'anuncios detectados'}
            </span>
          </span>

          <span className={isDark ? 'text-gray-600' : 'text-gray-300'}>|</span>

          <span className={isDark ? 'text-gray-300' : 'text-black'}>
            <strong className={isDark ? 'text-white' : 'text-black font-bold'}>
              {analysis.unique_brands.length}
            </strong>{' '}
            {analysis.unique_brands.length === 1 ? 'marca' : 'marcas'}
          </span>

          {analysis.total_ad_seconds > 0 && (
            <>
              <span className={isDark ? 'text-gray-600' : 'text-gray-300'}>|</span>
              <span className={isDark ? 'text-gray-300' : 'text-black'}>
                Pauta aprox:{' '}
                <strong className={isDark ? 'text-white' : 'text-black font-bold'}>
                  {formatTotalDuration(analysis.total_ad_seconds)}
                </strong>
              </span>
            </>
          )}

          {analysis.engine === 'heuristic' && !hideReanalyze && (
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                isDark
                  ? 'bg-gray-800 text-gray-400 border border-gray-700'
                  : 'bg-gray-100 text-black'
              }`}
              title="Análisis rápido por reglas sobre los subtítulos de YouTube"
            >
              Modo rápido
            </span>
          )}
        </div>

        {(!hideReanalyze || onDeleteAds) && (
          <div className="flex items-center gap-2 flex-wrap">
            {!hideReanalyze && onAnalyzeFrames && (
              <button
                type="button"
                onClick={() => {
                  setConfirmingDelete(false);
                  onAnalyzeFrames();
                }}
                disabled={deletingAds || frameAnalyzing}
                className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded border transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                  isDark
                    ? 'bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border-indigo-400/40'
                    : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-300'
                }`}
                title="Analizar frames del video para detectar banners / zócalos en pantalla y sumarlos a la lista sin borrar los anuncios del transcript"
              >
                {frameAnalyzing ? (
                  <RefreshCw className="w-3 h-3 animate-spin" />
                ) : (
                  <ScanSearch className="w-3 h-3" />
                )}
                <span>{frameAnalyzing ? 'Analizando frames...' : 'Analizar banners (video)'}</span>
              </button>
            )}

            {!hideReanalyze && (
              <button
                type="button"
                onClick={() => {
                  setConfirmingDelete(false);
                  onAnalyze(true);
                }}
                disabled={deletingAds || frameAnalyzing}
                className={`inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded border transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                  isDark
                    ? 'bg-gray-800 hover:bg-gray-700 text-gray-200 border-gray-700'
                    : 'bg-white hover:bg-gray-100 text-black border-gray-300'
                }`}
                title="Volver a analizar los subtítulos completos"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Re-analizar</span>
              </button>
            )}

            {onDeleteAds && (
              confirmingDelete ? (
                <div className="inline-flex items-center gap-1.5 text-[11px]">
                  <span className={isDark ? 'text-rose-300 font-semibold' : 'text-red-700 font-semibold'}>
                    ¿Borrar de /brands?
                  </span>
                  <button
                    type="button"
                    disabled={deletingAds}
                    onClick={() => {
                      setConfirmingDelete(false);
                      onDeleteAds();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded font-bold bg-red-600 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{deletingAds ? 'Borrando...' : 'Sí, borrar'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={deletingAds}
                    onClick={() => setConfirmingDelete(false)}
                    className={`px-2 py-1 rounded border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      isDark
                        ? 'bg-gray-800 text-gray-300 border-gray-700 hover:text-white'
                        : 'bg-white text-black border-gray-300 hover:bg-gray-100'
                    }`}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={deletingAds}
                  onClick={() => setConfirmingDelete(true)}
                  className={`inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded border transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                    isDark
                      ? 'bg-gray-900 hover:bg-rose-950/60 text-rose-300 border-rose-500/30'
                      : 'bg-white hover:bg-red-50 text-red-700 border-red-200 hover:border-red-300'
                  }`}
                  title="Borrar esta medición de anuncios para que deje de aparecer en /brands"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Borrar medición</span>
                </button>
              )
            )}
          </div>
        )}
      </div>

      {/* General Clock & Timestamp Offset Adjustment Bars (only visible when admin token is active) */}
      {(onAdjustGlobalClockOffset || onAdjustGlobalTimestampOffset) && (() => {
        const effectiveGlobalOffset = Math.round(
          Number(globalClockOffsetSec ?? analysis?.clock_offset_sec ?? 0) || 0
        );
        const effectiveTimestampOffset = Math.round(
          Number(globalTimestampOffsetSec ?? analysis?.timestamp_offset_sec ?? 0) || 0
        );
        return (
          <div
            className={`px-3.5 py-2 flex flex-col gap-2 text-xs shrink-0 ${
              isDark
                ? 'bg-gray-900/50 border-b border-white/10 text-gray-200'
                : isScrollableLight
                ? 'mt-3 px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-gray-800'
                : 'px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-gray-800'
            }`}
          >
            {onAdjustGlobalClockOffset && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold whitespace-nowrap">
                    <Clock className={`w-3.5 h-3.5 shrink-0 ${isDark ? 'text-amber-400' : 'text-blue-600'}`} />
                    <span>Offset general de horario:</span>
                  </span>
                  <span
                    className={`font-mono text-[11px] font-bold px-1.5 py-0.5 rounded border tabular-nums min-w-[52px] text-center ${
                      effectiveGlobalOffset !== 0
                        ? isDark
                          ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                          : 'bg-blue-50 text-blue-700 border-blue-200'
                        : isDark
                        ? 'bg-gray-800 text-gray-300 border-gray-700'
                        : 'bg-white text-gray-700 border-gray-300'
                    }`}
                    title="Desfase global aplicado a la hora real y audiencia de todos los PNTs"
                  >
                    {formatSignedOffset(effectiveGlobalOffset)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <div
                    className={`inline-flex items-center rounded border overflow-hidden font-mono text-[11px] font-semibold ${
                      isDark ? 'bg-black/50 border-white/15' : 'bg-white border-gray-300'
                    }`}
                    title="Ajustar el horario real y audiencia general de toda la emisión"
                  >
                    {[
                      { delta: -3600, label: '-1h', title: 'Restar 1 hora al horario general' },
                      { delta: -60, label: '-1m', title: 'Restar 1 minuto al horario general' },
                      { delta: -10, label: '-10s', title: 'Restar 10 segundos al horario general' },
                      { delta: 10, label: '+10s', title: 'Sumar 10 segundos al horario general' },
                      { delta: 60, label: '+1m', title: 'Sumar 1 minuto al horario general' },
                      { delta: 3600, label: '+1h', title: 'Sumar 1 hora al horario general' },
                    ].map((btn, idx) => (
                      <button
                        key={btn.label}
                        type="button"
                        onClick={() => onAdjustGlobalClockOffset(btn.delta)}
                        className={`px-2 py-1 transition-colors cursor-pointer whitespace-nowrap ${
                          idx > 0
                            ? isDark
                              ? 'border-l border-white/10'
                              : 'border-l border-gray-200'
                            : ''
                        } ${
                          isDark
                            ? 'text-gray-300 hover:text-white hover:bg-white/10'
                            : 'text-gray-800 hover:bg-gray-100'
                        }`}
                        title={btn.title}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={effectiveGlobalOffset === 0}
                    onClick={() => onAdjustGlobalClockOffset(null)}
                    className={`font-mono text-[11px] font-semibold w-[54px] text-center py-1 rounded border transition-colors whitespace-nowrap shrink-0 ${
                      effectiveGlobalOffset === 0
                        ? isDark
                          ? 'bg-gray-900 text-gray-600 border-gray-800 cursor-default'
                          : 'bg-gray-100 text-gray-400 border-gray-200 cursor-default'
                        : isDark
                        ? 'bg-gray-800 hover:bg-gray-700 text-gray-200 border-gray-700 cursor-pointer'
                        : 'bg-white hover:bg-gray-100 text-gray-700 border-gray-300 cursor-pointer'
                    }`}
                    title="Restablecer offset general de horario a 0s"
                  >
                    Reset
                  </button>
                </div>
              </div>
            )}

            {onAdjustGlobalTimestampOffset && (
              <div
                className={`flex flex-wrap items-center justify-between gap-2 ${
                  onAdjustGlobalClockOffset
                    ? isDark
                      ? 'pt-2 border-t border-white/10'
                      : 'pt-2 border-t border-gray-200'
                    : ''
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold whitespace-nowrap">
                    <Play className={`w-3.5 h-3.5 fill-current shrink-0 ${isDark ? 'text-red-400' : 'text-red-600'}`} />
                    <span>Offset general de timestamps:</span>
                  </span>
                  <span
                    className={`font-mono text-[11px] font-bold px-1.5 py-0.5 rounded border tabular-nums min-w-[52px] text-center ${
                      effectiveTimestampOffset !== 0
                        ? isDark
                          ? 'bg-red-500/20 text-red-200 border-red-400/40'
                          : 'bg-red-50 text-red-700 border-red-200'
                        : isDark
                        ? 'bg-gray-800 text-gray-300 border-gray-700'
                        : 'bg-white text-gray-700 border-gray-300'
                    }`}
                    title="Desfase acumulado aplicado al timestamp de reproducción de todos los PNTs"
                  >
                    {formatSignedOffset(effectiveTimestampOffset)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <div
                    className={`inline-flex items-center rounded border overflow-hidden font-mono text-[11px] font-semibold ${
                      isDark ? 'bg-black/50 border-white/15' : 'bg-white border-gray-300'
                    }`}
                    title="Desplazar el timestamp del video (reproducción) de todos los PNTs a la vez"
                  >
                    {[
                      { delta: -3600, label: '-1h', title: 'Retroceder todos los timestamps 1 hora' },
                      { delta: -60, label: '-1m', title: 'Retroceder todos los timestamps 1 minuto' },
                      { delta: -10, label: '-10s', title: 'Retroceder todos los timestamps 10 segundos' },
                      { delta: -1, label: '-1s', title: 'Retroceder todos los timestamps 1 segundo' },
                      { delta: 1, label: '+1s', title: 'Adelantar todos los timestamps 1 segundo' },
                      { delta: 10, label: '+10s', title: 'Adelantar todos los timestamps 10 segundos' },
                      { delta: 60, label: '+1m', title: 'Adelantar todos los timestamps 1 minuto' },
                      { delta: 3600, label: '+1h', title: 'Adelantar todos los timestamps 1 hora' },
                    ].map((btn, idx) => (
                      <button
                        key={btn.label}
                        type="button"
                        onClick={() => onAdjustGlobalTimestampOffset(btn.delta)}
                        className={`px-1.5 sm:px-2 py-1 transition-colors cursor-pointer whitespace-nowrap ${
                          idx > 0
                            ? isDark
                              ? 'border-l border-white/10'
                              : 'border-l border-gray-200'
                            : ''
                        } ${
                          isDark
                            ? 'text-gray-300 hover:text-white hover:bg-white/10'
                            : 'text-gray-800 hover:bg-gray-100'
                        }`}
                        title={btn.title}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={effectiveTimestampOffset === 0}
                    onClick={() => onAdjustGlobalTimestampOffset(null)}
                    className={`font-mono text-[11px] font-semibold w-[54px] text-center py-1 rounded border transition-colors whitespace-nowrap shrink-0 ${
                      effectiveTimestampOffset === 0
                        ? isDark
                          ? 'bg-gray-900 text-gray-600 border-gray-800 cursor-default'
                          : 'bg-gray-100 text-gray-400 border-gray-200 cursor-default'
                        : isDark
                        ? 'bg-gray-800 hover:bg-gray-700 text-gray-200 border-gray-700 cursor-pointer'
                        : 'bg-white hover:bg-gray-100 text-gray-700 border-gray-300 cursor-pointer'
                    }`}
                    title="Restablecer offset general de timestamps a 0s"
                  >
                    Reset
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Non-destructive Frame Analysis Progress or Completion Notice */}
      {frameAnalyzing && (
        <div
          className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 ${
            isDark
              ? 'bg-indigo-950/60 border-b border-indigo-400/20 text-indigo-200'
              : 'mt-3 bg-indigo-50 border border-indigo-200 rounded-lg text-indigo-900'
          }`}
        >
          <div className="flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0 text-indigo-500" />
            <span>
              Analizando frames del video en busca de banners y zócalos inferiores (conservando los anuncios detectados de la transcripción)...
            </span>
          </div>
          {onStopAnalyze && (
            <button
              type="button"
              onClick={onStopAnalyze}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold border transition-colors cursor-pointer ${
                isDark
                  ? 'bg-rose-950/70 hover:bg-rose-900 text-rose-200 border-rose-500/40'
                  : 'bg-white hover:bg-red-50 text-red-700 border-red-300'
              }`}
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              <span>Detener</span>
            </button>
          )}
        </div>
      )}

      {!frameAnalyzing && error && (
        <div
          className={`px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 ${
            isDark
              ? 'bg-rose-950/60 border-b border-rose-400/20 text-rose-200'
              : 'mt-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-500" />
            <span>{error}</span>
          </div>
          {!hideReanalyze && needsYouTubeAuthHint && (
            <button
              type="button"
              onClick={() => setShowYouTubeAuthModal(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] cursor-pointer shrink-0"
            >
              <Youtube className="w-3 h-3" />
              <span>Conectar YouTube</span>
            </button>
          )}
        </div>
      )}

      {!frameAnalyzing && frameNotice && (
        <div
          className={`px-3.5 py-2 flex items-center gap-2 text-xs shrink-0 ${
            isDark
              ? 'bg-emerald-950/50 border-b border-emerald-400/20 text-emerald-200'
              : 'mt-3 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-900'
          }`}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
          <span>{frameNotice}</span>
        </div>
      )}

      {/* Brand Filter Row (capped at 2 lines when collapsed, with "Ver más" toggle) */}
      {brandCounts.length > 1 && (
        <div
          ref={brandTagsContainerRef}
          className={
            isDark
              ? 'px-3.5 py-2 border-b border-white/10 flex items-center gap-1.5 flex-wrap bg-gray-950'
              : isScrollableLight
              ? 'pt-3 pb-1 flex items-center gap-1.5 flex-wrap shrink-0'
              : 'flex items-center gap-1.5 flex-wrap'
          }
        >
          <button
            type="button"
            onClick={() => setSelectedBrand('ALL')}
            className={`text-xs font-semibold px-2.5 py-1 rounded border transition-colors cursor-pointer whitespace-nowrap ${
              effectiveSelectedBrand === 'ALL'
                ? isDark
                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                  : 'bg-black text-white border-black'
                : isDark
                ? 'bg-gray-900 text-gray-400 border-gray-800 hover:text-white'
                : 'bg-white text-black border-gray-300 hover:bg-gray-100'
            }`}
          >
            Todas ({analysis.total_ads})
          </button>
          {visibleBrandCounts.map(([brand, count]) => (
            <button
              key={brand}
              type="button"
              onClick={() => setSelectedBrand(brand)}
              className={`text-xs font-medium px-2.5 py-1 rounded border transition-colors cursor-pointer whitespace-nowrap ${
                effectiveSelectedBrand === brand
                  ? isDark
                    ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                    : 'bg-black text-white border-black'
                  : isDark
                  ? 'bg-gray-900 text-gray-300 border-gray-800 hover:text-white'
                  : 'bg-white text-black border-gray-300 hover:bg-gray-100'
              }`}
            >
              {brand} ({count})
            </button>
          ))}
          {(hiddenBrandTagsCount > 0 || showAllBrandTags) && (
            <button
              type="button"
              onClick={() => setShowAllBrandTags((prev) => !prev)}
              className={`text-xs font-bold px-2.5 py-1 rounded border transition-colors cursor-pointer whitespace-nowrap ${
                isDark
                  ? 'bg-gray-800 text-blue-300 border-blue-500/30 hover:bg-gray-700 hover:text-blue-200'
                  : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
              }`}
            >
              {showAllBrandTags ? 'Ver menos' : `Ver más (+${hiddenBrandTagsCount})`}
            </button>
          )}
        </div>
      )}

      {/* Empty Ads Result */}
      {filteredAds.length === 0 ? (
        <div
          className={`px-4 py-6 text-center text-xs flex flex-col items-center gap-2 ${
            isDark
              ? 'text-gray-400'
              : `${isScrollableLight ? 'mt-3 ' : ''}text-gray-500 bg-gray-50 rounded-xl border border-gray-200`
          }`}
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-500" />
          <p>
            No se detectaron anuncios comerciales ni PNTs en los subtítulos analizados (
            {formatNumber(analysis.caption_cues_analyzed)} bloques revisados).
          </p>
        </div>
      ) : (
        <div
          ref={adsListContainerRef}
          className={
            isDark
              ? 'max-h-72 overflow-y-auto divide-y divide-gray-800/80'
              : isScrollableLight
              ? 'mt-3 flex-1 min-h-0 overflow-y-auto pr-1.5 space-y-2.5'
              : 'space-y-2.5'
          }
        >
          {filteredAds.map((ad) => {
            const isActive =
              (typeof activeTimeSec === 'number' &&
                activeTimeSec >= ad.start_sec - 2 &&
                activeTimeSec <= ad.end_sec + 3) ||
              (initialMatchedAdId === ad.id &&
                (typeof activeTimeSec !== 'number' || activeTimeSec === 0));
            const adClockOffset = Number(ad.clock_offset_sec || 0);
            const audience = getAudienceAtSecond
              ? getAudienceAtSecond(ad.start_sec, adClockOffset)
              : null;
            const isEditingBrand = editingBrandAdId === ad.id;

            const hasAudienceViewers =
              audience?.viewers !== null && audience?.viewers !== undefined;

            const canSeekCard = Boolean(onSeekToSecond) && !isEditingBrand;
            const shouldAnimateInitialTimestamp = Boolean(
              initialBrand &&
                initialMatchedAdId === ad.id &&
                !hasUserTriggeredSeek &&
                !isVideoPlaying
            );

            return (
              <div
                key={ad.id}
                ref={initialMatchedAdId === ad.id ? initialMatchedAdRef : undefined}
                role={canSeekCard ? 'button' : undefined}
                tabIndex={canSeekCard ? 0 : undefined}
                title={
                  canSeekCard
                    ? `Reproducir desde ${formatOffsetTime(ad.start_sec)} (${ad.brand})`
                    : undefined
                }
                aria-label={
                  canSeekCard
                    ? `Reproducir ${ad.brand} desde ${formatOffsetTime(ad.start_sec)}`
                    : undefined
                }
                onClick={
                  canSeekCard
                    ? (e) => {
                        const target = e.target as HTMLElement | null;
                        if (target?.closest('button, a, input, textarea')) return;
                        setHasUserTriggeredSeek(true);
                        onSeekToSecond?.(ad.start_sec);
                      }
                    : undefined
                }
                onKeyDown={
                  canSeekCard
                    ? (e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setHasUserTriggeredSeek(true);
                          onSeekToSecond?.(ad.start_sec);
                        }
                      }
                    : undefined
                }
                className={
                  isDark
                    ? `group/adcard px-3.5 py-3 transition-colors ${
                        canSeekCard ? 'cursor-pointer ' : ''
                      }${
                        isActive
                          ? 'bg-amber-500/15 border-l-2 border-amber-400 hover:bg-amber-500/20'
                          : 'hover:bg-gray-900/70'
                      }`
                    : `group/adcard p-3.5 sm:px-4 sm:py-3.5 rounded-xl border transition-colors ${
                        canSeekCard ? 'cursor-pointer ' : ''
                      }${
                        isActive
                          ? 'bg-amber-50 border-amber-300 hover:bg-amber-100/70'
                          : 'bg-white border-gray-200 hover:bg-amber-50/40 hover:border-amber-300'
                      }`
                }
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-5">
                  {/* Left column: metadata, controls & truncated caption excerpt */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                      {/* Timestamp badge (whole card seeks on click) with optional per-row -10s / -1s / +1s / +10s adjustment, or external YouTube link */}
                      {onSeekToSecond ? (
                        <div className="inline-flex items-center gap-1 shrink-0">
                          {onAdjustAdTimestamp && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAdjustAdTimestamp(ad.id, -10);
                                }}
                                className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'bg-gray-900 hover:bg-gray-800 text-gray-300 border-gray-700'
                                    : 'bg-white hover:bg-gray-100 text-black border-gray-300'
                                }`}
                                title="Atrasar este anuncio 10 segundos (solo este renglón)"
                              >
                                -10s
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAdjustAdTimestamp(ad.id, -1);
                                }}
                                className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'bg-gray-900 hover:bg-gray-800 text-gray-300 border-gray-700'
                                    : 'bg-white hover:bg-gray-100 text-black border-gray-300'
                                }`}
                                title="Atrasar este anuncio 1 segundo (solo este renglón)"
                              >
                                -1s
                              </button>
                            </>
                          )}
                          <span className="relative inline-flex items-center">
                            {shouldAnimateInitialTimestamp && (
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute -inset-0.5 rounded bg-amber-400/55 animate-ping"
                              />
                            )}
                            <motion.span
                              animate={
                                shouldAnimateInitialTimestamp
                                  ? { scale: [1, 1.07, 1] }
                                  : { scale: 1 }
                              }
                              transition={
                                shouldAnimateInitialTimestamp
                                  ? { duration: 1.5, repeat: Infinity, ease: 'easeInOut' }
                                  : { duration: 0.15 }
                              }
                              className={`relative inline-flex items-center gap-1 font-mono text-[11px] font-bold px-2 py-0.5 rounded transition-colors tabular-nums whitespace-nowrap ${
                                isActive
                                  ? 'bg-amber-500 text-gray-950 shadow-xs'
                                  : isDark
                                  ? 'bg-amber-500/20 group-hover/adcard:bg-amber-500/35 text-amber-200 border border-amber-400/30'
                                  : 'bg-amber-100 group-hover/adcard:bg-amber-200 text-black border border-amber-300'
                              }`}
                            >
                              <Play
                                className={`w-2.5 h-2.5 fill-current ${
                                  shouldAnimateInitialTimestamp ? 'animate-pulse' : ''
                                }`}
                              />
                              <span>{formatOffsetTime(ad.start_sec)}</span>
                            </motion.span>
                          </span>
                          {onAdjustAdTimestamp && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAdjustAdTimestamp(ad.id, 1);
                                }}
                                className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'bg-gray-900 hover:bg-gray-800 text-gray-300 border-gray-700'
                                    : 'bg-white hover:bg-gray-100 text-black border-gray-300'
                                }`}
                                title="Adelantar este anuncio 1 segundo (solo este renglón)"
                              >
                                +1s
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAdjustAdTimestamp(ad.id, 10);
                                }}
                                className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'bg-gray-900 hover:bg-gray-800 text-gray-300 border-gray-700'
                                    : 'bg-white hover:bg-gray-100 text-black border-gray-300'
                                }`}
                                title="Adelantar este anuncio 10 segundos (solo este renglón)"
                              >
                                +10s
                              </button>
                            </>
                          )}
                        </div>
                      ) : (
                        <a
                          href={`https://youtube.com/watch?v=${videoId}&t=${Math.max(0, Math.floor(ad.start_sec))}s`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition-colors"
                          title="Abrir este anuncio exacto en YouTube"
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          <span>{formatOffsetTime(ad.start_sec)}</span>
                          <ExternalLink className="w-2.5 h-2.5 opacity-70" />
                        </a>
                      )}

                      {/* Brand Name (inline editable when onRenameAdBrand is provided) */}
                      {isEditingBrand && onRenameAdBrand ? (
                        <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            value={editingBrandValue}
                            onChange={(e) => setEditingBrandValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitEditingBrand(ad);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                cancelEditingBrand();
                              }
                            }}
                            autoFocus
                            maxLength={120}
                            aria-label="Editar nombre de marca"
                            className={`text-xs sm:text-sm font-bold px-2 py-0.5 rounded border outline-none w-40 sm:w-52 ${
                              isDark
                                ? 'bg-gray-900 text-white border-amber-400 focus:ring-1 focus:ring-amber-400'
                                : 'bg-white text-black border-blue-500 focus:ring-1 focus:ring-blue-500'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => commitEditingBrand(ad)}
                            className={`p-1 rounded border transition-colors cursor-pointer ${
                              isDark
                                ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40 hover:bg-emerald-500/30'
                                : 'bg-black text-white border-black hover:bg-neutral-800'
                            }`}
                            title="Guardar nombre de marca"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={cancelEditingBrand}
                            className={`p-1 rounded border transition-colors cursor-pointer ${
                              isDark
                                ? 'bg-gray-800 text-gray-300 border-gray-700 hover:text-white'
                                : 'bg-white text-black border-gray-300 hover:bg-gray-100'
                            }`}
                            title="Cancelar edición"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : onRenameAdBrand ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startEditingBrand(ad);
                          }}
                          className={`group/brand inline-flex items-center gap-1.5 text-sm font-bold text-left rounded px-1 -mx-1 transition-colors cursor-pointer ${
                            isDark
                              ? 'text-white hover:bg-white/10'
                              : 'text-black hover:bg-gray-100'
                          }`}
                          title="Clic para editar el nombre de la marca"
                        >
                          <span>{ad.brand}</span>
                          <Pencil
                            className={`w-3 h-3 shrink-0 transition-opacity ${
                              isDark
                                ? 'text-gray-400 opacity-60 group-hover/brand:opacity-100'
                                : 'text-neutral-500 opacity-60 group-hover/brand:opacity-100'
                            }`}
                          />
                        </button>
                      ) : (
                        <span
                          className={`text-sm font-bold ${
                            isDark ? 'text-white' : 'text-black'
                          }`}
                        >
                          {ad.brand}
                        </span>
                      )}

                      {/* Ad Type Badge */}
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${getAdTypeStyle(
                          ad.ad_type
                        )}`}
                      >
                        {ad.ad_type}
                      </span>

                      {(ad.source === 'video_frames' || String(ad.id || '').startsWith('frame-')) && (
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                            isDark
                              ? 'bg-indigo-500/15 text-indigo-200 border-indigo-400/30'
                              : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                          }`}
                          title="Detectado visualmente en frames del video (banner / zócalo en pantalla)"
                        >
                          <Film className="w-2.5 h-2.5" />
                          <span>En pantalla</span>
                        </span>
                      )}

                      {/* Category */}
                      <span
                        className={`inline-flex items-center gap-1 text-xs ${
                          isDark ? 'text-gray-400' : 'text-neutral-700'
                        }`}
                      >
                        <Tag className="w-3 h-3 opacity-70" />
                        <span>{ad.category}</span>
                      </span>

                      {/* Duration */}
                      <span
                        className={`font-mono text-xs ${isDark ? 'text-gray-400' : 'text-neutral-600'}`}
                        title="Duración estimada del bloque publicitario"
                      >
                        ~{ad.duration_sec}s
                      </span>

                      {/* Real clock + optional per-row clock offset controls */}
                      {audience?.clockTimeLabel && (
                        <div className="inline-flex items-center gap-1.5 flex-wrap text-xs">
                          <span
                            className={`inline-flex items-center gap-1 font-mono tabular-nums ${
                              isDark ? 'text-gray-300' : 'text-neutral-800'
                            }`}
                            title="Hora real en que salió este anuncio"
                          >
                            <Clock className="w-3 h-3 opacity-70" />
                            <span>{audience.clockTimeLabel}</span>
                          </span>

                          {onAdjustAdClockOffset && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className={`inline-flex items-center rounded border overflow-hidden font-mono text-[10px] ${
                                isDark
                                  ? 'bg-black/50 border-white/10'
                                  : 'bg-white border-gray-300'
                              }`}
                              title="Ajustar el horario real y la audiencia únicamente para este anuncio"
                            >
                              <button
                                type="button"
                                onClick={() => onAdjustAdClockOffset(ad.id, -3600)}
                                className={`px-1.5 py-0.5 transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'text-gray-400 hover:text-white hover:bg-white/10'
                                    : 'text-black hover:bg-gray-100'
                                }`}
                                title="Restar 1 hora solo a este anuncio"
                              >
                                -1h
                              </button>
                              <button
                                type="button"
                                onClick={() => onAdjustAdClockOffset(ad.id, -60)}
                                className={`px-1.5 py-0.5 border-l transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'border-white/10 text-gray-400 hover:text-white hover:bg-white/10'
                                    : 'border-gray-200 text-black hover:bg-gray-100'
                                }`}
                                title="Restar 1 minuto solo a este anuncio"
                              >
                                -1m
                              </button>
                              <button
                                type="button"
                                onClick={() => onAdjustAdClockOffset(ad.id, -10)}
                                className={`px-1.5 py-0.5 border-l transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'border-white/10 text-gray-400 hover:text-white hover:bg-white/10'
                                    : 'border-gray-200 text-black hover:bg-gray-100'
                                }`}
                                title="Restar 10 segundos solo a este anuncio"
                              >
                                -10s
                              </button>
                              <button
                                type="button"
                                onClick={() => onAdjustAdClockOffset(ad.id, 10)}
                                className={`px-1.5 py-0.5 border-l transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'border-white/10 text-gray-400 hover:text-white hover:bg-white/10'
                                    : 'border-gray-200 text-black hover:bg-gray-100'
                                }`}
                                title="Sumar 10 segundos solo a este anuncio"
                              >
                                +10s
                              </button>
                              <button
                                type="button"
                                onClick={() => onAdjustAdClockOffset(ad.id, 60)}
                                className={`px-1.5 py-0.5 border-l transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'border-white/10 text-gray-400 hover:text-white hover:bg-white/10'
                                    : 'border-gray-200 text-black hover:bg-gray-100'
                                }`}
                                title="Sumar 1 minuto solo a este anuncio"
                              >
                                +1m
                              </button>
                              <button
                                type="button"
                                onClick={() => onAdjustAdClockOffset(ad.id, 3600)}
                                className={`px-1.5 py-0.5 border-l transition-colors cursor-pointer whitespace-nowrap ${
                                  isDark
                                    ? 'border-white/10 text-gray-400 hover:text-white hover:bg-white/10'
                                    : 'border-gray-200 text-black hover:bg-gray-100'
                                }`}
                                title="Sumar 1 hora solo a este anuncio"
                              >
                                +1h
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Literal caption excerpt — truncated cleanly before the right edge */}
                    <p
                      title={ad.excerpt}
                      className={`text-xs sm:text-sm leading-snug italic truncate max-w-full sm:max-w-[92%] ${
                        isDark ? 'text-gray-300' : 'text-neutral-700'
                      }`}
                    >
                      “{ad.excerpt}”
                    </p>
                  </div>

                  {/* Right column: Hero Concurrent Viewers metric + optional delete button */}
                  {(hasAudienceViewers || onDeleteSingleAd) && (
                    <div
                      className={`shrink-0 flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 sm:border-l sm:pl-5 ${
                        isDark ? 'border-white/10' : 'border-gray-200'
                      }`}
                    >
                      {hasAudienceViewers && audience && (
                        <div
                          className={`flex flex-col items-start sm:items-end rounded-lg px-2.5 py-1.5 ${
                            isDark
                              ? 'bg-blue-500/15 border border-blue-400/30'
                              : 'bg-blue-50/70 border border-blue-200/80'
                          }`}
                          title={
                            audience.isInterpolated
                              ? 'Audiencia estimada por interpolación lineal en el horario indicado'
                              : 'Audiencia registrada en el horario indicado'
                          }
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <Users
                              className={`w-4 h-4 shrink-0 ${
                                isDark ? 'text-blue-300' : 'text-blue-600'
                              }`}
                            />
                            <span
                              className={`text-xl sm:text-2xl font-black tabular-nums leading-none tracking-tight ${
                                isDark ? 'text-blue-200' : 'text-blue-700'
                              }`}
                            >
                              {formatNumber(audience.viewers!)}
                            </span>
                          </div>
                          <span
                            className={`text-[10px] font-semibold uppercase tracking-wide mt-0.5 leading-none ${
                              isDark ? 'text-blue-300/80' : 'text-slate-500'
                            }`}
                          >
                            espectadores
                          </span>
                        </div>
                      )}

                      {onDeleteSingleAd && (
                        confirmDeleteAdId === ad.id ? (
                          <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteAdId(null);
                                onDeleteSingleAd(ad.id);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold bg-rose-600 hover:bg-rose-700 text-white border border-rose-700 transition-colors cursor-pointer whitespace-nowrap"
                              title="Confirmar borrado de este PNT"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Borrar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAdId(null)}
                              className={`p-1 rounded border transition-colors cursor-pointer ${
                                isDark
                                  ? 'bg-gray-800 text-gray-300 border-gray-700 hover:text-white'
                                  : 'bg-white text-black border-gray-300 hover:bg-gray-100'
                              }`}
                              title="Cancelar"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteAdId(ad.id);
                            }}
                            className={`inline-flex items-center justify-center p-1.5 rounded border transition-colors cursor-pointer ${
                              isDark
                                ? 'bg-gray-900 text-gray-400 border-gray-700 hover:bg-rose-500/20 hover:text-rose-200 hover:border-rose-400/40'
                                : 'bg-white text-gray-500 border-gray-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300'
                            }`}
                            title="Borrar este PNT"
                            aria-label={`Borrar PNT ${ad.brand}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <YouTubeSignInModal
        isOpen={showYouTubeAuthModal}
        onClose={() => setShowYouTubeAuthModal(false)}
        testVideoId={videoId}
      />
    </div>
  );
};
