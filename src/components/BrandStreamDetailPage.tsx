import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  ArrowLeft,
  Calendar,
  Eye,
  Heart,
  MessageSquare,
  Users,
  AlertCircle,
  RefreshCw,
  Megaphone,
  Clock,
} from 'lucide-react';
import { Stream, MinuteDataPoint } from '../types';
import { formatNumber } from '../data/mockData';
import { formatArgentinaDateTime, formatArgentinaDateTimeWithSeconds, formatUtcToArgentinaDateTime, shiftDbTimestampByHours } from '../utils/dateFilter';
import { StreamVideoWithCaptions } from './StreamVideoWithCaptions';
import { StreamLineChart } from './StreamLineChart';
import { VideoAdsAnalysis } from './VideoAdsPanel';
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

interface BrandStreamDetailPageProps {
  streamKey: string;
  initialBrand?: string;
  initialSeekSec?: number;
  onBack: () => void;
  onNavigateChannel: (channelHandle: string) => void;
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

export const BrandStreamDetailPage: React.FC<BrandStreamDetailPageProps> = ({
  streamKey,
  initialBrand,
  initialSeekSec,
  onBack,
  onNavigateChannel,
}) => {
  const [detail, setDetail] = useState<BrandStreamDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [isAdminMode, setIsAdminMode] = useState<boolean>(() => hasChannelAdminToken());
  const [adjustingStartDate, setAdjustingStartDate] = useState<boolean>(false);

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
        setDetail(data as BrandStreamDetailResponse);
        trackEvent('view_brand_stream_detail', {
          stream_key: data.stream_key,
          channel: data.channel?.channel,
          ads_count: data.ads_analysis?.total_ads || 0,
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
    fetchDetail();
  }, [fetchDetail]);

  const handleAdjustStartDate = useCallback(
    async (deltaHours: -1 | 1) => {
      if (!isAdminMode || adjustingStartDate || !detail?.stream?.video_id) return;
      const videoId = detail.stream.video_id;
      const isEternal = detail.channel?.type === 'eternal' || detail.stream.type === 'eternal';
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
            video_id: videoId,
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
        console.warn('[BrandStreamDetailPage] Error adjusting start_date:', err);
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
    [isAdminMode, adjustingStartDate, detail]
  );

  useEffect(() => {
    if (!detail?.stream) return;
    const chLabel = detail.channel?.channel_name || detail.stream.channel_name || 'Canal';
    const title = detail.stream.video_title || 'Emisión auditada';
    updateSeoMeta({
      title: `${SITE_NAME} - Brands · ${chLabel}: ${title}`,
      description: `Auditoría de ${detail.ads_analysis?.total_ads || 0} anuncios en "${title}" (${chLabel}) con promedio de ${formatNumber(detail.stream.avg_viewers || 0)} espectadores.`,
    });
  }, [detail]);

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

  const chartLabels = useMemo(() => chartData.map((d) => d.scrape_date), [chartData]);
  const chartViewers = useMemo(() => chartData.map((d) => d.concurrent_viewers), [chartData]);
  const chartLikes = useMemo(() => chartData.map((d) => d.likes), [chartData]);
  const chartComments = useMemo(() => chartData.map((d) => d.comments_count), [chartData]);

  return (
    <div className="space-y-6 pb-12">
      {/* Top Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          onClick={onBack}
          className="inline-flex items-center space-x-2 text-sm font-semibold text-gray-600 hover:text-blue-600 transition-colors bg-white px-4 py-2 rounded-lg border border-gray-200 shadow-xs hover:border-gray-300 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver al inicio</span>
        </button>

        {detail?.channel && (
          <a
            href={`/old/channel/${detail.channel.channel}`}
            onClick={(e) => {
              e.preventDefault();
              onNavigateChannel(detail.channel.channel);
            }}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-gray-700 hover:text-blue-600 bg-white px-3.5 py-2 rounded-lg border border-gray-200 shadow-xs hover:border-blue-300 transition-colors"
          >
            <img
              src={detail.channel.thumb}
              alt={detail.channel.channel_name}
              className="w-5 h-5 rounded-full object-cover"
              onError={(e) => {
                (e.target as HTMLImageElement).src = `https://i.ytimg.com/vi/${detail.stream.video_id}/hqdefault.jpg`;
              }}
            />
            <span>Ver canal {detail.channel.channel_name}</span>
          </a>
        )}
      </div>

      {/* Loading state */}
      {isLoading && !detail && (
        <div className="bg-white rounded-xl shadow-xs border border-gray-100 p-6 space-y-5 animate-pulse">
          <div className="space-y-3 pb-4 border-b border-gray-100">
            <div className="h-6 bg-gray-200 rounded w-2/3" />
            <div className="h-4 bg-gray-100 rounded w-1/3" />
          </div>
          <div className="aspect-video w-full bg-gray-200 rounded-xl" />
          <div className="h-48 w-full bg-gray-100 rounded-xl" />
        </div>
      )}

      {/* Error state */}
      {error && !detail && (
        <div className="p-6 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-red-500 shrink-0" />
            <span className="font-medium">{error}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={fetchDetail}
              className="inline-flex items-center gap-1.5 text-xs font-semibold bg-white hover:bg-red-100 text-red-800 border border-red-200 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reintentar</span>
            </button>
            <button
              onClick={onBack}
              className="text-xs font-semibold bg-red-100 hover:bg-red-200 text-red-900 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
            >
              Volver al inicio
            </button>
          </div>
        </div>
      )}

      {/* Individual Emission Card (mirrors /channel/:canal individual emission layout) */}
      {detail && (
        <div className="bg-white rounded-xl shadow-xs border border-gray-100 p-5 sm:p-6 space-y-5">
          {/* Header & Emission Stats */}
          <div className="pb-4 border-b border-gray-100">
            <div className="flex items-start gap-3.5">
              <a
                href={`/old/channel/${detail.channel.channel}`}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigateChannel(detail.channel.channel);
                }}
                className="shrink-0"
              >
                <img
                  src={detail.channel.thumb}
                  alt={detail.channel.channel_name}
                  className="w-12 h-12 sm:w-14 sm:h-14 rounded-full object-cover border-2 border-gray-100 shadow-2xs"
                  onError={(e) => {
                    (e.target as HTMLImageElement).src = `https://i.ytimg.com/vi/${detail.stream.video_id}/hqdefault.jpg`;
                  }}
                />
              </a>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500 mb-1">
                  <a
                    href={`/old/channel/${detail.channel.channel}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigateChannel(detail.channel.channel);
                    }}
                    className="font-bold text-gray-900 hover:text-blue-600 text-sm transition-colors"
                  >
                    {detail.channel.channel_name}
                  </a>
                  <span className="font-mono text-gray-400">{detail.channel.channel}</span>
                  <span className="text-gray-300">·</span>
                  <span className="inline-flex items-center gap-1.5 text-xs text-gray-500 flex-wrap">
                    <Calendar className="w-3.5 h-3.5 text-gray-400" />
                    <span>
                      Fecha de emisión:{' '}
                      <strong className="font-semibold text-gray-700">
                        {detail.channel?.type === 'eternal' || detail.stream.type === 'eternal'
                          ? formatArgentinaDateTime(detail.stream.start_date || detail.stream.scrape_date)
                          : formatUtcToArgentinaDateTime(detail.stream.start_date || detail.stream.scrape_date)}
                      </strong>
                    </span>
                    {isAdminMode && detail.stream.video_id && (
                      <span className="inline-flex items-center rounded border border-gray-200 bg-gray-50 overflow-hidden font-mono text-[11px] ml-0.5">
                        <button
                          type="button"
                          disabled={adjustingStartDate}
                          onClick={() => handleAdjustStartDate(-1)}
                          title="Restar 1 hora al start_date"
                          className="px-1.5 py-0.5 text-gray-600 hover:bg-gray-200 hover:text-gray-900 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          -1h
                        </button>
                        <button
                          type="button"
                          disabled={adjustingStartDate}
                          onClick={() => handleAdjustStartDate(1)}
                          title="Sumar 1 hora al start_date"
                          className="px-1.5 py-0.5 text-gray-600 hover:bg-gray-200 hover:text-gray-900 border-l border-gray-200 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          +1h
                        </button>
                      </span>
                    )}
                  </span>
                  {/*<span
                    className="inline-flex items-center gap-1 font-mono text-[11px] bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded-md"
                    title={`live.actual_start: ${detail.stream.actual_start || 'NULL'} | start_date: ${detail.stream.start_date || '-'} | video_start_date: ${detail.stream.video_start_date || '-'}`}
                  >
                    <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                    <span>
                      actual_start:{' '}
                      <strong className="font-semibold text-slate-900">
                        {detail.stream.actual_start
                          ? formatArgentinaDateTimeWithSeconds(detail.stream.actual_start)
                          : 'sin dato'}
                      </strong>
                      {isAdminMode &&
                      detail.stream.start_date &&
                      detail.stream.start_date !== detail.stream.actual_start
                        ? ` · Start: ${formatArgentinaDateTimeWithSeconds(detail.stream.start_date)}`
                        : ''}
                    </span>
                  </span>*/}
                  {Number(detail.stream.superchats_total) > 0 && (
                    <>
                      <span className="text-gray-300">·</span>
                      <span className="font-bold text-amber-700">
                        Superchats: ${formatNumber(Number(detail.stream.superchats_total))} ARS
                      </span>
                    </>
                  )}
                </div>

                <h1 className="text-lg sm:text-2xl font-extrabold text-gray-900 tracking-tight leading-snug">
                  {detail.stream.video_title}
                </h1>

                <div className="flex items-center gap-2 flex-wrap mt-2.5">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 tabular-nums">
                    <Megaphone className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span>{formatNumber(detail.ads_analysis?.total_ads || 0)} anuncios</span>
                  </span>

                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-200 tabular-nums">
                    <Eye className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    <span>
                      {formatNumber(detail.stream.avg_viewers || detail.stream.concurrent_viewers)} prom.
                      <span className="text-blue-600/80 font-medium">
                        {' '}· Pico {formatNumber(detail.stream.max_users || detail.stream.avg_viewers || 0)}
                      </span>
                    </span>
                  </span>

                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-200 tabular-nums">
                    <Heart className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                    <span>{formatNumber(detail.stream.max_likes || detail.stream.current_likes || 0)} likes</span>
                  </span>

                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-orange-50 text-orange-800 border border-orange-200 tabular-nums">
                    <MessageSquare className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span>{formatNumber(detail.stream.comments_count || 0)} mensajes</span>
                  </span>

                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 tabular-nums">
                    <Users className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>{formatNumber(detail.stream.unique_commentators || 0)} usuarios chat</span>
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Video Embed & Separated White/Black Ads List (subtitles hidden on /brands) */}
          {/* Layout original (ads debajo del video) comentado temporalmente para prueba side-by-side:
          {detail.stream.video_id && (
            <StreamVideoWithCaptions
              videoId={detail.stream.video_id}
              videoTitle={detail.stream.video_title}
              startDate={detail.stream.start_date}
              videoStartDate={detail.stream.video_start_date}
              endDate={detail.stream.scrape_date}
              isLive={false}
              timelinePoints={audienceTimeline}
              defaultShowAdsPanel={true}
              initialAdsAnalysis={detail.ads_analysis}
              hideClockAdjustment={true}
              separateLightAdsPanel={true}
              alwaysShowAdsPanel={true}
              hideReanalyze={true}
              hideSubtitles={true}
              hideTranscriptButton={true}
            />
          )}
          */}

          {/* Prueba temporal: Ads detectados a la derecha del video con scroll independiente */}
          {detail.stream.video_id && (
            <StreamVideoWithCaptions
              videoId={detail.stream.video_id}
              videoTitle={detail.stream.video_title}
              startDate={detail.stream.start_date}
              videoStartDate={detail.stream.video_start_date}
              startDateIsUtc={!(detail.channel?.type === 'eternal' || detail.stream.type === 'eternal')}
              isEternal={detail.channel?.type === 'eternal' || detail.stream.type === 'eternal'}
              endDate={detail.stream.scrape_date}
              isLive={false}
              timelinePoints={audienceTimeline}
              programTimelinePoints={detail.stream.data}
              defaultShowAdsPanel={true}
              initialAdsAnalysis={detail.full_ads_analysis || detail.ads_analysis}
              hideClockAdjustment={!isAdminMode}
              separateLightAdsPanel={true}
              sideBySideAdsLayout={true}
              alwaysShowAdsPanel={true}
              hideReanalyze={!isAdminMode}
              allowAnalyzeAds={isAdminMode}
              allowAdTimestampAdjust={isAdminMode}
              allowDeleteAds={isAdminMode}
              hideSubtitles={true}
              hideTranscriptButton={true}
              minimalPlayerUi={true}
              initialBrand={initialBrand}
              initialSeekSec={initialSeekSec}
            />
          )}

          {/* Minute-by-Minute Stream Chart */}
          {chartLabels.length > 0 && (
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
      )}
    </div>
  );
};
