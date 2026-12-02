import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ArrowLeft,
  Search,
  ChevronDown,
  ChevronRight,
  Play,
  RefreshCw,
  AlertCircle,
  Megaphone,
  Users,
} from 'lucide-react';
import { formatNumber } from '../data/mockData';
import { formatArgentinaDateTime } from '../utils/dateFilter';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';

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

type RankingSortOption = 'avg_viewers' | 'ads_count' | 'peak_viewers' | 'alpha';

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

function normalizeMatchText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

interface BrandsRankingPageProps {
  initialBrand?: string;
  onBack: () => void;
  onNavigateBrandStream: (
    streamKey: string,
    options?: { brand?: string; seekSec?: number }
  ) => void;
  onNavigateChannel: (channelHandle: string) => void;
}

export const BrandsRankingPage: React.FC<BrandsRankingPageProps> = ({
  initialBrand,
  onBack,
  onNavigateBrandStream,
  onNavigateChannel,
}) => {
  const [brands, setBrands] = useState<BrandRankingEntry[]>([]);
  const [summary, setSummary] = useState<BrandsRankingSummary>({
    total_brands: 0,
    total_ads: 0,
    total_videos: 0,
    avg_viewers_across_brands: 0,
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<RankingSortOption>('avg_viewers');
  const [expandedBrandKey, setExpandedBrandKey] = useState<string | null>(null);
  const appliedInitialBrandRef = useRef<string>('');
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const fetchBrandsRanking = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/brands?view=ranking', {
        headers: { 'X-App-Client': 'streamingargy' },
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setBrands(Array.isArray(data.brands) ? data.brands : []);
        if (data.summary) {
          setSummary(data.summary);
        }
      } else {
        setError(data?.error || 'No se pudo cargar el ranking de marcas.');
      }
    } catch (err: any) {
      setError(err?.message || 'Error de conexión al consultar el ranking de marcas.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBrandsRanking();
  }, [fetchBrandsRanking]);

  useEffect(() => {
    updateSeoMeta({
      title: `${SITE_NAME} - Ranking de Marcas y PNTs`,
      description:
        summary.total_brands > 0
          ? `Ranking completo de ${summary.total_brands} marcas y ${summary.total_ads} PNTs detectados en streaming argentino con audiencia promedio y detalle por emisión.`
          : `Ranking de marcas anunciantes y PNTs detectados en canales de streaming de Argentina con audiencia exacta al instante de exposición.`,
    });
  }, [summary.total_brands, summary.total_ads]);

  useEffect(() => {
    const trimmed = (initialBrand || '').trim();
    if (!trimmed || isLoading || brands.length === 0) return;
    if (appliedInitialBrandRef.current === trimmed) return;

    const norm = normalizeMatchText(trimmed);
    const match =
      brands.find((b) => normalizeMatchText(b.brand) === norm) ||
      brands.find((b) => normalizeMatchText(b.brand).startsWith(norm)) ||
      brands.find((b) => normalizeMatchText(b.brand).includes(norm));

    if (match) {
      appliedInitialBrandRef.current = trimmed;
      setExpandedBrandKey(match.brand_key);
      window.setTimeout(() => {
        rowRefs.current[match.brand_key]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [initialBrand, isLoading, brands]);

  const filteredAndSortedBrands = useMemo(() => {
    const q = normalizeMatchText(searchQuery);
    const filtered = !q
      ? brands
      : brands.filter((b) => {
          if (normalizeMatchText(b.brand).includes(q)) return true;
          if (normalizeMatchText(b.category).includes(q)) return true;
          return b.appearances.some(
            (a) =>
              normalizeMatchText(a.channel_name).includes(q) ||
              normalizeMatchText(a.channel).includes(q) ||
              normalizeMatchText(a.video_title).includes(q)
          );
        });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'ads_count') {
        return (
          b.ads_count - a.ads_count ||
          b.avg_viewers - a.avg_viewers ||
          a.brand.localeCompare(b.brand)
        );
      }
      if (sortBy === 'peak_viewers') {
        return (
          b.peak_viewers - a.peak_viewers ||
          b.avg_viewers - a.avg_viewers ||
          b.ads_count - a.ads_count
        );
      }
      if (sortBy === 'alpha') {
        return a.brand.localeCompare(b.brand);
      }
      return (
        b.avg_viewers - a.avg_viewers ||
        b.ads_count - a.ads_count ||
        b.peak_viewers - a.peak_viewers
      );
    });
  }, [brands, searchQuery, sortBy]);

  const handleToggleBrand = (brand: BrandRankingEntry) => {
    setExpandedBrandKey((prev) => {
      const next = prev === brand.brand_key ? null : brand.brand_key;
      if (next) {
        trackEvent('brands_ranking_drilldown', {
          brand: brand.brand,
          ads_count: brand.ads_count,
          avg_viewers: brand.avg_viewers,
        });
      }
      return next;
    });
  };

  return (
    <div className="space-y-8 pb-16 pt-2">
      {/* Header & Back Navigation */}
      <div className="space-y-4">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onBack();
          }}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-blue-700 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Volver a emisiones auditadas</span>
        </a>

        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-5">
          <div className="space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700">
              Ranking consolidado de anunciantes
            </p>
            <h1 className="text-2xl sm:text-3xl font-black text-slate-950 tracking-tight">
              Marcas y PNTs detectados
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl">
              Todas las marcas relevadas en emisiones medidas, su cantidad de PNTs o anuncios y la audiencia concurrente promedio en el instante exacto de cada aparición. Hacé clic en una marca para ver cada video y timestamp.
            </p>
          </div>

          <div className="text-xs font-semibold text-slate-500 tabular-nums whitespace-nowrap shrink-0">
            {filteredAndSortedBrands.length}{' '}
            {filteredAndSortedBrands.length === 1 ? 'marca' : 'marcas'}
          </div>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
          <div className="p-5 sm:p-6">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Marcas detectadas
            </div>
            <div className="mt-1.5 text-2xl sm:text-3xl font-black text-slate-950 tabular-nums">
              {isLoading && summary.total_brands === 0 ? '—' : formatNumber(summary.total_brands)}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {summary.total_videos > 0
                ? `En ${formatNumber(summary.total_videos)} emisiones auditadas`
                : 'Anunciantes con registro en video'}
            </div>
          </div>

          <div className="p-5 sm:p-6">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              PNTs y anuncios medidos
            </div>
            <div className="mt-1.5 text-2xl sm:text-3xl font-black text-amber-600 tabular-nums">
              {isLoading && summary.total_ads === 0 ? '—' : formatNumber(summary.total_ads)}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              Apariciones verificadas con timestamp
            </div>
          </div>

          <div className="p-5 sm:p-6">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Audiencia promedio por marca
            </div>
            <div className="mt-1.5 text-2xl sm:text-3xl font-black text-blue-700 tabular-nums">
              {isLoading && summary.avg_viewers_across_brands === 0
                ? '—'
                : formatNumber(summary.avg_viewers_across_brands)}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              Espectadores al momento del anuncio
            </div>
          </div>
        </div>
      </div>

      {/* Search & Sort Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar marca, categoría, canal o programa..."
            className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm text-slate-900 placeholder:text-slate-400"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-xs font-bold cursor-pointer"
              title="Limpiar búsqueda"
            >
              ✕
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <label htmlFor="brands-ranking-sort" className="text-xs font-semibold text-slate-500 whitespace-nowrap">
            Ordenar por:
          </label>
          <select
            id="brands-ranking-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as RankingSortOption)}
            className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none cursor-pointer"
          >
            <option value="avg_viewers">Mayor audiencia promedio</option>
            <option value="ads_count">Más PNTs / anuncios</option>
            <option value="peak_viewers">Mayor pico en timestamp</option>
            <option value="alpha">Alfabético (A–Z)</option>
          </select>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-red-500 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={fetchBrandsRanking}
            className="inline-flex items-center gap-1.5 text-xs font-bold bg-red-100 hover:bg-red-200 text-red-800 px-3 py-1.5 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reintentar</span>
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {isLoading && brands.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-200 overflow-hidden">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="px-5 py-4 flex items-center justify-between gap-4 animate-pulse">
              <div className="flex items-center gap-4 flex-1">
                <div className="w-7 h-7 rounded-md bg-slate-200 shrink-0" />
                <div className="space-y-2 flex-1 max-w-sm">
                  <div className="h-4 bg-slate-200 rounded w-1/2" />
                  <div className="h-3 bg-slate-100 rounded w-2/3" />
                </div>
              </div>
              <div className="flex items-center gap-8">
                <div className="h-5 bg-slate-200 rounded w-12" />
                <div className="h-5 bg-slate-200 rounded w-20" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredAndSortedBrands.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500 space-y-2">
          <Megaphone className="w-8 h-8 mx-auto text-slate-300 mb-1" />
          <p className="font-semibold text-slate-800 text-sm">
            {searchQuery.trim()
              ? 'No se encontraron marcas que coincidan con la búsqueda.'
              : 'Todavía no hay marcas con anuncios medidos en la base de datos.'}
          </p>
          {searchQuery.trim() && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="mt-2 inline-flex items-center text-xs font-bold text-blue-600 hover:text-blue-800 cursor-pointer"
            >
              Limpiar filtro
            </button>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {/* Desktop Table Header */}
          <div className="hidden sm:grid grid-cols-12 gap-4 px-5 py-3 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <div className="col-span-6 flex items-center gap-4">
              <span className="w-8 text-center">#</span>
              <span>Marca anunciante</span>
            </div>
            <div className="col-span-2 text-right">PNTs / Anuncios</div>
            <div className="col-span-3 text-right">Espectadores prom.</div>
            <div className="col-span-1 text-right">Detalle</div>
          </div>

          <div className="divide-y divide-slate-200">
            {filteredAndSortedBrands.map((brand, index) => {
              const isExpanded = expandedBrandKey === brand.brand_key;

              return (
                <div
                  key={brand.brand_key}
                  ref={(el) => {
                    rowRefs.current[brand.brand_key] = el;
                  }}
                >
                  {/* Summary Brand Row */}
                  <button
                    type="button"
                    onClick={() => handleToggleBrand(brand)}
                    aria-expanded={isExpanded}
                    className={`w-full text-left px-4 sm:px-5 py-4 transition-colors cursor-pointer ${
                      isExpanded ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'
                    }`}
                  >
                    {/* Desktop row */}
                    <div className="hidden sm:grid grid-cols-12 gap-4 items-center">
                      <div className="col-span-6 flex items-center gap-4 min-w-0">
                        <span
                          className={`w-8 text-center font-mono text-sm font-black tabular-nums shrink-0 ${
                            index === 0
                              ? 'text-amber-600'
                              : index === 1
                              ? 'text-slate-600'
                              : index === 2
                              ? 'text-amber-800'
                              : 'text-slate-400'
                          }`}
                        >
                          {index + 1}
                        </span>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-base font-bold text-slate-950 truncate">
                              {brand.brand}
                            </span>
                            {brand.is_gov && (
                              <span className="text-[11px] font-bold uppercase tracking-wide text-red-700 shrink-0">
                                · Pauta estatal
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                            {brand.category && (
                              <>
                                <span>{brand.category}</span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span className="tabular-nums">
                              {brand.videos_count}{' '}
                              {brand.videos_count === 1 ? 'emisión' : 'emisiones'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {brand.channels_count}{' '}
                              {brand.channels_count === 1 ? 'canal' : 'canales'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="col-span-2 text-right">
                        <div className="text-lg font-extrabold text-amber-600 tabular-nums">
                          {formatNumber(brand.ads_count)}
                        </div>
                        <div className="text-[11px] text-slate-400 font-medium tabular-nums">
                          ~{formatOffsetTime(brand.total_ad_seconds)} acum.
                        </div>
                      </div>

                      <div className="col-span-3 text-right">
                        <div className="text-xl font-black text-blue-700 tabular-nums">
                          {formatNumber(brand.avg_viewers)}
                        </div>
                        <div className="text-[11px] text-slate-500 font-medium tabular-nums">
                          pico {formatNumber(brand.peak_viewers)}
                        </div>
                      </div>

                      <div className="col-span-1 flex justify-end text-slate-400">
                        {isExpanded ? (
                          <ChevronDown className="w-5 h-5 text-blue-600" />
                        ) : (
                          <ChevronRight className="w-5 h-5" />
                        )}
                      </div>
                    </div>

                    {/* Mobile row */}
                    <div className="sm:hidden space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span className="font-mono text-xs font-black text-slate-400 tabular-nums pt-1 shrink-0">
                            #{index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-base text-slate-950 truncate">
                              {brand.brand}
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5">
                              {brand.category ? `${brand.category} · ` : ''}
                              {brand.videos_count}{' '}
                              {brand.videos_count === 1 ? 'video' : 'videos'} ·{' '}
                              {brand.channels_count}{' '}
                              {brand.channels_count === 1 ? 'canal' : 'canales'}
                              {brand.is_gov ? ' · Pauta estatal' : ''}
                            </div>
                          </div>
                        </div>

                        {isExpanded ? (
                          <ChevronDown className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                        ) : (
                          <ChevronRight className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
                        )}
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                        <div>
                          <span className="text-slate-500">PNTs / Anuncios: </span>
                          <span className="font-extrabold text-amber-600 tabular-nums text-sm">
                            {formatNumber(brand.ads_count)}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-slate-500">Prom.: </span>
                          <span className="font-black text-blue-700 tabular-nums text-sm">
                            {formatNumber(brand.avg_viewers)} esp.
                          </span>
                        </div>
                      </div>
                    </div>
                  </button>

                  {/* Inline Drill-Down: All Video Appearances & Timestamp Viewers */}
                  {isExpanded && (
                    <div className="bg-slate-50/80 border-t border-slate-200 px-4 sm:px-6 py-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pb-1">
                        <span className="font-bold text-slate-800">
                          Apariciones detectadas de {brand.brand} ({brand.appearances.length})
                        </span>
                        <span className="text-slate-500">
                          Hacé clic en cualquier aparición para reproducir el momento exacto
                        </span>
                      </div>

                      <div className="divide-y divide-slate-200/80 border-t border-slate-200/80">
                        {brand.appearances.map((app) => {
                          const jumpHref = `/brands/${encodeURIComponent(
                            app.stream_key
                          )}?brand=${encodeURIComponent(brand.brand)}&t=${Math.floor(
                            app.start_sec
                          )}`;

                          return (
                            <div
                              key={`${app.stream_key}-${app.id}-${app.start_sec}`}
                              className="py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
                            >
                              <div className="flex items-start gap-3 min-w-0 flex-1">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (app.channel) onNavigateChannel(app.channel);
                                  }}
                                  className="shrink-0 mt-0.5 cursor-pointer"
                                  title={`Ver canal ${app.channel_name}`}
                                >
                                  <img
                                    src={app.thumb}
                                    alt={app.channel_name}
                                    className="w-9 h-9 rounded-full object-cover border border-slate-200"
                                    onError={(e) => {
                                      (e.target as HTMLImageElement).src = `https://i.ytimg.com/vi/${app.video_id}/hqdefault.jpg`;
                                    }}
                                  />
                                </button>

                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex items-center gap-1.5 flex-wrap text-xs text-slate-500">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (app.channel) onNavigateChannel(app.channel);
                                      }}
                                      className="font-bold text-slate-900 hover:text-blue-700 transition-colors cursor-pointer"
                                    >
                                      {app.channel_name}
                                    </button>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatArgentinaDateTime(app.broadcast_date)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-semibold text-slate-700">
                                      {app.ad_type || 'PNT'}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="tabular-nums">~{app.duration_sec}s</span>
                                  </div>

                                  <a
                                    href={jumpHref}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      trackEvent('brands_ranking_open_appearance', {
                                        brand: brand.brand,
                                        stream_key: app.stream_key,
                                        start_sec: Math.floor(app.start_sec),
                                        viewers_at_timestamp: app.viewers_at_timestamp,
                                      });
                                      onNavigateBrandStream(app.stream_key, {
                                        brand: brand.brand,
                                        seekSec: app.start_sec,
                                      });
                                    }}
                                    className="block text-sm font-bold text-slate-900 hover:text-blue-700 transition-colors leading-snug"
                                  >
                                    {app.video_title}
                                  </a>

                                  {app.excerpt && (
                                    <p className="text-xs text-slate-600 line-clamp-2">
                                      “{app.excerpt}”
                                    </p>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between md:justify-end gap-4 sm:gap-6 shrink-0 pl-12 md:pl-0">
                                <a
                                  href={jumpHref}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    trackEvent('brands_ranking_open_appearance', {
                                      brand: brand.brand,
                                      stream_key: app.stream_key,
                                      start_sec: Math.floor(app.start_sec),
                                      viewers_at_timestamp: app.viewers_at_timestamp,
                                    });
                                    onNavigateBrandStream(app.stream_key, {
                                      brand: brand.brand,
                                      seekSec: app.start_sec,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1.5 font-mono text-xs font-bold px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-slate-950 border border-amber-300/80 tabular-nums whitespace-nowrap shrink-0 transition-colors"
                                  title="Reproducir video en el timestamp detectado"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  <span>{formatOffsetTime(app.start_sec)}</span>
                                  {app.clock_time_label && (
                                    <span className="text-[11px] font-medium text-slate-600">
                                      ({app.clock_time_label.slice(0, 5)} hs)
                                    </span>
                                  )}
                                </a>

                                <div className="text-right min-w-[115px]">
                                  <div className="inline-flex items-center justify-end gap-1.5 font-black text-base text-blue-700 tabular-nums">
                                    <Users className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                    <span>{formatNumber(app.viewers_at_timestamp)}</span>
                                  </div>
                                  <div className="text-[10px] font-medium text-slate-500">
                                    espectadores al detectar
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
