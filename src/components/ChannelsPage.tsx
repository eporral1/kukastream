import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Channel } from '../types';
import { formatNumber, formatSubs } from '../data/mockData';
import { ChannelCommentsModal } from './ChannelCommentsModal';
import { Search, ExternalLink, BarChart2, Radio, Heart, MessageSquare, DollarSign, Sparkles, Youtube } from 'lucide-react';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';
import { calculateChannelEngagement } from '../utils/engagement';
import { CHANNEL_ADMIN_TOKEN, hasChannelAdminToken } from '../utils/channelAdminToken';
import { YouTubeSignInModal } from './YouTubeSignInModal';
import { registerChannelsInCache } from '../utils/channelCache';

interface ChannelsPageProps {
  channels?: Channel[];
  onChannelsLoaded?: (channels: Channel[]) => void;
  onNavigateChannel: (channelId: string) => void;
  onNavigateContact?: () => void;
}

type ChannelSortOption = 'engagement' | 'viewers' | 'likes' | 'comments' | 'chat_users';

export const ChannelsPage: React.FC<ChannelsPageProps> = ({
  channels: initialChannels,
  onChannelsLoaded,
  onNavigateChannel,
  onNavigateContact,
}) => {
  const [channels, setChannels] = useState<Channel[]>(() =>
    Array.isArray(initialChannels) && initialChannels.length > 0 ? initialChannels : []
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () => !Array.isArray(initialChannels) || initialChannels.length === 0
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [selectedCommentsChannel, setSelectedCommentsChannel] = useState<Channel | null>(null);
  const [filterSuperchatsOnly, setFilterSuperchatsOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<ChannelSortOption>('viewers');
  const [isAdminMode, setIsAdminMode] = useState<boolean>(() => hasChannelAdminToken());
  const [showYouTubeModal, setShowYouTubeModal] = useState<boolean>(false);
  const [ytConnected, setYtConnected] = useState<boolean | null>(null);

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
        if (res.ok) {
          const data = await res.json();
          if (data.success && Array.isArray(data.channels)) {
            setChannels(data.channels);
            registerChannelsInCache(data.channels);
            onChannelsLoaded?.(data.channels);
          } else {
            setChannels([]);
          }
        }
      } catch (err) {
        console.error('Error fetching channels:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [onChannelsLoaded]
  );

  useEffect(() => {
    fetchChannels(sortBy, isAdminMode);
  }, [fetchChannels, sortBy, isAdminMode]);

  const filteredChannels = useMemo(() => {
    if (!Array.isArray(channels)) return [];
    const list = channels.filter((ch) => {
      if (!ch) return false;
      if (!isAdminMode) {
        if (ch.channel === '@Radio10am') return false;

        // Solo mostrar los canales activos (active = 1)
        if (ch.active !== undefined && ch.active !== null) {
          const isActive = ch.active === 1 || ch.active === '1' || ch.active === true;
          if (!isActive) return false;
        }
      }

      const channelName = (ch.channel_name || '').toLowerCase();
      const channelHandle = (ch.channel || '').toLowerCase();
      const description = (ch.description || '').toLowerCase();
      const tags = (ch.tags || '').toLowerCase();
      const query = (searchQuery || '').toLowerCase();
      const selected = (selectedTag || 'all').toLowerCase();

      const matchesSearch =
        channelName.includes(query) ||
        channelHandle.includes(query) ||
        description.includes(query);
      const matchesTag =
        selected === 'all' || tags.includes(selected);

      const hasSuperchats = (ch.superchats_count && ch.superchats_count > 0) ||
        (ch.comments_sample && ch.comments_sample.some(c => c.is_superchat));

      const matchesSuperchatFilter = !filterSuperchatsOnly || hasSuperchats;

      return matchesSearch && matchesTag && matchesSuperchatFilter;
    });

    return list.sort((a, b) => {
      const aAvg = Number(a.avg_viewers) || 0;
      const bAvg = Number(b.avg_viewers) || 0;
      const aLikesRatio = a.likes_per_viewer !== undefined ? Number(a.likes_per_viewer) : (aAvg > 0 ? (Number(a.avg_likes || 0) / aAvg) : 0);
      const bLikesRatio = b.likes_per_viewer !== undefined ? Number(b.likes_per_viewer) : (bAvg > 0 ? (Number(b.avg_likes || 0) / bAvg) : 0);
      const aChatRatio = a.chatters_per_viewer !== undefined ? Math.min(1, Number(a.chatters_per_viewer)) : (aAvg > 0 ? Math.min(1, Number(a.avg_unique_commentators || 0) / aAvg) : 0);
      const bChatRatio = b.chatters_per_viewer !== undefined ? Math.min(1, Number(b.chatters_per_viewer)) : (bAvg > 0 ? Math.min(1, Number(b.avg_unique_commentators || 0) / bAvg) : 0);
      const aMsgsPerUser = a.comments_per_user !== undefined ? Number(a.comments_per_user) : (Number(a.avg_unique_commentators || 0) > 0 ? (Number(a.avg_comments || 0) / Number(a.avg_unique_commentators)) : 0);
      const bMsgsPerUser = b.comments_per_user !== undefined ? Number(b.comments_per_user) : (Number(b.avg_unique_commentators || 0) > 0 ? (Number(b.avg_comments || 0) / Number(b.avg_unique_commentators)) : 0);

      if (sortBy === 'likes') {
        return bLikesRatio - aLikesRatio || bAvg - aAvg;
      }
      if (sortBy === 'chat_users') {
        return bChatRatio - aChatRatio || bAvg - aAvg;
      }
      if (sortBy === 'comments') {
        return bMsgsPerUser - aMsgsPerUser || bAvg - aAvg;
      }
      // default: 'viewers'
      return bAvg - aAvg;
    });
  }, [channels, searchQuery, selectedTag, filterSuperchatsOnly, sortBy, isAdminMode]);

  useEffect(() => {
    const sourceList = filteredChannels.length > 0 ? filteredChannels : channels;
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
  }, [filteredChannels, channels]);

  return (
    <div className="space-y-6">
      {/* Title & Search header */}
      <div className="text-center pt-2 pb-6">
        <h2 className="text-3xl sm:text-4xl font-extrabold text-gray-900 mb-3 tracking-tight">
        Canales
        </h2>
        <p className="text-gray-600 max-w-xl mx-auto text-sm sm:text-base">
          
        </p>

        {/* Search bar */}
        <div className="mt-6 max-w-md mx-auto relative">
          <Search className="w-5 h-5 absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar..."
            className="w-full pl-11 pr-4 py-2.5 rounded-xl border border-gray-200 bg-white shadow-xs focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm text-gray-900 transition-all placeholder:text-gray-400"
          />
        </div>
      </div>

      {/* Filter Tabs & Superchat Filter Toggle */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pb-2">
        {/*<div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
          {['all', 'stream', 'entretenimiento', 'política', 'radio', 'tv', 'deportes'].map((tag) => (
            <button
              key={tag}
              onClick={() => setSelectedTag(tag)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-all border cursor-pointer ${
                selectedTag === tag
                  ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
              }`}
            >
              {tag === 'all' ? 'Todos los Canales' : tag}
            </button>
          ))}
        </div>*/}

        {/* Superchat filter switch */}
        {/*<button
          onClick={() => setFilterSuperchatsOnly(!filterSuperchatsOnly)}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all border cursor-pointer shrink-0 ${
            filterSuperchatsOnly
              ? 'bg-amber-500 text-white border-amber-600 shadow-sm ring-2 ring-amber-300'
              : 'bg-white text-amber-900 border-amber-200 hover:bg-amber-50 shadow-2xs'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
          <span>{filterSuperchatsOnly ? 'Filtrando: Con Superchats' : 'Filtrar por Superchats'}</span>
        </button>*/}
      </div>

      {/* Channels List */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-gray-500 px-1">
          <span>
            {isAdminMode
              ? `Mostrando ${filteredChannels.length} canales · Últimos 7 días hábiles`
              : 'Últimos 7 días hábiles'}
          </span>

          <div className="flex items-center gap-2 flex-wrap">
            {isAdminMode && (
              <button
                type="button"
                onClick={() => setShowYouTubeModal(true)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  ytConnected
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                    : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                }`}
                title="Configurar sesión de YouTube para análisis de frames y subtítulos"
              >
                <Youtube className="w-3.5 h-3.5" />
                <span>{ytConnected ? 'YouTube ✓' : 'Conectar YouTube'}</span>
              </button>
            )}
            <label htmlFor="channels-sort-select" className="text-xs font-semibold text-gray-600 shrink-0">
              Ordenar por:
            </label>
            <select
              id="channels-sort-select"
              value={sortBy}
              onChange={(e) => {
                const val = e.target.value as ChannelSortOption;
                setSortBy(val);
                trackEvent('sort_channels', { sort_by: val });
              }}
              className="bg-white border border-gray-200 rounded-lg px-3 py-1.5 text-xs font-bold text-gray-800 shadow-2xs focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none cursor-pointer"
            >
              <option value="viewers">Espectador promedio</option>
              <option value="chat_users">Actividad en chat</option> 
              {/*<option value="comments">Mensajes / Usuario</option>*/}
            </select>
          </div>
        </div>

        {isLoading && filteredChannels.length === 0 ? (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="bg-white rounded-xl p-6 border border-gray-100 animate-pulse flex items-center space-x-4"
              >
                <div className="w-8 h-6 rounded bg-gray-200"></div>
                <div className="w-16 h-16 rounded-full bg-gray-200"></div>
                <div className="flex-1 space-y-2">
                  <div className="h-4 bg-gray-200 rounded w-1/3"></div>
                  <div className="h-3 bg-gray-100 rounded w-2/3"></div>
                </div>
              </div>
            ))}
          </div>
        ) : filteredChannels.length === 0 ? (
          <div className="bg-white rounded-xl p-12 text-center border border-gray-200 text-gray-500">
            No se encontraron canales para los filtros seleccionados.
          </div>
        ) : (
          <>
            {(isAdminMode ? filteredChannels : filteredChannels.slice(0, 10)).map((channel, index) => {
            const isChannelActive =
              channel.active === undefined ||
              channel.active === null ||
              channel.active === 1 ||
              channel.active === '1' ||
              channel.active === true;
            const hasSuperchats = (channel.superchats_count && channel.superchats_count > 0) ||
              (channel.comments_sample && channel.comments_sample.some(c => c.is_superchat));
            const avgViewers = Number(channel.avg_viewers || 0);
            const avgComments = Number(channel.avg_comments || 0);
            const avgUnique = Number(channel.avg_unique_commentators || 0);
            const channelChattersRatio = channel.chatters_per_viewer !== undefined
              ? Math.min(1, Number(channel.chatters_per_viewer))
              : (avgViewers > 0 ? Math.min(1, avgUnique / avgViewers) : 0);
            const channelMsgsPerUser = channel.comments_per_user !== undefined
              ? Number(channel.comments_per_user)
              : (avgUnique > 0 ? (avgComments / avgUnique) : 0);

            return (
              <div
                key={`${channel.channel_id || 'ch'}-${channel.channel || ''}-${index}`}
                onClick={() => onNavigateChannel(channel.channel)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigateChannel(channel.channel);
                  }
                }}
                className={`bg-white rounded-xl shadow-xs hover:shadow-lg transition-all duration-300 border overflow-hidden group hover:-translate-y-0.5 cursor-pointer ${
                  hasSuperchats ? 'border-amber-200/70 bg-gradient-to-r from-white via-white to-amber-50/20' : 'border-gray-100'
                }`}
              >
                <div className="p-4 md:p-6">
                  {/* Desktop Layout */}
                  <div className="hidden sm:flex items-center space-x-4">
                    {/* Rank */}
                    <div className="shrink-0 w-8 text-center font-bold text-gray-400 text-sm">
                      #{index + 1}
                    </div>

                    {/* Channel Info */}
                    <div className="flex items-center space-x-4 flex-1 min-w-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigateChannel(channel.channel);
                        }}
                        className="shrink-0 focus:outline-none cursor-pointer"
                      >
                        <img
                          src={channel.thumb}
                          alt={channel.channel_name}
                          className="w-16 h-16 rounded-full object-cover border-2 border-gray-200 group-hover:border-blue-500 transition-colors shadow-xs"
                        />
                      </button>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateChannel(channel.channel);
                            }}
                            className="font-bold text-gray-900 group-hover:text-blue-600 hover:text-blue-600 transition-colors truncate text-base sm:text-lg focus:outline-none cursor-pointer"
                          >
                            {channel.channel_name}
                          </button>
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                            {formatSubs(channel.subs)} subs
                          </span>

                          {isAdminMode && !isChannelActive && (
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-200 text-gray-700">
                              Inactivo
                            </span>
                          )}

                          {/* Superchat Highlight Tag if present */}
                          {hasSuperchats && (
                            <span className="inline-flex items-center gap-1 bg-gradient-to-r from-amber-500 to-yellow-500 text-white text-xs font-bold px-2 py-0.5 rounded-full shadow-xs">
                              <span>💰</span>
                              <span>
                                {channel.superchats_count} Superchats
                                {channel.superchats_total_ars ? ` (~$${formatNumber(channel.superchats_total_ars)})` : ''}
                              </span>
                            </span>
                          )}
                        </div>

                        <p className="text-sm text-gray-600 truncate mt-1">
                          {channel.description}
                        </p>

                        <div className="mt-2.5 flex items-center space-x-2 flex-wrap gap-y-1">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateChannel(channel.channel);
                            }}
                            className="inline-flex items-center gap-1 bg-purple-100 hover:bg-purple-200 text-purple-800 px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer"
                          >
                            <BarChart2 className="w-3 h-3" />
                            <span>Métricas</span>
                          </button>

                          {/* 💬 Button to View Comments & Superchats */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCommentsChannel(channel);
                            }}
                            className="inline-flex items-center gap-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/60 px-3 py-1 rounded-full text-xs font-bold transition-all cursor-pointer shadow-2xs hover:shadow-xs"
                          >
                           <span>💬</span>
                            <span>Mensajes</span>
                            {channel.comments_sample && channel.comments_sample.length > 0 && (
                              <span className="bg-emerald-600 text-white px-1.5 py-0.2 rounded-full text-[10px]">
                                {channel.comments_sample.length}
                              </span>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Statistics */}
                    <div className="flex items-center space-x-6 shrink-0 pl-4 border-l border-gray-100">
                      {/* Avg Viewers */}
                      <div className="text-center min-w-[90px]">
                        <div className="text-xs text-gray-400 font-semibold mb-0.5">ESPECTADORES</div>
                        <div className="text-2xl font-black text-blue-600">
                          {formatNumber(avgViewers)}
                        </div>
                        <div className="text-[10px] text-gray-500">PROMEDIO</div>
                      </div>

                      {/* activo en chat */}
                      <div className="text-center min-w-[85px]">
                        <div className="text-xs text-gray-400 font-semibold mb-0.5" title="Usuarios únicos en el chat / Espectadores">ACTIVIDAD EN CHAT</div>
                        <div className="text-2xl font-black text-emerald-600">
                          {channelChattersRatio > 0 ? `${(channelChattersRatio * 100).toFixed(1)}%` : '0%'}
                        </div>
                        <div className="text-[10px] text-gray-500 font-medium">
                          {formatNumber(avgUnique)} espectadores
                        </div>
                      </div>

                      {/* Mensajes / Usuario */}
                      {/*<div className="text-center min-w-[85px]">
                        <div className="text-xs text-gray-400 font-semibold mb-0.5" title="Mensajes / Usuarios únicos de chat">MENSAJES / ESP.</div>
                        <div className="text-2xl font-black text-amber-500">
                          {channelMsgsPerUser > 0 ? channelMsgsPerUser.toFixed(2) : '0.00'}
                        </div>
                        <div className="text-[10px] text-gray-500 font-medium">
                          {formatNumber(avgComments)} mensajes
                        </div>
                      </div>*/}
                    </div>
                  </div>

                  {/* Mobile Layout */}
                  <div className="sm:hidden">
                    <div className="flex items-start space-x-3">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigateChannel(channel.channel);
                        }}
                        className="shrink-0 cursor-pointer"
                      >
                        <img
                          src={channel.thumb}
                          alt={channel.channel_name}
                          className="w-12 h-12 rounded-full object-cover border-2 border-gray-200 group-hover:border-blue-500 transition-colors"
                        />
                      </button>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between flex-wrap gap-1">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateChannel(channel.channel);
                            }}
                            className="font-bold text-gray-900 group-hover:text-blue-600 text-sm leading-tight text-left cursor-pointer"
                          >
                            {channel.channel_name}
                          </button>
                          <div className="flex items-center gap-1.5">
                            {isAdminMode && !isChannelActive && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-gray-200 text-gray-700">
                                Inactivo
                              </span>
                            )}
                            <span className="text-xs text-gray-500 font-medium">
                              {formatSubs(channel.subs)}
                            </span>
                          </div>
                        </div>

                        {/* Superchat badge on mobile */}
                        {hasSuperchats && (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 bg-amber-500 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">
                              <span>💰</span>
                              <span>{channel.superchats_count} Superchats</span>
                            </span>
                          </div>
                        )}

                        <p className="text-xs text-gray-600 mt-1 line-clamp-2">
                          {channel.description}
                        </p>

                        <div className="flex items-center justify-between mt-3 pt-2 border-t border-gray-50 flex-wrap gap-2">
                          <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                            <div className="flex items-center space-x-1 text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200/60">
                              <Radio className="w-3 h-3" />
                              <span className="text-xs font-bold">
                                {formatNumber(avgViewers)} esp
                              </span>
                            </div>
                            <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200/60" title="Chatters / Espectadores">
                              👥 {channelChattersRatio > 0 ? `${(channelChattersRatio * 100).toFixed(1)}%` : '0%'} esp ({formatNumber(avgUnique)} chatters)
                            </div>
                            <div className="text-xs font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200/60" title="Mensajes / Usuario">
                              💬 {channelMsgsPerUser > 0 ? channelMsgsPerUser.toFixed(2) : '0.00'} msgs/usr ({formatNumber(avgComments)})
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {/* Button Ver Comments on Mobile */}
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCommentsChannel(channel);
                              }}
                              className="bg-emerald-100 hover:bg-emerald-200 text-emerald-800 px-2.5 py-1 rounded-full text-xs font-semibold flex items-center gap-1 cursor-pointer"
                            >
                              <MessageSquare className="w-3 h-3" />
                              <span>Comments</span>
                            </button>

                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onNavigateChannel(channel.channel);
                              }}
                              className="bg-purple-100 text-purple-800 px-2.5 py-1 rounded-full text-xs font-semibold cursor-pointer"
                            >
                              Métricas
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {!isAdminMode && (
            <div className="pt-2 flex justify-center">
              <button
                onClick={() => onNavigateContact?.()}
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm rounded-xl shadow-sm transition-colors cursor-pointer"
              >
                Ver más
              </button>
            </div>
          )}
          </>
        )}
      </div>

      {/* Modal for Comments and Superchats */}
      {selectedCommentsChannel && (
        <ChannelCommentsModal
          channel={selectedCommentsChannel}
          isOpen={!!selectedCommentsChannel}
          onClose={() => setSelectedCommentsChannel(null)}
        />
      )}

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
