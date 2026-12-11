import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { Channel, Stream, HourDayData, AvgDataPoint } from '../types';
import { formatNumber, formatSubs } from '../data/mockData';
import { StreamLineChart } from './StreamLineChart';
import { StreamCommentsModal } from './StreamCommentsModal';
import { StreamVideoWithCaptions } from './StreamVideoWithCaptions';
import {
  isOctober2026OrLater,
  formatArgentinaDateTime,
  formatUtcToArgentinaDateTime,
  shiftDbTimestampByHours,
} from '../utils/dateFilter';
import {
  ExternalLink,
  Calendar,
  Heart,
  Eye,
  MessageSquare,
  Users,
  Radio,
  RefreshCw,
  AlertCircle,
  Swords,
  Video,
  VideoOff,
  Megaphone,
  Sparkles,
  Subtitles,
  Square,
  ScanSearch,
  CheckCircle2,
  BarChart3,
  LineChart,
  Youtube,
  Menu,
  X,
} from 'lucide-react';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';
import { isStreamTitleBlocked } from '../config/streamFilters';
import { CHANNEL_ADMIN_TOKEN, hasChannelAdminToken } from '../utils/channelAdminToken';
import { buildChannelFixedDescription } from '../utils/channelSeo';
import { buildBrandStreamKey } from '../utils/brandStreamKey';
import { YouTubeSignInModal } from './YouTubeSignInModal';
import {
  getCachedChannelMeta,
  registerChannelsInCache,
  isValidChannelThumb,
} from '../utils/channelCache';

interface ChannelDetailV2PageProps {
  channel: Channel;
  liveStream?: Stream;
  onBack: () => void;
  onNavigate: (path: string) => void;
  onNavigateBrandStream?: (streamKey: string) => void;
  onNavigateContact: (reason?: string) => void;
}

const NAV_ITEMS = [
  { label: 'Home', path: '/v2/', isActive: false },
  { label: 'Marcas', path: '/v2/brands/ranking', isActive: false },
  { label: 'Ranking en vivo', path: '/v2/ranking', isActive: false },
  { label: 'Canales', path: '/v2/channels', isActive: true },
  { label: 'Streams', path: '/streams', isActive: false },
  { label: 'Superchats', path: '/superchats', isActive: false },
  { label: 'Face-Off', path: '/face-off', isActive: false },
];

const SHOW_AVG_METRICS = false;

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

export const ChannelDetailV2Page: React.FC<ChannelDetailV2PageProps> = ({
  channel: initialChannel,
  liveStream: initialLiveStream,
  onBack,
  onNavigate,
  onNavigateBrandStream,
  onNavigateContact,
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
  const [, setHeatmapData] = useState<HourDayData[]>([]);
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
  const [logoFailed, setLogoFailed] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const logoImgRef = useRef<HTMLImageElement | null>(null);
  const lastFetchedId = useRef<string | null>(null);

  const hasValidThumb = isValidChannelThumb(channel?.thumb) && !logoFailed;
  const hasValidChannelName = Boolean(channel?.channel_name && channel.channel_name.trim() !== '');

  useEffect(() => {
    setLogoFailed(false);
    if (!isValidChannelThumb(channel?.thumb)) {
      setIsLogoLoaded(false);
      return;
    }
    if (logoImgRef.current && logoImgRef.current.complete && logoImgRef.current.naturalWidth > 0) {
      setIsLogoLoaded(true);
    }
  }, [channel?.thumb]);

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

  const toggleStreamVideo = useCallback((key: string) => {
    setOpenVideoMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const showStreamVideo = useCallback((key: string) => {
    setOpenVideoMap((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const toggleStreamAds = useCallback((key: string) => {
    setOpenAdsMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const toggleStreamChart = useCallback((key: string) => {
    setOpenChartMap((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const closeStreamAds = useCallback((key: string) => {
    setOpenAdsMap((prev) => (prev[key] ? { ...prev, [key]: false } : prev));
  }, []);

  const triggerStreamTranscribe = useCallback((key: string) => {
    setTranscribeSeqMap((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
  }, []);

  const triggerStopStreamAds = useCallback((key: string) => {
    setStopAdsSeqMap((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
  }, []);

  const triggerAnalyzeStreamFrames = useCallback((key: string) => {
    setOpenAdsMap((prev) => ({ ...prev, [key]: true }));
    setAnalyzeFramesSeqMap((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
  }, []);

  const updateStreamAdsState = useCallback(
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

  const updateStreamCaptionsState = useCallback(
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

  const handleAdjustStreamStartDate = useCallback(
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
        console.warn('[ChannelDetailV2Page] Error adjusting start_date:', err);
        if (scope === 'live') {
          setLiveStream((prev) =>
            prev && prev.video_id === videoId
              ? {
                  ...prev,
                  start_date: prevLiveStart || prev.start_date,
                  video_start_date: prevLiveVideoStart,
                }
              : prev
          );
        } else {
          setPastStreams((prev) =>
            prev.map((s) => {
              if (s.video_id !== videoId) return s;
              const match = Array.from(prevPastSnapshots.values())[0];
              return match
                ? {
                    ...s,
                    start_date: match.start_date || s.start_date,
                    video_start_date: match.video_start_date,
                  }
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

  const channelFixedDescription = useMemo(() => {
    const label = channel?.channel_name || channel?.channel || 'Canal';
    const emissionTitles = [liveStream?.video_title, ...pastStreams.map((s) => s.video_title)];
    return buildChannelFixedDescription({
      channelName: label,
      emissionTitles,
    });
  }, [channel?.channel_name, channel?.channel, liveStream?.video_title, pastStreams]);

  useEffect(() => {
    const label = channel?.channel_name || channel?.channel || 'Canal';
    updateSeoMeta({
      title: `${SITE_NAME} – ${label}`,
      description: channelFixedDescription,
    });
  }, [channel?.channel_name, channel?.channel, channelFixedDescription]);

  const tryFetchChannel = useCallback(async (channelIdentifier: string, adminMode: boolean) => {
    const fetchKey = `${channelIdentifier}::${adminMode ? 'admin' : 'public'}`;
    if (lastFetchedId.current === fetchKey) return;
    lastFetchedId.current = fetchKey;

    setIsLoadingChannel(true);
    setChannelError(null);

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
            emissionTitles: [activeLive?.video_title, ...streamList.map((s) => s.video_title)],
          });
          updateSeoMeta({
            title: `${SITE_NAME} – ${label}`,
            description: desc,
          });
          trackEvent('view_channel_detail', {
            channel: data.channel.channel,
            channel_name: data.channel.channel_name,
            is_live: Boolean(data.live?.live === 'live'),
            version: 'v2',
          });
        }
        setLiveStream(activeLive);
        setPastStreams(streamList);
        setHeatmapData(data.hour_day_data || []);
        setAvgData(data.avg_data || []);
      } else {
        setChannelError(data?.error || data?.message || `Canal '${channelIdentifier}' no encontrado`);
        setPastStreams([]);
        setHeatmapData([]);
        setAvgData([]);
      }
    } catch (err: any) {
      console.warn('[ChannelDetailV2Page] Could not fetch channel details:', err);
      setChannelError(err?.message || 'Error de conexión al cargar datos del canal');
      setPastStreams([]);
      setHeatmapData([]);
      setAvgData([]);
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

  const activeLiveChartPoints = useMemo(() => {
    if (!liveStream?.data?.length) return [];
    return sortTimelineChronologically(liveStream.data);
  }, [liveStream]);

  const avgLabels = useMemo(() => avgData.map((d) => d.scrape_date1), [avgData]);
  const avgViewers = useMemo(() => avgData.map((d) => d.avg_viewers), [avgData]);
  const avgLikes = useMemo(() => avgData.map((d) => d.avg_likes), [avgData]);

  const avgUniqueCommentators = useMemo(() => {
    if (channel.avg_unique_commentators && channel.avg_unique_commentators > 0) {
      return channel.avg_unique_commentators;
    }
    const allStreams = [...(liveStream ? [liveStream] : []), ...pastStreams];
    if (allStreams.length === 0) return 0;
    const sum = allStreams.reduce((acc, s) => acc + (Number(s.unique_commentators) || 0), 0);
    return Math.round(sum / allStreams.length);
  }, [channel.avg_unique_commentators, liveStream, pastStreams]);

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const hasOverallAverages = Boolean(
    channel.avg_viewers || channel.avg_likes || channel.avg_comments || avgUniqueCommentators
  );

  const renderStreamActions = (params: {
    stream: Stream;
    streamKey: string;
    isLiveStream: boolean;
    hasChartData: boolean;
  }) => {
    const { stream, streamKey, isLiveStream, hasChartData } = params;
    const isVidOn = Boolean(openVideoMap[streamKey]);
    const isAdsOn = Boolean(openAdsMap[streamKey]);
    const isChartVisible = !isAdminMode || Boolean(openChartMap[streamKey]);
    const adsMeta = adsStateMap[streamKey];
    const captionsMeta = captionsStateMap[streamKey];
    const effectiveAdsCount =
      adsMeta && (adsMeta.cacheChecked || adsMeta.count !== null)
        ? adsMeta.count
        : stream.brands_ads_count ?? null;
    const hasAdsMeasurement = Boolean(effectiveAdsCount !== null && effectiveAdsCount > 0);
    const hasCachedAdsRecord = effectiveAdsCount !== null;
    const showMeasuredAdsBtn = hasAdsMeasurement || (isAdminMode && hasCachedAdsRecord);
    const showAnalyzeAdsBtn = isAdminMode && !showMeasuredAdsBtn;

    const brandStreamKey =
      stream.brand_stream_key ||
      (stream.video_id
        ? buildBrandStreamKey(
            stream.video_id,
            channel.type === 'eternal' || stream.type === 'eternal',
            stream.video_title
          )
        : '');
    const tokenParam =
      isAdminMode && typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('token')
        : null;
    const brandTokenQs = tokenParam ? `?token=${encodeURIComponent(tokenParam)}` : '';
    const brandHref = brandStreamKey
      ? `/v2/brands/${encodeURIComponent(brandStreamKey)}${brandTokenQs}`
      : '';
    const isDownloadingCaptions = captionsMeta?.status === 'downloading';
    const hasCachedCaptions = Boolean(
      (captionsMeta && captionsMeta.count > 0) || stream.has_captions
    );

    return (
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => setSelectedStreamForComments(stream)}
          className="inline-flex items-center gap-1.5 bg-[#F1EEE9] hover:bg-[#E4E0DA] text-[#111111] px-3.5 py-2 rounded-full text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
        >
          <MessageSquare className="w-3.5 h-3.5 text-[#CC4700]" />
          <span>Mensajes &amp; Superchats</span>
        </button>

        {isAdminMode && (isLiveStream || hasChartData) && (
          <button
            type="button"
            onClick={() => toggleStreamChart(streamKey)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
              isChartVisible
                ? 'bg-[#0E0E0E] text-white border-[#0E0E0E] hover:bg-[#242424]'
                : 'bg-white hover:bg-[#F1EEE9] text-[#111111] border-[#E4E0DA]'
            }`}
            title={isChartVisible ? 'Ocultar chart de la emisión' : 'Mostrar chart de la emisión'}
          >
            <LineChart className="w-3.5 h-3.5" />
            <span>{isChartVisible ? 'Ocultar chart' : 'Mostrar chart'}</span>
          </button>
        )}

        {stream.video_id && (
          <>
            <button
              type="button"
              onClick={() => toggleStreamVideo(streamKey)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                isVidOn
                  ? 'bg-[#0E0E0E] text-white border-[#0E0E0E] hover:bg-[#242424]'
                  : 'bg-white hover:bg-[#F1EEE9] text-[#111111] border-[#E4E0DA]'
              }`}
              title={isVidOn ? 'Ocultar reproductor de video' : 'Mostrar reproductor de video'}
            >
              {isVidOn ? (
                <Video className="w-3.5 h-3.5 text-[#FF6A13]" />
              ) : (
                <VideoOff className="w-3.5 h-3.5 text-[#666666]" />
              )}
              <span>{isVidOn ? 'Ocultar stream' : isLiveStream ? 'Ver stream' : 'Mostrar stream'}</span>
            </button>

            {showMeasuredAdsBtn && (
              <button
                type="button"
                onClick={() => toggleStreamAds(streamKey)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                  isAdsOn
                    ? 'bg-[#FF6A13] text-white border-[#FF6A13] hover:bg-[#e85c08]'
                    : 'bg-[#FFF1E8] hover:bg-[#FFE3D1] text-[#B33F00] border-[#FF6A13]/30'
                }`}
                title="Ver anuncios y PNTs medidos en esta emisión"
              >
                <Megaphone className="w-3.5 h-3.5" />
                <span>
                  {adsMeta?.loading
                    ? 'Analizando anuncios...'
                    : `Anuncios (${effectiveAdsCount ?? 0})`}
                </span>
              </button>
            )}

            {showMeasuredAdsBtn && brandStreamKey && (
              <a
                href={brandHref}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  if (onNavigateBrandStream) {
                    onNavigateBrandStream(brandStreamKey);
                  } else {
                    onNavigate(brandHref);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold bg-[#0E0E0E] hover:bg-[#FF6A13] text-white transition-colors cursor-pointer whitespace-nowrap"
                title="Ir a la medición completa de esta emisión en Brands"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Ver en Brands</span>
              </a>
            )}

            {showAnalyzeAdsBtn && (
              <button
                type="button"
                onClick={() => toggleStreamAds(streamKey)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                  isAdsOn
                    ? 'bg-[#FF6A13] text-white border-[#FF6A13] hover:bg-[#e85c08]'
                    : 'bg-[#FFF1E8] hover:bg-[#FFE3D1] text-[#B33F00] border-[#FF6A13]/30'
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
                onClick={() => triggerAnalyzeStreamFrames(streamKey)}
                disabled={Boolean(adsMeta?.loading)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold border bg-[#F7F5F2] hover:bg-[#F1EEE9] text-[#111111] border-[#E4E0DA] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                title="Analizar frames de video buscando banners y zócalos sin borrar los anuncios del transcript"
              >
                {adsMeta?.frameAnalyzing ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#CC4700]" />
                ) : (
                  <ScanSearch className="w-3.5 h-3.5 text-[#CC4700]" />
                )}
                <span>
                  {adsMeta?.frameAnalyzing ? 'Analizando frames...' : 'Analizar banners'}
                </span>
              </button>
            )}

            {isAdminMode && adsMeta?.loading && (
              <button
                type="button"
                onClick={() => triggerStopStreamAds(streamKey)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold bg-[#B42318] hover:bg-[#961c12] text-white transition-colors cursor-pointer whitespace-nowrap"
                title="Detener análisis de anuncios en curso"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Detener análisis</span>
              </button>
            )}

            {isAdminMode && (
              <button
                type="button"
                onClick={() => triggerStreamTranscribe(streamKey)}
                disabled={isDownloadingCaptions}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                  captionsMeta?.transcriptOpen && isVidOn
                    ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
                    : hasCachedCaptions
                    ? 'bg-[#ECFDF3] hover:bg-[#D1FADF] text-[#067647] border-[#067647]/25'
                    : 'bg-white hover:bg-[#F1EEE9] text-[#111111] border-[#E4E0DA]'
                }`}
                title={
                  hasCachedCaptions
                    ? 'Captions guardados · Ver transcripción sincronizada'
                    : 'Generar transcripción de esta emisión'
                }
              >
                {isDownloadingCaptions ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#CC4700]" />
                ) : hasCachedCaptions ? (
                  <CheckCircle2
                    className={`w-3.5 h-3.5 ${
                      captionsMeta?.transcriptOpen && isVidOn ? 'text-white' : 'text-[#067647]'
                    }`}
                  />
                ) : (
                  <Subtitles className="w-3.5 h-3.5 text-[#555555]" />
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
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${
                      captionsMeta?.transcriptOpen && isVidOn
                        ? 'bg-white/20 text-white'
                        : 'bg-[#067647] text-white'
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
                  trackEvent('channel_v2_nav_cta_contact');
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
                  onNavigateContact('Reporte de audiencia');
                }}
                className="sm:hidden mt-2 text-center bg-white text-[#111111] font-semibold text-[15px] px-5 py-3 rounded-full"
              >
                Solicitar reporte
              </a>
            </div>
          )}
        </header>

        <main className="pt-7 px-1 sm:px-2 space-y-8">
          {/* BACK PILL & LOADING INDICATOR */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <a
              href="/v2/ranking"
              onClick={(e) => {
                e.preventDefault();
                onBack();
              }}
              className="inline-flex items-center gap-2 font-medium text-[15px] sm:text-[16px] bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] rounded-full px-[18px] py-2.5 transition-colors cursor-pointer"
            >
              ← Volver al Ranking
            </a>

            {isLoadingChannel && (
              <div className="inline-flex items-center gap-2 text-[13px] text-[#555555] font-medium bg-white px-4 py-2 rounded-full border border-[#E4E0DA] animate-pulse">
                <span className="w-2 h-2 rounded-full bg-[#CC4700]" />
                <span>Consultando datos en vivo de {channel.channel}…</span>
              </div>
            )}
          </div>

          {/* ERROR BANNER */}
          {channelError && (
            <div className="p-5 bg-white border border-[#B42318]/30 rounded-[24px] text-[#B42318] text-[15px] flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{channelError}</span>
              </div>
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center bg-[#0E0E0E] text-white text-[14px] font-semibold px-4 py-2 rounded-full cursor-pointer"
              >
                Volver al Ranking
              </button>
            </div>
          )}

          {/* CHANNEL HERO HEADER CARD */}
          <section className="space-y-4">
            <div className="bg-white rounded-[28px] p-6 sm:p-8">
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 sm:gap-6">
                {/* Circular Channel Logo */}
                <div className="relative w-20 h-20 sm:w-24 sm:h-24 shrink-0">
                  {(!hasValidThumb || !isLogoLoaded) && (
                    <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-[#F1EEE9] border-2 border-[#E4E0DA] flex items-center justify-center font-bold text-[24px] text-[#111111]">
                      {hasValidChannelName ? (
                        getChannelInitials(channel.channel_name || channel.channel)
                      ) : (
                        <span className="w-full h-full rounded-full bg-[#F1EEE9] animate-pulse" />
                      )}
                    </div>
                  )}
                  {hasValidThumb && (
                    <img
                      ref={logoImgRef}
                      src={channel.thumb}
                      alt={channel.channel_name || channel.channel}
                      onLoad={() => setIsLogoLoaded(true)}
                      onError={() => {
                        setIsLogoLoaded(false);
                        setLogoFailed(true);
                      }}
                      className={`w-20 h-20 sm:w-24 sm:h-24 rounded-full object-cover border-2 border-[#E4E0DA] transition-opacity duration-150 ${
                        isLogoLoaded ? 'opacity-100' : 'opacity-0 absolute inset-0'
                      }`}
                    />
                  )}
                </div>

                {/* Channel Name, Subs, Description & Action Pills */}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {hasValidChannelName ? (
                      <h1 className="text-[30px] sm:text-[40px] leading-[1.05] font-bold tracking-[-0.02em] text-[#111111]">
                        {channel.channel_name}
                      </h1>
                    ) : (
                      <div className="h-10 w-52 bg-[#F1EEE9] rounded-full animate-pulse" />
                    )}

                    {liveStream && (
                      <span className="inline-flex items-center gap-1.5 bg-[#B42318] text-white font-bold text-[11px] px-2.5 py-1 rounded-full tracking-[0.03em]">
                        <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                        <span>EN VIVO</span>
                      </span>
                    )}

                    {isLoadingChannel && (!channel.subs || channel.subs <= 0) ? (
                      <div className="h-7 w-32 bg-[#F1EEE9] rounded-full animate-pulse" />
                    ) : channel.subs && channel.subs > 0 ? (
                      <span className="inline-flex items-center bg-[#F1EEE9] text-[#111111] text-[13px] sm:text-[14px] font-semibold px-3.5 py-1 rounded-full tabular-nums">
                        {formatSubs(channel.subs)} suscriptores
                      </span>
                    ) : null}
                  </div>

                  {hasValidChannelName ? (
                    <p className="mt-2.5 text-[15px] sm:text-[16px] text-[#555555] max-w-[760px] leading-[1.45]">
                      {channelFixedDescription}
                    </p>
                  ) : (
                    <div className="space-y-2 max-w-xl mt-3">
                      <div className="h-3.5 w-full bg-[#F1EEE9] rounded-full animate-pulse" />
                      <div className="h-3.5 w-4/5 bg-[#F1EEE9] rounded-full animate-pulse" />
                    </div>
                  )}

                  <div className="mt-4 flex items-center gap-2 flex-wrap">
                    <a
                      href={`https://youtube.com/${channel.channel}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[13px] font-semibold bg-[#F7F5F2] hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] px-3.5 py-1.5 rounded-full transition-colors"
                    >
                      <span>{channel.channel}</span>
                      <ExternalLink className="w-3.5 h-3.5 text-[#555555]" />
                    </a>

                    {channel.twitter && (
                      <a
                        href={`https://x.com/${channel.twitter.replace('@', '')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[13px] font-medium bg-[#F7F5F2] hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] px-3.5 py-1.5 rounded-full transition-colors"
                      >
                        <span>{channel.twitter}</span>
                      </a>
                    )}

                    <a
                      href={`/face-off?ch1=${encodeURIComponent(channel.channel || channel.channel_id)}`}
                      onClick={(e) => {
                        e.preventDefault();
                        onNavigate(`/face-off?ch1=${encodeURIComponent(channel.channel || channel.channel_id)}`);
                      }}
                      className="inline-flex items-center gap-1.5 text-[13px] font-semibold bg-[#0E0E0E] hover:bg-[#242424] text-white px-4 py-1.5 rounded-full transition-colors cursor-pointer"
                      title="Comparar este canal en Face-Off"
                    >
                      <Swords className="w-3.5 h-3.5 text-[#FF6A13]" />
                      <span>Duelo Face-Off</span>
                    </a>

                    {isAdminMode && (
                      <button
                        type="button"
                        onClick={() => setShowYouTubeAuthModal(true)}
                        className={`inline-flex items-center gap-1.5 text-[13px] font-semibold px-3.5 py-1.5 rounded-full transition-colors cursor-pointer border ${
                          ytConnected
                            ? 'bg-[#ECFDF3] hover:bg-[#D1FADF] text-[#067647] border-[#067647]/25'
                            : 'bg-[#FEF2F2] hover:bg-[#FEE4E2] text-[#B42318] border-[#B42318]/25'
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
            </div>

            {/* 4 OVERALL CHANNEL AVERAGES KPI CARDS */}
            {isLoadingChannel && !hasOverallAverages ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 animate-pulse">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="bg-white rounded-[22px] px-6 py-5 space-y-2.5">
                    <div className="h-3 w-28 rounded-full bg-[#F1EEE9]" />
                    <div className="h-9 w-24 rounded-xl bg-[#F1EEE9]" />
                  </div>
                ))}
              </div>
            ) : hasOverallAverages ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div className="bg-[#CC4700] text-white rounded-[22px] px-6 py-5">
                  <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-white/85">
                    Promedio conectados
                  </div>
                  <div className="mt-1.5 text-[32px] sm:text-[38px] font-semibold leading-none tabular-nums">
                    {formatNumber(channel.avg_viewers || 0)}
                  </div>
                </div>

                <div className="bg-white text-[#111111] rounded-[22px] px-6 py-5">
                  <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
                    Likes por emisión
                  </div>
                  <div className="mt-1.5 text-[32px] sm:text-[38px] font-semibold leading-none tabular-nums">
                    {formatNumber(Math.max(0, channel.avg_likes || 0))}
                  </div>
                </div>

                <div className="bg-white text-[#111111] rounded-[22px] px-6 py-5">
                  <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
                    Mensajes por emisión
                  </div>
                  <div className="mt-1.5 text-[32px] sm:text-[38px] font-semibold leading-none tabular-nums">
                    {formatNumber(Math.max(0, channel.avg_comments || 0))}
                  </div>
                </div>

                <div className="bg-white text-[#111111] rounded-[22px] px-6 py-5">
                  <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
                    Usuarios chat por emisión
                  </div>
                  <div className="mt-1.5 text-[32px] sm:text-[38px] font-semibold leading-none tabular-nums">
                    {formatNumber(Math.max(0, avgUniqueCommentators))}
                  </div>
                </div>
              </div>
            ) : null}
          </section>

          {/* CURRENT LIVE STREAM SECTION */}
          {liveStream ? (
            <section aria-label="Stream en vivo" className="space-y-4">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="inline-flex items-center gap-1.5 bg-[#B42318] text-white font-bold text-[11px] px-2.5 py-0.5 rounded-full tracking-[0.03em]">
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                  <span>EN VIVO</span>
                </span>
                <h2 className="text-[26px] sm:text-[32px] font-bold tracking-[-0.01em] text-[#111111]">
                  Stream en vivo
                </h2>
              </div>

              <div className="bg-white rounded-[28px] border-2 border-[#CC4700]/25 p-5 sm:p-7 space-y-5">
                {/* Title + Meta + Admin +/-1h */}
                <div className="space-y-3">
                  <div className="flex items-center gap-3">
                    {hasValidThumb ? (
                      <img
                        src={channel.thumb}
                        alt={channel.channel_name || channel.channel}
                        className="w-8 h-8 sm:w-9 sm:h-9 rounded-full object-cover border border-[#E4E0DA] shrink-0"
                      />
                    ) : (
                      <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#F1EEE9] border border-[#E4E0DA] flex items-center justify-center font-bold text-[12px] text-[#111111] shrink-0">
                        {getChannelInitials(channel.channel_name || channel.channel)}
                      </span>
                    )}
                    <h3 className="text-[20px] sm:text-[24px] font-bold leading-snug text-[#111111] min-w-0">
                      {liveStream.video_title || `${channel.channel_name} Transmitiendo En Vivo`}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2.5 text-[14px] text-[#555555] flex-wrap">
                    <span className="inline-flex items-center gap-1.5 bg-[#FEF2F2] text-[#B42318] font-bold text-[12px] px-3 py-1 rounded-full border border-[#B42318]/20">
                      <span className="w-2 h-2 rounded-full bg-[#B42318] animate-ping" />
                      <span>En directo</span>
                    </span>

                    <span className="inline-flex items-center gap-1.5 flex-wrap">
                      <Calendar className="w-3.5 h-3.5 text-[#777777]" />
                      <span>
                        Iniciado:{' '}
                        {(channel.type === 'eternal' || liveStream.type === 'eternal'
                          ? formatArgentinaDateTime(liveStream.start_date)
                          : formatUtcToArgentinaDateTime(liveStream.start_date)) || 'Hoy'}
                      </span>

                      {isAdminMode && liveStream.video_id && (
                        <span className="inline-flex items-center rounded-full border border-[#E4E0DA] bg-[#F7F5F2] overflow-hidden font-mono text-[11px] font-semibold">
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
                            className="px-2.5 py-0.5 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] disabled:opacity-50 transition-colors cursor-pointer"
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
                            className="px-2.5 py-0.5 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] border-l border-[#E4E0DA] disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            +1h
                          </button>
                        </span>
                      )}
                    </span>

                    {liveStream.superchats && liveStream.superchats.length > 0 && (
                      <span className="inline-flex items-center gap-1 bg-[#FF6A13] text-white px-3 py-1 rounded-full text-[12px] font-bold">
                        <span>Superchats:</span>
                        <span>
                          {liveStream.superchats
                            .map((sc) => `$${formatNumber(sc.total_amount || 0)} ${sc.currency}`)
                            .join(', ')}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Live 4 Metrics Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5 text-[#CC4700]" />
                      <span>Espectadores</span>
                    </div>
                    <div className="mt-1 text-[28px] sm:text-[32px] font-bold leading-none text-[#B33F00] tabular-nums">
                      {formatNumber(liveStream.concurrent_viewers)}
                    </div>
                    <div className="text-[12px] text-[#666666] mt-1">actuales</div>
                  </div>

                  <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                      <Heart className="w-3.5 h-3.5 text-[#CC4700]" />
                      <span>Likes</span>
                    </div>
                    <div className="mt-1 text-[28px] sm:text-[32px] font-bold leading-none text-[#111111] tabular-nums">
                      {formatNumber(liveStream.current_likes)}
                    </div>
                    <div className="text-[12px] text-[#666666] mt-1">totales</div>
                  </div>

                  <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-[#CC4700]" />
                      <span>Mensajes</span>
                    </div>
                    <div className="mt-1 text-[28px] sm:text-[32px] font-bold leading-none text-[#111111] tabular-nums">
                      {formatNumber(liveStream.comments_count || 0)}
                    </div>
                    <div className="text-[12px] text-[#666666] mt-1">totales</div>
                  </div>

                  <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-[#CC4700]" />
                      <span>Usuarios chat</span>
                    </div>
                    <div className="mt-1 text-[28px] sm:text-[32px] font-bold leading-none text-[#111111] tabular-nums">
                      {formatNumber(liveStream.unique_commentators || 0)}
                    </div>
                    <div className="text-[12px] text-[#666666] mt-1">únicos</div>
                  </div>
                </div>

                {/* Live Action Pills */}
                <div className="pt-1 border-t border-[#F1EEE9]">
                  {renderStreamActions({
                    stream: liveStream,
                    streamKey: `live_${liveStream.video_id || 'current'}`,
                    isLiveStream: true,
                    hasChartData: activeLiveChartPoints.length > 0,
                  })}
                </div>

                {/* Video Embed & Ads Panel */}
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

                {/* Live Minute-by-Minute Chart */}
                {(!isAdminMode || Boolean(openChartMap[`live_${liveStream.video_id || 'current'}`])) && (
                  <div className="pt-2">
                    <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#555555] flex items-center gap-2 mb-3">
                      <span className="w-2 h-2 rounded-full bg-[#CC4700] animate-pulse" />
                      <span>
                        {channel.type === 'eternal'
                          ? 'Línea de tiempo de la transmisión (este canal utiliza el mismo video para todo el día)'
                          : 'Línea de tiempo de la transmisión (minuto a minuto)'}
                      </span>
                    </div>

                    {activeLiveChartPoints.length > 0 ? (
                      <StreamLineChart
                        labels={activeLiveChartPoints.map((d) => d.scrape_date)}
                        viewers={activeLiveChartPoints.map((d) => d.concurrent_viewers)}
                        likes={activeLiveChartPoints.map((d) => d.likes)}
                        comments={activeLiveChartPoints.map((d) => d.comments_count)}
                        height={300}
                      />
                    ) : (
                      <div className="p-8 text-center bg-[#F7F5F2] rounded-[20px] text-[#666666] text-[14px]">
                        Generando puntos de escaneo para esta transmisión en curso...
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <div className="bg-white border border-[#E4E0DA] rounded-[22px] px-6 py-4 text-[#555555] text-[15px] flex items-center justify-center gap-2.5">
              <Radio className="w-4 h-4 text-[#888888] shrink-0" />
              <span>
                El canal no se encuentra transmitiendo en vivo en este momento. Mostrando emisiones
                pasadas.
              </span>
            </div>
          )}

          {/* OPTIONAL AVG METRICS */}
          {SHOW_AVG_METRICS && avgLabels.length > 0 && (
            <section className="space-y-4">
              <h2 className="text-[26px] sm:text-[32px] font-bold tracking-[-0.01em] text-[#111111]">
                Métricas promedio a lo largo del día
              </h2>
              <div className="bg-white rounded-[24px] p-6">
                <StreamLineChart
                  labels={avgLabels}
                  viewers={avgViewers}
                  likes={avgLikes}
                  height={300}
                />
              </div>
            </section>
          )}

          {/* PAST STREAMS SECTION */}
          <section aria-label="Streams finalizados recientemente" className="space-y-5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-[26px] sm:text-[32px] font-bold tracking-[-0.01em] text-[#111111]">
                Streams finalizados recientemente
              </h2>
              {pastStreams.length > 0 && (
                <span className="inline-flex items-center bg-white border border-[#E4E0DA] text-[#555555] text-[13px] font-semibold px-3.5 py-1 rounded-full tabular-nums">
                  {pastStreams.length}{' '}
                  {pastStreams.length === 1 ? 'emisión' : 'emisiones'}
                </span>
              )}
            </div>

            {isLoadingChannel && pastStreams.length === 0 ? (
              <div className="space-y-4">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="bg-white rounded-[24px] p-6 animate-pulse space-y-4"
                  >
                    <div className="h-6 w-2/3 rounded-full bg-[#F1EEE9]" />
                    <div className="h-4 w-48 rounded-full bg-[#F1EEE9]" />
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="h-20 rounded-[18px] bg-[#F7F5F2]" />
                      <div className="h-20 rounded-[18px] bg-[#F7F5F2]" />
                      <div className="h-20 rounded-[18px] bg-[#F7F5F2]" />
                      <div className="h-20 rounded-[18px] bg-[#F7F5F2]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : pastStreams.length === 0 ? (
              <div className="bg-white rounded-[24px] border border-[#E4E0DA] px-6 py-10 text-center text-[#555555] text-[15px]">
                No hay emisiones finalizadas registradas para este canal.
              </div>
            ) : (
              <div className="space-y-5">
                {pastStreams.map((pastStream, index) => {
                  const chartData =
                    pastStream.data && pastStream.data.length > 0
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

                  return (
                    <article
                      key={pastKey}
                      className="bg-white rounded-[24px] border border-transparent hover:border-[#E4E0DA] transition-colors p-5 sm:p-6 space-y-5"
                    >
                      {/* Title + Date + Admin +/-1h */}
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2.5">
                          {hasValidThumb ? (
                            <img
                              src={channel.thumb}
                              alt={channel.channel_name || channel.channel}
                              loading="lazy"
                              className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover border border-[#E4E0DA] shrink-0"
                            />
                          ) : (
                            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#F1EEE9] border border-[#E4E0DA] flex items-center justify-center font-bold text-[11px] text-[#111111] shrink-0">
                              {getChannelInitials(channel.channel_name || channel.channel)}
                            </span>
                          )}
                          <h3 className="text-[18px] sm:text-[21px] font-bold leading-snug text-[#111111] min-w-0">
                            {pastStream.video_title || 'Emisión finalizada'}
                          </h3>
                        </div>

                        <div className="flex items-center gap-2.5 text-[13px] sm:text-[14px] text-[#555555] flex-wrap">
                          <span className="inline-flex items-center gap-1.5 flex-wrap">
                            <Calendar className="w-3.5 h-3.5 text-[#777777]" />
                            <span>
                              Fecha de emisión:{' '}
                              {channel.type === 'eternal' || pastStream.type === 'eternal'
                                ? formatArgentinaDateTime(
                                    pastStream.start_date || pastStream.scrape_date
                                  )
                                : formatUtcToArgentinaDateTime(
                                    pastStream.start_date || pastStream.scrape_date
                                  )}
                            </span>

                            {isAdminMode && pastStream.video_id && (
                              <span className="inline-flex items-center rounded-full border border-[#E4E0DA] bg-[#F7F5F2] overflow-hidden font-mono text-[11px] font-semibold">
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
                                  className="px-2.5 py-0.5 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] disabled:opacity-50 transition-colors cursor-pointer"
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
                                  className="px-2.5 py-0.5 text-[#111111] hover:bg-[#FFF1E8] hover:text-[#B33F00] border-l border-[#E4E0DA] disabled:opacity-50 transition-colors cursor-pointer"
                                >
                                  +1h
                                </button>
                              </span>
                            )}
                          </span>

                          {pastStream.superchats && pastStream.superchats.length > 0 && (
                            <span className="inline-flex items-center gap-1 bg-[#FF6A13] text-white px-3 py-0.5 rounded-full text-[12px] font-bold">
                              <span>Superchats:</span>
                              <span>
                                {pastStream.superchats
                                  .map((sc) => `$${formatNumber(sc.total_amount || 0)} ${sc.currency}`)
                                  .join(', ')}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Past Stream 4 Metrics Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                            <Eye className="w-3.5 h-3.5 text-[#CC4700]" />
                            <span>Espectadores</span>
                          </div>
                          <div className="mt-1 text-[24px] sm:text-[28px] font-bold leading-none text-[#B33F00] tabular-nums">
                            {formatNumber(pastStream.max_users || pastStream.concurrent_viewers)}
                          </div>
                          <div className="text-[12px] text-[#666666] mt-1">pico máximo</div>
                        </div>

                        <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                            <Heart className="w-3.5 h-3.5 text-[#CC4700]" />
                            <span>Likes</span>
                          </div>
                          <div className="mt-1 text-[24px] sm:text-[28px] font-bold leading-none text-[#111111] tabular-nums">
                            {formatNumber(pastStream.max_likes || pastStream.current_likes)}
                          </div>
                          <div className="text-[12px] text-[#666666] mt-1">total emisión</div>
                        </div>

                        <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                            <MessageSquare className="w-3.5 h-3.5 text-[#CC4700]" />
                            <span>Mensajes</span>
                          </div>
                          <div className="mt-1 text-[24px] sm:text-[28px] font-bold leading-none text-[#111111] tabular-nums">
                            {formatNumber(pastStream.comments_count || 0)}
                          </div>
                          <div className="text-[12px] text-[#666666] mt-1">total emisión</div>
                        </div>

                        <div className="bg-[#F7F5F2] rounded-[18px] px-4 py-3">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666666] flex items-center gap-1.5">
                            <Users className="w-3.5 h-3.5 text-[#CC4700]" />
                            <span>Usuarios chat</span>
                          </div>
                          <div className="mt-1 text-[24px] sm:text-[28px] font-bold leading-none text-[#111111] tabular-nums">
                            {formatNumber(pastStream.unique_commentators || 0)}
                          </div>
                          <div className="text-[12px] text-[#666666] mt-1">únicos en chat</div>
                        </div>
                      </div>

                      {/* Past Stream Action Pills */}
                      <div className="pt-1 border-t border-[#F1EEE9]">
                        {renderStreamActions({
                          stream: pastStream,
                          streamKey: pastKey,
                          isLiveStream: false,
                          hasChartData: chartLabels.length > 0,
                        })}
                      </div>

                      {/* Video Embed & Ads List */}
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

                      {/* Past Stream Chart */}
                      {chartLabels.length > 0 && isPastChartVisible && (
                        <div className="pt-1">
                          <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666] mb-2.5">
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
                    </article>
                  );
                })}
              </div>
            )}

            <p className="pt-2 text-center text-[14px] text-[#666666]">
              Información de emisiones y audiencia basada en datos de YouTube.
            </p>
          </section>
        </main>
      </div>

      {/* Stream Comments & Superchats Modal */}
      {selectedStreamForComments && (
        <StreamCommentsModal
          stream={selectedStreamForComments}
          isOpen={Boolean(selectedStreamForComments)}
          onClose={() => setSelectedStreamForComments(null)}
          allowAnalyzeAds={isAdminMode}
        />
      )}

      {/* YouTube Sign-In Modal (Admin Mode) */}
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
