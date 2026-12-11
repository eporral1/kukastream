import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Play,
  X,
} from 'lucide-react';
import { B2BFooter, B2BHeader, ChannelAvatar } from './B2BPrototypeChrome';
import { StreamLineChart } from './StreamLineChart';
import {
  MEDICION2_STATIC_DATA,
  StaticMeasuredAd,
  formatDurationShort,
  formatIntEs,
  formatTimecode,
} from '../data/b2bPrototypeData';

interface Medicion2PageProps {
  initialBrand?: string;
  initialSeekSec?: number;
  onNavigate: (path: string) => void;
}

const AD_FORMAT_OPTIONS = ['Todos', 'PNT', 'Auspicio', 'Spot / Tanda', 'Banner / Zócalo'] as const;
type AdFormatFilter = (typeof AD_FORMAT_OPTIONS)[number];

export const Medicion2Page: React.FC<Medicion2PageProps> = ({
  initialBrand,
  initialSeekSec,
  onNavigate,
}) => {
  const data = MEDICION2_STATIC_DATA;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const playerSectionRef = useRef<HTMLDivElement | null>(null);

  const [selectedBrand, setSelectedBrand] = useState<string>(() => {
    if (!initialBrand) return 'all';
    const match = data.ads.find(
      (a) => a.brand.toLowerCase() === initialBrand.trim().toLowerCase()
    );
    return match ? match.brand : 'all';
  });
  const [selectedFormat, setSelectedFormat] = useState<AdFormatFilter>('Todos');

  const initialAd = useMemo<StaticMeasuredAd>(() => {
    if (typeof initialSeekSec === 'number' && initialSeekSec >= 0) {
      const byTime = data.ads.find((a) => Math.abs(a.start_sec - initialSeekSec) <= 15);
      if (byTime) return byTime;
    }
    if (initialBrand) {
      const byBrand = data.ads.find(
        (a) => a.brand.toLowerCase() === initialBrand.trim().toLowerCase()
      );
      if (byBrand) return byBrand;
    }
    // Default to L'Oréal París high-audience PNT for immediate agency impact
    return data.ads[5] || data.ads[0];
  }, [data.ads, initialBrand, initialSeekSec]);

  const [activeAdId, setActiveAdId] = useState<string>(initialAd.id);
  const [embedStartSec] = useState<number>(initialAd.start_sec);
  const [csvExported, setCsvExported] = useState<boolean>(false);

  const uniqueBrands = useMemo(() => {
    const counts = new Map<string, number>();
    data.ads.forEach((ad) => {
      counts.set(ad.brand, (counts.get(ad.brand) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([brand, count]) => ({ brand, count }))
      .sort((a, b) => b.count - a.count || a.brand.localeCompare(b.brand, 'es'));
  }, [data.ads]);

  const filteredAds = useMemo(() => {
    return data.ads.filter((ad) => {
      if (selectedBrand !== 'all' && ad.brand !== selectedBrand) return false;
      if (selectedFormat !== 'Todos' && ad.ad_type !== selectedFormat) return false;
      return true;
    });
  }, [data.ads, selectedBrand, selectedFormat]);

  const activeAd = useMemo(() => {
    return data.ads.find((a) => a.id === activeAdId) || filteredAds[0] || data.ads[0];
  }, [data.ads, activeAdId, filteredAds]);

  const activeIndexInFiltered = useMemo(() => {
    return filteredAds.findIndex((a) => a.id === activeAd.id);
  }, [filteredAds, activeAd.id]);

  const filteredTotalSeconds = useMemo(() => {
    return filteredAds.reduce((acc, ad) => acc + ad.duration_sec, 0);
  }, [filteredAds]);

  const shareOfVoiceRows = useMemo(() => {
    const totalSec = data.ads.reduce((acc, a) => acc + a.duration_sec, 0) || 1;
    const map = new Map<
      string,
      {
        brand: string;
        category: string;
        appearances: number;
        formats: Set<string>;
        totalSec: number;
        viewersSum: number;
        peakViewers: number;
        firstAd: StaticMeasuredAd;
      }
    >();

    data.ads.forEach((ad) => {
      const existing = map.get(ad.brand);
      if (!existing) {
        map.set(ad.brand, {
          brand: ad.brand,
          category: ad.category,
          appearances: 1,
          formats: new Set([ad.ad_type]),
          totalSec: ad.duration_sec,
          viewersSum: ad.viewers,
          peakViewers: ad.viewers,
          firstAd: ad,
        });
      } else {
        existing.appearances += 1;
        existing.formats.add(ad.ad_type);
        existing.totalSec += ad.duration_sec;
        existing.viewersSum += ad.viewers;
        existing.peakViewers = Math.max(existing.peakViewers, ad.viewers);
      }
    });

    return Array.from(map.values())
      .map((row) => ({
        brand: row.brand,
        category: row.category,
        appearances: row.appearances,
        formatsLabel: Array.from(row.formats).join(', '),
        totalSec: row.totalSec,
        sharePct: (row.totalSec / totalSec) * 100,
        avgViewers: Math.round(row.viewersSum / row.appearances),
        peakViewers: row.peakViewers,
        firstAd: row.firstAd,
      }))
      .sort((a, b) => b.totalSec - a.totalSec || b.avgViewers - a.avgViewers);
  }, [data.ads]);

  const seekYouTubeTo = (seconds: number) => {
    const safeSec = Math.max(0, Math.floor(seconds));
    const iframe = iframeRef.current;
    if (iframe && iframe.contentWindow) {
      try {
        iframe.contentWindow.postMessage(
          JSON.stringify({ event: 'command', func: 'seekTo', args: [safeSec, true] }),
          '*'
        );
        iframe.contentWindow.postMessage(
          JSON.stringify({ event: 'command', func: 'playVideo', args: [] }),
          '*'
        );
      } catch {
        // Ignore postMessage failure in restricted contexts
      }
    }
  };

  const handleSelectAd = (ad: StaticMeasuredAd, scrollToPlayer = false) => {
    setActiveAdId(ad.id);
    seekYouTubeTo(ad.start_sec);
    if (scrollToPlayer && playerSectionRef.current) {
      playerSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleStepAd = (direction: -1 | 1) => {
    if (filteredAds.length === 0) return;
    const currentIdx = activeIndexInFiltered >= 0 ? activeIndexInFiltered : 0;
    const nextIdx = (currentIdx + direction + filteredAds.length) % filteredAds.length;
    handleSelectAd(filteredAds[nextIdx]);
  };

  // Keep activeAd synced if filter changes exclude current ad
  useEffect(() => {
    if (filteredAds.length > 0 && !filteredAds.some((a) => a.id === activeAdId)) {
      setActiveAdId(filteredAds[0].id);
    }
  }, [filteredAds, activeAdId]);

  const handleExportCsv = () => {
    const headers = [
      'Emision',
      'Canal',
      'Fecha',
      'Marca',
      'Formato',
      'Categoria',
      'Timecode',
      'Hora_AR',
      'Duracion_seg',
      'Audiencia_Concurrente',
      'Delta_vs_Promedio_%',
      'Transcripcion',
    ];
    const escapeCell = (val: string | number) => `"${String(val).replace(/"/g, '""')}"`;
    const rows = filteredAds.map((ad) => {
      const deltaPct = (
        ((ad.viewers - data.stats.avg_viewers) / Math.max(1, data.stats.avg_viewers)) *
        100
      ).toFixed(1);
      return [
        data.video_title,
        data.channel_name,
        data.broadcast_date_label,
        ad.brand,
        ad.ad_type,
        ad.category,
        formatTimecode(ad.start_sec),
        `${ad.clock_time_label} hs`,
        ad.duration_sec,
        ad.viewers,
        deltaPct,
        ad.excerpt,
      ]
        .map(escapeCell)
        .join(',');
    });

    const csv = ['\uFEFF' + headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `auditoria-${data.stream_key}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setCsvExported(true);
    window.setTimeout(() => setCsvExported(false), 3000);
  };

  const formatDeltaLabel = (viewers: number) => {
    const diff = ((viewers - data.stats.avg_viewers) / Math.max(1, data.stats.avg_viewers)) * 100;
    const sign = diff >= 0 ? '+' : '';
    return {
      text: `${sign}${diff.toFixed(1).replace('.', ',')}%`,
      isPositive: diff >= 0,
    };
  };

  const activeDelta = formatDeltaLabel(activeAd.viewers);
  const avgAdDelta = formatDeltaLabel(data.stats.avg_ad_viewers);
  const likesRatePct = ((data.stats.likes / Math.max(1, data.stats.peak_viewers)) * 100)
    .toFixed(1)
    .replace('.', ',');

  const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(
    data.video_id
  )}?start=${embedStartSec}&enablejsapi=1&rel=0&modestbranding=1`;

  return (
    <div className="b2b-shell min-h-screen bg-[#F7F8FA] text-slate-900 flex flex-col">
      <B2BHeader
        activeRoute="medicion2"
        onNavigate={onNavigate}
        onRequestReport={() => onNavigate('/contacto?motivo=reporte')}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {/* Top Breadcrumb & Actions Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <nav
            aria-label="Ruta de navegación"
            className="flex items-center gap-2 text-xs text-slate-500 flex-wrap"
          >
            <button
              type="button"
              onClick={() => onNavigate('/home2')}
              className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-blue-700 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Emisiones auditadas</span>
            </button>
            <span aria-hidden="true">/</span>
            <button
              type="button"
              onClick={() => onNavigate(`/channel/${data.channel}`)}
              className="hover:text-slate-950 font-medium transition-colors cursor-pointer"
            >
              {data.channel_name}
            </button>
            <span aria-hidden="true">/</span>
            <span className="b2b-mono text-slate-700">{data.stream_key}</span>
          </nav>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-900 border border-slate-300 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{csvExported ? 'CSV descargado' : 'Exportar CSV'}</span>
            </button>

            <a
              href={`https://www.youtube.com/watch?v=${data.video_id}&t=${activeAd.start_sec}s`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-md text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <span>Ver en YouTube</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Emission Header & Complete 6-Metric Hairline Strip */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <ChannelAvatar src={data.thumb} name={data.channel_name} size="lg" />
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/channel/${data.channel}`)}
                      className="font-semibold text-slate-950 hover:text-blue-700 transition-colors cursor-pointer"
                    >
                      {data.channel_name}
                    </button>
                    <span aria-hidden="true">·</span>
                    <span>{data.channel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Fecha de emisión: <strong className="font-medium text-slate-700">{data.broadcast_date_label}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">Duración: {data.duration_label}</span>
                  </div>

                  <h1 className="b2b-display text-xl sm:text-2xl font-extrabold text-slate-950 tracking-tight leading-snug">
                    {data.video_title}
                  </h1>

                  <p className="text-xs text-slate-500">{data.calibration_note}</p>
                </div>
              </div>
            </div>
          </div>

          {/* 6-Metric Complete Audit Strip */}
          <div className="border-t border-slate-200 bg-[#F8FAFC] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y lg:divide-y-0 sm:divide-x divide-slate-200">
            <div className="p-4 sm:px-5">
              <div className="text-[11px] font-medium text-slate-500">Anuncios detectados</div>
              <div className="b2b-display text-lg sm:text-xl font-extrabold text-amber-700 tabular-nums mt-0.5">
                {data.stats.total_ads}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                {data.stats.unique_brands} marcas · {formatDurationShort(data.stats.total_ad_seconds)}
              </div>
            </div>

            <div className="p-4 sm:px-5">
              <div className="text-[11px] font-medium text-slate-500">Prom. en menciones</div>
              <div className="b2b-display text-lg sm:text-xl font-extrabold text-blue-700 tabular-nums mt-0.5">
                {formatIntEs(data.stats.avg_ad_viewers)}
              </div>
              <div className="text-[11px] text-slate-600 tabular-nums mt-0.5">
                {avgAdDelta.text} vs. emisión
              </div>
            </div>

            <div className="p-4 sm:px-5">
              <div className="text-[11px] font-medium text-slate-500">Audiencia prom. / pico</div>
              <div className="b2b-display text-lg sm:text-xl font-extrabold text-slate-950 tabular-nums mt-0.5">
                {formatIntEs(data.stats.avg_viewers)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                Pico {formatIntEs(data.stats.peak_viewers)}
              </div>
            </div>

            <div className="p-4 sm:px-5">
              <div className="text-[11px] font-medium text-slate-500">Likes acumulados</div>
              <div className="b2b-display text-lg sm:text-xl font-extrabold text-slate-950 tabular-nums mt-0.5">
                {formatIntEs(data.stats.likes)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                {likesRatePct}% sobre pico
              </div>
            </div>

            <div className="p-4 sm:px-5">
              <div className="text-[11px] font-medium text-slate-500">Actividad en chat</div>
              <div className="b2b-display text-lg sm:text-xl font-extrabold text-slate-950 tabular-nums mt-0.5">
                {formatIntEs(data.stats.comments_count)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                {formatIntEs(data.stats.unique_commentators)} usuarios únicos
              </div>
            </div>

            <div className="p-4 sm:px-5">
              <div className="text-[11px] font-medium text-slate-500">Superchats (ARS)</div>
              <div className="b2b-display text-lg sm:text-xl font-extrabold text-slate-950 tabular-nums mt-0.5">
                ${formatIntEs(data.stats.superchats_total)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                {data.stats.superchats_count} aportes registrados
              </div>
            </div>
          </div>
        </section>

        {/* Core Verification Workspace: Video Player + Synchronized Ads Ledger */}
        <section
          ref={playerSectionRef}
          className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start scroll-mt-20"
        >
          {/* Left 7 cols: Video Player + Selected Ad Evidence Callout */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="aspect-video bg-slate-950 w-full">
              <iframe
                ref={iframeRef}
                src={embedUrl}
                title={data.video_title}
                className="w-full h-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>

            {/* Active Mention Details Strip */}
            <div className="p-5 sm:p-6 border-t border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                    <span className="font-semibold text-blue-700">Mención seleccionada</span>
                    <span aria-hidden="true">·</span>
                    <span className="b2b-mono text-slate-800 font-medium tabular-nums">
                      {formatTimecode(activeAd.start_sec)}–{formatTimecode(activeAd.end_sec)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{activeAd.clock_time_label} hs (AR)</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">Confianza {Math.round(activeAd.confidence * 100)}%</span>
                  </div>

                  <h2 className="b2b-display text-lg sm:text-xl font-extrabold text-slate-950">
                    {activeAd.brand}
                  </h2>

                  <p className="text-xs text-slate-600">
                    {activeAd.ad_type} · {activeAd.category} · Duración {activeAd.duration_sec}s
                  </p>
                </div>

                <div className="sm:text-right shrink-0">
                  <div className="text-[11px] font-medium text-slate-500">
                    Audiencia en ese segundo
                  </div>
                  <div className="b2b-display text-2xl font-extrabold text-blue-700 tabular-nums leading-tight">
                    {formatIntEs(activeAd.viewers)}
                  </div>
                  <div
                    className={`text-xs font-medium tabular-nums ${
                      activeDelta.isPositive ? 'text-emerald-700' : 'text-slate-600'
                    }`}
                  >
                    {activeDelta.text} vs. promedio emisión
                  </div>
                </div>
              </div>

              <blockquote className="text-sm text-slate-700 leading-relaxed bg-[#F8FAFC] border border-slate-200 rounded-md px-4 py-3">
                “{activeAd.excerpt}”
              </blockquote>

              <div className="flex items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => seekYouTubeTo(activeAd.start_sec)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-900 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Reproducir desde {formatTimecode(activeAd.start_sec)}</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleStepAd(-1)}
                    disabled={filteredAds.length <= 1}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Anterior</span>
                  </button>
                  <span className="b2b-mono text-xs text-slate-500 tabular-nums">
                    {activeIndexInFiltered >= 0 ? activeIndexInFiltered + 1 : 1}/{Math.max(1, filteredAds.length)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStepAd(1)}
                    disabled={filteredAds.length <= 1}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <span>Siguiente</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right 5 cols: Filterable Detected Ads Ledger */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
            <div className="px-5 py-4 bg-[#F8FAFC] border-b border-slate-200 space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="b2b-display text-sm font-bold text-slate-950">
                  Registro cronológico de anuncios
                </h2>
                <span className="text-xs text-slate-500 tabular-nums">
                  {filteredAds.length} de {data.ads.length} · {formatDurationShort(filteredTotalSeconds)}
                </span>
              </div>

              {/* Brand Select + Clear */}
              <div className="flex items-center gap-2">
                <select
                  aria-label="Filtrar anuncios por marca"
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="flex-1 px-3 py-2 bg-white border border-slate-300 rounded-md text-xs font-semibold text-slate-800 focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700 cursor-pointer"
                >
                  <option value="all">Todas las marcas ({uniqueBrands.length})</option>
                  {uniqueBrands.map((b) => (
                    <option key={b.brand} value={b.brand}>
                      {b.brand} ({b.count})
                    </option>
                  ))}
                </select>
                {(selectedBrand !== 'all' || selectedFormat !== 'Todos') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBrand('all');
                      setSelectedFormat('Todos');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-950 border border-slate-300 bg-white rounded-md cursor-pointer"
                    title="Limpiar filtros"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Limpiar</span>
                  </button>
                )}
              </div>

              {/* Format Segmented Filter */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {AD_FORMAT_OPTIONS.map((fmt) => {
                  const isActive = selectedFormat === fmt;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setSelectedFormat(fmt)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isActive
                          ? 'bg-slate-950 text-white border-slate-950'
                          : 'bg-white text-slate-600 border-slate-300 hover:text-slate-950 hover:border-slate-400'
                      }`}
                    >
                      {fmt}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrollable Ads List */}
            <div className="divide-y divide-slate-200 max-h-[560px] overflow-y-auto">
              {filteredAds.length === 0 ? (
                <div className="px-5 py-10 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-900">
                    No hay menciones con esa combinación de filtros.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBrand('all');
                      setSelectedFormat('Todos');
                    }}
                    className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
                  >
                    Ver los {data.ads.length} anuncios
                  </button>
                </div>
              ) : (
                filteredAds.map((ad) => {
                  const isSelected = ad.id === activeAd.id;
                  const delta = formatDeltaLabel(ad.viewers);
                  return (
                    <button
                      key={ad.id}
                      type="button"
                      onClick={() => handleSelectAd(ad)}
                      className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#EFF6FF]' : 'bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`b2b-mono inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-semibold rounded border tabular-nums ${
                                isSelected
                                  ? 'bg-blue-700 text-white border-blue-700'
                                  : 'bg-slate-100 text-slate-900 border-slate-200'
                              }`}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span>{formatTimecode(ad.start_sec)}</span>
                            </span>
                            <span className="text-sm font-bold text-slate-950 truncate">
                              {ad.brand}
                            </span>
                          </div>

                          <div className="text-xs text-slate-500">
                            {ad.ad_type} · {ad.category} · {ad.duration_sec}s ·{' '}
                            <span className="tabular-nums">{ad.clock_time_label.slice(0, 5)} hs</span>
                          </div>

                          <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                            {ad.excerpt}
                          </p>
                        </div>

                        <div className="text-right shrink-0 pt-0.5">
                          <div className="b2b-display text-sm font-bold text-blue-700 tabular-nums">
                            {formatIntEs(ad.viewers)}
                          </div>
                          <div
                            className={`text-[11px] font-medium tabular-nums ${
                              delta.isPositive ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {delta.text}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </section>

        {/* Share of Voice Breakdown by Brand */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="b2b-display text-base font-bold text-slate-950">
                Participación por marca en esta emisión (Share of Voice)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Hacé clic en cualquier marca para filtrar sus apariciones y saltar a su primer
                testigo en el reproductor.
              </p>
            </div>
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              Total pauta medida: {formatDurationShort(data.stats.total_ad_seconds)}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 pl-5 sm:pl-6 pr-4">Marca y categoría</th>
                  <th className="py-3 px-4">Formatos</th>
                  <th className="py-3 px-4 text-right">Apariciones</th>
                  <th className="py-3 px-4 text-right">Tiempo al aire</th>
                  <th className="py-3 px-4 w-44">Share de tiempo</th>
                  <th className="py-3 px-4 text-right">Audiencia prom.</th>
                  <th className="py-3 pl-4 pr-5 sm:pr-6 text-right">Pico en mención</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {shareOfVoiceRows.map((row) => {
                  const isFiltered = selectedBrand === row.brand;
                  return (
                    <tr
                      key={row.brand}
                      onClick={() => {
                        if (isFiltered) {
                          setSelectedBrand('all');
                        } else {
                          setSelectedBrand(row.brand);
                          setSelectedFormat('Todos');
                          handleSelectAd(row.firstAd, true);
                        }
                      }}
                      className={`transition-colors cursor-pointer ${
                        isFiltered ? 'bg-[#EFF6FF]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-3.5 pl-5 sm:pl-6 pr-4">
                        <div className="font-semibold text-slate-950">{row.brand}</div>
                        <div className="text-xs text-slate-500">{row.category}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {row.formatsLabel}
                      </td>
                      <td className="py-3.5 px-4 text-right font-semibold text-slate-900 tabular-nums">
                        {row.appearances}
                      </td>
                      <td className="py-3.5 px-4 text-right text-slate-700 tabular-nums whitespace-nowrap">
                        {formatDurationShort(row.totalSec)}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 h-1.5 bg-slate-200 rounded-sm overflow-hidden">
                            <div
                              className="h-full bg-slate-900"
                              style={{ width: `${Math.min(100, Math.max(4, row.sharePct))}%` }}
                            />
                          </div>
                          <span className="b2b-mono text-xs font-medium text-slate-700 tabular-nums w-11 text-right">
                            {row.sharePct.toFixed(1).replace('.', ',')}%
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-blue-700 tabular-nums">
                        {formatIntEs(row.avgViewers)}
                      </td>
                      <td className="py-3.5 pl-4 pr-5 sm:pr-6 text-right text-slate-700 tabular-nums">
                        {formatIntEs(row.peakViewers)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Minute-by-Minute Audience Timeline Chart */}
        <section className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-4">
            <div className="space-y-1">
              <h2 className="b2b-display text-base font-bold text-slate-950">
                Evolución de audiencia, likes y chat minuto a minuto
              </h2>
              <p className="text-xs text-slate-500">
                Curva completa de la transmisión en horario Argentina (GMT-3) para cruzar los picos
                de audiencia con la franja de emisión de cada PNT.
              </p>
            </div>
            <div className="flex items-center gap-5 text-xs text-slate-600 tabular-nums flex-wrap">
              <span>
                Inicio: <strong className="text-slate-950">118.400</strong>
              </span>
              <span>
                Promedio: <strong className="text-slate-950">{formatIntEs(data.stats.avg_viewers)}</strong>
              </span>
              <span>
                Pico: <strong className="text-blue-700">{formatIntEs(data.stats.peak_viewers)}</strong> (11:45 hs)
              </span>
            </div>
          </div>

          <StreamLineChart
            labels={data.timeline.labels}
            viewers={data.timeline.viewers}
            likes={data.timeline.likes}
            comments={data.timeline.comments}
            height={320}
          />

          {/* Key PNT Timeline Quick-Jump Index */}
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <span className="font-semibold text-slate-700">Saltar a picos con pauta:</span>
            {[data.ads[5], data.ads[6], data.ads[7], data.ads[8]].map((ad) => (
              <button
                key={ad.id}
                type="button"
                onClick={() => handleSelectAd(ad, true)}
                className="text-slate-600 hover:text-blue-700 transition-colors cursor-pointer tabular-nums"
              >
                <span className="b2b-mono font-medium text-slate-900">
                  {ad.clock_time_label.slice(0, 5)} hs
                </span>{' '}
                · {ad.brand} ({formatIntEs(ad.viewers)})
              </button>
            ))}
          </div>
        </section>

        {/* Bottom Agency Action Bar */}
        <section className="bg-slate-950 text-white rounded-lg border border-slate-900 px-6 py-6 sm:px-8 sm:py-7 flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="space-y-1 max-w-2xl">
            <h2 className="b2b-display text-lg sm:text-xl font-bold tracking-tight">
              ¿Necesitás auditoría recurrente para tus clientes en streaming?
            </h2>
            <p className="text-sm text-slate-300">
              Consolidamos menciones, testigos en video y curvas de audiencia en reportes semanales
              o mensuales por marca y categoría.
            </p>
          </div>
          <div className="flex items-center gap-3 flex-wrap shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white border border-slate-700 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              Descargar CSV de esta muestra
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/contacto?motivo=reporte')}
              className="px-4 py-2.5 bg-white hover:bg-blue-100 text-slate-950 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              Solicitar reporte a medida
            </button>
          </div>
        </section>
      </main>

      <B2BFooter onNavigate={onNavigate} />
    </div>
  );
};
