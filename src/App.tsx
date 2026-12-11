import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Header } from './components/Header';
import { HeroSection } from './components/HeroSection';
import { CategoryFilter } from './components/CategoryFilter';
import { RankingStreamCard } from './components/RankingStreamCard';
import { ChannelsPage } from './components/ChannelsPage';
import { StreamsPage } from './components/StreamsPage';
import { ChannelDetailPage } from './components/ChannelDetailPage';
import { SuperchatsRankingPage } from './components/SuperchatsRankingPage';
import { FaceOffPage } from './components/FaceOffPage';
import { DevSocialModal, buildTop3RankingTweetText } from './components/DevSocialModal';
import { StreamCommentsModal } from './components/StreamCommentsModal';
import { ContactPage } from './components/ContactPage';
import { CrossChatUsersPage } from './components/CrossChatUsersPage';
import { BrandsPage } from './components/BrandsPage';
import { BrandsRankingPage } from './components/BrandsRankingPage';
import { BrandStreamDetailPage } from './components/BrandStreamDetailPage';
import { Home2Page } from './components/Home2Page';
import { HomeV2Page } from './components/HomeV2Page';
import { BrandsRankingV2Page } from './components/BrandsRankingV2Page';
import { BrandStreamDetailV2Page } from './components/BrandStreamDetailV2Page';
import { RankingV2Page } from './components/RankingV2Page';
import { ChannelsV2Page } from './components/ChannelsV2Page';
import { ChannelDetailV2Page } from './components/ChannelDetailV2Page';
import { ContactV2Page } from './components/ContactV2Page';
import { Medicion2Page } from './components/Medicion2Page';
import { Footer } from './components/Footer';
import { CategoryTag, Stream, Channel } from './types';
import { isOctober2026OrLater, formatArgentinaTime } from './utils/dateFilter';
import { RefreshCw, Radio, Sparkles, Clock, AlertCircle, X } from 'lucide-react';
import { SITE_NAME } from './config/site';
import { initAnalytics, trackPageView, trackEvent, updateSeoMeta } from './utils/analytics';
import { calculateStreamEngagement } from './utils/engagement';
import { isStreamTitleBlocked } from './config/streamFilters';
import { formatNumber } from './data/mockData';
import { buildChannelFixedDescription } from './utils/channelSeo';
import { CHANNEL_ADMIN_TOKEN, hasChannelAdminToken } from './utils/channelAdminToken';
import { getCachedChannelMeta, registerChannelsInCache, isValidChannelThumb } from './utils/channelCache';

export interface InitialPrerenderData {
  streams?: Stream[];
  recentStreams?: Stream[];
  channelsList?: Channel[];
  lastUpdate?: string;
  isPrerendered?: boolean;
}

export interface AppProps {
  initialData?: InitialPrerenderData;
}

export default function App({ initialData }: AppProps) {
  const resolvedInitialData: InitialPrerenderData | undefined = initialData;

  // Navigation state: path + search e.g. '/', '/channels', '/contacto?motivo=reporte'
  const [currentPath, setCurrentPath] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return `${window.location.pathname || '/'}${window.location.search || ''}`;
    }
    return '/';
  });
  const [previousPath, setPreviousPath] = useState<string | null>(null);
  const currentPathRef = useRef<string>(currentPath);
  currentPathRef.current = currentPath;

  const [activeCategory, setActiveCategory] = useState<CategoryTag>('all');
  const [streams, setStreams] = useState<Stream[]>(() =>
    (resolvedInitialData?.streams || []).filter((s) => !isStreamTitleBlocked(s?.video_title))
  );
  const [recentStreams, setRecentStreams] = useState<Stream[]>(() =>
    (resolvedInitialData?.recentStreams || []).filter((s) => !isStreamTitleBlocked(s?.video_title))
  );
  const [channelsList, setChannelsList] = useState<Channel[]>(() => resolvedInitialData?.channelsList || []);
  const [lastUpdate, setLastUpdate] = useState<string>(() => resolvedInitialData?.lastUpdate || 'En vivo');
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [isSocialModalOpen, setIsSocialModalOpen] = useState<boolean>(false);
  const [selectedCommentsStream, setSelectedCommentsStream] = useState<Stream | null>(null);
  const [isLoadingStreams, setIsLoadingStreams] = useState<boolean>(
    () => !(resolvedInitialData?.isPrerendered && (resolvedInitialData?.streams?.length || 0) > 0)
  );
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [isDbErrorDismissed, setIsDbErrorDismissed] = useState<boolean>(false);
  const [homeSortBy, setHomeSortBy] = useState<'engagement' | 'viewers' | 'likes_pct' | 'comments_per_viewer' | 'chat_users_pct'>('viewers');

  const sortedLiveStreams = useMemo(() => {
    const getMetrics = (stream: Stream) => {
      const commentsCount = Number(stream.comments_count || 0);
      const uniqueCommentators = Number(stream.unique_commentators || 0);
      const currentLikes = Number(stream.current_likes || 0);
      const isLive = stream.live === 'live';
      const viewers = Number(isLive ? stream.concurrent_viewers : (stream.avg_viewers || stream.concurrent_viewers)) || 0;
      const peakViewers = Number(
        stream.max_viewers || stream.max_users || (isLive ? stream.concurrent_viewers : (stream.avg_viewers || stream.concurrent_viewers))
      ) || 0;
      const likesRatio = peakViewers > 0 ? currentLikes / peakViewers : 0;
      const commentsRatio = peakViewers > 0 ? commentsCount / peakViewers : 0;
      const uniqueRatio = peakViewers > 0 ? uniqueCommentators / peakViewers : 0;
      const engagement = calculateStreamEngagement(stream);
      return { viewers, likesRatio, commentsRatio, uniqueRatio, engagement };
    };

    return [...streams]
      .filter((s) => !isStreamTitleBlocked(s?.video_title))
      .sort((a, b) => {
      const ma = getMetrics(a);
      const mb = getMetrics(b);
      if (homeSortBy === 'viewers') {
        return mb.viewers - ma.viewers || mb.engagement - ma.engagement;
      }
      if (homeSortBy === 'likes_pct') {
        return mb.likesRatio - ma.likesRatio || mb.viewers - ma.viewers;
      }
      if (homeSortBy === 'comments_per_viewer') {
        return mb.commentsRatio - ma.commentsRatio || mb.viewers - ma.viewers;
      }
      if (homeSortBy === 'chat_users_pct') {
        return mb.uniqueRatio - ma.uniqueRatio || mb.viewers - ma.viewers;
      }
      return mb.engagement - ma.engagement || mb.viewers - ma.viewers;
    });
  }, [streams, homeSortBy]);

  // Fetch live streams and recent 24h streams from real DB
  const fetchLiveData = useCallback(async (isBackground = false) => {
    if (!isBackground) {
      setIsLoadingStreams(true);
    }
    setDbError(null);

    try {
      const res = await fetch(`/api/live?tag=${encodeURIComponent(activeCategory)}`, {
        headers: {
          'X-App-Client': 'streamingargy',
        },
      });
      let data: any = null;
      try {
        data = await res.json();
      } catch {
        // Response was not JSON
      }

      if (res.ok && data?.success) {
        const liveList = (Array.isArray(data.streams) ? data.streams : [])
          .filter((s: Stream) => s.channel !== '@Radio10am' && !isStreamTitleBlocked(s.video_title))
          .filter((s: Stream) => isOctober2026OrLater(s.scrape_date) || isOctober2026OrLater(s.start_date));
        const recentList = (Array.isArray(data.recent_streams) ? data.recent_streams : [])
          .filter((s: Stream) => s.channel !== '@Radio10am' && !isStreamTitleBlocked(s.video_title))
          .filter((s: Stream) => isOctober2026OrLater(s.scrape_date) || isOctober2026OrLater(s.start_date));
        setStreams(liveList);
        setRecentStreams(recentList);
        registerChannelsInCache([...liveList, ...recentList]);

        // Find the most recent scrape_date among all retrieved streams
        const allDates = [...liveList, ...recentList]
          .map((s: any) => s.scrape_date)
          .filter(Boolean);

        if (allDates.length > 0) {
          const maxDateStr = allDates.sort().reverse()[0];
          setLastUpdate(formatArgentinaTime(maxDateStr));
        }
      } else {
        const errorMessage =
          data?.error ||
          data?.message ||
          (res.ok
            ? 'Error al obtener streams de la base de datos'
            : `Error del servidor (HTTP ${res.status}: ${res.statusText || 'Error de conexión'})`);
        setDbError(errorMessage);
        setStreams([]);
        setRecentStreams([]);
      }
    } catch (err: any) {
      setDbError(err.message || 'Error de conexión de red');
      setStreams([]);
      setRecentStreams([]);
    } finally {
      setIsLoadingStreams(false);
      setIsRefreshing(false);
    }
  }, [activeCategory]);

  // Fetch channels list from real DB
  const fetchChannelsData = useCallback(async () => {
    try {
      const channelsUrl = hasChannelAdminToken()
        ? `/api/channels?token=${encodeURIComponent(CHANNEL_ADMIN_TOKEN)}`
        : '/api/channels';
      const res = await fetch(channelsUrl, {
        headers: {
          'X-App-Client': 'streamingargy',
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.channels)) {
          setChannelsList(data.channels);
          registerChannelsInCache(data.channels);
        } else {
          setChannelsList([]);
        }
      } else {
        setChannelsList([]);
      }
    } catch (err) {
      console.error('Error fetching channels:', err);
      setChannelsList([]);
    }
  }, []);

  // Initialize Google Analytics, warm channel cache & capture admin token on mount
  useEffect(() => {
    hasChannelAdminToken();
    initAnalytics();
    if (resolvedInitialData?.channelsList?.length) {
      registerChannelsInCache(resolvedInitialData.channelsList);
    }
    if (resolvedInitialData?.streams?.length || resolvedInitialData?.recentStreams?.length) {
      registerChannelsInCache([
        ...(resolvedInitialData?.streams || []),
        ...(resolvedInitialData?.recentStreams || []),
      ]);
    }
  }, [resolvedInitialData]);

  // Redirect legacy /v2 and /v2/* bookmarks cleanly to root / and /*
  useEffect(() => {
    const [rawPathname = '/', qs = ''] = (currentPath || '/').split('?');
    const norm = rawPathname.replace(/\/+$/, '') || '/';
    if (norm === '/v2' || norm.startsWith('/v2/')) {
      const targetPathname = norm === '/v2' ? '/' : norm.slice('/v2'.length) || '/';
      const targetPath = qs ? `${targetPathname}?${qs}` : targetPathname;
      if (typeof window !== 'undefined') {
        window.history.replaceState(window.history.state, '', targetPath);
      }
      setCurrentPath(targetPath);
    }
  }, [currentPath]);

  // Initial fetch on /ranking & /old/ranking & category change
  useEffect(() => {
    const cleanPath = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (cleanPath === '/ranking' || cleanPath === '/old/ranking') {
      fetchLiveData(
        Boolean(resolvedInitialData?.isPrerendered && (resolvedInitialData?.streams?.length || 0) > 0)
      );
    }
  }, [currentPath, fetchLiveData, resolvedInitialData]);

  // Only fetch channels in App.tsx if user opens /face-off directly and channelsList is empty
  useEffect(() => {
    const cleanPath = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (
      (cleanPath.startsWith('/face-off') || cleanPath.startsWith('/old/face-off')) &&
      channelsList.length === 0
    ) {
      fetchChannelsData();
    }
  }, [currentPath, channelsList.length, fetchChannelsData]);

  // Real Database Polling on /ranking & /old/ranking every 5 minutes
  useEffect(() => {
    const cleanPath = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (!autoRefresh || (cleanPath !== '/ranking' && cleanPath !== '/old/ranking')) return;

    const interval = setInterval(() => {
      fetchLiveData(true); // background silent update
    }, 300000);

    return () => clearInterval(interval);
  }, [autoRefresh, currentPath, fetchLiveData]);

  // Manual refresh button
  const handleManualRefresh = () => {
    trackEvent('manual_refresh', { page_path: currentPath });
    setIsRefreshing(true);
    setIsDbErrorDismissed(false);
    const cleanPath = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (cleanPath === '/ranking' || cleanPath === '/old/ranking') {
      fetchLiveData(false);
    } else if (
      cleanPath === '/channels' ||
      cleanPath === '/old/channels' ||
      cleanPath.startsWith('/face-off') ||
      cleanPath.startsWith('/old/face-off')
    ) {
      fetchChannelsData().finally(() => setIsRefreshing(false));
    } else {
      setIsRefreshing(false);
    }
  };

  // Share Top 3 to Twitter with image capture
  const [isCapturing, setIsCapturing] = useState(false);
  const handleShareTwitter = async () => {
    try {
      setIsCapturing(true);
      trackEvent('share_twitter_ranking', { active_streams: sortedLiveStreams.length });
      const tweetRaw = buildTop3RankingTweetText(sortedLiveStreams);
      const text = encodeURIComponent(tweetRaw);
      
      // Try html2canvas if available
      try {
        const html2canvas = (await import('html2canvas')).default;
        const liveEl = document.getElementById('live');
        if (liveEl) {
          const canvas = await html2canvas(liveEl, { scale: 1.5, useCORS: true, logging: false });
          canvas.toBlob(async (blob) => {
            if (blob && navigator.clipboard && (window as any).ClipboardItem) {
              try {
                await navigator.clipboard.write([new (window as any).ClipboardItem({ 'image/png': blob })]);
                alert('¡Imagen del Top 3 copiada al portapapeles! Ya podés pegarla (Ctrl+V) en tu tuit.');
              } catch (e) {
                console.warn('Clipboard write failed', e);
              }
            }
          }, 'image/png');
        }
      } catch (e) {
        console.warn('html2canvas capture skipped', e);
      }

      window.open(`https://twitter.com/intent/tweet?text=${text}`, '_blank');
    } finally {
      setIsCapturing(false);
    }
  };

  // Sync URL history state
  const navigate = useCallback((rawPath: string) => {
    let path = rawPath;
    if (hasChannelAdminToken()) {
      const [pathname, qs = ''] = rawPath.split('?');
      const params = new URLSearchParams(qs);
      if (!params.has('token')) {
        params.set('token', CHANNEL_ADMIN_TOKEN);
        path = `${pathname}?${params.toString()}`;
      }
    }
    trackEvent('navigation_click', { destination: path });
    const prevPath =
      typeof window !== 'undefined'
        ? `${window.location.pathname || '/'}${window.location.search || ''}`
        : currentPathRef.current || '/';
    const prevNorm = prevPath.split('?')[0].replace(/\/+$/, '') || '/';
    const nextNorm = (path || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (prevNorm !== nextNorm && prevNorm !== '/contacto' && prevNorm !== '/contact') {
      setPreviousPath(prevPath);
    }
    setCurrentPath(path);
    if (typeof window !== 'undefined') {
      if (prevPath !== path) {
        window.history.pushState({ fromPath: prevPath }, '', path);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleContactBack = useCallback(() => {
    if (typeof window !== 'undefined') {
      const stateFrom = window.history.state?.fromPath;
      if (stateFrom && stateFrom !== '/contacto' && stateFrom !== '/contact') {
        window.history.back();
        return;
      }
      if (previousPath) {
        navigate(previousPath);
        return;
      }
      if (document.referrer) {
        try {
          const refUrl = new URL(document.referrer);
          if (refUrl.origin === window.location.origin) {
            const refFull = `${refUrl.pathname || '/'}${refUrl.search || ''}`;
            const refNorm = (refUrl.pathname || '/').replace(/\/+$/, '') || '/';
            if (refNorm !== '/contacto' && refNorm !== '/contact') {
              navigate(refFull);
              return;
            }
          }
        } catch {
          // ignore malformed referrer
        }
      }
      if (window.history.length > 1) {
        window.history.back();
        return;
      }
    }
    navigate('/');
  }, [navigate, previousPath]);

  // Listen for browser back / forward buttons
  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(`${window.location.pathname || '/'}${window.location.search || ''}`);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Check URL query parameters on load (e.g., ?dev=true or ?tag=stream)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('dev')) {
      setIsSocialModalOpen(true);
    }
    const tag = params.get('tag');
    if (tag && ['stream', 'tv', 'entretenimiento', 'radio', 'política', 'deportes', 'all'].includes(tag)) {
      setActiveCategory(tag as CategoryTag);
    }
  }, []);

  // Aggregated live stats from real streams
  const totalLiveViewers = useMemo(() => {
    return streams.reduce((acc, curr) => acc + (Number(curr?.concurrent_viewers) || 0), 0);
  }, [streams]);

  const totalLikes = useMemo(() => {
    return streams.reduce((acc, curr) => acc + (Number(curr?.current_likes) || 0), 0);
  }, [streams]);

  const totalSuperchatsArs = useMemo(() => {
    const liveTotal = streams.reduce((acc, curr) => acc + (Number(curr?.superchats_total) || 0), 0);
    const recentTotal = recentStreams.reduce((acc, curr) => acc + (Number(curr?.superchats_total) || 0), 0);
    return liveTotal + recentTotal;
  }, [streams, recentStreams]);

  // Handle Route parsing: '/' & '/brands' (Home = Brands), '/ranking' (Ranking en vivo), '/channel/:id'
  const normalizedPath = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
  const { brandQueryParam, seekQueryParam } = useMemo(() => {
    const queryPart = currentPath.includes('?') ? currentPath.split('?')[1] : '';
    const params = new URLSearchParams(queryPart);
    const brand = (params.get('brand') || '').trim();
    const tRaw = params.get('t');
    const tParsed = tRaw !== null && tRaw !== '' ? Number(tRaw) : NaN;
    const seekSec = Number.isFinite(tParsed) && tParsed >= 0 ? Math.floor(tParsed) : undefined;
    return {
      brandQueryParam: brand || undefined,
      seekQueryParam: seekSec,
    };
  }, [currentPath]);
  const isHome2 = normalizedPath === '/home2';
  const isMedicion2 = normalizedPath === '/medicion2';

  // Legacy v1 routes live under /old/*
  const isOldRoute = normalizedPath === '/old' || normalizedPath.startsWith('/old/');
  const oldInnerPath = isOldRoute ? normalizedPath.slice('/old'.length) || '/' : null;
  const oldPrefix = isOldRoute ? '/old' : '';
  const effectiveSubPath = oldInnerPath ?? normalizedPath;

  // Primary root routes (new design)
  const isHomeV2 =
    normalizedPath === '/' ||
    normalizedPath === '/brands' ||
    normalizedPath === '/index.html' ||
    normalizedPath === '/home';
  const isRankingV2 = normalizedPath === '/ranking';
  const isChannelsV2 = normalizedPath === '/channels';
  const isBrandsRankingV2 = normalizedPath === '/brands/ranking';
  const isBrandStreamDetailV2 =
    normalizedPath.startsWith('/brands/') &&
    normalizedPath !== '/brands/ranking' &&
    normalizedPath.length > '/brands/'.length;
  const currentBrandStreamKeyV2 = isBrandStreamDetailV2
    ? decodeURIComponent(normalizedPath.slice('/brands/'.length))
    : null;
  const isChannelDetailV2 = normalizedPath.startsWith('/channel/');
  const isContactV2 = normalizedPath === '/contacto' || normalizedPath === '/contact';

  // Legacy v1 routes under /old/*
  const isBrandsList =
    oldInnerPath === '/' ||
    oldInnerPath === '/brands' ||
    oldInnerPath === '/index.html' ||
    oldInnerPath === '/home';
  const isBrandsRanking = oldInnerPath === '/brands/ranking';
  const isLiveRanking = oldInnerPath === '/ranking';
  const isOldChannels = oldInnerPath === '/channels';
  const isBrandStreamDetail = Boolean(
    oldInnerPath &&
      oldInnerPath.startsWith('/brands/') &&
      oldInnerPath !== '/brands/ranking' &&
      oldInnerPath.length > '/brands/'.length
  );
  const currentBrandStreamKey =
    isBrandStreamDetail && oldInnerPath
      ? decodeURIComponent(oldInnerPath.slice('/brands/'.length))
      : null;
  const isChannelDetail = Boolean(oldInnerPath && oldInnerPath.startsWith('/channel/'));

  const currentChannelIdentifier = isChannelDetailV2
    ? decodeURIComponent(normalizedPath.replace('/channel/', '')).toLowerCase()
    : isChannelDetail && oldInnerPath
    ? decodeURIComponent(oldInnerPath.replace('/channel/', '')).toLowerCase()
    : null;

  const currentChannel = useMemo(() => {
    if (!currentChannelIdentifier) return null;
    const withAt = currentChannelIdentifier.startsWith('@') ? currentChannelIdentifier : `@${currentChannelIdentifier}`;
    const withoutAt = currentChannelIdentifier.startsWith('@') ? currentChannelIdentifier.substring(1) : currentChannelIdentifier;

    // 1. Check loaded channelsList
    const found = channelsList.find(
      (c) =>
        c &&
        ((c.channel || '').toLowerCase() === withAt ||
          (c.channel || '').toLowerCase() === withoutAt ||
          (c.channel_id || '').toLowerCase() === currentChannelIdentifier ||
          (c.channel_name || '').toLowerCase() === currentChannelIdentifier)
    );
    if (found && isValidChannelThumb(found.thumb) && found.channel_name) {
      return found;
    }

    // 2. Check loaded live streams & recent streams (from /ranking)
    const streamMatch = [...streams, ...recentStreams].find(
      (s) =>
        s &&
        ((s.channel || '').toLowerCase() === withAt ||
          (s.channel || '').toLowerCase() === withoutAt ||
          (s.channel_id || '').toLowerCase() === currentChannelIdentifier ||
          (s.channel_name || '').toLowerCase() === currentChannelIdentifier)
    );
    if (streamMatch && (streamMatch.channel_name || isValidChannelThumb(streamMatch.thumb))) {
      const cached = getCachedChannelMeta(currentChannelIdentifier);
      return {
        channel_id: streamMatch.channel_id || found?.channel_id || cached?.channel_id || currentChannelIdentifier,
        channel: streamMatch.channel || found?.channel || cached?.channel || withAt,
        channel_name: streamMatch.channel_name || found?.channel_name || cached?.channel_name || '',
        description: found?.description || cached?.description || '',
        subs: streamMatch.subs || found?.subs || cached?.subs || 0,
        thumb: isValidChannelThumb(streamMatch.thumb)
          ? streamMatch.thumb!
          : isValidChannelThumb(found?.thumb)
          ? found!.thumb
          : cached?.thumb || '',
        tags: streamMatch.tags || found?.tags || cached?.tags || 'stream',
        twitter: streamMatch.twitter || found?.twitter || cached?.twitter,
        type: streamMatch.type || found?.type || cached?.type,
        avg_viewers: found?.avg_viewers || 0,
        avg_likes: found?.avg_likes || 0,
      } as Channel;
    }

    // 3. Check persistent/memory channelCache
    const cachedMeta = getCachedChannelMeta(currentChannelIdentifier);
    if (cachedMeta && (cachedMeta.channel_name || isValidChannelThumb(cachedMeta.thumb))) {
      return {
        channel_id: cachedMeta.channel_id || found?.channel_id || currentChannelIdentifier,
        channel: cachedMeta.channel || found?.channel || withAt,
        channel_name: cachedMeta.channel_name || found?.channel_name || '',
        description: cachedMeta.description || found?.description || '',
        subs: cachedMeta.subs || found?.subs || 0,
        thumb: cachedMeta.thumb || (isValidChannelThumb(found?.thumb) ? found!.thumb : ''),
        tags: cachedMeta.tags || found?.tags || 'stream',
        twitter: cachedMeta.twitter || found?.twitter,
        type: cachedMeta.type || found?.type,
        avg_viewers: found?.avg_viewers || 0,
        avg_likes: found?.avg_likes || 0,
      } as Channel;
    }

    // 4. Check if the server injected #prerender-channel JSON metadata in <head> for direct /channel/:id loads
    if (typeof document !== 'undefined') {
      try {
        const el = document.getElementById('prerender-channel');
        if (el?.textContent) {
          const parsed = JSON.parse(el.textContent);
          if (
            parsed &&
            ((parsed.channel || '').toLowerCase() === withAt ||
              (parsed.channel || '').toLowerCase() === withoutAt ||
              (parsed.channel_id || '').toLowerCase() === currentChannelIdentifier ||
              (parsed.channel_name || '').toLowerCase() === currentChannelIdentifier)
          ) {
            registerChannelsInCache([parsed]);
            return parsed as Channel;
          }
        }
      } catch {
        // Ignore parse error
      }
    }

    if (found) return found;

    // 5. Fallback empty name/thumb so ChannelDetailPage renders skeleton placeholder while loading fast meta
    return {
      channel_id: currentChannelIdentifier,
      channel: withAt,
      channel_name: '',
      description: '',
      subs: 0,
      thumb: '',
      tags: 'stream',
      avg_viewers: 0,
      avg_likes: 0,
    };
  }, [currentChannelIdentifier, channelsList, streams, recentStreams]);

  // Dynamically set document.title ("SITE_NAME - SECCION") and fire GA4 page_view on route change
  useEffect(() => {
    const cleanPath = (currentPath || '/').split('?')[0];
    let routeDesc: string | undefined = undefined;

    if ((cleanPath === '/channels' || cleanPath === '/old/channels') && channelsList.length > 0) {
      const names = Array.from(
        new Set(
          channelsList
            .map((c) => (c.channel_name || c.channel || '').trim())
            .filter(Boolean)
        )
      );
      if (names.length > 0) {
        routeDesc = names.join(', ');
      }
    } else if ((isChannelDetail || isChannelDetailV2) && currentChannel) {
      const chHandle = (currentChannel.channel || '').toLowerCase();
      const chId = (currentChannel.channel_id || '').toLowerCase();
      const matchingTitles = [...streams, ...recentStreams]
        .filter((s) => {
          const sCh = (s.channel || '').toLowerCase();
          const sId = (s.channel_id || '').toLowerCase();
          return (chHandle && sCh === chHandle) || (chId && sId === chId);
        })
        .map((s) => s.video_title);
      routeDesc = buildChannelFixedDescription({
        channelName: currentChannel.channel_name || currentChannel.channel || 'Canal',
        emissionTitles: matchingTitles,
      });
    }

    trackPageView(
      currentPath,
      (isChannelDetail || isChannelDetailV2) && !currentChannel
        ? undefined
        : currentChannel?.channel_name,
      routeDesc
    );

    const normalizedClean = (cleanPath || '/').replace(/\/+$/, '') || '/';
    if (normalizedClean === '/home2' || normalizedClean === '/') {
      updateSeoMeta({
        title: `${SITE_NAME} - Auditoría de pauta en streaming`,
        description:
          'Auditoría automática de PNTs, spots y menciones comerciales con audiencia concurrente en streamings de Argentina.',
      });
    } else if (normalizedClean === '/medicion2') {
      updateSeoMeta({
        title: `${SITE_NAME} - Medición de Emisión Auditada`,
        description:
          'Detalle de auditoría de pauta publicitaria, testigos en video sincronizados, share of voice por marca y evolución minuto a minuto de audiencia.',
      });
    }
  }, [currentPath, currentChannel, isChannelDetail, isChannelDetailV2, channelsList, streams, recentStreams]);

  // Update /ranking & /old/ranking meta description with visible channel names and broadcast titles
  useEffect(() => {
    const cleanPath = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
    if (cleanPath !== '/ranking' && cleanPath !== '/old/ranking') return;

    const visibleLive = sortedLiveStreams.slice(0, 10);
    const visibleRecent = recentStreams;
    const visibleStreams = [...visibleLive, ...visibleRecent];

    const streamLabels = visibleStreams
      .map((s) => {
        const ch = (s.channel_name || s.channel || '').trim();
        const title = (s.video_title || '').trim();
        return ch && title ? `${ch} (${title})` : ch || title;
      })
      .filter(Boolean);

    const visibleChannelNames = Array.from(
      new Set(
        visibleStreams
          .map((s) => (s.channel_name || s.channel || '').trim())
          .filter(Boolean)
      )
    );

    if (streamLabels.length === 0 && visibleChannelNames.length === 0) return;

    let description = `${SITE_NAME} - Ranking en vivo, métricas en tiempo real, superchats y estadísticas de canales de streaming en Argentina.`;
    if (streamLabels.length > 0) {
      description = `${SITE_NAME} - Emisiones y canales en vivo: ${streamLabels.join(' | ')}${
        visibleChannelNames.length > 0 ? `. Canales: ${visibleChannelNames.join(', ')}` : ''
      }.`;
    } else if (visibleChannelNames.length > 0) {
      description = visibleChannelNames.join(', ');
    }

    updateSeoMeta({
      title: `${SITE_NAME} - Ranking en vivo de streamings`,
      description,
    });
  }, [currentPath, sortedLiveStreams, recentStreams]);

  const currentChannelLiveStream = useMemo(() => {
    if (!currentChannel) return undefined;
    return streams.find(
      (s) =>
        s &&
        s.live === 'live' &&
        (s.channel_id === currentChannel.channel_id ||
          (s.channel || '').toLowerCase() === (currentChannel.channel || '').toLowerCase())
    );
  }, [currentChannel, streams]);

  if (isHome2) {
    return <Home2Page onNavigate={navigate} />;
  }

  if (isHomeV2) {
    return (
      <HomeV2Page
        initialBrand={brandQueryParam}
        onNavigate={navigate}
        onNavigateBrandStream={(streamKey, options) => {
          const params = new URLSearchParams();
          if (options?.brand) params.set('brand', options.brand);
          if (typeof options?.seekSec === 'number' && options.seekSec >= 0) {
            params.set('t', String(Math.floor(options.seekSec)));
          }
          const qs = params.toString();
          navigate(`/brands/${encodeURIComponent(streamKey)}${qs ? `?${qs}` : ''}`);
        }}
        onNavigateBrandsRanking={() => navigate('/brands/ranking')}
        onNavigateChannel={(handle) => navigate(`/channel/${handle}`)}
        onNavigateContact={(reason) =>
          navigate(
            reason === 'Reporte de audiencia'
              ? '/contacto?motivo=reporte'
              : '/contacto'
          )
        }
      />
    );
  }

  if (isBrandsRankingV2) {
    return (
      <BrandsRankingV2Page
        initialBrand={brandQueryParam}
        onNavigate={navigate}
        onNavigateBrandStream={(streamKey, options) => {
          const params = new URLSearchParams();
          if (options?.brand) params.set('brand', options.brand);
          if (typeof options?.seekSec === 'number' && options.seekSec >= 0) {
            params.set('t', String(Math.floor(options.seekSec)));
          }
          const qs = params.toString();
          navigate(`/brands/${encodeURIComponent(streamKey)}${qs ? `?${qs}` : ''}`);
        }}
        onNavigateChannel={(handle) => navigate(`/channel/${handle}`)}
        onNavigateContact={(reason) =>
          navigate(
            reason === 'Reporte de audiencia'
              ? '/contacto?motivo=reporte'
              : '/contacto'
          )
        }
      />
    );
  }

  if (isRankingV2) {
    return (
      <>
        <RankingV2Page
          streams={streams}
          recentStreams={recentStreams}
          lastUpdate={lastUpdate}
          isLoading={isLoadingStreams}
          isRefreshing={isRefreshing}
          dbError={dbError}
          onRefresh={handleManualRefresh}
          onNavigate={navigate}
          onNavigateChannel={(handle) => navigate(`/channel/${handle}`)}
          onOpenComments={(s) => setSelectedCommentsStream(s)}
          onNavigateContact={(reason) =>
            navigate(
              reason === 'Reporte de audiencia'
                ? '/contacto?motivo=reporte'
                : '/contacto'
            )
          }
          onShareTwitter={hasChannelAdminToken() ? handleShareTwitter : undefined}
          isCapturing={isCapturing}
        />
        {selectedCommentsStream && (
          <StreamCommentsModal
            stream={selectedCommentsStream}
            isOpen={Boolean(selectedCommentsStream)}
            onClose={() => setSelectedCommentsStream(null)}
          />
        )}
      </>
    );
  }

  if (isChannelsV2) {
    return (
      <ChannelsV2Page
        channels={channelsList}
        onChannelsLoaded={setChannelsList}
        onNavigate={navigate}
        onNavigateChannel={(handle) => navigate(`/channel/${handle}`)}
        onNavigateContact={(reason) =>
          navigate(
            reason === 'Reporte de audiencia'
              ? '/contacto?motivo=reporte'
              : '/contacto'
          )
        }
      />
    );
  }

  if (isChannelDetailV2 && currentChannel) {
    return (
      <ChannelDetailV2Page
        key={currentChannel.channel_id || currentChannel.channel}
        channel={currentChannel}
        liveStream={currentChannelLiveStream}
        onBack={() => navigate('/ranking')}
        onNavigate={navigate}
        onNavigateBrandStream={(streamKey) =>
          navigate(`/brands/${encodeURIComponent(streamKey)}`)
        }
        onNavigateContact={(reason) =>
          navigate(
            reason === 'Reporte de audiencia'
              ? '/contacto?motivo=reporte'
              : '/contacto'
          )
        }
      />
    );
  }

  if (isBrandStreamDetailV2 && currentBrandStreamKeyV2) {
    return (
      <BrandStreamDetailV2Page
        key={currentBrandStreamKeyV2}
        streamKey={currentBrandStreamKeyV2}
        initialBrand={brandQueryParam}
        initialSeekSec={seekQueryParam}
        onBack={() => navigate('/')}
        onNavigate={navigate}
        onNavigateChannel={(handle) => navigate(`/channel/${handle}`)}
        onNavigateContact={(reason) =>
          navigate(
            reason === 'Reporte de audiencia'
              ? '/contacto?motivo=reporte'
              : '/contacto'
          )
        }
      />
    );
  }

  if (isContactV2) {
    return (
      <ContactV2Page
        initialReason={
          new URLSearchParams(
            currentPath.includes('?') ? currentPath.split('?')[1] : ''
          ).get('motivo') === 'reporte'
            ? 'Reporte de audiencia'
            : undefined
        }
        onNavigate={navigate}
        onBack={handleContactBack}
      />
    );
  }

  if (isMedicion2) {
    return (
      <Medicion2Page
        initialBrand={brandQueryParam}
        initialSeekSec={seekQueryParam}
        onNavigate={navigate}
      />
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-white via-gray-50 to-gray-100 text-gray-900 relative selection:bg-blue-100 selection:text-blue-900">
      {/* Decorative ambient gradients */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        <div className="absolute -top-40 -right-40 w-96 h-96 bg-gradient-to-br from-blue-400/10 to-purple-600/10 rounded-full blur-3xl"></div>
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[32rem] h-[32rem] bg-gradient-to-br from-teal-400/10 to-indigo-500/10 rounded-full blur-3xl"></div>
        <div className="absolute -bottom-40 -left-40 w-96 h-96 bg-gradient-to-br from-rose-400/10 to-orange-400/10 rounded-full blur-3xl"></div>
      </div>

      <div className="relative z-10 flex flex-col min-h-screen">
        {/* Navigation Bar */}
        <Header
          currentPath={normalizedPath}
          onNavigate={navigate}
          lastUpdate={lastUpdate}
          onRefresh={handleManualRefresh}
          isSimulating={autoRefresh}
          onToggleSimulate={() => setAutoRefresh(!autoRefresh)}
          onOpenSocialModal={() => setIsSocialModalOpen(true)}
        />

        {/* Main Content Area */}
        <main
          className={`${
            isBrandStreamDetail ? 'max-w-[1480px]' : 'max-w-6xl'
          } mx-auto px-4 sm:px-6 lg:px-8 py-6 flex-1 w-full`}
        >
          {/* DB error banner if any (only on live ranking) */}
          {dbError && !isDbErrorDismissed && isLiveRanking && (
            <div className="mb-6 p-4 bg-amber-50 border border-amber-200 rounded-xl flex flex-col gap-2.5 text-amber-900 text-sm shadow-sm relative animate-in fade-in duration-200">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                  <span className="font-semibold text-amber-950">{dbError}</span>
                </div>
                <button
                  onClick={() => setIsDbErrorDismissed(true)}
                  className="text-amber-500 hover:text-amber-800 hover:bg-amber-100 p-1 rounded-md transition-colors shrink-0"
                  title="Cerrar aviso"
                  aria-label="Cerrar aviso"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pl-7 text-xs text-amber-800">
                <span>
                  Para conectar con PostgreSQL en Vercel, agrega las variables en{' '}
                  <strong className="font-semibold">Vercel Dashboard → Project Settings → Environment Variables</strong>.
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={handleManualRefresh}
                    disabled={isRefreshing}
                    className="inline-flex items-center gap-1.5 font-medium bg-amber-200 hover:bg-amber-300 text-amber-900 px-2.5 py-1 rounded transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                    Reintentar
                  </button>
                  <a
                    href="/api/status"
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium underline hover:text-amber-950 bg-amber-100 hover:bg-amber-200 px-2.5 py-1 rounded transition-colors"
                  >
                    Diagnóstico /api/status ↗
                  </a>
                </div>
              </div>
            </div>
          )}

          {/* Route: Streams Ranking (Top 10 por video_id) */}
          {effectiveSubPath === '/streams' ? (
            <StreamsPage
              onNavigateChannel={(handle) => navigate(`${oldPrefix}/channel/${handle}`)}
              onNavigateContact={() => navigate(`${oldPrefix}/contacto`)}
            />
          ) : isOldChannels ? (
            /* Route: Legacy Canales Directory (/old/channels) */
            <ChannelsPage
              channels={channelsList}
              onChannelsLoaded={setChannelsList}
              onNavigateChannel={(handle) => {
                const qs = hasChannelAdminToken()
                  ? `?token=${encodeURIComponent(CHANNEL_ADMIN_TOKEN)}`
                  : '';
                navigate(`/old/channel/${handle}${qs}`);
              }}
              onNavigateContact={() => navigate('/old/contacto')}
            />
          ) : effectiveSubPath === '/superchats' ? (
            /* Route: Superchats Ranking */
            <SuperchatsRankingPage
              onNavigateChannel={(handle) => navigate(`${oldPrefix}/channel/${handle}`)}
              onOpenStreamComments={(streamStub) => setSelectedCommentsStream(streamStub as any)}
              onNavigateContact={() => navigate(`${oldPrefix}/contacto`)}
            />
          ) : effectiveSubPath === '/usuarios' || effectiveSubPath === '/comentaristas' || effectiveSubPath === '/bots' ? (
            /* Route: Cross-Chat Commentators & Bot Analysis */
            <CrossChatUsersPage
              onNavigateChannel={(handle) => navigate(`${oldPrefix}/channel/${handle}`)}
            />
          ) : effectiveSubPath.startsWith('/face-off') ? (
            /* Route: Face-Off (Head-to-head comparison) */
            <FaceOffPage
              channelsList={channelsList}
              onNavigateChannel={(handle) => navigate(`${oldPrefix}/channel/${handle}`)}
            />
          ) : isBrandsList ? (
            /* Route: Legacy Brands B2B Landing & Measured Streams List (/old) */
            <BrandsPage
              initialBrand={brandQueryParam}
              onNavigateBrandStream={(streamKey, options) => {
                const params = new URLSearchParams();
                if (options?.brand) params.set('brand', options.brand);
                if (typeof options?.seekSec === 'number' && options.seekSec >= 0) {
                  params.set('t', String(Math.floor(options.seekSec)));
                }
                const qs = params.toString();
                navigate(`/old/brands/${encodeURIComponent(streamKey)}${qs ? `?${qs}` : ''}`);
              }}
              onNavigateBrandsRanking={() => navigate('/old/brands/ranking')}
              onNavigateChannel={(handle) => navigate(`/old/channel/${handle}`)}
              onNavigateContact={(reason) =>
                navigate(
                  reason === 'Reporte de audiencia'
                    ? '/old/contacto?motivo=reporte'
                    : '/old/contacto'
                )
              }
            />
          ) : isBrandsRanking ? (
            /* Route: Legacy Consolidated Brands & PNTs Ranking (/old/brands/ranking) */
            <BrandsRankingPage
              initialBrand={brandQueryParam}
              onBack={() => navigate('/old')}
              onNavigateBrandStream={(streamKey, options) => {
                const params = new URLSearchParams();
                if (options?.brand) params.set('brand', options.brand);
                if (typeof options?.seekSec === 'number' && options.seekSec >= 0) {
                  params.set('t', String(Math.floor(options.seekSec)));
                }
                const qs = params.toString();
                navigate(`/old/brands/${encodeURIComponent(streamKey)}${qs ? `?${qs}` : ''}`);
              }}
              onNavigateChannel={(handle) => navigate(`/old/channel/${handle}`)}
            />
          ) : isBrandStreamDetail && currentBrandStreamKey ? (
            /* Route: Legacy Individual Measured Emission Detail (/old/brands/:key) */
            <BrandStreamDetailPage
              key={currentBrandStreamKey}
              streamKey={currentBrandStreamKey}
              initialBrand={brandQueryParam}
              initialSeekSec={seekQueryParam}
              onBack={() => navigate('/old')}
              onNavigateChannel={(handle) => navigate(`/old/channel/${handle}`)}
            />
          ) : effectiveSubPath === '/contacto' || effectiveSubPath === '/contact' ? (
            /* Route: Contact Page */
            <ContactPage
              initialReason={
                new URLSearchParams(
                  currentPath.includes('?') ? currentPath.split('?')[1] : ''
                ).get('motivo') === 'reporte'
                  ? 'Reporte de audiencia'
                  : undefined
              }
              onBack={handleContactBack}
            />
          ) : isChannelDetail && currentChannel ? (
            /* Route: Legacy Channel Detail (/old/channel/:id) */
            <ChannelDetailPage
              key={currentChannel.channel_id || currentChannel.channel}
              channel={currentChannel}
              liveStream={currentChannelLiveStream}
              onBack={() => navigate('/old/ranking')}
              onNavigateBrandStream={(streamKey) => {
                const params = new URLSearchParams(
                  typeof window !== 'undefined' ? window.location.search : ''
                );
                const token = params.get('token');
                const qs = token ? `?token=${encodeURIComponent(token)}` : '';
                navigate(`/old/brands/${encodeURIComponent(streamKey)}${qs}`);
              }}
            />
          ) : isLiveRanking ? (
            /* Route: Legacy Ranking En Vivo (/old/ranking) */
            <div>
              <HeroSection
                totalLiveViewers={totalLiveViewers}
                activeStreamsCount={streams.length}
                totalLikes={totalLikes}
                totalSuperchatsArs={totalSuperchatsArs}
                lastUpdate={lastUpdate}
                isLoading={isLoadingStreams && streams.length === 0}
                onExploreChannels={() => navigate('/old/channels')}
                onScrollToLive={() => {
                  const el = document.getElementById('live');
                  el?.scrollIntoView({ behavior: 'smooth' });
                }}
                onShareTwitter={hasChannelAdminToken() ? handleShareTwitter : undefined}
                isCapturing={isCapturing}
              />

              {/* Category Filter */}
              <div id="categorias">
                <CategoryFilter
                  activeCategory={activeCategory}
                  onSelectCategory={setActiveCategory}
                />
              </div>

              {/* Ranking Live Streams */}
              <div id="live" className="space-y-4 pt-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
                        Ranking En Vivo
                      </h2>
                      {streams.length > 0 && (
                        <span className="bg-red-100 text-red-700 text-xs font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse"></span>
                          {streams.length} transmitiendo
                        </span>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
                      {/*Canales ordenados por índice de engagement y audiencia*/}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 self-start sm:self-auto">
                    <label htmlFor="home-sort-select" className="text-xs font-semibold text-gray-600 shrink-0">
                      Ordenar por:
                    </label>
                    <select
                      id="home-sort-select"
                      value={homeSortBy}
                      onChange={(e) => {
                        const val = e.target.value as 'engagement' | 'viewers' | 'likes_pct' | 'comments_per_viewer' | 'chat_users_pct';
                        setHomeSortBy(val);
                        trackEvent('sort_home_streams', { sort_by: val });
                      }}
                      className="bg-white border border-gray-200 rounded-lg px-3 py-1.5 text-xs font-bold text-gray-800 shadow-2xs focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none cursor-pointer"
                    >
                      {/*<option value="engagement">Engagement (general)</option>*/}
                      <option value="viewers">Espectadores actuales</option>
                      <option value="chat_users_pct">Actividad en chat</option>
                      {/*<option value="comments_per_viewer">Mensajes / Chatters</option>*/}
                    </select>
                  </div>
                </div>

                {isLoadingStreams && streams.length === 0 ? (
                  <div className="space-y-4">
                    {[1, 2].map((i) => (
                      <div
                        key={i}
                        className="bg-white rounded-xl p-6 border border-gray-100 animate-pulse flex items-center space-x-4"
                      >
                        <div className="w-12 h-12 rounded-full bg-gray-200"></div>
                        <div className="w-16 h-16 rounded-full bg-gray-200"></div>
                        <div className="flex-1 space-y-2">
                          <div className="h-4 bg-gray-200 rounded w-1/3"></div>
                          <div className="h-3 bg-gray-100 rounded w-2/3"></div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : streams.length === 0 ? (
                  <div className="bg-white rounded-xl p-10 text-center border border-gray-200 text-gray-500 space-y-2">
                    <p className="text-base font-semibold text-gray-700">
                      No hay canales transmitiendo en vivo en este momento
                    </p>
                    <p className="text-xs text-gray-500">
                      Revisá más abajo las transmisiones destacadas finalizadas en las últimas 24 horas.
                    </p>
                  </div>
                ) : (
                  <>
                    {sortedLiveStreams.slice(0, 10).map((stream, idx) => (
                      <RankingStreamCard
                        key={stream.video_id}
                        stream={stream}
                        index={idx}
                        onNavigateChannel={(channel) => navigate(`/old/channel/${channel}`)}
                        onOpenComments={(s) => setSelectedCommentsStream(s)}
                      />
                    ))}
                    <div className="pt-2 flex justify-center">
                      <button
                        onClick={() => navigate('/old/contacto')}
                        className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm rounded-xl shadow-sm transition-colors cursor-pointer"
                      >
                        Ver más
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Transmisiones Recientes (Últimas 24 hs de la DB) */}
              {recentStreams.length > 0 && (
                <div className="mt-12 pt-6 border-t border-gray-200/80 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                    <div>
                      <h3 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight flex items-center gap-2">
                        <span>Transmisiones Recientes</span>
                        <span className="text-xs bg-gray-100 text-gray-700 font-semibold px-2.5 py-0.5 rounded-full">
                          Últimas 24 hs
                        </span>
                      </h3>
                      <p className="text-xs text-gray-500">
                        Historial de directos finalizados registrados en la base de datos
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {recentStreams.map((stream) => {
                      const rPeak = Number(stream.max_viewers || stream.max_users || stream.concurrent_viewers || stream.avg_viewers || 0);
                      const rLikes = Number(stream.current_likes || 0);
                      const rComments = Number(stream.comments_count || 0);
                      const rUniqueUsers = Number(stream.unique_commentators || 0);
                      const rSuperchatsTotal = Number(stream.superchats_total || 0);
                      const rUniqueRatio =
                        stream.chatters_per_viewer !== undefined && Number(stream.chatters_per_viewer) > 0
                          ? Math.min(1, Number(stream.chatters_per_viewer))
                          : rPeak > 0
                          ? Math.min(1, rUniqueUsers / rPeak)
                          : 0;
                      const rMessagesPerUser = rUniqueUsers > 0 ? rComments / rUniqueUsers : 0;

                      return (
                        <div
                          key={stream.video_id}
                          onClick={() => navigate(`/old/channel/${stream.channel}`)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              navigate(`/old/channel/${stream.channel}`);
                            }
                          }}
                          className="bg-white/90 rounded-xl p-4 sm:p-5 border border-gray-200/80 shadow-2xs hover:shadow-md transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer group"
                        >
                          <div className="flex items-start sm:items-center space-x-3.5 min-w-0 flex-1">
                            <a
                              href={`/old/channel/${stream.channel}`}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                navigate(`/old/channel/${stream.channel}`);
                              }}
                              className="shrink-0 focus:outline-none cursor-pointer"
                            >
                              <img
                                src={stream.thumb || `https://i.ytimg.com/vi/${stream.video_id}/hqdefault.jpg`}
                                alt={stream.channel_name}
                                className="w-12 h-12 sm:w-14 sm:h-14 rounded-full object-cover border-2 border-gray-100 group-hover:border-blue-500 transition-colors"
                                onError={(e) => {
                                  (e.target as HTMLImageElement).src = `https://i.ytimg.com/vi/${stream.video_id}/hqdefault.jpg`;
                                }}
                              />
                            </a>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <a
                                  href={`/old/channel/${stream.channel}`}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    navigate(`/old/channel/${stream.channel}`);
                                  }}
                                  className="font-bold text-gray-900 text-sm sm:text-base group-hover:text-blue-600 hover:text-blue-600 transition-colors text-left"
                                >
                                  {stream.channel_name}
                                </a>
                                <span className="text-xs text-gray-400 font-mono">
                                  {stream.channel}
                                </span>
                                <span className="text-[11px] bg-gray-100 text-gray-600 px-2 py-0.5 rounded-md font-medium">
                                  Finalizado
                                </span>
                              </div>
                              <p className="text-xs sm:text-sm text-gray-600 truncate mt-0.5" title={stream.video_title}>
                                {stream.video_title || 'Emisión finalizada'}
                              </p>
                              <div className="flex items-center gap-2 mt-2.5 flex-wrap">
                                <a
                                  href={`/old/channel/${stream.channel}`}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    navigate(`/old/channel/${stream.channel}`);
                                  }}
                                  className="bg-purple-100 hover:bg-purple-200 text-purple-800 px-2.5 py-0.5 rounded-full text-xs font-semibold transition-colors cursor-pointer"
                                >
                                  <span>📊</span>
                                  <span>Métricas</span>
                                </a>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedCommentsStream(stream);
                                  }}
                                  className="bg-blue-50 hover:bg-blue-100 text-blue-700 px-2.5 py-0.5 rounded-full text-xs font-semibold transition-colors flex items-center gap-1 cursor-pointer border border-blue-200/60"
                                >
                                  <span>💬</span>
                                  <span>{formatNumber(rComments)} mensajes</span>
                                </button>
                                <span
                                  className="bg-rose-50 text-rose-600 px-2.5 py-0.5 rounded-full text-xs font-semibold flex items-center gap-1 border border-rose-200/60"
                                  title="Likes"
                                >
                                  <span>❤️</span>
                                  <span>{formatNumber(rLikes)}</span>
                                </span>
                                {rSuperchatsTotal > 0 && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedCommentsStream(stream);
                                    }}
                                    className="bg-amber-100 hover:bg-amber-200 text-amber-900 px-2.5 py-0.5 rounded-full text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer border border-amber-300"
                                  >
                                    <span>💰</span>
                                    <span>${formatNumber(rSuperchatsTotal)} ARS</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end space-x-5 lg:space-x-6 shrink-0 pt-2 sm:pt-0 sm:pl-2 border-t sm:border-t-0 border-gray-100">
                            <div className="text-center min-w-[85px]">
                              <div className="text-xs text-gray-400 font-semibold mb-0.5">ESPECTADORES</div>
                              <div className="font-extrabold text-xl sm:text-2xl text-blue-600">
                                {formatNumber(rPeak)}
                              </div>
                              <div className="text-[10px] text-gray-500 font-medium">PICO</div>
                            </div>

                            <div className="text-center min-w-[85px]">
                              <div
                                className="text-xs text-gray-400 font-semibold mb-0.5"
                                title="Usuarios únicos en el chat / Espectadores promedio o pico"
                              >
                                ACTIVIDAD EN CHAT
                              </div>
                              <div className="font-extrabold text-xl sm:text-2xl text-emerald-600">
                                {rUniqueRatio > 0 ? `${(rUniqueRatio * 100).toFixed(1)}%` : '0%'}
                              </div>
                              <div className="text-[10px] text-gray-500 font-medium">
                                {formatNumber(rUniqueUsers)} espectadores
                              </div>
                            </div>

                            {/*
                            <div className="text-center min-w-[85px]">
                              <div
                                className="text-xs text-gray-400 font-semibold mb-0.5"
                                title="Mensajes totales / Usuarios únicos de chat"
                              >
                                MENSAJES / ESP.
                              </div>
                              <div className="font-extrabold text-xl sm:text-2xl text-amber-500">
                                {rMessagesPerUser > 0 ? rMessagesPerUser.toFixed(2) : '0.00'}
                              </div>
                              <div className="text-[10px] text-gray-500 font-medium">
                                {formatNumber(rComments)} mensajes
                              </div>
                            </div>
                            */}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Directorio de Canales Monitoreados (Indexable por Google en Home) */}
              {channelsList.length > 0 && (
                <section aria-labelledby="monitored-channels-heading" className="mt-12 pt-6 border-t border-gray-200/80">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                    <div>
                      <h2 id="monitored-channels-heading" className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight">
                        Canales de Streaming Monitoreados
                      </h2>
                      <p className="text-xs text-gray-500">
                        Estadísticas de audiencia, likes, mensajes por emisión y recaudación en superchats por canal
                      </p>
                    </div>
                    <a
                      href="/old/channels"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/old/channels');
                      }}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-700"
                    >
                      Ver todos los canales ({channelsList.length}) →
                    </a>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                    {channelsList.slice(0, 16).map((ch, idx) => (
                      <a
                        key={`${ch.channel_id || 'ch'}-${ch.channel || ''}-${idx}`}
                        href={`/old/channel/${ch.channel}`}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(`/old/channel/${ch.channel}`);
                        }}
                        className="bg-white/80 hover:bg-white rounded-lg p-3 border border-gray-200/70 hover:border-blue-300 transition-all flex items-center gap-2.5 shadow-2xs"
                      >
                        <img
                          src={ch.thumb}
                          alt={ch.channel_name}
                          className="w-8 h-8 rounded-full object-cover shrink-0 border border-gray-100"
                          loading="lazy"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-gray-900 truncate">
                            {ch.channel_name}
                          </div>
                          <div className="text-[11px] text-gray-400 truncate font-mono">
                            {ch.channel}
                          </div>
                        </div>
                      </a>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <BrandsPage
              initialBrand={brandQueryParam}
              onNavigateBrandStream={(streamKey, options) => {
                const params = new URLSearchParams();
                if (options?.brand) params.set('brand', options.brand);
                if (typeof options?.seekSec === 'number' && options.seekSec >= 0) {
                  params.set('t', String(Math.floor(options.seekSec)));
                }
                const qs = params.toString();
                navigate(`${oldPrefix}/brands/${encodeURIComponent(streamKey)}${qs ? `?${qs}` : ''}`);
              }}
              onNavigateBrandsRanking={() => navigate(`${oldPrefix}/brands/ranking`)}
              onNavigateChannel={(handle) => navigate(`${oldPrefix}/channel/${handle}`)}
              onNavigateContact={(reason) =>
                navigate(
                  reason === 'Reporte de audiencia'
                    ? `${oldPrefix}/contacto?motivo=reporte`
                    : `${oldPrefix}/contacto`
                )
              }
            />
          )}

          {/* Footer Component */}
          <Footer onNavigate={navigate} />
        </main>
      </div>

      {/* Dev / Twitter Status Modal */}
      <DevSocialModal
        isOpen={isSocialModalOpen}
        onClose={() => setIsSocialModalOpen(false)}
        streams={sortedLiveStreams}
        lastUpdate={lastUpdate}
      />

      {/* Stream Comments & Superchats Modal */}
      {selectedCommentsStream && (
        <StreamCommentsModal
          stream={selectedCommentsStream}
          isOpen={Boolean(selectedCommentsStream)}
          onClose={() => setSelectedCommentsStream(null)}
        />
      )}
    </div>
  );
}
