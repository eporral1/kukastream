import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Search,
  BarChart2,
  MessageSquare,
  Youtube,
  Menu,
  X,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { Channel } from '../types';
import { formatNumber, formatSubs } from '../data/mockData';
import { ChannelCommentsModal } from './ChannelCommentsModal';
import { YouTubeSignInModal } from './YouTubeSignInModal';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';
import { CHANNEL_ADMIN_TOKEN, hasChannelAdminToken } from '../utils/channelAdminToken';
import { registerChannelsInCache } from '../utils/channelCache';

type ChannelSortOption = 'viewers' | 'chat_users';

const NAV_ITEMS = [
  { label: 'Home', path: '/v2/', isActive: false },
  { label: 'Marcas', path: '/v2/brands/ranking', isActive: false },
  { label: 'Ranking en vivo', path: '/v2/ranking', isActive: false },
  { label: 'Canales', path: '/v2/channels', isActive: true },
  { label: 'Streams', path: '/streams', isActive: false },
  { label: 'Superchats', path: '/superchats', isActive: false },
  { label: 'Face-Off', path: '/face-off', isActive: false },
];

const SORT_OPTIONS: Array<{ id: ChannelSortOption; label: string }> = [
  { id: 'viewers', label: 'Espectador promedio' },
  { id: 'chat_users', label: 'Actividad en el chat' },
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

function getChannelChatRatio(ch: Channel): number {
  const avgViewers = Number(ch.avg_viewers || 0);
  const avgUnique = Number(ch.avg_unique_commentators || 0);
  if (ch.chatters_per_viewer !== undefined && ch.chatters_per_viewer !== null) {
    return Math.min(1, Math.max(0, Number(ch.chatters_per_viewer) || 0));
  }
  return avgViewers > 0 ? Math.min(1, avgUnique / avgViewers) : 0;
}

interface ChannelsV2PageProps {
  channels?: Channel[];
  onChannelsLoaded?: (channels: Channel[]) => void;
  onNavigate: (path: string) => void;
  onNavigateChannel: (channelHandle: string) => void;
  onNavigateContact: (reason?: string) => void;
}

export const ChannelsV2Page: React.FC<ChannelsV2PageProps> = ({
  channels: initialChannels,
  onChannelsLoaded,
  onNavigate,
  onNavigateChannel,
  onNavigateContact,
}) => {
  const [channels, setChannels] = useState<Channel[]>(() =>
    Array.isArray(initialChannels) && initialChannels.length > 0 ? initialChannels : []
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () => !Array.isArray(initialChannels) || initialChannels.length === 0
  );
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<ChannelSortOption>('viewers');
  const [selectedCommentsChannel, setSelectedCommentsChannel] = useState<Channel | null>(null);
  const [isAdminMode, setIsAdminMode] = useState<boolean>(() => hasChannelAdminToken());
  const [showYouTubeModal, setShowYouTubeModal] = useState<boolean>(false);
  const [ytConnected, setYtConnected] = useState<boolean | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [failedThumbKeys, setFailedThumbKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const syncToken = () => setIsAdminMode(hasChannelAdminToken());
    syncToken();
    window.addEventListener('popstate', syncToken);
    return () => window.removeEventListener('popstate', syncToken);
  }, []);

  useEffect(() => {
    if (!isAdminMode) return;
    fetch('/api/detect-ads?action=youtube_auth_status', {
      headers: { 'X-App-Client': 'streamingargy' },
    })
      .then((r) => r.json())
      .then((d) => {
        if (d?.success) setYtConnected(Boolean(d.connected));
      })
      .catch(() => {});
  }, [isAdminMode]);

  const fetchChannels = useCallback(
    async (sort: ChannelSortOption, adminMode: boolean) => {
      setIsLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (sort) {
          params.append('sort', sort);
        }
        if (adminMode) {
          params.append('token', CHANNEL_ADMIN_TOKEN);
        }
        const queryString = params.toString();
        const url = queryString ? `/api/channels?${queryString}` : '/api/channels';
        const res = await fetch(url, {
          headers: {
            'X-App-Client': 'streamingargy',
          },
        });
        if (!res.ok) {
          throw new Error(`Error al cargar los canales (HTTP ${res.status})`);
        }
        const data = await res.json();
        if (data.success && Array.isArray(data.channels)) {
          setChannels(data.channels);
          registerChannelsInCache(data.channels);
          onChannelsLoaded?.(data.channels);
        } else {
          setChannels([]);
        }
      } catch (err: any) {
        console.error('[ChannelsV2Page] Error fetching channels:', err);
        setError(err?.message || 'No se pudieron cargar los canales en este momento.');
      } finally {
        setIsLoading(false);
      }
    },
    [onChannelsLoaded]
  );

  useEffect(() => {
    fetchChannels(sortBy, isAdminMode);
  }, [fetchChannels, sortBy, isAdminMode]);

  // All eligible channels sorted (before search filter) so ranks match /v2/ranking
  const rankedChannels = useMemo(() => {
    if (!Array.isArray(channels)) return [];
    const eligible = channels.filter((ch) => {
      if (!ch) return false;
      if (!isAdminMode) {
        if (ch.channel === '@Radio10am') return false;
        if (ch.active !== undefined && ch.active !== null) {
          const isActive = ch.active === 1 || ch.active === '1' || ch.active === true;
          if (!isActive) return false;
        }
      }
      return true;
    });

    const sorted = [...eligible].sort((a, b) => {
      const aAvg = Number(a.avg_viewers) || 0;
      const bAvg = Number(b.avg_viewers) || 0;
      const aChatRatio = getChannelChatRatio(a);
      const bChatRatio = getChannelChatRatio(b);

      if (sortBy === 'chat_users') {
        return bChatRatio - aChatRatio || bAvg - aAvg;
      }
      return bAvg - aAvg || bChatRatio - aChatRatio;
    });

    return sorted.map((channel, idx) => ({ channel, rank: idx + 1 }));
  }, [channels, sortBy, isAdminMode]);

  const isSearching = searchQuery.trim().length > 0;

  const visibleRankedChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return isAdminMode ? rankedChannels : rankedChannels.slice(0, 10);
    }
    const matched = rankedChannels.filter(({ channel }) => {
      const hay = `${channel.channel_name || ''} ${channel.channel || ''} ${channel.description || ''}`.toLowerCase();
      return hay.includes(q);
    });
    return isAdminMode ? matched : matched.slice(0, 10);
  }, [rankedChannels, searchQuery, isAdminMode]);

  const maxAvgViewers = useMemo(() => {
    return Math.max(1, ...rankedChannels.map(({ channel }) => Number(channel.avg_viewers) || 0));
  }, [rankedChannels]);

  useEffect(() => {
    const sourceList = visibleRankedChannels.length > 0
      ? visibleRankedChannels.map((x) => x.channel)
      : channels;
    const channelNames = Array.from(
      new Set(
        sourceList
          .map((c) => (c.channel_name || c.channel || '').trim())
          .filter(Boolean)
      )
    );

    updateSeoMeta({
      title: `${SITE_NAME} - Canales`,
      ...(channelNames.length > 0 ? { description: channelNames.join(', ') } : {}),
    });
  }, [visibleRankedChannels, channels]);

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const renderChannelAvatar = (channel: Channel) => {
    const thumbKey = `${channel.channel_id || channel.channel}-${channel.thumb || ''}`;
    const hasFailed = Boolean(failedThumbKeys[thumbKey]);
    const showImg = Boolean(channel.thumb && !hasFailed);

    return (
      <span className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-[#F1EEE9] border-2 border-[#E4E0DA] flex items-center justify-center font-bold text-[18px] sm:text-[20px] text-[#111111] overflow-hidden relative shrink-0">
        <span>{getChannelInitials(channel.channel_name || channel.channel)}</span>
        {showImg && (
          <img
            src={channel.thumb}
            alt={channel.channel_name || channel.channel}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => {
              setFailedThumbKeys((prev) => ({ ...prev, [thumbKey]: true }));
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
                  trackEvent('channels_v2_nav_cta_contact');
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
                  trackEvent('channels_v2_nav_cta_contact');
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
          <header className="flex justify-between items-end gap-4 flex-wrap mb-7">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="text-[15px] text-[#555555]">
                  {isAdminMode
                    ? `Mostrando ${rankedChannels.length} canales · Últimos 7 días hábiles`
                    : 'Últimos 7 días hábiles'}
                </span>

                {isAdminMode && (
                  <button
                    type="button"
                    onClick={() => setShowYouTubeModal(true)}
                    className={`inline-flex items-center gap-1.5 text-[13px] font-semibold px-3.5 py-1 rounded-full transition-colors cursor-pointer border ${
                      ytConnected
                        ? 'bg-[#ECFDF3] hover:bg-[#D1FADF] text-[#067647] border-[#067647]/25'
                        : 'bg-[#FEF2F2] hover:bg-[#FEE4E2] text-[#B42318] border-[#B42318]/25'
                    }`}
                    title="Configurar sesión de YouTube para análisis de frames y subtítulos"
                  >
                    <Youtube className="w-3.5 h-3.5" />
                    <span>{ytConnected ? 'YouTube ✓' : 'Conectar YouTube'}</span>
                  </button>
                )}
              </div>

              <h1 className="mt-2 text-[36px] sm:text-[44px] leading-[1.05] font-bold tracking-[-0.02em] text-[#111111]">
                Canales
              </h1>
            </div>

            <p className="text-[16px] sm:text-[18px] leading-[1.4] text-[#444444] max-w-[520px]">
              Promedio de espectadores y actividad en el chat de los canales argentinos de streaming
              en los últimos 7 días hábiles.
            </p>
          </header>

          {/* ERROR BANNER */}
          {error && (
            <div className="mb-6 p-5 bg-white border border-[#B42318]/30 rounded-[22px] text-[#B42318] text-[15px] flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => fetchChannels(sortBy, isAdminMode)}
                disabled={isLoading}
                className="inline-flex items-center gap-2 bg-[#0E0E0E] text-white text-[14px] font-semibold px-4 py-2 rounded-full cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                <span>Reintentar</span>
              </button>
            </div>
          )}

          {/* CHANNELS LIST SECTION */}
          <section aria-label="Listado de canales">
            {/* Search & Sort Controls — identical to /v2/ranking */}
            <div className="flex justify-between items-center gap-4 flex-wrap">
              <div className="relative flex-1 min-w-[240px] max-w-[420px]">
                <label htmlFor="channels-v2-search" className="sr-only">
                  Buscar canal
                </label>
                <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-[#666666] pointer-events-none" />
                <input
                  id="channels-v2-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar canal…"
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
                aria-label="Ordenar canales"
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
                        trackEvent('sort_channels', { sort_by: opt.id, version: 'v2' });
                      }}
                      className={`inline-flex items-center h-9 px-3.5 rounded-full border text-[14px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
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

            {/* Desktop Column Header — identical 5-column grid to /v2/ranking */}
            <div className="hidden lg:grid grid-cols-[56px_64px_minmax(0,1fr)_210px_210px] gap-[18px] pt-[22px] pb-2 px-6 text-[13px] tracking-[0.06em] uppercase text-[#666666] font-medium">
              <span>Puesto</span>
              <span />
              <span>Canal</span>
              <span className="text-right">Espectadores promedio</span>
              <span className="text-right">Actividad en el chat</span>
            </div>

            {/* Loading Skeleton */}
            {isLoading && visibleRankedChannels.length === 0 ? (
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
            ) : visibleRankedChannels.length === 0 ? (
              <div className="mt-4 bg-white rounded-[22px] border border-[#E4E0DA] px-6 py-12 text-center space-y-2.5">
                <p className="text-[17px] font-semibold text-[#111111]">
                  {isSearching
                    ? 'No se encontraron canales con esa búsqueda.'
                    : 'No hay canales disponibles en este momento.'}
                </p>
                {isSearching && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="mt-1 inline-flex items-center justify-center bg-[#0E0E0E] text-white font-semibold text-[14px] px-6 py-2.5 rounded-full cursor-pointer"
                  >
                    Limpiar búsqueda
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="mt-4 lg:mt-0 flex flex-col gap-2.5">
                  {visibleRankedChannels.map(({ channel, rank }, idx) => {
                    const isChannelActive =
                      channel.active === undefined ||
                      channel.active === null ||
                      channel.active === 1 ||
                      channel.active === '1' ||
                      channel.active === true;
                    const hasSuperchats =
                      (channel.superchats_count && channel.superchats_count > 0) ||
                      (channel.comments_sample &&
                        channel.comments_sample.some((c) => c.is_superchat));
                    const avgViewers = Number(channel.avg_viewers || 0);
                    const avgUnique = Number(channel.avg_unique_commentators || 0);
                    const chatRatioPct = getChannelChatRatio(channel) * 100;
                    const barPct = Math.max(
                      3,
                      Math.min(100, Number(((avgViewers / maxAvgViewers) * 100).toFixed(1)))
                    );

                    const rankClasses =
                      rank === 1
                        ? 'bg-[#CC4700] text-white'
                        : rank === 2 || rank === 3
                        ? 'bg-[#0E0E0E] text-white'
                        : 'bg-[#F1EEE9] text-[#111111]';

                    return (
                      <div
                        key={`${channel.channel_id || 'ch'}-${channel.channel || ''}-${idx}`}
                        role="link"
                        tabIndex={0}
                        onClick={() => onNavigateChannel(channel.channel)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigateChannel(channel.channel);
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
                          href={`/v2/channel/${channel.channel}`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onNavigateChannel(channel.channel);
                          }}
                          className="row-span-2 lg:row-span-1 self-start lg:self-center shrink-0"
                          title={`Ver métricas de ${channel.channel_name}`}
                        >
                          {renderChannelAvatar(channel)}
                        </a>

                        {/* Channel Info + Action Pills + Relative Bar */}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <a
                              href={`/v2/channel/${channel.channel}`}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onNavigateChannel(channel.channel);
                              }}
                              className="text-[19px] sm:text-[22px] font-bold leading-[1.15] tracking-[-0.01em] text-[#111111] group-hover:text-[#CC4700] transition-colors truncate max-w-full"
                            >
                              {channel.channel_name}
                            </a>

                            {Number(channel.subs) > 0 && (
                              <span className="text-[13px] font-medium text-[#555555] tabular-nums shrink-0">
                                {formatSubs(channel.subs)} subs
                              </span>
                            )}

                            {isAdminMode && !isChannelActive && (
                              <span className="inline-flex items-center bg-[#F1EEE9] text-[#555555] font-semibold text-[11px] uppercase tracking-[0.03em] px-2.5 py-0.5 rounded-full shrink-0">
                                Inactivo
                              </span>
                            )}
                          </div>

                          {channel.description && (
                            <p
                              className="text-[14px] text-[#555555] mt-1 truncate"
                              title={channel.description}
                            >
                              {channel.description}
                            </p>
                          )}

                          <div className="flex gap-1.5 flex-wrap mt-2.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onNavigateChannel(channel.channel);
                              }}
                              className="inline-flex items-center gap-1.5 bg-[#F1EEE9] hover:bg-[#E4E0DA] rounded-full px-3 py-1 text-[13px] font-semibold text-[#111111] transition-colors cursor-pointer"
                            >
                              <BarChart2 className="w-3.5 h-3.5 text-[#CC4700]" />
                              <span>Métricas</span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCommentsChannel(channel);
                              }}
                              className="inline-flex items-center gap-1.5 bg-[#F1EEE9] hover:bg-[#FFE3D1] hover:text-[#7A2A00] rounded-full px-3 py-1 text-[13px] font-semibold text-[#111111] transition-colors cursor-pointer"
                              title="Ver mensajes y superchats del canal"
                            >
                              <MessageSquare className="w-3.5 h-3.5 text-[#CC4700]" />
                              <span>Mensajes</span>
                              {channel.comments_sample && channel.comments_sample.length > 0 && (
                                <span className="bg-[#0E0E0E] text-white px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none tabular-nums">
                                  {channel.comments_sample.length}
                                </span>
                              )}
                            </button>

                            {hasSuperchats && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedCommentsChannel(channel);
                                }}
                                className="inline-flex items-center gap-1 bg-[#FFF1E8] hover:bg-[#FFE3D1] text-[#B33F00] rounded-full px-3 py-1 text-[13px] font-semibold tabular-nums transition-colors cursor-pointer"
                                title="Ver superchats"
                              >
                                <b className="font-bold">{channel.superchats_count}</b>
                                <span>superchats</span>
                                {channel.superchats_total_ars
                                  ? ` (~$${formatNumber(channel.superchats_total_ars)})`
                                  : ''}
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

                        {/* Mobile combined metrics / Desktop two right-aligned columns */}
                        <div className="col-start-3 lg:contents flex items-end gap-7 flex-wrap">
                          <div className="lg:text-right">
                            <div className="text-[28px] sm:text-[36px] font-bold leading-none tracking-[-0.01em] text-[#B33F00] tabular-nums">
                              {formatNumber(avgViewers)}
                            </div>
                            <div className="text-[13px] text-[#555555] mt-1">
                              espectadores promedio
                            </div>
                          </div>

                          <div className="lg:text-right">
                            <div className="text-[28px] sm:text-[36px] font-bold leading-none tracking-[-0.01em] text-[#111111] tabular-nums">
                              {formatPercentAr(chatRatioPct)}
                            </div>
                            <div className="text-[13px] text-[#555555] mt-1 tabular-nums">
                              {formatNumber(avgUnique)} espectadores
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {!isAdminMode && !isSearching && (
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
              Información de canales y audiencia basada en datos de YouTube.
            </p>
          </section>
        </main>
      </div>

      {/* Modal for Channel Comments & Superchats */}
      {selectedCommentsChannel && (
        <ChannelCommentsModal
          channel={selectedCommentsChannel}
          isOpen={Boolean(selectedCommentsChannel)}
          onClose={() => setSelectedCommentsChannel(null)}
        />
      )}

      {/* YouTube Sign-In Modal (Admin Mode) */}
      {isAdminMode && (
        <YouTubeSignInModal
          isOpen={showYouTubeModal}
          onClose={() => setShowYouTubeModal(false)}
          onAuthChanged={(st) => setYtConnected(st.connected)}
        />
      )}
    </div>
  );
};
