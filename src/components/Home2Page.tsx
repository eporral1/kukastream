import React, { useMemo, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Play, Search, X } from 'lucide-react';
import { B2BFooter, B2BHeader, ChannelAvatar } from './B2BPrototypeChrome';
import {
  HOME2_AUDITED_EMISSIONS,
  HOME2_HERO_SAMPLES,
  HOME2_SUMMARY,
  formatDurationShort,
  formatIntEs,
  formatTimecode,
} from '../data/b2bPrototypeData';

interface Home2PageProps {
  onNavigate: (path: string) => void;
}

type SortOption = 'viewers' | 'ads' | 'recent';

export const Home2Page: React.FC<Home2PageProps> = ({ onNavigate }) => {
  const [selectedSampleIdx, setSelectedSampleIdx] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortOption>('viewers');

  // Lead form state
  const [leadName, setLeadName] = useState('');
  const [leadCompany, setLeadCompany] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [leadScope, setLeadScope] = useState('');
  const [leadError, setLeadError] = useState<string | null>(null);
  const [leadSubmitted, setLeadSubmitted] = useState(false);

  const activeSample = HOME2_HERO_SAMPLES[selectedSampleIdx] || HOME2_HERO_SAMPLES[0];

  const allBrands = useMemo(() => {
    const set = new Set<string>();
    HOME2_AUDITED_EMISSIONS.forEach((em) => {
      em.brands_preview.forEach((b) => set.add(b));
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, []);

  const filteredEmissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...HOME2_AUDITED_EMISSIONS]
      .filter((em) => {
        if (selectedBrand !== 'all' && !em.brands_preview.includes(selectedBrand)) {
          return false;
        }
        if (!q) return true;
        const haystack = [
          em.channel_name,
          em.channel,
          em.video_title,
          ...em.brands_preview,
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      })
      .sort((a, b) => {
        if (sortBy === 'ads') {
          return b.total_ads - a.total_ads || b.avg_viewers - a.avg_viewers;
        }
        if (sortBy === 'recent') {
          return b.broadcast_sort_ts - a.broadcast_sort_ts;
        }
        return b.avg_viewers - a.avg_viewers || b.total_ads - a.total_ads;
      });
  }, [searchQuery, selectedBrand, sortBy]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleOpenMedicion = (brand?: string, seekSec?: number) => {
    const params = new URLSearchParams();
    if (brand) params.set('brand', brand);
    if (typeof seekSec === 'number' && seekSec >= 0) params.set('t', String(Math.floor(seekSec)));
    const qs = params.toString();
    onNavigate(`/medicion2${qs ? `?${qs}` : ''}`);
  };

  const handleLeadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLeadError(null);
    if (!leadName.trim() || !leadCompany.trim() || !leadEmail.trim()) {
      setLeadError('Completá tu nombre, agencia o marca y email laboral para continuar.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(leadEmail.trim())) {
      setLeadError('Ingresá una dirección de correo válida.');
      return;
    }
    setLeadSubmitted(true);
  };

  const capabilities = [
    {
      num: '01',
      title: 'Testigo en video al segundo exacto',
      description:
        'Cada PNT, auspicio, spot en tanda o mención comercial queda indexado con timecode verificable y transcripción literal para auditar el cumplimiento de pauta.',
    },
    {
      num: '02',
      title: 'Audiencia concurrente en el instante del aviso',
      description:
        'No promedios generales del canal: registramos cuántos espectadores simultáneos había en YouTube exactamente cuando se leyó o mostró la marca.',
    },
    {
      num: '03',
      title: 'Share of voice y monitoreo de competencia',
      description:
        'Compará tiempo total al aire, frecuencia por programa y alcance por categoría entre tu marca y los competidores directos en los mismos ciclos.',
    },
    {
      num: '04',
      title: 'Trazabilidad horaria y entregables listos',
      description:
        'Calibración horaria argentina (GMT-3) tanto en vivos tradicionales como en señales 24/7, con datos exportables a CSV para reportes de cuenta.',
    },
  ];

  return (
    <div className="b2b-shell min-h-screen bg-[#F7F8FA] text-slate-900 flex flex-col">
      <B2BHeader
        activeRoute="home2"
        onNavigate={onNavigate}
        onRequestReport={() => scrollToSection('solicitar-reporte')}
      />

      <main className="flex-1">
        {/* Hero Band */}
        <section className="bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 lg:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
              {/* Left Editorial Copy */}
              <div className="lg:col-span-5 space-y-6 pt-1">
                <div className="space-y-4">
                  <p className="text-xs font-semibold tracking-wide text-blue-700">
                    Auditoría de pauta para agencias de medios y marcas
                  </p>
                  <h1 className="b2b-display text-3xl sm:text-4xl lg:text-[2.65rem] font-extrabold text-slate-950 tracking-tight leading-[1.1] text-balance">
                    El PNT salió al aire. ¿Cuántos estaban mirando?
                  </h1>
                  <p className="text-base text-slate-600 leading-relaxed">
                    Detectamos automáticamente PNTs, auspicios, spots y zócalos en los principales
                    canales de streaming de Argentina, vinculados minuto a minuto con la audiencia
                    concurrente real en YouTube.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => scrollToSection('solicitar-reporte')}
                    className="inline-flex items-center gap-2 px-5 py-3 bg-slate-950 hover:bg-blue-700 text-white text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Solicitar reporte de muestra</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenMedicion()}
                    className="inline-flex items-center gap-2 px-5 py-3 bg-white hover:bg-slate-50 text-slate-900 border border-slate-300 text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Ver medición de ejemplo</span>
                  </button>
                </div>

                <div className="pt-4 border-t border-slate-200 grid grid-cols-2 gap-4 text-xs text-slate-500">
                  <div>
                    <span className="block font-semibold text-slate-900">
                      Cobertura continua
                    </span>
                    <span>28 canales de streaming de Argentina</span>
                  </div>
                  <div>
                    <span className="block font-semibold text-slate-900">
                      Evidencia verificable
                    </span>
                    <span>Video sincronizado y horario GMT-3</span>
                  </div>
                </div>
              </div>

              {/* Right Interactive Audit Preview Surface */}
              <div className="lg:col-span-7">
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  {/* Channel Switcher Tabs */}
                  <div className="bg-[#F8FAFC] border-b border-slate-200 px-4 sm:px-5 flex items-center justify-between gap-4 overflow-x-auto">
                    <div
                      className="flex items-center gap-5 shrink-0"
                      role="tablist"
                      aria-label="Muestras de emisiones auditadas"
                    >
                      {HOME2_HERO_SAMPLES.map((sample, idx) => {
                        const isSelected = idx === selectedSampleIdx;
                        return (
                          <button
                            key={sample.id}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => setSelectedSampleIdx(idx)}
                            className={`py-3 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                              isSelected
                                ? 'border-slate-950 text-slate-950'
                                : 'border-transparent text-slate-500 hover:text-slate-900'
                            }`}
                          >
                            {sample.channel_name}
                          </button>
                        );
                      })}
                    </div>
                    <span className="hidden sm:inline text-xs text-slate-500 whitespace-nowrap shrink-0">
                      Muestra estática
                    </span>
                  </div>

                  {/* Selected Emission Header */}
                  <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <ChannelAvatar
                        src={activeSample.thumb}
                        name={activeSample.channel_name}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                          <span className="font-semibold text-slate-900">
                            {activeSample.channel_name}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{activeSample.broadcast_date_label}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums text-slate-700 font-medium">
                            {activeSample.total_ads} anuncios ({formatDurationShort(activeSample.total_ad_seconds)})
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-slate-950 truncate mt-0.5">
                          {activeSample.video_title}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenMedicion()}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <span>Abrir medición</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Column Labels */}
                  <div className="px-4 sm:px-6 py-2 bg-[#F8FAFC] border-b border-slate-200 grid grid-cols-12 gap-3 text-[11px] font-semibold text-slate-500">
                    <div className="col-span-3 sm:col-span-2">Timecode</div>
                    <div className="col-span-5 sm:col-span-7">Marca y formato</div>
                    <div className="col-span-4 sm:col-span-3 text-right">Audiencia en vivo</div>
                  </div>

                  {/* Detected Ads Rows */}
                  <div className="divide-y divide-slate-200">
                    {activeSample.ads.map((ad) => (
                      <button
                        key={ad.id}
                        type="button"
                        onClick={() =>
                          activeSample.id === 'luzu-ndn'
                            ? handleOpenMedicion(ad.brand, ad.start_sec)
                            : handleOpenMedicion()
                        }
                        className="w-full text-left px-4 sm:px-6 py-3.5 grid grid-cols-12 gap-3 items-center hover:bg-slate-50 transition-colors group cursor-pointer"
                      >
                        <div className="col-span-3 sm:col-span-2">
                          <span className="b2b-mono inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-slate-900 bg-slate-100 group-hover:bg-blue-700 group-hover:text-white rounded border border-slate-200 group-hover:border-blue-700 tabular-nums transition-colors">
                            <Play className="w-2.5 h-2.5 fill-current shrink-0" />
                            <span>{formatTimecode(ad.start_sec)}</span>
                          </span>
                        </div>

                        <div className="col-span-5 sm:col-span-7 min-w-0">
                          <div className="text-sm font-semibold text-slate-950 group-hover:text-blue-700 transition-colors truncate">
                            {ad.brand}
                          </div>
                          <div className="text-xs text-slate-500 truncate mt-0.5">
                            {ad.ad_type} · {ad.category} · {ad.duration_sec}s · {ad.clock_time_label} hs
                          </div>
                        </div>

                        <div className="col-span-4 sm:col-span-3 text-right">
                          <div className="b2b-display text-base sm:text-lg font-bold text-blue-700 tabular-nums leading-tight">
                            {formatIntEs(ad.viewers)}
                          </div>
                          <div className="text-[11px] text-slate-500">espectadores</div>
                        </div>
                      </button>
                    ))}
                  </div>

                  {/* Preview Footer */}
                  <div className="px-4 sm:px-6 py-3 bg-[#F8FAFC] border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span>
                      Audiencia promedio de la emisión:{' '}
                      <strong className="font-semibold text-slate-950 tabular-nums">
                        {formatIntEs(activeSample.avg_viewers)}
                      </strong>{' '}
                      espectadores concurrentes
                    </span>
                    <span className="text-slate-500">
                      Hacé clic en cualquier mención para ir al segundo exacto
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 4-Column Full-Width KPI Strip */}
        <section aria-label="Indicadores generales" className="bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-slate-200">
              <div className="py-6 sm:py-7 pr-4 sm:px-6 first:pl-0">
                <div className="text-xs font-medium text-slate-500">Emisiones auditadas</div>
                <div className="b2b-display mt-1.5 text-2xl sm:text-3xl font-extrabold text-slate-950 tabular-nums tracking-tight">
                  {formatIntEs(HOME2_SUMMARY.audited_emissions)}
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Programas completos · Últimos 30 días
                </div>
              </div>

              <div className="py-6 sm:py-7 pl-4 sm:px-6">
                <div className="text-xs font-medium text-slate-500">Anuncios detectados</div>
                <div className="b2b-display mt-1.5 text-2xl sm:text-3xl font-extrabold text-amber-700 tabular-nums tracking-tight">
                  {formatIntEs(HOME2_SUMMARY.total_ads)}
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  PNT, auspicios y spots con timecode
                </div>
              </div>

              <div className="py-6 sm:py-7 pr-4 sm:px-6">
                <div className="text-xs font-medium text-slate-500">Marcas identificadas</div>
                <div className="b2b-display mt-1.5 text-2xl sm:text-3xl font-extrabold text-slate-950 tabular-nums tracking-tight">
                  {formatIntEs(HOME2_SUMMARY.unique_brands)}
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Anunciantes activos en {HOME2_SUMMARY.monitored_channels} canales
                </div>
              </div>

              <div className="py-6 sm:py-7 pl-4 sm:px-6 last:pr-0">
                <div className="text-xs font-medium text-slate-500">
                  Audiencia prom. por mención
                </div>
                <div className="b2b-display mt-1.5 text-2xl sm:text-3xl font-extrabold text-blue-700 tabular-nums tracking-tight">
                  {formatIntEs(HOME2_SUMMARY.avg_viewers_per_ad)}
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Espectadores concurrentes en YouTube
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Audited Emissions Explorer */}
        <section
          id="emisiones-auditadas"
          className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-16 space-y-6 scroll-mt-20"
        >
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <p className="text-xs font-semibold tracking-wide text-blue-700">
                Catálogo de emisiones medidas
              </p>
              <h2 className="b2b-display text-2xl sm:text-3xl font-extrabold text-slate-950 tracking-tight">
                Emisiones auditadas recientes
              </h2>
              <p className="text-sm text-slate-600">
                Filtrá por canal, programa o marca anunciante. Cada fila abre el detalle completo
                con reproductor sincronizado, lista de menciones y curva minuto a minuto.
              </p>
            </div>
            <div className="text-xs font-medium text-slate-500 tabular-nums whitespace-nowrap shrink-0">
              Mostrando {filteredEmissions.length} de {HOME2_AUDITED_EMISSIONS.length} emisiones
            </div>
          </div>

          {/* Filter Toolbar */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por canal, programa o marca anunciante..."
                className="w-full pl-10 pr-9 py-2.5 bg-white border border-slate-300 rounded-md text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Limpiar búsqueda"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="md:col-span-3">
              <select
                aria-label="Filtrar por marca anunciante"
                value={selectedBrand}
                onChange={(e) => setSelectedBrand(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-md text-sm text-slate-800 font-medium focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700 cursor-pointer"
              >
                <option value="all">Todas las marcas ({allBrands.length})</option>
                {allBrands.map((brand) => (
                  <option key={brand} value={brand}>
                    {brand}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <select
                aria-label="Ordenar emisiones"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-md text-sm text-slate-800 font-medium focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700 cursor-pointer"
              >
                <option value="viewers">Ordenar: Mayor audiencia prom.</option>
                <option value="ads">Ordenar: Más anuncios medidos</option>
                <option value="recent">Ordenar: Más recientes</option>
              </select>
            </div>
          </div>

          {/* Flat Hairline Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {/* Desktop Table Head */}
            <div className="hidden lg:grid lg:grid-cols-12 gap-4 px-6 py-3 bg-[#F8FAFC] border-b border-slate-200 text-xs font-semibold text-slate-500">
              <div className="col-span-6">Emisión, canal y marcas detectadas</div>
              <div className="col-span-2 text-right">Pauta medida</div>
              <div className="col-span-2 text-right">Audiencia prom. / pico</div>
              <div className="col-span-2 text-right">Auditoría</div>
            </div>

            {filteredEmissions.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-3">
                <p className="text-sm font-semibold text-slate-900">
                  No encontramos emisiones para ese filtro.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedBrand('all');
                  }}
                  className="inline-flex items-center px-4 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Restablecer filtros
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {filteredEmissions.map((em) => {
                  const previewList = em.brands_preview.slice(0, 5);
                  const remainingBrands = Math.max(0, em.unique_brands_count - previewList.length);

                  return (
                    <div
                      key={em.stream_key}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleOpenMedicion()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleOpenMedicion();
                        }
                      }}
                      className="px-4 sm:px-6 py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center hover:bg-slate-50 transition-colors cursor-pointer group"
                    >
                      {/* Emission & Brands */}
                      <div className="lg:col-span-6 flex items-start gap-3.5 min-w-0">
                        <ChannelAvatar src={em.thumb} name={em.channel_name} size="md" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                            <span className="font-semibold text-slate-900">{em.channel_name}</span>
                            <span aria-hidden="true">·</span>
                            <span>{em.channel}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{em.broadcast_date_label}</span>
                            {em.is_eternal && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-slate-600">Señal 24/7</span>
                              </>
                            )}
                            {em.has_state_ad && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-700 font-medium">
                                  Incluye pauta oficial
                                </span>
                              </>
                            )}
                          </div>

                          <h3 className="text-sm sm:text-base font-semibold text-slate-950 group-hover:text-blue-700 transition-colors leading-snug">
                            {em.video_title}
                          </h3>

                          <p className="text-xs text-slate-500 leading-relaxed">
                            <span className="text-slate-700 font-medium">Marcas:</span>{' '}
                            {previewList.join(' · ')}
                            {remainingBrands > 0 ? ` · +${remainingBrands} más` : ''}
                          </p>
                        </div>
                      </div>

                      {/* Mobile compact metrics + Desktop columns */}
                      <div className="lg:col-span-2 flex lg:block items-baseline justify-between lg:text-right border-t lg:border-t-0 border-slate-100 pt-3 lg:pt-0">
                        <span className="lg:hidden text-xs text-slate-500">Pauta medida</span>
                        <div>
                          <div className="b2b-display text-sm sm:text-base font-bold text-slate-950 tabular-nums">
                            {em.total_ads} anuncios
                          </div>
                          <div className="text-xs text-slate-500 tabular-nums">
                            {formatDurationShort(em.total_ad_seconds)} · {em.unique_brands_count} marcas
                          </div>
                        </div>
                      </div>

                      <div className="lg:col-span-2 flex lg:block items-baseline justify-between lg:text-right">
                        <span className="lg:hidden text-xs text-slate-500">Audiencia prom. / pico</span>
                        <div>
                          <div className="b2b-display text-sm sm:text-base font-bold text-blue-700 tabular-nums">
                            {formatIntEs(em.avg_viewers)}
                          </div>
                          <div className="text-xs text-slate-500 tabular-nums">
                            Pico {formatIntEs(em.peak_viewers)}
                          </div>
                        </div>
                      </div>

                      <div className="lg:col-span-2 flex lg:justify-end">
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-900 group-hover:text-blue-700 transition-colors whitespace-nowrap">
                          <span>Ver medición</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* B2B Capabilities Section */}
        <section className="bg-white border-y border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12">
              <div className="lg:col-span-4 space-y-3">
                <p className="text-xs font-semibold tracking-wide text-blue-700">
                  Metodología de auditoría
                </p>
                <h2 className="b2b-display text-2xl sm:text-3xl font-extrabold text-slate-950 tracking-tight leading-tight text-balance">
                  Datos verificables para planificación, compras y cuentas
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Reemplazá capturas manuales y estimaciones por un registro cronológico con
                  evidencia audiovisual y telemetría de audiencia concurrente.
                </p>
              </div>

              <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 border-t sm:border-t-0 border-slate-200">
                {capabilities.map((cap, idx) => (
                  <div
                    key={cap.num}
                    className={`py-6 sm:p-6 ${
                      idx % 2 === 1 ? 'sm:border-l border-slate-200' : ''
                    } ${idx >= 2 ? 'border-t border-slate-200' : ''} ${
                      idx === 1 ? 'border-t sm:border-t-0 border-slate-200' : ''
                    }`}
                  >
                    <span className="b2b-mono text-xs font-semibold text-blue-700">
                      {cap.num}.
                    </span>
                    <h3 className="b2b-display text-base font-bold text-slate-950 mt-2">
                      {cap.title}
                    </h3>
                    <p className="text-sm text-slate-600 leading-relaxed mt-1.5">
                      {cap.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Agency Lead Capture Section */}
        <section
          id="solicitar-reporte"
          className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 sm:pt-16 scroll-mt-20"
        >
          <div className="bg-slate-950 text-white rounded-lg border border-slate-900 p-6 sm:p-10 lg:p-12 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
            <div className="lg:col-span-6 space-y-5">
              <div className="space-y-2.5">
                <p className="text-xs font-semibold tracking-wide text-blue-300">
                  Planes para agencias de medios y marcas
                </p>
                <h2 className="b2b-display text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight text-balance">
                  Auditá toda la pauta de tus clientes en streaming
                </h2>
                <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                  Monitoreamos los canales donde invertís, registramos menciones propias y de la
                  competencia, y entregamos reportes listos para presentar en directorio.
                </p>
              </div>

              <ul className="space-y-2.5 text-sm text-slate-200 pt-2 border-t border-slate-800">
                <li className="flex items-start gap-2.5">
                  <Check className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <span>Certificación de PNT y auspicios con link directo al segundo exacto</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <span>Benchmark de share of voice por categoría y franja horaria</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <span>Exportación estructurada en CSV y acceso a histórico de audiencias</span>
                </li>
              </ul>
            </div>

            <div className="lg:col-span-6 bg-white text-slate-900 rounded-md p-6 border border-slate-200">
              {leadSubmitted ? (
                <div className="py-6 space-y-3">
                  <p className="b2b-display text-lg font-bold text-slate-950">
                    Solicitud registrada
                  </p>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Gracias, <strong className="text-slate-900">{leadName}</strong>. Recibimos tu
                    consulta para <strong className="text-slate-900">{leadCompany}</strong>. Te
                    contactaremos a <strong className="text-slate-900">{leadEmail}</strong> con un
                    reporte de muestra.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setLeadSubmitted(false);
                      setLeadName('');
                      setLeadCompany('');
                      setLeadEmail('');
                      setLeadScope('');
                    }}
                    className="inline-flex items-center px-4 py-2 text-xs font-semibold text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                  >
                    Enviar otra consulta
                  </button>
                </div>
              ) : (
                <form onSubmit={handleLeadSubmit} className="space-y-4" noValidate>
                  <div>
                    <h3 className="b2b-display text-base font-bold text-slate-950">
                      Pedir un reporte de muestra
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Respondemos en menos de 24 horas hábiles.
                    </p>
                  </div>

                  {leadError && (
                    <div className="px-3 py-2 bg-red-50 border border-red-200 rounded text-xs text-red-700 font-medium">
                      {leadError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label
                        htmlFor="lead-name"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Nombre y apellido
                      </label>
                      <input
                        id="lead-name"
                        type="text"
                        value={leadName}
                        onChange={(e) => setLeadName(e.target.value)}
                        placeholder="Ej. Martina Gómez"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="lead-company"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Agencia o marca
                      </label>
                      <input
                        id="lead-company"
                        type="text"
                        value={leadCompany}
                        onChange={(e) => setLeadCompany(e.target.value)}
                        placeholder="Ej. Agencia Media Sur"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="lead-email"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Email laboral
                    </label>
                    <input
                      id="lead-email"
                      type="email"
                      value={leadEmail}
                      onChange={(e) => setLeadEmail(e.target.value)}
                      placeholder="nombre@empresa.com"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="lead-scope"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Canales o marcas que querés auditar (opcional)
                    </label>
                    <input
                      id="lead-scope"
                      type="text"
                      value={leadScope}
                      onChange={(e) => setLeadScope(e.target.value)}
                      placeholder="Ej. LUZU TV, OLGA, categoría Fintech"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
                    />
                  </div>

                  <button
                    type="submit"
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-950 hover:bg-blue-700 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
                  >
                    <span>Solicitar reporte</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              )}
            </div>
          </div>
        </section>
      </main>

      <B2BFooter onNavigate={onNavigate} />
    </div>
  );
};
