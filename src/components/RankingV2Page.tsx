import React, { useState, useMemo } from 'react';
import {
  Search,
  RefreshCw,
  AlertCircle,
  Radio,
  Menu,
  X,
  Share2,
} from 'lucide-react';
import { Stream } from '../types';
import { formatNumber } from '../data/mockData';
import { trackEvent } from '../utils/analytics';

type LiveRankingSort = 'viewers' | 'chat_users_pct';

const NAV_ITEMS = [
  { label: 'Home', path: '/v2/', isActive: false },
  { label: 'Marcas', path: '/v2/brands/ranking', isActive: false },
  { label: 'Ranking en vivo', path: '/v2/ranking', isActive: true },
  { label: 'Canales', path: '/v2/channels', isActive: false },
  { label: 'Streams', path: '/streams', isActive: false },
  { label: 'Superchats', path: '/superchats', isActive: false },
  { label: 'Face-Off', path: '/face-off', isActive: false },
];

const SORT_OPTIONS: Array<{ id: LiveRankingSort; label: string }> = [
  { id: 'viewers', label: 'Espectadores actuales' },
  { id: 'chat_users_pct', label: 'Actividad en el chat' },
];

function formatPercentAr(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  return `${safe.toLocaleString('es-AR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}%`;
}

function getChannelInitials(name: string): string {
  const cleaned = String(name || '')
    .replace(/[^A-Za-zÁÉÍÓÚáéíóúÑñ0-9 ]/g, ' ')
    .trim();
  if (!cleaned) return 'SA';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function getStreamViewers(stream: Stream): number {
  const isLive = stream.live === 'live';
  return Number(
    isLive ? stream.concurrent_viewers : stream.avg_viewers || stream.concurrent_viewers
  ) || 0;
}

function getStreamPeakViewers(stream: Stream): number {
  const isLive = stream.live === 'live';
  return Number(
    stream.max_viewers ||
      stream.max_users ||
      (isLive ? stream.concurrent_viewers : stream.avg_viewers || stream.concurrent_viewers)
  ) || 0;
}

function getStreamChatRatio(stream: Stream): number {
  const peakViewers = getStreamPeakViewers(stream);
  const uniqueCommentators = Number(stream.unique_commentators || 0);
  if (stream.chatters_per_viewer !== undefined && Number(stream.chatters_per_viewer) > 0) {
    return Math.min(1, Number(stream.chatters_per_viewer));
  }
  return peakViewers > 0 ? Math.min(1, uniqueCommentators / peakViewers) : 0;
}

interface RankingV2PageProps {
  streams: Stream[];
  recentStreams: Stream[];
  lastUpdate: string;
  isLoading: boolean;
  isRefreshing: boolean;
  dbError: string | null;
  onRefresh: () => void;
  onNavigate: (path: string) => void;
  onNavigateChannel: (channelHandle: string) => void;
  onOpenComments: (stream: Stream) => void;
  onNavigateContact: (reason?: string) => void;
  onShareTwitter?: () => void;
  isCapturing?: boolean;
}

export const RankingV2Page: React.FC<RankingV2PageProps> = ({
  streams,
  recentStreams,
  lastUpdate,
  isLoading,
  isRefreshing,
  dbError,
  onRefresh,
  onNavigate,
  onNavigateChannel,
  onOpenComments,
  onNavigateContact,
  onShareTwitter,
  isCapturing = false,
}) => {
  const [sortBy, setSortBy] = useState<LiveRankingSort>('viewers');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [failedThumbKeys, setFailedThumbKeys] = useState<Record<string, number>>({});

  // Aggregated KPIs from live streams
  const kpis = useMemo(() => {
    const totalViewers = streams.reduce((acc, s) => acc + getStreamViewers(s), 0);
    const totalLikes = streams.reduce((acc, s) => acc + (Number(s.current_likes) || 0), 0);
    const totalMessages = streams.reduce((acc, s) => acc + (Number(s.comments_count) || 0), 0);
    const totalUniqueChatters = streams.reduce(
      (acc, s) => acc + (Number(s.unique_commentators) || 0),
      0
    );
    const weightedChatPct =
      totalViewers > 0 ? Math.min(100, (totalUniqueChatters / totalViewers) * 100) : 0;

    return {
      totalViewers,
      streamsCount: streams.length,
      totalLikes,
      totalMessages,
      weightedChatPct,
    };
  }, [streams]);

  const sortedStreams = useMemo(() => {
    return [...streams].sort((a, b) => {
      const va = getStreamViewers(a);
      const vb = getStreamViewers(b);
      const ca = getStreamChatRatio(a);
      const cb = getStreamChatRatio(b);
      if (sortBy === 'chat_users_pct') {
        return cb - ca || vb - va;
      }
      return vb - va || cb - ca;
    });
  }, [streams, sortBy]);

  const rankedStreams = useMemo(
    () => sortedStreams.map((stream, idx) => ({ stream, rank: idx + 1 })),
    [sortedStreams]
  );

  const isSearching = searchQuery.trim().length > 0;

  const visibleRankedStreams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return rankedStreams.slice(0, 10);
    }
    return rankedStreams.filter(({ stream }) => {
      const hay = `${stream.channel_name || ''} ${stream.channel || ''} ${stream.video_title || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [rankedStreams, searchQuery]);

  const filteredRecentStreams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return recentStreams;
    return recentStreams.filter((stream) => {
      const hay = `${stream.channel_name || ''} ${stream.channel || ''} ${stream.video_title || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [recentStreams, searchQuery]);

  const maxLiveViewers = useMemo(() => {
    return Math.max(1, ...streams.map((s) => getStreamViewers(s)));
  }, [streams]);

  const maxRecentViewers = useMemo(() => {
    return Math.max(1, ...recentStreams.map((s) => getStreamPeakViewers(s)));
  }, [recentStreams]);

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const renderChannelAvatar = (stream: Stream, sizeClass = 'w-14 h-14 sm:w-16 sm:h-16') => {
    const thumbKey = `${stream.channel_id || stream.channel || stream.video_id}-${stream.thumb || ''}`;
    const failCount = failedThumbKeys[thumbKey] || 0;
    const ytFallback = stream.video_id
      ? `https://i.ytimg.com/vi/${stream.video_id}/hqdefault.jpg`
      : '';
    const src =
      failCount === 0 && stream.thumb ? stream.thumb : failCount <= 1 && ytFallback ? ytFallback : '';

    return (
      <span
        className={`${sizeClass} rounded-full bg-[#F1EEE9] border-2 border-[#E4E0DA] flex items-center justify-center font-bold text-[18px] sm:text-[20px] text-[#111111] overflow-hidden relative shrink-0`}
      >
        <span>{getChannelInitials(stream.channel_name || stream.channel)}</span>
        {src && (
          <img
            src={src}
            alt={stream.channel_name}
            loading="lazy"
            onError={() => {
              setFailedThumbKeys((prev) => ({
                ...prev,
                [thumbKey]: (prev[thumbKey] || 0) + 1,
              }));
            }}
            className="absolute inset-0 w-full h-full object-cover"
          />
        )}
      </span>
    );
  };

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
                  trackEvent('ranking_v2_nav_cta_contact');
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

          {/* Mobile Drawer */}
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
                  trackEvent('ranking_v2_nav_cta_contact');
                  onNavigateContact('Reporte de audiencia');
                }}
                className="sm:hidden mt-2 text-center bg-white text-[#111111] font-semibold text-[15px] px-5 py-3 rounded-full"
              >
                Solicitar reporte
              </a>
            </div>
          )}
        </header>

        <main className="pt-8 px-1 sm:px-2">
          {/* PAGE HEADER */}
          <header className="flex justify-between items-end gap-4 flex-wrap">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="inline-flex items-center gap-1.5 bg-[#B42318] text-white font-bold text-[11px] px-2.5 py-0.5 rounded-full tracking-[0.03em]">
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                  <span>EN VIVO</span>
                </span>
                <span className="text-[15px] text-[#555555]">
                  Actualizado: {lastUpdate}
                </span>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={isRefreshing}
                  title="Actualizar ranking"
                  className="inline-flex items-center gap-1.5 bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] text-[13px] font-medium px-3 py-1 rounded-full transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>Actualizar</span>
                </button>
                {onShareTwitter && (
                  <button
                    type="button"
                    onClick={onShareTwitter}
                    disabled={isCapturing}
                    className="inline-flex items-center gap-1.5 bg-[#0E0E0E] hover:bg-[#2a2a2a] text-white text-[13px] font-semibold px-3.5 py-1 rounded-full transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{isCapturing ? 'Capturando…' : 'Compartir Top 3'}</span>
                  </button>
                )}
              </div>

              <h1 className="mt-2.5 text-[36px] sm:text-[44px] leading-[1.05] font-bold tracking-[-0.02em] text-[#111111]">
                Ranking en vivo
              </h1>
            </div>

            <p className="text-[16px] sm:text-[18px] leading-[1.4] text-[#444444] max-w-[520px]">
              Espectadores actuales y actividad en el chat de los streams argentinos que están al
              aire ahora.
            </p>
          </header>

          {/* 5 KPI CARDS */}
          <section
            aria-label="Resumen en vivo"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 mt-6 mb-8"
          >
            <div className="bg-[#CC4700] text-white rounded-[22px] px-[22px] py-[18px] col-span-2 sm:col-span-1">
              <div className="text-[34px] sm:text-[38px] font-semibold leading-none tabular-nums">
                {isLoading && streams.length === 0 ? '—' : formatNumber(kpis.totalViewers)}
              </div>
              <div className="mt-1.5 text-[15px] text-white/95">espectadores en vivo</div>
            </div>

            <div className="bg-white text-[#111111] rounded-[22px] px-[22px] py-[18px]">
              <div className="text-[34px] sm:text-[38px] font-semibold leading-none tabular-nums">
                {isLoading && streams.length === 0 ? '—' : formatNumber(kpis.streamsCount)}
              </div>
              <div className="mt-1.5 text-[15px] text-[#444444]">streams en vivo</div>
            </div>

            <div className="bg-white text-[#111111] rounded-[22px] px-[22px] py-[18px]">
              <div className="text-[34px] sm:text-[38px] font-semibold leading-none tabular-nums">
                {isLoading && streams.length === 0 ? '—' : formatNumber(kpis.totalLikes)}
              </div>
              <div className="mt-1.5 text-[15px] text-[#444444]">likes</div>
            </div>

            <div className="bg-white text-[#111111] rounded-[22px] px-[22px] py-[18px]">
              <div className="text-[34px] sm:text-[38px] font-semibold leading-none tabular-nums">
                {isLoading && streams.length === 0 ? '—' : formatNumber(kpis.totalMessages)}
              </div>
              <div className="mt-1.5 text-[15px] text-[#444444]">mensajes</div>
            </div>

            <div className="bg-white text-[#111111] rounded-[22px] px-[22px] py-[18px]">
              <div className="text-[34px] sm:text-[38px] font-semibold leading-none tabular-nums">
                {isLoading && streams.length === 0 ? '—' : formatPercentAr(kpis.weightedChatPct)}
              </div>
              <div className="mt-1.5 text-[15px] text-[#444444]">actividad en el chat</div>
            </div>
          </section>

          {/* ERROR BANNER */}
          {dbError && (
            <div className="mb-6 p-5 bg-white border border-[#B42318]/30 rounded-[22px] text-[#B42318] text-[15px] flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{dbError}</span>
              </div>
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="inline-flex items-center gap-2 bg-[#0E0E0E] text-white text-[14px] font-semibold px-4 py-2 rounded-full cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Reintentar</span>
              </button>
            </div>
          )}

          {/* LIVE RANKING SECTION */}
          <section id="live" aria-label="Canales en vivo">
            {/* Search & Sort Controls */}
            <div className="flex justify-between items-center gap-4 flex-wrap">
              <div className="relative flex-1 min-w-[240px] max-w-[420px]">
                <label htmlFor="ranking-v2-search" className="sr-only">
                  Buscar canal o stream
                </label>
                <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-[#666666] pointer-events-none" />
                <input
                  id="ranking-v2-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar canal o stream…"
                  className="w-full h-[48px] rounded-full border border-[#E4E0DA] bg-white pl-11 pr-10 text-[16px] text-[#111111] placeholder:text-[#777777] focus:outline-none focus:border-[#0E0E0E] transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#666666] hover:text-[#111111] text-sm font-semibold cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>

              <div
                className="flex gap-2 items-center flex-wrap"
                role="group"
                aria-label="Ordenar streams en vivo"
              >
                <span className="text-[15px] text-[#555555]">Ordenar por</span>
                {SORT_OPTIONS.map((opt) => {
                  const isActive = sortBy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        setSortBy(opt.id);
                        trackEvent('sort_home_streams', { sort_by: opt.id, version: 'v2' });
                      }}
                      className={`inline-flex items-center h-9 px-3.5 rounded-full border text-[14px] font-medium transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
                          : 'bg-white text-[#1a1a1a] border-[#E4E0DA] hover:bg-[#F1EEE9]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Desktop Column Header */}
            <div className="hidden lg:grid grid-cols-[56px_64px_minmax(0,1fr)_210px_210px] gap-[18px] pt-[22px] pb-2 px-6 text-[13px] tracking-[0.06em] uppercase text-[#666666] font-medium">
              <span>Puesto</span>
              <span />
              <span>Canal</span>
              <span className="text-right">Espectadores ahora</span>
              <span className="text-right">Actividad en el chat</span>
            </div>

            {/* Loading Skeleton */}
            {isLoading && streams.length === 0 ? (
              <div className="mt-4 lg:mt-0 flex flex-col gap-2.5">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="bg-white rounded-[22px] px-6 py-[18px] animate-pulse grid grid-cols-[44px_56px_minmax(0,1fr)] lg:grid-cols-[56px_64px_minmax(0,1fr)_210px_210px] gap-[18px] items-center"
                  >
                    <div className="w-12 h-12 rounded-full bg-[#F1EEE9]" />
                    <div className="w-16 h-16 rounded-full bg-[#F1EEE9]" />
                    <div className="space-y-2.5">
                      <div className="h-5 w-48 rounded-full bg-[#F1EEE9]" />
                      <div className="h-3.5 w-3/4 rounded-full bg-[#F1EEE9]" />
                      <div className="h-2 w-full rounded-full bg-[#F1EEE9]" />
                    </div>
                    <div className="hidden lg:block h-10 w-28 rounded-xl bg-[#F1EEE9] justify-self-end" />
                    <div className="hidden lg:block h-10 w-24 rounded-xl bg-[#F1EEE9] justify-self-end" />
                  </div>
                ))}
              </div>
            ) : visibleRankedStreams.length === 0 ? (
              <div className="mt-4 bg-white rounded-[22px] border border-[#E4E0DA] px-6 py-12 text-center space-y-2.5">
                <Radio className="w-8 h-8 mx-auto text-[#B33F00]" />
                <p className="text-[17px] font-semibold text-[#111111]">
                  {isSearching
                    ? 'No hay canales en vivo con esa búsqueda.'
                    : 'No hay canales transmitiendo en vivo en este momento.'}
                </p>
                {isSearching ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="mt-1 inline-flex items-center justify-center bg-[#0E0E0E] text-white font-semibold text-[14px] px-6 py-2.5 rounded-full cursor-pointer"
                  >
                    Limpiar búsqueda
                  </button>
                ) : (
                  <p className="text-[14px] text-[#666666]">
                    Revisá más abajo las transmisiones destacadas finalizadas en las últimas 24
                    horas.
                  </p>
                )}
              </div>
            ) : (
              <>
                <div className="mt-4 lg:mt-0 flex flex-col gap-2.5">
                  {visibleRankedStreams.map(({ stream, rank }) => {
                    const viewers = getStreamViewers(stream);
                    const chatRatioPct = getStreamChatRatio(stream) * 100;
                    const likes = Number(stream.current_likes || 0);
                    const comments = Number(stream.comments_count || 0);
                    const uniqueChatters = Number(stream.unique_commentators || 0);
                    const superchatsTotal = Number(stream.superchats_total || 0);
                    const barPct = Math.max(
                      3,
                      Math.min(100, Number(((viewers / maxLiveViewers) * 100).toFixed(1)))
                    );

                    const rankClasses =
                      rank === 1
                        ? 'bg-[#CC4700] text-white'
                        : rank === 2 || rank === 3
                        ? 'bg-[#0E0E0E] text-white'
                        : 'bg-[#F1EEE9] text-[#111111]';

                    return (
                      <div
                        key={stream.video_id}
                        id={stream.video_id}
                        role="link"
                        tabIndex={0}
                        onClick={() => onNavigateChannel(stream.channel)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigateChannel(stream.channel);
                          }
                        }}
                        className="bg-white rounded-[22px] border-2 border-transparent hover:bg-[#FAF7F3] hover:border-[#E4E0DA] focus-visible:outline-3 focus-visible:outline-[#0E0E0E] focus-visible:outline-offset-2 transition-colors px-4 py-4 sm:px-6 sm:py-[18px] cursor-pointer grid grid-cols-[44px_56px_minmax(0,1fr)] lg:grid-cols-[56px_64px_minmax(0,1fr)_210px_210px] gap-x-3.5 gap-y-3 lg:gap-[18px] items-center group"
                      >
                        {/* Rank Circle */}
                        <span
                          className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center font-bold text-[16px] sm:text-[18px] tabular-nums shrink-0 row-span-2 lg:row-span-1 self-start lg:self-center ${rankClasses}`}
                        >
                          {rank}
                        </span>

                        {/* Channel Avatar */}
                        <a
                          href={`/v2/channel/${stream.channel}`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onNavigateChannel(stream.channel);
                          }}
                          className="row-span-2 lg:row-span-1 self-start lg:self-center shrink-0"
                          title={`Ver métricas de ${stream.channel_name}`}
                        >
                          {renderChannelAvatar(stream, 'w-14 h-14 sm:w-16 sm:h-16')}
                        </a>

                        {/* Channel Info + Badges + Relative Bar */}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <a
                              href={`/v2/channel/${stream.channel}`}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onNavigateChannel(stream.channel);
                              }}
                              className="text-[19px] sm:text-[22px] font-bold leading-[1.15] tracking-[-0.01em] text-[#111111] group-hover:text-[#CC4700] transition-colors truncate max-w-full"
                            >
                              {stream.channel_name}
                            </a>
                            <span className="inline-flex items-center gap-1.5 bg-[#B42318] text-white font-bold text-[11px] px-2.5 py-0.5 rounded-full tracking-[0.03em] shrink-0">
                              EN VIVO
                            </span>
                          </div>

                          <p
                            className="text-[14px] text-[#555555] mt-1 truncate"
                            title={stream.video_title}
                          >
                            {stream.video_title || 'Transmisión en vivo'}
                          </p>

                          <div className="flex gap-1.5 flex-wrap mt-2.5">
                            <span className="inline-flex items-center gap-1 bg-[#F1EEE9] rounded-full px-3 py-1 text-[13px] font-medium text-[#111111] tabular-nums">
                              <b className="font-bold">{formatNumber(likes)}</b> likes
                            </span>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenComments(stream);
                              }}
                              className="inline-flex items-center gap-1 bg-[#F1EEE9] hover:bg-[#FFE3D1] hover:text-[#7A2A00] rounded-full px-3 py-1 text-[13px] font-medium text-[#111111] tabular-nums transition-colors cursor-pointer"
                              title="Ver chat y mensajes destacados"
                            >
                              <b className="font-bold">{formatNumber(comments)}</b> mensajes
                            </button>

                            {superchatsTotal > 0 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenComments(stream);
                                }}
                                className="inline-flex items-center gap-1 bg-[#FFF1E8] hover:bg-[#FFE3D1] text-[#B33F00] rounded-full px-3 py-1 text-[13px] font-semibold tabular-nums transition-colors cursor-pointer"
                                title="Ver superchats"
                              >
                                <b className="font-bold">${formatNumber(superchatsTotal)}</b> ARS
                              </button>
                            )}
                          </div>

                          {/* Relative Viewers Bar */}
                          <div className="h-[8px] rounded-full bg-[#F1EEE9] mt-2.5 overflow-hidden">
                            <div
                              className="h-full bg-[#CC4700] rounded-full transition-all duration-300"
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                        </div>

                        {/* Mobile combined metrics row / Desktop two separate right-aligned columns */}
                        <div className="col-start-3 lg:contents flex items-end gap-7 flex-wrap">
                          <div className="lg:text-right">
                            <div className="text-[28px] sm:text-[36px] font-bold leading-none tracking-[-0.01em] text-[#B33F00] tabular-nums">
                              {formatNumber(viewers)}
                            </div>
                            <div className="text-[13px] text-[#555555] mt-1">
                              espectadores ahora
                            </div>
                          </div>

                          <div className="lg:text-right">
                            <div className="text-[28px] sm:text-[36px] font-bold leading-none tracking-[-0.01em] text-[#111111] tabular-nums">
                              {formatPercentAr(chatRatioPct)}
                            </div>
                            <div className="text-[13px] text-[#555555] mt-1 tabular-nums">
                              {formatNumber(uniqueChatters)} espectadores
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {!isSearching && (
                  <div className="text-center mt-6">
                    <button
                      type="button"
                      onClick={() => onNavigateContact()}
                      className="inline-flex items-center justify-center bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] font-semibold text-[15px] px-7 py-3.5 rounded-full transition-colors cursor-pointer"
                    >
                      Ver más
                    </button>
                  </div>
                )}
              </>
            )}

            <p className="mt-5 text-center text-[14px] text-[#666666]">
              Información de emisiones y audiencia basada en datos de YouTube.
            </p>
          </section>

          {/* RECENT FINISHED STREAMS (LAST 24H) */}
          {filteredRecentStreams.length > 0 && (
            <section
              aria-label="Transmisiones recientes"
              className="mt-14 pt-10 border-t border-[#E4E0DA]"
            >
              <div className="flex items-end justify-between gap-4 flex-wrap mb-4">
                <div>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h2 className="text-[26px] sm:text-[32px] font-bold tracking-[-0.01em] text-[#111111]">
                      Transmisiones recientes
                    </h2>
                    <span className="inline-flex items-center bg-white border border-[#E4E0DA] text-[#444444] text-[13px] font-semibold px-3 py-1 rounded-full">
                      Últimas 24 hs
                    </span>
                  </div>
                  <p className="mt-1 text-[15px] text-[#555555]">
                    Historial de directos finalizados registrados en las últimas 24 horas.
                  </p>
                </div>
              </div>

              <div className="hidden lg:grid grid-cols-[64px_minmax(0,1fr)_210px_210px] gap-[18px] pt-2 pb-2 px-6 text-[13px] tracking-[0.06em] uppercase text-[#666666] font-medium">
                <span />
                <span>Canal</span>
                <span className="text-right">Pico de espectadores</span>
                <span className="text-right">Actividad en el chat</span>
              </div>

              <div className="flex flex-col gap-2.5">
                {filteredRecentStreams.map((stream) => {
                  const rPeak = getStreamPeakViewers(stream);
                  const rLikes = Number(stream.current_likes || 0);
                  const rComments = Number(stream.comments_count || 0);
                  const rUniqueUsers = Number(stream.unique_commentators || 0);
                  const rSuperchatsTotal = Number(stream.superchats_total || 0);
                  const rChatPct = getStreamChatRatio(stream) * 100;
                  const barPct = Math.max(
                    3,
                    Math.min(100, Number(((rPeak / maxRecentViewers) * 100).toFixed(1)))
                  );

                  return (
                    <div
                      key={stream.video_id}
                      role="link"
                      tabIndex={0}
                      onClick={() => onNavigateChannel(stream.channel)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onNavigateChannel(stream.channel);
                        }
                      }}
                      className="bg-white rounded-[22px] border-2 border-transparent hover:bg-[#FAF7F3] hover:border-[#E4E0DA] transition-colors px-4 py-4 sm:px-6 sm:py-[18px] cursor-pointer grid grid-cols-[56px_minmax(0,1fr)] lg:grid-cols-[64px_minmax(0,1fr)_210px_210px] gap-x-4 gap-y-3 lg:gap-[18px] items-center group"
                    >
                      <a
                        href={`/v2/channel/${stream.channel}`}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onNavigateChannel(stream.channel);
                        }}
                        className="row-span-2 lg:row-span-1 self-start lg:self-center shrink-0"
                        title={`Ver métricas de ${stream.channel_name}`}
                      >
                        {renderChannelAvatar(stream, 'w-14 h-14 sm:w-16 sm:h-16')}
                      </a>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <a
                            href={`/v2/channel/${stream.channel}`}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onNavigateChannel(stream.channel);
                            }}
                            className="text-[18px] sm:text-[20px] font-bold leading-[1.15] tracking-[-0.01em] text-[#111111] group-hover:text-[#CC4700] transition-colors truncate max-w-full"
                          >
                            {stream.channel_name}
                          </a>
                          <span className="inline-flex items-center bg-[#F1EEE9] text-[#555555] font-semibold text-[11px] uppercase tracking-[0.03em] px-2.5 py-0.5 rounded-full shrink-0">
                            Finalizado
                          </span>
                        </div>

                        <p
                          className="text-[14px] text-[#555555] mt-1 truncate"
                          title={stream.video_title}
                        >
                          {stream.video_title || 'Emisión finalizada'}
                        </p>

                        <div className="flex gap-1.5 flex-wrap mt-2.5">
                          <span className="inline-flex items-center gap-1 bg-[#F1EEE9] rounded-full px-3 py-1 text-[13px] font-medium text-[#111111] tabular-nums">
                            <b className="font-bold">{formatNumber(rLikes)}</b> likes
                          </span>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenComments(stream);
                            }}
                            className="inline-flex items-center gap-1 bg-[#F1EEE9] hover:bg-[#FFE3D1] hover:text-[#7A2A00] rounded-full px-3 py-1 text-[13px] font-medium text-[#111111] tabular-nums transition-colors cursor-pointer"
                          >
                            <b className="font-bold">{formatNumber(rComments)}</b> mensajes
                          </button>

                          {rSuperchatsTotal > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenComments(stream);
                              }}
                              className="inline-flex items-center gap-1 bg-[#FFF1E8] hover:bg-[#FFE3D1] text-[#B33F00] rounded-full px-3 py-1 text-[13px] font-semibold tabular-nums transition-colors cursor-pointer"
                            >
                              <b className="font-bold">${formatNumber(rSuperchatsTotal)}</b> ARS
                            </button>
                          )}
                        </div>

                        <div className="h-[6px] rounded-full bg-[#F1EEE9] mt-2.5 overflow-hidden">
                          <div
                            className="h-full bg-[#0E0E0E]/35 rounded-full"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </div>

                      <div className="col-start-2 lg:contents flex items-end gap-7 flex-wrap">
                        <div className="lg:text-right">
                          <div className="text-[26px] sm:text-[32px] font-bold leading-none tracking-[-0.01em] text-[#B33F00] tabular-nums">
                            {formatNumber(rPeak)}
                          </div>
                          <div className="text-[13px] text-[#555555] mt-1">pico espectadores</div>
                        </div>

                        <div className="lg:text-right">
                          <div className="text-[26px] sm:text-[32px] font-bold leading-none tracking-[-0.01em] text-[#111111] tabular-nums">
                            {formatPercentAr(rChatPct)}
                          </div>
                          <div className="text-[13px] text-[#555555] mt-1 tabular-nums">
                            {formatNumber(rUniqueUsers)} espectadores
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
};
