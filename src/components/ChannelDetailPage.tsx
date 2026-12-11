import React, { useMemo, useState, useEffect, useRef } from 'react';
import { Channel, Stream, HourDayData, AvgDataPoint, MinuteDataPoint } from '../types';
import {
  formatNumber,
  formatSubs,
} from '../data/mockData';
import { HeatmapTable } from './HeatmapTable';
import { StreamLineChart } from './StreamLineChart';
import { StreamCommentsModal } from './StreamCommentsModal';
import { StreamVideoWithCaptions } from './StreamVideoWithCaptions';
import { isOctober2026OrLater, formatArgentinaDateTime, formatArgentinaDateTimeWithSeconds, formatUtcToArgentinaDateTime, shiftDbTimestampByHours } from '../utils/dateFilter';
import { ArrowLeft, ExternalLink, Calendar, Heart, Eye, MessageSquare, Users, Radio, RefreshCw, AlertCircle, Swords, Video, VideoOff, Megaphone, Sparkles, Subtitles, Square, ScanSearch, CheckCircle2, BarChart3, LineChart, Clock, Youtube } from 'lucide-react';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';
import { isStreamTitleBlocked } from '../config/streamFilters';
import { CHANNEL_ADMIN_TOKEN, hasChannelAdminToken } from '../utils/channelAdminToken';
import { buildChannelFixedDescription } from '../utils/channelSeo';
import { buildBrandStreamKey } from '../utils/brandStreamKey';
import { YouTubeSignInModal } from './YouTubeSignInModal';
import { getCachedChannelMeta, registerChannelsInCache, isValidChannelThumb } from '../utils/channelCache';

interface ChannelDetailPageProps {
  channel: Channel;
  liveStream?: Stream;
  onBack: () => void;
  onNavigateBrandStream?: (streamKey: string) => void;
}

// Reordena cronológicamente los puntos de transmisión que cruzan la medianoche (ej. 21:00 -> 23:45 -> 00:00 -> 04:30)
function sortTimelineChronologically<T extends { scrape_date: string; raw_date?: string }>(data: T[]): T[] {
  if (!data || data.length <= 1) return data;

  // 1. Si existe raw_date (timestamp completo), ordenar cronológicamente
  const hasRawDates = data.some((d) => d.raw_date);
  if (hasRawDates) {
    return [...data].sort((a, b) => {
      const timeA = a.raw_date ? new Date(a.raw_date).getTime() : 0;
      const timeB = b.raw_date ? new Date(b.raw_date).getTime() : 0;
      return timeA - timeB;
    });
  }

  // 2. Si solo tenemos 'HH:mm', corregir orden alfabético si horas de madrugada (< 12) quedaron antes que horas de noche (>= 18)
  let splitIndex = -1;
  for (let i = 0; i < data.length - 1; i++) {
    const parseHour = (str: string) => {
      const parts = str.split(':');
      return parseInt(parts[0], 10);
    };
    const hCurrent = parseHour(data[i].scrape_date);
    const hNext = parseHour(data[i + 1].scrape_date);

    if (hCurrent < 12 && hNext >= 18) {
      splitIndex = i + 1;
      break;
    }
  }

  if (splitIndex > 0) {
    const morningChunk = data.slice(0, splitIndex);
    const eveningChunk = data.slice(splitIndex);
    return [...eveningChunk, ...morningChunk];
  }

  return data;
}

// Variables booleanas para controlar la visibilidad temporal del Heatmap y Métricas Promedio
const SHOW_HEATMAP = false;
const SHOW_AVG_METRICS = false;

export const ChannelDetailPage: React.FC<ChannelDetailPageProps> = ({
  channel: initialChannel,
  liveStream: initialLiveStream,
  onBack,
  onNavigateBrandStream,
}) => {
  const [channel, setChannel] = useState<Channel>(() => {
    const cached = getCachedChannelMeta(initialChannel.channel || initialChannel.channel_id);
    if (!cached) return initialChannel;
    return {
      ...initialChannel,
      channel_id: initialChannel.channel_id || cached.channel_id || '',
      channel: initialChannel.channel || cached.channel,
      channel_name: initialChannel.channel_name || cached.channel_name,
      thumb: isValidChannelThumb(initialChannel.thumb) ? initialChannel.thumb : cached.thumb,
      subs: initialChannel.subs || cached.subs || 0,
      twitter: initialChannel.twitter || cached.twitter,
      tags: initialChannel.tags || cached.tags || 'stream',
      type: initialChannel.type || cached.type,
    };
  });
  const [liveStream, setLiveStream] = useState<Stream | undefined>(
    initialLiveStream?.live === 'live' && !isStreamTitleBlocked(initialLiveStream?.video_title)
      ? initialLiveStream
      : undefined
  );
  const [pastStreams, setPastStreams] = useState<Stream[]>([]);
  const [heatmapData, setHeatmapData] = useState<HourDayData[]>([]);
  const [avgData, setAvgData] = useState<AvgDataPoint[]>([]);
  const [selectedStreamForComments, setSelectedStreamForComments] = useState<Stream | null>(null);
  const [openVideoMap, setOpenVideoMap] = useState<Record<string, boolean>>({});
  const [openAdsMap, setOpenAdsMap] = useState<Record<string, boolean>>({});
  const [openChartMap, setOpenChartMap] = useState<Record<string, boolean>>({});
  const [adsStateMap, setAdsStateMap] = useState<
    Record<string, { count: number | null; loading: boolean; frameAnalyzing?: boolean; cacheChecked?: boolean }>
  >({});
  const [captionsStateMap, setCaptionsStateMap] = useState<
    Record<string, { status: string; count: number; progress: number; transcriptOpen: boolean }>
  >({});
  const [transcribeSeqMap, setTranscribeSeqMap] = useState<Record<string, number>>({});
  const [stopAdsSeqMap, setStopAdsSeqMap] = useState<Record<string, number>>({});
  const [analyzeFramesSeqMap, setAnalyzeFramesSeqMap] = useState<Record<string, number>>({});
  const [isAdminMode, setIsAdminMode] = useState<boolean>(() => hasChannelAdminToken());
  const [adjustingStartDateMap, setAdjustingStartDateMap] = useState<Record<string, boolean>>({});
  const [showYouTubeAuthModal, setShowYouTubeAuthModal] = useState<boolean>(false);
  const [ytConnected, setYtConnected] = useState<boolean | null>(null);
  const [isLoadingChannel, setIsLoadingChannel] = useState<boolean>(true);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [isLogoLoaded, setIsLogoLoaded] = useState<boolean>(false);
  const logoImgRef = useRef<HTMLImageElement | null>(null);
  const lastFetchedId = useRef<string | null>(null);

  const hasValidThumb = isValidChannelThumb(channel?.thumb);
  const hasValidChannelName = Boolean(channel?.channel_name && channel.channel_name.trim() !== '');

  useEffect(() => {
    if (!hasValidThumb) {
      setIsLogoLoaded(false);
      return;
    }
    if (logoImgRef.current && logoImgRef.current.complete && logoImgRef.current.naturalWidth > 0) {
      setIsLogoLoaded(true);
    }
  }, [channel?.thumb, hasValidThumb]);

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

  const toggleStreamVideo = React.useCallback((key: string) => {
    setOpenVideoMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const showStreamVideo = React.useCallback((key: string) => {
    setOpenVideoMap((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const toggleStreamAds = React.useCallback((key: string) => {
    setOpenAdsMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const toggleStreamChart = React.useCallback((key: string) => {
    setOpenChartMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleAdjustStreamStartDate = React.useCallback(
    async (
      streamKey: string,
      videoId: string,
      deltaHours: -1 | 1,
      scope: 'live' | 'past',
      isEternalStream: boolean
    ) => {
      if (!isAdminMode || !videoId || adjustingStartDateMap[streamKey]) return;

      const prevLiveStart = liveStream?.start_date;
      const prevLiveVideoStart = liveStream?.video_start_date;
      const prevPastSnapshots = new Map<string, { start_date?: string; video_start_date?: string }>();
      if (scope === 'past') {
        for (const s of pastStreams) {
          if (s.video_id === videoId) {
            prevPastSnapshots.set(`${s.video_id}_${s.start_date || ''}`, {
              start_date: s.start_date,
              video_start_date: s.video_start_date,
            });
          }
        }
      }

      setAdjustingStartDateMap((prev) => ({ ...prev, [streamKey]: true }));

      const applyShiftToStream = (s: Stream, dbStartDate?: string | null): Stream => {
        if (dbStartDate && !isEternalStream) {
          return {
            ...s,
            start_date: dbStartDate,
            video_start_date: s.video_start_date ? dbStartDate : s.video_start_date,
          };
        }
        const nextStart =
          shiftDbTimestampByHours(s.start_date || s.scrape_date, deltaHours) || s.start_date;
        const nextVideoStart = isEternalStream
          ? s.video_start_date
          : s.video_start_date
          ? shiftDbTimestampByHours(s.video_start_date, deltaHours) || s.video_start_date
          : s.video_start_date;
        return {
          ...s,
          start_date: nextStart || s.start_date,
          video_start_date: nextVideoStart,
        };
      };

      if (scope === 'live') {
        setLiveStream((prev) =>
          prev && prev.video_id === videoId ? applyShiftToStream(prev) : prev
        );
      } else {
        setPastStreams((prev) =>
          prev.map((s) => (s.video_id === videoId ? applyShiftToStream(s) : s))
        );
      }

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
            video_id: videoId,
            delta_hours: deltaHours,
            admin_token: CHANNEL_ADMIN_TOKEN,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'No se pudo actualizar start_date.');
        }
        if (data.updated && data.start_date && !isEternalStream) {
          const exactStart = String(data.start_date);
          if (scope === 'live') {
            setLiveStream((prev) =>
              prev && prev.video_id === videoId ? applyShiftToStream(prev, exactStart) : prev
            );
          } else {
            setPastStreams((prev) =>
              prev.map((s) => (s.video_id === videoId ? applyShiftToStream(s, exactStart) : s))
            );
          }
        }
      } catch (err) {
        console.warn('[ChannelDetailPage] Error adjusting start_date:', err);
        if (scope === 'live') {
          setLiveStream((prev) =>
            prev && prev.video_id === videoId
              ? { ...prev, start_date: prevLiveStart || prev.start_date, video_start_date: prevLiveVideoStart }
              : prev
          );
        } else {
          setPastStreams((prev) =>
            prev.map((s) => {
              if (s.video_id !== videoId) return s;
              const match = Array.from(prevPastSnapshots.values())[0];
              return match
                ? { ...s, start_date: match.start_date || s.start_date, video_start_date: match.video_start_date }
                : s;
            })
          );
        }
      } finally {
        setAdjustingStartDateMap((prev) => {
          const next = { ...prev };
          delete next[streamKey];
          return next;
        });
      }
    },
    [isAdminMode, adjustingStartDateMap, liveStream, pastStreams]
  );

  const closeStreamAds = React.useCallback((key: string) => {
    setOpenAdsMap((prev) => (prev[key] ? { ...prev, [key]: false } : prev));
  }, []);

  const triggerStreamTranscribe = React.useCallback((key: string) => {
    setTranscribeSeqMap((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
  }, []);

  const triggerStopStreamAds = React.useCallback((key: string) => {
    setStopAdsSeqMap((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
  }, []);

  const triggerAnalyzeStreamFrames = React.useCallback((key: string) => {
    setOpenAdsMap((prev) => ({ ...prev, [key]: true }));
    setAnalyzeFramesSeqMap((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
  }, []);

  const updateStreamAdsState = React.useCallback(
    (
      key: string,
      info: { count: number | null; loading: boolean; frameAnalyzing?: boolean; cacheChecked?: boolean }
    ) => {
      setAdsStateMap((prev) => {
        const cur = prev[key];
        if (
          cur &&
          cur.count === info.count &&
          cur.loading === info.loading &&
          cur.frameAnalyzing === info.frameAnalyzing &&
          cur.cacheChecked === info.cacheChecked
        ) {
          return prev;
        }
        return { ...prev, [key]: info };
      });
    },
    []
  );

  const updateStreamCaptionsState = React.useCallback(
    (key: string, info: { status: string; count: number; progress: number; transcriptOpen: boolean }) => {
      setCaptionsStateMap((prev) => {
        const cur = prev[key];
        if (
          cur &&
          cur.status === info.status &&
          cur.count === info.count &&
          cur.progress === info.progress &&
          cur.transcriptOpen === info.transcriptOpen
        ) {
          return prev;
        }
        return { ...prev, [key]: info };
      });
    },
    []
  );

  const channelFixedDescription = useMemo(() => {
    const label = channel?.channel_name || channel?.channel || 'Canal';
    const emissionTitles = [
      liveStream?.video_title,
      ...pastStreams.map((s) => s.video_title),
    ];
    return buildChannelFixedDescription({
      channelName: label,
      emissionTitles,
    });
  }, [channel?.channel_name, channel?.channel, liveStream?.video_title, pastStreams]);

  useEffect(() => {
    const label = channel?.channel_name || channel?.channel || 'Canal';
    updateSeoMeta({
      title: `${SITE_NAME} - ${label}`,
      description: channelFixedDescription,
    });
  }, [channel?.channel_name, channel?.channel, channelFixedDescription]);

  const tryFetchChannel = React.useCallback(async (channelIdentifier: string, adminMode: boolean) => {
    const fetchKey = `${channelIdentifier}::${adminMode ? 'admin' : 'public'}`;
    if (lastFetchedId.current === fetchKey) return;
    lastFetchedId.current = fetchKey;

    setIsLoadingChannel(true);
    setChannelError(null);

    // Priority 1: Load channel logo & name FIRST via lightweight mode=meta query if not already cached
    const cachedNow = getCachedChannelMeta(channelIdentifier);
    if (!cachedNow || !cachedNow.channel_name || !isValidChannelThumb(cachedNow.thumb)) {
      const metaParams = new URLSearchParams({ id: channelIdentifier, mode: 'meta' });
      fetch(`/api/channel?${metaParams.toString()}`, {
        headers: { 'X-App-Client': 'streamingargy' },
      })
        .then((r) => r.json().catch(() => null))
        .then((metaData) => {
          if (metaData?.success && metaData?.channel) {
            registerChannelsInCache([metaData.channel]);
            setChannel((prev) => ({
              ...prev,
              ...metaData.channel,
              avg_viewers: prev?.avg_viewers || metaData.channel.avg_viewers,
              avg_likes: prev?.avg_likes || metaData.channel.avg_likes,
              avg_comments: prev?.avg_comments || metaData.channel.avg_comments,
              avg_unique_commentators:
                prev?.avg_unique_commentators || metaData.channel.avg_unique_commentators,
            }));
          }
        })
        .catch(() => {});
    }

    try {
        const queryParams = new URLSearchParams({ id: channelIdentifier });
        if (adminMode) {
          queryParams.set('token', CHANNEL_ADMIN_TOKEN);
        }
        const res = await fetch(`/api/channel?${queryParams.toString()}`, {
          headers: {
            'X-App-Client': 'streamingargy',
          },
        });
        const data = await res.json().catch(() => null);
        
        if (res.ok && data?.success) {
          const liveData = data.live;
          const activeLive =
            liveData?.live === 'live' &&
            !isStreamTitleBlocked(liveData.video_title) &&
            (isOctober2026OrLater(liveData.scrape_date) || isOctober2026OrLater(liveData.start_date))
              ? liveData
              : undefined;
          const streamList: Stream[] = (data.streams || data.history || []).filter(
            (s: Stream) =>
              !isStreamTitleBlocked(s.video_title) &&
              (isOctober2026OrLater(s.scrape_date) || isOctober2026OrLater(s.start_date))
          );

          if (data.channel) {
            registerChannelsInCache([data.channel]);
            setChannel(data.channel);
            const label = data.channel.channel_name || data.channel.channel || 'Canal';
            const desc = buildChannelFixedDescription({
              channelName: label,
              emissionTitles: [
                activeLive?.video_title,
                ...streamList.map((s) => s.video_title),
              ],
            });
            updateSeoMeta({
              title: `${SITE_NAME} - ${label}`,
              description: desc,
            });
            trackEvent('view_channel_detail', {
              channel: data.channel.channel,
              channel_name: data.channel.channel_name,
              is_live: Boolean(data.live?.live === 'live'),
            });
          }
          setLiveStream(activeLive);
          setPastStreams(streamList);
          setHeatmapData(data.hour_day_data || []);
          setAvgData(data.avg_data || []);
        } else {
          setChannelError(data?.error || data?.message || `Canal '${channelIdentifier}' no encontrado`);
          setPastStreams([]); setHeatmapData([]); setAvgData([]);
        }
    } catch (err: any) {
        console.warn('Could not fetch channel details from API:', err);
        setChannelError(err?.message || 'Error de conexión al cargar datos del canal');
        setPastStreams([]); setHeatmapData([]); setAvgData([]);
    } finally {
        setIsLoadingChannel(false);
    }
  }, []);

  useEffect(() => {
    const channelIdentifier = initialChannel.channel || initialChannel.channel_id;
    setChannel((prev) => {
      const prevHandle = (prev?.channel || '').toLowerCase();
      const nextHandle = (initialChannel.channel || '').toLowerCase();
      const prevId = (prev?.channel_id || '').toLowerCase();
      const nextId = (initialChannel.channel_id || '').toLowerCase();
      const isSameChannel =
        Boolean(prev) &&
        ((prevHandle && nextHandle && prevHandle === nextHandle) ||
          (prevId && nextId && prevId === nextId));
      if (isSameChannel && prev?.description) {
        return prev;
      }
      return initialChannel;
    });
    if (channelIdentifier) {
      tryFetchChannel(channelIdentifier, isAdminMode);
    }
  }, [initialChannel, isAdminMode, tryFetchChannel]);


  // Minute points for active live stream chart (only real data)
  const activeLiveChartPoints = useMemo(() => {
    if (!liveStream) return [];
    if (liveStream.data && liveStream.data.length > 0) {
      const data = sortTimelineChronologically(liveStream.data);
      console.log('[DEBUG] Live chart data comments:', data.map((d: any) => d.comments_count));
      return data;
    }
    return [];
  }, [liveStream]);

  // Heatmap data (only real data)
  const effectiveHeatmapData = useMemo(() => {
    return heatmapData || [];
  }, [heatmapData]);

  // 24h average data (only real data)
  const effectiveAvgData = useMemo(() => {
    return avgData || [];
  }, [avgData]);

  const avgLabels = effectiveAvgData.map((d) => d.scrape_date1);
  const avgViewers = effectiveAvgData.map((d) => d.avg_viewers);
  const avgLikes = effectiveAvgData.map((d) => d.avg_likes);

  const avgUniqueCommentators = useMemo(() => {
    if (channel.avg_unique_commentators && channel.avg_unique_commentators > 0) {
      return channel.avg_unique_commentators;
    }
    const allStreams = [...(liveStream ? [liveStream] : []), ...pastStreams];
    if (allStreams.length === 0) return 0;
    const sum = allStreams.reduce((acc, s) => acc + (Number(s.unique_commentators) || 0), 0);
    return Math.round(sum / allStreams.length);
  }, [channel.avg_unique_commentators, liveStream, pastStreams]);

  return (
    <div className="space-y-8 pb-12">
      {/* Back button & status indicator */}
      <div className="flex items-center justify-between">
        <button
          onClick={onBack}
          className="inline-flex items-center space-x-2 text-sm font-semibold text-gray-600 hover:text-blue-600 transition-colors bg-white px-4 py-2 rounded-lg border border-gray-200 shadow-xs hover:border-gray-300 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver al Ranking</span>
        </button>

        {isLoadingChannel && (
          <div className="flex items-center gap-2 text-xs text-gray-500 font-medium bg-gray-100 px-3.5 py-2 rounded-xl border border-gray-200 animate-pulse">
            <div className="w-2.5 h-2.5 rounded-full bg-gray-400"></div>
            <span>Consultando datos en vivo de {channel.channel}...</span>
          </div>
        )}
      </div>

      {channelError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm flex items-center justify-between shadow-2xs">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-red-500 shrink-0" />
            <span>{channelError}</span>
          </div>
          <button
            onClick={onBack}
            className="text-xs font-semibold bg-red-100 hover:bg-red-200 text-red-800 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
          >
            Volver al Ranking
          </button>
        </div>
      )}

      {/* Channel Header Card */}
      <div className="bg-white rounded-xl shadow-xs border border-gray-100 overflow-hidden">
        <div className="p-6 md:p-8">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="flex items-start md:items-center space-x-5">
              <div className="relative w-20 h-20 sm:w-24 sm:h-24 shrink-0">
                {(!hasValidThumb || !isLogoLoaded) && (
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-gray-200 animate-pulse border-4 border-gray-100 shadow-sm" />
                )}
                {hasValidThumb && (
                  <img
                    ref={logoImgRef}
                    src={channel.thumb}
                    alt={channel.channel_name || channel.channel}
                    onLoad={() => setIsLogoLoaded(true)}
                    onError={() => setIsLogoLoaded(false)}
                    className={`w-20 h-20 sm:w-24 sm:h-24 rounded-full object-cover border-4 border-gray-100 shadow-sm transition-opacity duration-150 ${
                      isLogoLoaded ? 'opacity-100' : 'opacity-0 absolute inset-0'
                    }`}
                  />
                )}
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  {hasValidChannelName ? (
                    <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
                      {channel.channel_name}
                    </h1>
                  ) : (
                    <div className="h-8 sm:h-9 w-48 bg-gray-200 rounded-lg animate-pulse"></div>
                  )}
                  {isLoadingChannel && (!channel.subs || channel.subs <= 0) ? (
                    <div className="h-6 w-28 bg-gray-200 rounded-full animate-pulse"></div>
                  ) : channel.subs && channel.subs > 0 ? (
                    <span className="bg-blue-100 text-blue-800 text-xs sm:text-sm font-semibold px-2.5 py-0.5 rounded-full">
                      {formatSubs(channel.subs)} suscriptores
                    </span>
                  ) : null}
                </div>
                {hasValidChannelName ? (
                  <p className="text-sm text-gray-600 max-w-2xl leading-relaxed mb-3">
                    {channelFixedDescription}
                  </p>
                ) : (
                  <div className="space-y-2 max-w-xl mb-3 py-1">
                    <div className="h-3.5 w-full bg-gray-200 rounded animate-pulse"></div>
                    <div className="h-3.5 w-4/5 bg-gray-200 rounded animate-pulse"></div>
                  </div>
                )}
                <div className="flex items-center gap-3 flex-wrap">
                  <a
                    href={`https://youtube.com/${channel.channel}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 px-3 py-1 rounded-full transition-colors"
                  >
                    <span>{channel.channel}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  {channel.twitter && (
                    <a
                      href={`https://x.com/${channel.twitter.replace('@', '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-500 hover:text-blue-700"
                    >
                      <span>{channel.twitter}</span>
                    </a>
                  )}
                  <a
                    href={`/face-off?ch1=${encodeURIComponent(channel.channel || channel.channel_id)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      window.history.pushState({}, '', `/face-off?ch1=${encodeURIComponent(channel.channel || channel.channel_id)}`);
                      window.dispatchEvent(new PopStateEvent('popstate'));
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-3 py-1 rounded-full transition-colors cursor-pointer border border-indigo-200 shadow-2xs"
                    title="Comparar este canal en Face-Off"
                  >
                    <Swords className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Duelo Face-Off</span>
                  </a>
                  {isAdminMode && (
                    <button
                      type="button"
                      onClick={() => setShowYouTubeAuthModal(true)}
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full transition-colors cursor-pointer border shadow-2xs ${
                        ytConnected
                          ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                          : 'bg-red-50 hover:bg-red-100 text-red-700 border-red-200'
                      }`}
                      title="Iniciar sesión / conectar cuenta de YouTube para análisis de frames y subtítulos"
                    >
                      <Youtube className="w-3.5 h-3.5" />
                      <span>{ytConnected ? 'YouTube ✓' : 'Conectar YouTube'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Overall averages */}
            {isLoadingChannel ? (
              <div className="flex flex-wrap md:flex-col sm:flex-row gap-4 border-t md:border-t-0 md:border-l border-gray-100 pt-4 md:pt-0 md:pl-8 w-full md:w-auto animate-pulse">
                {[1, 2, 3, 4].map(i => (
                  <div key={i} className="text-left md:text-right space-y-1">
                    <div className="h-3 w-20 bg-gray-200 rounded"></div>
                    <div className="h-6 w-16 bg-gray-200 rounded"></div>
                  </div>
                ))}
              </div>
            ) : Boolean(channel.avg_viewers || channel.avg_likes || channel.avg_comments || avgUniqueCommentators) && (
              <div className="flex flex-wrap md:flex-col sm:flex-row gap-4 border-t md:border-t-0 md:border-l border-gray-100 pt-4 md:pt-0 md:pl-8 w-full md:w-auto">
                <div className="text-left md:text-right">
                  <div className="text-xs text-gray-500 uppercase tracking-wider font-semibold">
                    Promedio Conectados
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-blue-600">
                    {formatNumber(channel.avg_viewers || 0)}
                  </div>
                </div>
                <div className="text-left md:text-right">
                  <div className="text-xs text-gray-500 uppercase tracking-wider font-semibold">
                    Likes por emisión
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-rose-500">
                    {formatNumber(Math.max(0, channel.avg_likes || 0))}
                  </div>
                </div>
                <div className="text-left md:text-right">
                  <div className="text-xs text-gray-500 uppercase tracking-wider font-semibold">
                    Mensajes por emisión
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-amber-500">
                    {formatNumber(Math.max(0, channel.avg_comments || 0))}
                  </div>
                </div>
                <div className="text-left md:text-right">
                  <div className="text-xs text-gray-500 uppercase tracking-wider font-semibold">
                    Usuarios chat por emisión
                  </div>
                  <div className="text-xl sm:text-2xl font-black text-emerald-600">
                    {formatNumber(Math.max(0, avgUniqueCommentators))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 🔴 Current Live Stream Card & Minute Chart */}
      {liveStream ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xl sm:text-2xl font-bold text-gray-900 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-red-600 animate-pulse"></span>
              <span>🔴 Streams En Vivo</span>
            </h3>
            {/*<span className="text-xs font-medium text-gray-500">
              video_id: <strong className="font-mono text-gray-700">{liveStream.video_id}</strong>
            </span>*/}
          </div>

          <div className="bg-white rounded-xl shadow-xs border border-gray-100 p-6 space-y-6">
            <div className="space-y-4 pb-6 border-b border-gray-100">
              <h4 className="text-lg sm:text-xl font-bold text-gray-900 w-full">
                {liveStream.video_title || `${channel.channel_name} Transmitiendo En Vivo`}
              </h4>

              <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="flex items-center gap-3 text-sm text-gray-500 flex-wrap">
                    <span className="flex items-center gap-1.5 text-red-600 font-bold bg-red-50 px-2.5 py-0.5 rounded-md border border-red-100">
                      <span className="w-2 h-2 rounded-full bg-red-600 animate-ping"></span>
                      En Directo
                    </span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1.5 flex-wrap">
                      <span>
                        Iniciado:{' '}
                        {(channel.type === 'eternal' || liveStream.type === 'eternal'
                          ? formatArgentinaDateTime(liveStream.start_date)
                          : formatUtcToArgentinaDateTime(liveStream.start_date)) || 'Hoy'}
                      </span>
                      {isAdminMode && liveStream.video_id && (
                        <span className="inline-flex items-center rounded border border-gray-200 bg-gray-50 overflow-hidden font-mono text-[11px]">
                          <button
                            type="button"
                            disabled={Boolean(adjustingStartDateMap[`live_${liveStream.video_id}`])}
                            onClick={() =>
                              handleAdjustStreamStartDate(
                                `live_${liveStream.video_id}`,
                                liveStream.video_id,
                                -1,
                                'live',
                                channel.type === 'eternal' || liveStream.type === 'eternal'
                              )
                            }
                            title="Restar 1 hora al start_date"
                            className="px-1.5 py-0.5 text-gray-600 hover:bg-gray-200 hover:text-gray-900 disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            -1h
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(adjustingStartDateMap[`live_${liveStream.video_id}`])}
                            onClick={() =>
                              handleAdjustStreamStartDate(
                                `live_${liveStream.video_id}`,
                                liveStream.video_id,
                                1,
                                'live',
                                channel.type === 'eternal' || liveStream.type === 'eternal'
                              )
                            }
                            title="Sumar 1 hora al start_date"
                            className="px-1.5 py-0.5 text-gray-600 hover:bg-gray-200 hover:text-gray-900 border-l border-gray-200 disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            +1h
                          </button>
                        </span>
                      )}
                    </span>
                    {/*(liveStream.actual_start || isAdminMode) && (
                      <span
                        className="inline-flex items-center gap-1 font-mono text-xs bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded-md"
                        title={`live.actual_start: ${liveStream.actual_start || 'NULL'} | start_date: ${liveStream.start_date || '-'} | video_start_date: ${liveStream.video_start_date || '-'}`}
                      >
                        <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                        <span>
                          actual_start:{' '}
                          <strong className="font-semibold text-slate-900">
                            {liveStream.actual_start
                              ? formatArgentinaDateTimeWithSeconds(liveStream.actual_start)
                              : 'sin dato'}
                          </strong>
                        </span>
                      </span>
                    )*/}
                    {liveStream.superchats && liveStream.superchats.length > 0 && (
                      <>
                        <span>•</span>
                        <span className="inline-flex items-center gap-1 bg-amber-500 text-white px-2.5 py-0.5 rounded-full text-xs font-extrabold shadow-xs">
                          <span>💰 Superchats:</span>
                          <span>
                            {liveStream.superchats
                              .map((sc) => `$${formatNumber(sc.total_amount || 0)} ${sc.currency}`)
                              .join(', ')}
                          </span>
                        </span>
                      </>
                    )}
                  </div>

                  {/* Action buttons for live stream: Mensajes & Superchats, Video ON/OFF, Anuncios */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={() => setSelectedStreamForComments(liveStream)}
                      className="inline-flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer shadow-2xs hover:shadow-xs whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Mensajes & Superchats</span>
                    </button>

                    {isAdminMode && (() => {
                      const liveChartKey = `live_${liveStream.video_id || 'current'}`;
                      const isLiveChartVisible = Boolean(openChartMap[liveChartKey]);
                      return (
                        <button
                          type="button"
                          onClick={() => toggleStreamChart(liveChartKey)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                            isLiveChartVisible
                              ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                              : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-300'
                          }`}
                          title={isLiveChartVisible ? 'Ocultar chart de la emisión' : 'Mostrar chart de la emisión'}
                        >
                          <LineChart
                            className={`w-3.5 h-3.5 ${
                              isLiveChartVisible ? 'text-white' : 'text-emerald-600'
                            }`}
                          />
                          <span>{isLiveChartVisible ? 'Ocultar chart' : 'Mostrar chart'}</span>
                        </button>
                      );
                    })()}

                    {liveStream.video_id && (() => {
                      const liveKey = `live_${liveStream.video_id}`;
                      const isVidOn = Boolean(openVideoMap[liveKey]);
                      const isAdsOn = Boolean(openAdsMap[liveKey]);
                      const adsMeta = adsStateMap[liveKey];
                      const captionsMeta = captionsStateMap[liveKey];
                      const effectiveLiveAdsCount =
                        adsMeta && (adsMeta.cacheChecked || adsMeta.count !== null)
                          ? adsMeta.count
                          : liveStream.brands_ads_count ?? null;
                      const hasAdsMeasurement = Boolean(
                        effectiveLiveAdsCount !== null && effectiveLiveAdsCount > 0
                      );
                      const hasCachedAdsRecord = effectiveLiveAdsCount !== null;
                      const showMeasuredAdsBtn = hasAdsMeasurement || (isAdminMode && hasCachedAdsRecord);
                      const showAnalyzeAdsBtn = isAdminMode && !showMeasuredAdsBtn;
                      const liveBrandStreamKey =
                        liveStream.brand_stream_key ||
                        buildBrandStreamKey(
                          liveStream.video_id,
                          channel.type === 'eternal' || liveStream.type === 'eternal',
                          liveStream.video_title
                        );
                      const liveBrandTokenQs =
                        isAdminMode && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('token')
                          ? `?token=${encodeURIComponent(new URLSearchParams(window.location.search).get('token') || '')}`
                          : '';
                      const liveBrandHref = liveBrandStreamKey
                        ? `/brands/${encodeURIComponent(liveBrandStreamKey)}${liveBrandTokenQs}`
                        : '';
                      const isDownloadingCaptions = captionsMeta?.status === 'downloading';
                      const hasCachedCaptions = Boolean(
                        (captionsMeta && captionsMeta.count > 0) || liveStream.has_captions
                      );
                      return (
                        <>
                          <button
                            type="button"
                            onClick={() => toggleStreamVideo(liveKey)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                              isVidOn
                                ? 'bg-gray-900 text-white border-gray-900 hover:bg-gray-800'
                                : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-300'
                            }`}
                            title={isVidOn ? 'Ocultar reproductor de video' : 'Mostrar reproductor de video'}
                          >
                            {isVidOn ? (
                              <Video className="w-3.5 h-3.5 text-red-400" />
                            ) : (
                              <VideoOff className="w-3.5 h-3.5 text-gray-500" />
                            )}
                            <span>{isVidOn ? 'Ocultar stream' : 'Ver stream'}</span>
                          </button>

                          {showMeasuredAdsBtn && (
                            <button
                              type="button"
                              onClick={() => toggleStreamAds(liveKey)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                                isAdsOn
                                  ? 'bg-amber-500 text-gray-950 border-amber-600 hover:bg-amber-400'
                                  : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                              }`}
                              title="Ver anuncios y PNTs medidos en esta emisión"
                            >
                              <Megaphone className="w-3.5 h-3.5" />
                              <span>
                                {adsMeta?.loading
                                  ? 'Analizando anuncios...'
                                  : `Anuncios (${effectiveLiveAdsCount ?? 0})`}
                              </span>
                            </button>
                          )}

                          {showMeasuredAdsBtn && liveBrandStreamKey && (
                            <a
                              href={liveBrandHref}
                              onClick={(e) => {
                                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                                e.preventDefault();
                                if (onNavigateBrandStream) {
                                  onNavigateBrandStream(liveBrandStreamKey);
                                } else {
                                  window.history.pushState({}, '', liveBrandHref);
                                  window.dispatchEvent(new PopStateEvent('popstate'));
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border bg-blue-50 hover:bg-blue-100 text-blue-800 border-blue-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap"
                              title="Ir a la medición completa de esta emisión en Brands"
                            >
                              <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
                              <span>Ver en Brands</span>
                            </a>
                          )}

                          {showAnalyzeAdsBtn && (
                            <button
                              type="button"
                              onClick={() => toggleStreamAds(liveKey)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                                isAdsOn
                                  ? 'bg-amber-500 text-gray-950 border-amber-600 hover:bg-amber-400'
                                  : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                              }`}
                              title="Analizar subtítulos para detectar anuncios y PNTs"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>{adsMeta?.loading ? 'Analizando ads...' : 'Analizar ads'}</span>
                            </button>
                          )}

                          {isAdminMode && (
                            <button
                              type="button"
                              onClick={() => triggerAnalyzeStreamFrames(liveKey)}
                              disabled={Boolean(adsMeta?.loading)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap disabled:opacity-60"
                              title="Analizar frames de video buscando banners y zócalos sin borrar los anuncios del transcript"
                            >
                              {adsMeta?.frameAnalyzing ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <ScanSearch className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {adsMeta?.frameAnalyzing ? 'Analizando frames...' : 'Analizar banners'}
                              </span>
                            </button>
                          )}

                          {isAdminMode && adsMeta?.loading && (
                            <button
                              type="button"
                              onClick={() => triggerStopStreamAds(liveKey)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border bg-red-50 hover:bg-red-100 text-red-700 border-red-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap"
                              title="Detener análisis de anuncios en curso"
                            >
                              <Square className="w-3 h-3 fill-current" />
                              <span>Detener análisis</span>
                            </button>
                          )}

                          {isAdminMode && (
                            <button
                              type="button"
                              onClick={() => triggerStreamTranscribe(liveKey)}
                              disabled={isDownloadingCaptions}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap disabled:opacity-60 ${
                                captionsMeta?.transcriptOpen && isVidOn
                                  ? 'bg-blue-600 text-white border-blue-700 hover:bg-blue-700'
                                  : hasCachedCaptions
                                  ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                                  : 'bg-white hover:bg-blue-50 text-gray-800 border-gray-300 hover:border-blue-300'
                              }`}
                              title={
                                hasCachedCaptions
                                  ? 'Captions guardados · Ver transcripción sincronizada'
                                  : 'Generar transcripción de esta emisión'
                              }
                            >
                              {isDownloadingCaptions ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                              ) : hasCachedCaptions ? (
                                <CheckCircle2
                                  className={`w-3.5 h-3.5 ${
                                    captionsMeta?.transcriptOpen && isVidOn ? 'text-white' : 'text-emerald-600'
                                  }`}
                                />
                              ) : (
                                <Subtitles className="w-3.5 h-3.5 text-blue-600" />
                              )}
                              <span>
                                {isDownloadingCaptions
                                  ? `Transcribiendo (${captionsMeta?.progress || 0}%)...`
                                  : hasCachedCaptions
                                  ? 'Transcripción'
                                  : 'Transcribir'}
                              </span>
                              {!isDownloadingCaptions && hasCachedCaptions && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold leading-none ${
                                    captionsMeta?.transcriptOpen && isVidOn
                                      ? 'bg-white/20 text-white'
                                      : 'bg-emerald-600 text-white'
                                  }`}
                                >
                                  Captions ✓
                                </span>
                              )}
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>

                <div className="flex items-center gap-6 shrink-0">
                  <div className="text-center">
                    <div className="text-xs text-gray-400 font-semibold mb-0.5 whitespace-nowrap">ESPECTADORES</div>
                    <div className="text-3xl font-black text-blue-600">
                      {formatNumber(liveStream.concurrent_viewers)}
                    </div>
                    <div className="text-[10px] text-gray-500">ACTUALES</div>
                  </div>

                  <div className="text-center">
                    <div className="text-xs text-gray-400 font-semibold mb-0.5 whitespace-nowrap">LIKES</div>
                    <div className="text-3xl font-black text-rose-500">
                      {formatNumber(liveStream.current_likes)}
                    </div>
                    <div className="text-[10px] text-gray-500">TOTALES</div>
                  </div>

                  <div className="text-center">
                    <div className="text-xs text-gray-400 font-semibold mb-0.5 whitespace-nowrap">MENSAJES</div>
                    <div className="text-3xl font-black text-amber-500">
                      {formatNumber(liveStream.comments_count || 0)}
                    </div>
                    <div className="text-[10px] text-gray-500">TOTALES</div>
                  </div>

                  <div className="text-center">
                    <div className="text-xs text-gray-400 font-semibold mb-0.5 whitespace-nowrap">USUARIOS CHAT</div>
                    <div className="text-3xl font-black text-emerald-600">
                      {formatNumber(liveStream.unique_commentators || 0)}
                    </div>
                    <div className="text-[10px] text-gray-500">ÚNICOS</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Video Embed (hidden by default) & Separated White/Black Ads List */}
            {liveStream.video_id && (() => {
              const liveKey = `live_${liveStream.video_id}`;
              return (
                <StreamVideoWithCaptions
                  videoId={liveStream.video_id}
                  videoTitle={liveStream.video_title}
                  startDate={liveStream.start_date}
                  videoStartDate={liveStream.video_start_date}
                  startDateIsUtc={!(channel.type === 'eternal' || liveStream.type === 'eternal')}
                  isEternal={channel.type === 'eternal' || liveStream.type === 'eternal'}
                  endDate={liveStream.scrape_date}
                  isLive={true}
                  timelinePoints={
                    channel.type === 'eternal'
                      ? [
                          ...activeLiveChartPoints,
                          ...pastStreams
                            .filter((s) => s.video_id === liveStream.video_id)
                            .flatMap((s) => s.data || []),
                        ]
                      : activeLiveChartPoints
                  }
                  programTimelinePoints={activeLiveChartPoints}
                  showVideo={Boolean(openVideoMap[liveKey])}
                  onRequestShowVideo={() => showStreamVideo(liveKey)}
                  showAds={Boolean(openAdsMap[liveKey])}
                  onCloseAds={() => closeStreamAds(liveKey)}
                  hideInternalAdsButton={true}
                  separateLightAdsPanel={true}
                  scrollableStandaloneAds={true}
                  hideClockAdjustment={!isAdminMode}
                  hideReanalyze={!isAdminMode}
                  allowAdTimestampAdjust={isAdminMode}
                  allowDeleteAds={isAdminMode}
                  allowAnalyzeAds={isAdminMode}
                  allowCaptionDownload={isAdminMode}
                  hideTranscriptButton={!isAdminMode}
                  transcribeTriggerSeq={transcribeSeqMap[liveKey] || 0}
                  stopAdsTriggerSeq={stopAdsSeqMap[liveKey] || 0}
                  analyzeFramesTriggerSeq={analyzeFramesSeqMap[liveKey] || 0}
                  onAdsStateChange={(info) => updateStreamAdsState(liveKey, info)}
                  onCaptionsStateChange={(info) => updateStreamCaptionsState(liveKey, info)}
                />
              );
            })()}

            {/* Live Minute-by-Minute Timeline Chart (id="chart-{{ $live->video_id }}") */}
            {(!isAdminMode || Boolean(openChartMap[`live_${liveStream.video_id || 'current'}`])) && (
              <div className="pt-2">
                <div className="flex items-center justify-between mb-2">
                  <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                    <span>
                      {channel.type === 'eternal'
                        ? 'Línea de tiempo de la transmisión (Este canal utiliza el mismo video para todo el día)'
                        : 'Línea de tiempo de la transmisión (minuto a minuto)'}
                    </span>
                  </div>
                  {/*<div className="text-xs text-gray-400 font-mono">
                    canvas id: chart-{liveStream.video_id}
                  </div>*/}
                </div>

                {activeLiveChartPoints.length > 0 ? (
                  <StreamLineChart
                    labels={activeLiveChartPoints.map((d) => d.scrape_date)}
                    viewers={activeLiveChartPoints.map((d) => d.concurrent_viewers)}
                    likes={activeLiveChartPoints.map((d) => d.likes)}
                    comments={activeLiveChartPoints.map((d) => d.comments_count)}
                    height={320}
                  />
                ) : (
                  <div className="p-8 text-center bg-gray-50 rounded-xl border border-gray-200 text-gray-500 text-xs">
                    Generando puntos de escaneo para esta transmisión en curso...
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-5 text-center text-gray-500 text-sm flex items-center justify-center gap-2">
          <Radio className="w-4 h-4 text-gray-400" />
          <span>El canal no se encuentra transmitiendo en vivo en este momento. Consultando emisiones pasadas.</span>
        </div>
      )}

      {/* 🔥 Heatmap Section (comentado temporalmente)
      {SHOW_HEATMAP && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xl sm:text-2xl font-bold text-gray-900">
              🔥 Heatmap - Usuarios promedio conectados
            </h3>
          </div>
          <HeatmapTable data={effectiveHeatmapData} />
        </div>
      )}
      */}

      {/* 📊 Métricas Promedio (24h curve) (oculto temporalmente con SHOW_AVG_METRICS) */}
      {SHOW_AVG_METRICS && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xl sm:text-2xl font-bold text-gray-900">
              📊 Métricas Promedio a lo largo del día
            </h3>
          </div>
          <div className="bg-white rounded-xl shadow-xs border border-gray-100 p-6">
            <div className="text-xs text-gray-500 mb-4">
              Curva promedio de audiencia y likes registrados cada 10-30 minutos (últimos 30 días)
            </div>
            <StreamLineChart
              labels={avgLabels}
              viewers={avgViewers}
              likes={avgLikes}
              height={320}
            />
          </div>
        </div>
      )}

      {/* 📈 Streams finalizados (Past Streams matching Laravel) */}
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h3 className="text-xl sm:text-2xl font-bold text-gray-900">
            📈 Streams finalizados recientemente
          </h3>
        </div>

        <div className="space-y-6">
          {pastStreams.map((pastStream, index) => {
            const chartData = pastStream.data && pastStream.data.length > 0
              ? sortTimelineChronologically(pastStream.data)
              : [];
            const chartLabels = chartData.map((d: any) => d.scrape_date);
            const chartViewers = chartData.map((d: any) => d.concurrent_viewers);
            const chartLikes = chartData.map((d: any) => d.likes);
            const chartComments = chartData.map((d: any) => d.comments_count);

            const pastKey = `${pastStream.video_id}_${pastStream.start_date || pastStream.scrape_date || index}`;
            const isPastVidOn = Boolean(openVideoMap[pastKey]);
            const isPastAdsOn = Boolean(openAdsMap[pastKey]);
            const isPastChartVisible = !isAdminMode || Boolean(openChartMap[pastKey]);
            const pastAdsMeta = adsStateMap[pastKey];
            const pastCaptionsMeta = captionsStateMap[pastKey];
            const effectivePastAdsCount =
              pastAdsMeta && (pastAdsMeta.cacheChecked || pastAdsMeta.count !== null)
                ? pastAdsMeta.count
                : pastStream.brands_ads_count ?? null;
            const pastHasAdsMeasurement = Boolean(
              effectivePastAdsCount !== null && effectivePastAdsCount > 0
            );
            const pastHasCachedAdsRecord = effectivePastAdsCount !== null;
            const pastShowMeasuredAdsBtn =
              pastHasAdsMeasurement || (isAdminMode && pastHasCachedAdsRecord);
            const pastShowAnalyzeAdsBtn = isAdminMode && !pastShowMeasuredAdsBtn;
            const pastBrandStreamKey =
              pastStream.brand_stream_key ||
              (pastStream.video_id
                ? buildBrandStreamKey(
                    pastStream.video_id,
                    channel.type === 'eternal' || pastStream.type === 'eternal',
                    pastStream.video_title
                  )
                : '');
            const pastBrandTokenQs =
              isAdminMode && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('token')
                ? `?token=${encodeURIComponent(new URLSearchParams(window.location.search).get('token') || '')}`
                : '';
            const pastBrandHref = pastBrandStreamKey
              ? `/brands/${encodeURIComponent(pastBrandStreamKey)}${pastBrandTokenQs}`
              : '';
            const pastIsDownloadingCaptions = pastCaptionsMeta?.status === 'downloading';
            const pastHasCachedCaptions = Boolean(
              (pastCaptionsMeta && pastCaptionsMeta.count > 0) || pastStream.has_captions
            );

            return (
              <div
                key={pastKey}
                className="bg-white rounded-xl shadow-xs border border-gray-100 p-6 space-y-5"
              >
                <div className="space-y-3 pb-4 border-b border-gray-100">
                  <h4 className="text-base sm:text-lg font-bold text-gray-900 w-full">
                    {pastStream.video_title}
                  </h4>

                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-gray-500 flex-wrap">
                        {/*<span className="font-mono text-gray-600 bg-gray-100 px-2 py-0.5 rounded">
                          video_id: {pastStream.video_id}
                        </span>*/}
                        <span>•</span>
                        <Calendar className="w-3.5 h-3.5" />
                        <span className="inline-flex items-center gap-1.5 flex-wrap">
                          <span>
                            Fecha de emisión:{' '}
                            {channel.type === 'eternal' || pastStream.type === 'eternal'
                              ? formatArgentinaDateTime(pastStream.start_date || pastStream.scrape_date)
                              : formatUtcToArgentinaDateTime(pastStream.start_date || pastStream.scrape_date)}
                          </span>
                          {isAdminMode && pastStream.video_id && (
                            <span className="inline-flex items-center rounded border border-gray-200 bg-gray-50 overflow-hidden font-mono text-[11px]">
                              <button
                                type="button"
                                disabled={Boolean(adjustingStartDateMap[pastKey])}
                                onClick={() =>
                                  handleAdjustStreamStartDate(
                                    pastKey,
                                    pastStream.video_id,
                                    -1,
                                    'past',
                                    channel.type === 'eternal' || pastStream.type === 'eternal'
                                  )
                                }
                                title="Restar 1 hora al start_date"
                                className="px-1.5 py-0.5 text-gray-600 hover:bg-gray-200 hover:text-gray-900 disabled:opacity-50 transition-colors cursor-pointer"
                              >
                                -1h
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(adjustingStartDateMap[pastKey])}
                                onClick={() =>
                                  handleAdjustStreamStartDate(
                                    pastKey,
                                    pastStream.video_id,
                                    1,
                                    'past',
                                    channel.type === 'eternal' || pastStream.type === 'eternal'
                                  )
                                }
                                title="Sumar 1 hora al start_date"
                                className="px-1.5 py-0.5 text-gray-600 hover:bg-gray-200 hover:text-gray-900 border-l border-gray-200 disabled:opacity-50 transition-colors cursor-pointer"
                              >
                                +1h
                              </button>
                            </span>
                          )}
                        </span>
                        {/*(pastStream.actual_start || isAdminMode) && (
                          <span
                            className="inline-flex items-center gap-1 font-mono text-[11px] bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded-md"
                            title={`live.actual_start: ${pastStream.actual_start || 'NULL'} | start_date: ${pastStream.start_date || '-'} | video_start_date: ${pastStream.video_start_date || '-'}`}
                          >
                            <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                            <span>
                              actual_start:{' '}
                              <strong className="font-semibold text-slate-900">
                                {pastStream.actual_start
                                  ? formatArgentinaDateTimeWithSeconds(pastStream.actual_start)
                                  : 'sin dato'}
                              </strong>
                            </span>
                          </span>
                        )*/}
                        {pastStream.superchats && pastStream.superchats.length > 0 && (
                          <>
                            <span>•</span>
                            <span className="inline-flex items-center gap-1 bg-amber-500 text-white px-2.5 py-0.5 rounded-full text-xs font-bold shadow-xs">
                              <span>💰 Superchats:</span>
                              <span>
                                {pastStream.superchats
                                  .map((sc) => `$${formatNumber(sc.total_amount || 0)} ${sc.currency}`)
                                  .join(', ')}
                              </span>
                            </span>
                          </>
                        )}
                      </div>

                      {/* Action buttons: Mensajes & Superchats, Video ON/OFF, Anuncios */}
                      <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                        <button
                          onClick={() => setSelectedStreamForComments(pastStream)}
                          className="inline-flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer shadow-2xs hover:shadow-xs whitespace-nowrap"
                        >
                          <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Mensajes & Superchats</span>
                        </button>

                        {isAdminMode && chartLabels.length > 0 && (
                          <button
                            type="button"
                            onClick={() => toggleStreamChart(pastKey)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                              isPastChartVisible
                                ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                                : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-300'
                            }`}
                            title={isPastChartVisible ? 'Ocultar chart de la emisión' : 'Mostrar chart de la emisión'}
                          >
                            <LineChart
                              className={`w-3.5 h-3.5 ${
                                isPastChartVisible ? 'text-white' : 'text-emerald-600'
                              }`}
                            />
                            <span>{isPastChartVisible ? 'Ocultar chart' : 'Mostrar chart'}</span>
                          </button>
                        )}

                        {pastStream.video_id && (
                          <>
                            <button
                              type="button"
                              onClick={() => toggleStreamVideo(pastKey)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                                isPastVidOn
                                  ? 'bg-gray-900 text-white border-gray-900 hover:bg-gray-800'
                                  : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-300'
                              }`}
                              title={isPastVidOn ? 'Ocultar reproductor de video' : 'Mostrar reproductor de video'}
                            >
                              {isPastVidOn ? (
                                <Video className="w-3.5 h-3.5 text-red-400" />
                              ) : (
                                <VideoOff className="w-3.5 h-3.5 text-gray-500" />
                              )}
                              <span>{isPastVidOn ? 'Ocultar stream' : 'Mostrar stream'}</span>
                            </button>

                            {pastShowMeasuredAdsBtn && (
                              <button
                                type="button"
                                onClick={() => toggleStreamAds(pastKey)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                                  isPastAdsOn
                                    ? 'bg-amber-500 text-gray-950 border-amber-600 hover:bg-amber-400'
                                    : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                                }`}
                                title="Ver anuncios y PNTs medidos en esta emisión"
                              >
                                <Megaphone className="w-3.5 h-3.5" />
                                <span>
                                  {pastAdsMeta?.loading
                                    ? 'Analizando anuncios...'
                                    : `Anuncios (${effectivePastAdsCount ?? 0})`}
                                </span>
                              </button>
                            )}

                            {pastShowMeasuredAdsBtn && pastBrandStreamKey && (
                              <a
                                href={pastBrandHref}
                                onClick={(e) => {
                                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                                  e.preventDefault();
                                  if (onNavigateBrandStream) {
                                    onNavigateBrandStream(pastBrandStreamKey);
                                  } else {
                                    window.history.pushState({}, '', pastBrandHref);
                                    window.dispatchEvent(new PopStateEvent('popstate'));
                                  }
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border bg-blue-50 hover:bg-blue-100 text-blue-800 border-blue-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap"
                                title="Ir a la medición completa de esta emisión en Brands"
                              >
                                <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
                                <span>Ver en Brands</span>
                              </a>
                            )}

                            {pastShowAnalyzeAdsBtn && (
                              <button
                                type="button"
                                onClick={() => toggleStreamAds(pastKey)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap ${
                                  isPastAdsOn
                                    ? 'bg-amber-500 text-gray-950 border-amber-600 hover:bg-amber-400'
                                    : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                                }`}
                                title="Analizar subtítulos para detectar anuncios y PNTs"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                                <span>{pastAdsMeta?.loading ? 'Analizando ads...' : 'Analizar ads'}</span>
                              </button>
                            )}

                            {isAdminMode && (
                              <button
                                type="button"
                                onClick={() => triggerAnalyzeStreamFrames(pastKey)}
                                disabled={Boolean(pastAdsMeta?.loading)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap disabled:opacity-60"
                                title="Analizar frames de video buscando banners y zócalos sin borrar los anuncios del transcript"
                              >
                                {pastAdsMeta?.frameAnalyzing ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <ScanSearch className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {pastAdsMeta?.frameAnalyzing ? 'Analizando frames...' : 'Analizar banners'}
                                </span>
                              </button>
                            )}

                            {isAdminMode && pastAdsMeta?.loading && (
                              <button
                                type="button"
                                onClick={() => triggerStopStreamAds(pastKey)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border bg-red-50 hover:bg-red-100 text-red-700 border-red-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap"
                                title="Detener análisis de anuncios en curso"
                              >
                                <Square className="w-3 h-3 fill-current" />
                                <span>Detener análisis</span>
                              </button>
                            )}

                            {isAdminMode && (
                              <button
                                type="button"
                                onClick={() => triggerStreamTranscribe(pastKey)}
                                disabled={pastIsDownloadingCaptions}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs whitespace-nowrap disabled:opacity-60 ${
                                  pastCaptionsMeta?.transcriptOpen && isPastVidOn
                                    ? 'bg-blue-600 text-white border-blue-700 hover:bg-blue-700'
                                    : pastHasCachedCaptions
                                    ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                                    : 'bg-white hover:bg-blue-50 text-gray-800 border-gray-300 hover:border-blue-300'
                                }`}
                                title={
                                  pastHasCachedCaptions
                                    ? 'Captions guardados · Ver transcripción sincronizada'
                                    : 'Generar transcripción de esta emisión'
                                }
                              >
                                {pastIsDownloadingCaptions ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                                ) : pastHasCachedCaptions ? (
                                  <CheckCircle2
                                    className={`w-3.5 h-3.5 ${
                                      pastCaptionsMeta?.transcriptOpen && isPastVidOn
                                        ? 'text-white'
                                        : 'text-emerald-600'
                                    }`}
                                  />
                                ) : (
                                  <Subtitles className="w-3.5 h-3.5 text-blue-600" />
                                )}
                                <span>
                                  {pastIsDownloadingCaptions
                                    ? `Transcribiendo (${pastCaptionsMeta?.progress || 0}%)...`
                                    : pastHasCachedCaptions
                                    ? 'Transcripción'
                                    : 'Transcribir'}
                                </span>
                                {!pastIsDownloadingCaptions && pastHasCachedCaptions && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold leading-none ${
                                      pastCaptionsMeta?.transcriptOpen && isPastVidOn
                                        ? 'bg-white/20 text-white'
                                        : 'bg-emerald-600 text-white'
                                    }`}
                                  >
                                    Captions ✓
                                  </span>
                                )}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-6 shrink-0">
                      <div className="text-center">
                        <div className="text-xs text-gray-400 font-medium mb-0.5 flex items-center gap-1 justify-center whitespace-nowrap">
                          <Eye className="w-3 h-3 text-blue-500" />
                          <span>Espectadores</span>
                        </div>
                        <div className="text-xl font-black text-blue-600">
                          {formatNumber(pastStream.max_users || pastStream.concurrent_viewers)}
                        </div>
                        <div className="text-xs text-gray-500 whitespace-nowrap">Pico Máximo</div>
                      </div>

                      <div className="text-center">
                        <div className="text-xs text-gray-400 font-medium mb-0.5 flex items-center gap-1 justify-center whitespace-nowrap">
                          <Heart className="w-3 h-3 text-rose-500" />
                          <span>Likes</span>
                        </div>
                        <div className="text-xl font-black text-rose-500">
                          {formatNumber(pastStream.max_likes || pastStream.current_likes)}
                        </div>
                        <div className="text-xs text-gray-500 whitespace-nowrap">total emisión</div>
                      </div>

                      <div className="text-center">
                        <div className="text-xs text-gray-400 font-medium mb-0.5 flex items-center gap-1 justify-center whitespace-nowrap">
                          <MessageSquare className="w-3 h-3 text-amber-500" />
                          <span>Mensajes</span>
                        </div>
                        <div className="text-xl font-black text-amber-500">
                          {formatNumber(pastStream.comments_count || 0)}
                        </div>
                        <div className="text-xs text-gray-500 whitespace-nowrap">total emisión</div>
                      </div>

                      <div className="text-center">
                        <div className="text-xs text-gray-400 font-medium mb-0.5 flex items-center gap-1 justify-center whitespace-nowrap">
                          <Users className="w-3 h-3 text-emerald-500" />
                          <span>Usuarios Chat</span>
                        </div>
                        <div className="text-xl font-black text-emerald-600">
                          {formatNumber(pastStream.unique_commentators || 0)}
                        </div>
                        <div className="text-xs text-gray-500 whitespace-nowrap">únicos en chat</div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Video Embed (hidden by default) & Separated White/Black Ads List */}
                {pastStream.video_id && (
                  <StreamVideoWithCaptions
                    videoId={pastStream.video_id}
                    videoTitle={pastStream.video_title}
                    startDate={pastStream.start_date}
                    videoStartDate={pastStream.video_start_date}
                    startDateIsUtc={!(channel.type === 'eternal' || pastStream.type === 'eternal')}
                    isEternal={channel.type === 'eternal' || pastStream.type === 'eternal'}
                    endDate={pastStream.scrape_date}
                    isLive={false}
                    timelinePoints={
                      channel.type === 'eternal'
                        ? [
                            ...(liveStream && liveStream.video_id === pastStream.video_id
                              ? activeLiveChartPoints
                              : []),
                            ...pastStreams
                              .filter((s) => s.video_id === pastStream.video_id)
                              .flatMap((s) => s.data || []),
                          ]
                        : chartData
                    }
                    programTimelinePoints={chartData}
                    showVideo={isPastVidOn}
                    onRequestShowVideo={() => showStreamVideo(pastKey)}
                    showAds={isPastAdsOn}
                    onCloseAds={() => closeStreamAds(pastKey)}
                    hideInternalAdsButton={true}
                    separateLightAdsPanel={true}
                    scrollableStandaloneAds={true}
                    hideClockAdjustment={!isAdminMode}
                    hideReanalyze={!isAdminMode}
                    allowAdTimestampAdjust={isAdminMode}
                    allowDeleteAds={isAdminMode}
                    allowAnalyzeAds={isAdminMode}
                    allowCaptionDownload={isAdminMode}
                    hideTranscriptButton={!isAdminMode}
                    transcribeTriggerSeq={transcribeSeqMap[pastKey] || 0}
                    stopAdsTriggerSeq={stopAdsSeqMap[pastKey] || 0}
                    analyzeFramesTriggerSeq={analyzeFramesSeqMap[pastKey] || 0}
                    onAdsStateChange={(info) => updateStreamAdsState(pastKey, info)}
                    onCaptionsStateChange={(info) => updateStreamCaptionsState(pastKey, info)}
                  />
                )}

                {/* Stream Chart */}
                {chartLabels.length > 0 && isPastChartVisible && (
                  <div>
                    <div className="text-xs font-semibold text-gray-400 mb-2">
                      Línea de tiempo de la transmisión
                    </div>
                    <StreamLineChart
                      labels={chartLabels}
                      viewers={chartViewers}
                      likes={chartLikes}
                      comments={chartComments}
                      height={240}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Stream Comments & Superchats Modal for any selected video_id item */}
      {selectedStreamForComments && (
        <StreamCommentsModal
          stream={selectedStreamForComments}
          isOpen={!!selectedStreamForComments}
          onClose={() => setSelectedStreamForComments(null)}
          allowAnalyzeAds={isAdminMode}
        />
      )}

      {isAdminMode && (
        <YouTubeSignInModal
          isOpen={showYouTubeAuthModal}
          onClose={() => setShowYouTubeAuthModal(false)}
          testVideoId={liveStream?.video_id || pastStreams[0]?.video_id}
          onAuthChanged={(st) => setYtConnected(st.connected)}
        />
      )}
    </div>
  );
};
