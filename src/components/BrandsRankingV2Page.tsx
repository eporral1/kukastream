import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  ChevronDown,
  Clock,
  RefreshCw,
  AlertCircle,
  Megaphone,
  Menu,
  X,
} from 'lucide-react';
import {
  BrandAppearanceItem,
  BrandRankingEntry,
  BrandsRankingSummary,
} from './BrandsRankingPage';
import { formatNumber } from '../data/mockData';
import { formatArgentinaDateTime } from '../utils/dateFilter';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';

type RankingSortOption = 'ads_count' | 'videos_count' | 'avg_viewers' | 'peak_viewers' | 'alpha';

const INITIAL_VISIBLE_BRANDS = 40;

const NAV_ITEMS = [
  { label: 'Home', path: '/v2/', isActive: false },
  { label: 'Marcas', path: '/v2/brands/ranking', isActive: true },
  { label: 'Ranking en vivo', path: '/v2/ranking', isActive: false },
  { label: 'Canales', path: '/v2/channels', isActive: false },
  { label: 'Streams', path: '/streams', isActive: false },
  { label: 'Superchats', path: '/superchats', isActive: false },
  { label: 'Face-Off', path: '/face-off', isActive: false },
];

const SORT_CHIPS: Array<{ id: RankingSortOption; label: string }> = [
  { id: 'ads_count', label: 'Más anuncios' },
  { id: 'videos_count', label: 'Más emisiones' },
  { id: 'avg_viewers', label: 'Mayor audiencia' },
  { id: 'peak_viewers', label: 'Mayor pico' },
  { id: 'alpha', label: 'A–Z' },
];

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

function getChannelInitials(name: string): string {
  const cleaned = String(name || '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return 'SA';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function looksLikePeopleList(segment: string, requireComma: boolean): boolean {
  const clean = String(segment || '').trim();
  if (!clean) return false;
  if (/[?¿!¡]/.test(clean)) return false;
  if (requireComma && !clean.includes(',')) return false;
  if (!clean.includes(',') && !/\s+[yY]\s+/.test(clean) && !clean.includes('&')) return false;

  const parts = clean
    .split(/\s*(?:,|(?:\s+[yY]\s+)|&)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length < 2) return false;
  const shortParts = parts.filter((p) => p.split(/\s+/).length <= 5);
  return shortParts.length >= Math.ceil(parts.length * 0.75);
}

function extractProgramTitle(rawTitle?: string | null, channelName?: string | null): string {
  const original = String(rawTitle || '').trim();
  if (!original) return 'Emisión';

  let text = original
    .replace(/^(?:[\u{1F300}-\u{1FAFF}\u2600-\u27BF]+\s*)+/u, '')
    .replace(/^EN\s+VIVO\s*(?:[:|\-–—]\s*)?/i, '')
    .replace(/(?:\s*[\u{1F300}-\u{1FAFF}\u2600-\u27BF]+)+\s*$/u, '')
    .trim();

  for (let i = 0; i < 3; i++) {
    const pipeIdx = text.lastIndexOf('|');
    if (pipeIdx <= 0) break;
    const left = text.slice(0, pipeIdx).trim();
    const right = text.slice(pipeIdx + 1).trim();
    const normRight = normalizeMatchText(right);
    const normChannel = normalizeMatchText(channelName || '');
    const isLiveOrChannelTail =
      /^(?:en\s+)?vivo\b/.test(normRight) ||
      /\ben\s+vivo$/.test(normRight) ||
      (normChannel.length >= 3 && (normRight === normChannel || normRight.includes(normChannel))) ||
      looksLikePeopleList(right, false);

    if (left.length >= 3 && isLiveOrChannelTail) {
      text = left;
    } else {
      break;
    }
  }

  const conMatch = text.match(
    /\s+(?:[-–—|:]\s*)?(?:(?:EN\s+VIVO|En\s+Vivo|en\s+vivo)\s+)?(?:con|CON|Con)\s+(?!(?:EL|El|el|LA|La|la|LOS|Los|los|LAS|Las|las|UN|Un|un|UNA|Una|una|UNOS|Unos|unos|UNAS|Unas|unas|VOS|Vos|vos|NOSOTROS|Nosotros|nosotros|TODO|Todo|todo|MÁS|Más|más|MENOS|Menos|menos|SU|Su|su|MI|Mi|mi|TU|Tu|tu)\b)[A-ZÁÉÍÓÚÑ@#][\s\S]*$/
  );
  if (conMatch && conMatch.index !== undefined && conMatch.index >= 3) {
    text = text.slice(0, conMatch.index).trim();
  }

  const colonIdx = text.indexOf(':');
  if (colonIdx >= 3) {
    const left = text.slice(0, colonIdx).trim();
    const right = text.slice(colonIdx + 1).trim();
    if (left.length >= 3 && looksLikePeopleList(right, false)) {
      text = left;
    }
  }

  const dashMatch = text.match(/\s+[-–—]\s+/);
  if (dashMatch && dashMatch.index !== undefined && dashMatch.index >= 3) {
    const left = text.slice(0, dashMatch.index).trim();
    const right = text.slice(dashMatch.index + dashMatch[0].length).trim();
    if (left.length >= 3 && looksLikePeopleList(right, true)) {
      text = left;
    }
  }

  if (channelName && channelName.trim().length >= 3) {
    const normChannel = normalizeMatchText(channelName);
    const porMatch = text.match(/\s+por\s+([^\n]+)$/i);
    if (porMatch && porMatch.index !== undefined && porMatch.index >= 3) {
      const normPor = normalizeMatchText(porMatch[1]);
      if (normPor === normChannel || normPor.includes(normChannel) || normChannel.includes(normPor)) {
        text = text.slice(0, porMatch.index).trim();
      }
    }
  }

  text = text
    .replace(/\s+(?:EN\s+VIVO|VIVO)\s*$/i, '')
    .replace(/[\s\-–—:|]+$/, '')
    .trim();

  return text.length >= 2 ? text : original;
}

function formatAppearanceClockTime(
  clockTimeLabel: string | null | undefined,
  broadcastDate?: string
): string {
  if (clockTimeLabel) {
    const clean = String(clockTimeLabel).trim();
    const m = clean.match(/^(\d{1,2}:\d{2})/);
    if (m) return `${m[1].padStart(5, '0')} hs`;
  }
  if (broadcastDate) {
    const formatted = formatArgentinaDateTime(broadcastDate);
    const m = formatted.match(/(\d{2}:\d{2})\s*hs$/i);
    if (m) return `${m[1]} hs`;
  }
  return 'Ver emisión';
}

function getAdTypePillClasses(adType?: string): string {
  switch (adType) {
    case 'PNT':
      return 'bg-[#FFE3D1] text-[#7A2A00]';
    case 'Mención / Chivo':
      return 'bg-white border border-[#111111] text-[#111111]';
    case 'Auspicio':
      return 'bg-[#0E0E0E] text-white';
    case 'Banner / Zócalo':
      return 'bg-[#FFF1E8] text-[#B33F00] border border-[#FF6A13]/40';
    default:
      return 'bg-[#F1EEE9] text-[#111111]';
  }
}

interface BrandsRankingV2PageProps {
  initialBrand?: string;
  onNavigate: (path: string) => void;
  onNavigateBrandStream: (
    streamKey: string,
    options?: { brand?: string; seekSec?: number }
  ) => void;
  onNavigateChannel: (channelHandle: string) => void;
  onNavigateContact: (reason?: string) => void;
}

export const BrandsRankingV2Page: React.FC<BrandsRankingV2PageProps> = ({
  initialBrand,
  onNavigate,
  onNavigateBrandStream,
  onNavigateChannel,
  onNavigateContact,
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
  const [sortBy, setSortBy] = useState<RankingSortOption>('ads_count');
  const [expandedBrandKeys, setExpandedBrandKeys] = useState<Set<string>>(() => new Set());
  const [showAllBrands, setShowAllBrands] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [failedThumbKeys, setFailedThumbKeys] = useState<Record<string, number>>({});

  const appliedInitialBrandRef = useRef<string>('');
  const initializedDefaultOpenRef = useRef<boolean>(false);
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
      title: `${SITE_NAME} – Ranking de marcas y PNTs`,
      description:
        summary.total_brands > 0
          ? `Ranking completo de ${summary.total_brands} marcas y ${summary.total_ads} PNTs detectados en streaming argentino con audiencia promedio y detalle por emisión.`
          : `Ranking de marcas anunciantes y PNTs detectados en canales de streaming de Argentina con audiencia exacta al instante de exposición.`,
    });
  }, [summary.total_brands, summary.total_ads]);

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
      if (sortBy === 'videos_count') {
        return (
          b.videos_count - a.videos_count ||
          b.ads_count - a.ads_count ||
          b.avg_viewers - a.avg_viewers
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

  // Expand initialBrand if specified in query param, otherwise open #1 brand by default on first load
  useEffect(() => {
    if (isLoading || filteredAndSortedBrands.length === 0) return;

    const trimmed = (initialBrand || '').trim();
    if (trimmed) {
      if (appliedInitialBrandRef.current === trimmed) return;
      const norm = normalizeMatchText(trimmed);
      const matchIndex = filteredAndSortedBrands.findIndex(
        (b) => normalizeMatchText(b.brand) === norm
      );
      const fallbackIndex =
        matchIndex !== -1
          ? matchIndex
          : filteredAndSortedBrands.findIndex((b) => normalizeMatchText(b.brand).startsWith(norm));
      const finalIndex =
        fallbackIndex !== -1
          ? fallbackIndex
          : filteredAndSortedBrands.findIndex((b) => normalizeMatchText(b.brand).includes(norm));

      if (finalIndex !== -1) {
        const match = filteredAndSortedBrands[finalIndex];
        appliedInitialBrandRef.current = trimmed;
        initializedDefaultOpenRef.current = true;
        if (finalIndex >= INITIAL_VISIBLE_BRANDS) {
          setShowAllBrands(true);
        }
        setExpandedBrandKeys(new Set([match.brand_key]));
        window.setTimeout(() => {
          rowRefs.current[match.brand_key]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 140);
      }
      return;
    }

    if (!initializedDefaultOpenRef.current) {
      initializedDefaultOpenRef.current = true;
      setExpandedBrandKeys(new Set([filteredAndSortedBrands[0].brand_key]));
    }
  }, [initialBrand, isLoading, filteredAndSortedBrands]);

  const isSearching = searchQuery.trim().length > 0;
  const visibleBrands = useMemo(() => {
    if (showAllBrands || isSearching) return filteredAndSortedBrands;
    return filteredAndSortedBrands.slice(0, INITIAL_VISIBLE_BRANDS);
  }, [filteredAndSortedBrands, showAllBrands, isSearching]);

  const handleToggleBrand = (brand: BrandRankingEntry) => {
    setExpandedBrandKeys((prev) => {
      const next = new Set(prev);
      if (next.has(brand.brand_key)) {
        next.delete(brand.brand_key);
      } else {
        next.add(brand.brand_key);
        trackEvent('brands_ranking_drilldown', {
          brand: brand.brand,
          ads_count: brand.ads_count,
          avg_viewers: brand.avg_viewers,
          version: 'v2',
        });
      }
      return next;
    });
  };

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const renderChannelLogo = (app: BrandAppearanceItem) => {
    const thumbKey = `${app.channel_id || app.channel || app.video_id}-${app.thumb || ''}`;
    const failCount = failedThumbKeys[thumbKey] || 0;
    const ytFallback = app.video_id ? `https://i.ytimg.com/vi/${app.video_id}/hqdefault.jpg` : '';
    const src = failCount === 0 && app.thumb ? app.thumb : failCount <= 1 && ytFallback ? ytFallback : '';

    if (!src) {
      return (
        <span className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-[#0E0E0E] text-white font-bold text-[14px] flex items-center justify-center shrink-0 border border-[#E4E0DA]">
          {getChannelInitials(app.channel_name || app.channel)}
        </span>
      );
    }

    return (
      <img
        src={src}
        alt={app.channel_name}
        loading="lazy"
        onError={() => {
          setFailedThumbKeys((prev) => ({
            ...prev,
            [thumbKey]: (prev[thumbKey] || 0) + 1,
          }));
        }}
        className="w-11 h-11 sm:w-12 sm:h-12 rounded-full object-cover border border-[#E4E0DA] bg-[#F1EEE9] shrink-0"
      />
    );
  };

  const sectionHeading = isSearching
    ? `${filteredAndSortedBrands.length} ${filteredAndSortedBrands.length === 1 ? 'marca encontrada' : 'marcas encontradas'}`
    : !showAllBrands && filteredAndSortedBrands.length > INITIAL_VISIBLE_BRANDS
    ? `Top ${INITIAL_VISIBLE_BRANDS} marcas`
    : filteredAndSortedBrands.length > 0
    ? `Todas las marcas (${filteredAndSortedBrands.length})`
    : 'Ranking de marcas';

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
                  trackEvent('brands_ranking_nav_cta_contact');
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
                  trackEvent('brands_ranking_nav_cta_contact');
                  onNavigateContact('Reporte de audiencia');
                }}
                className="sm:hidden mt-2 text-center bg-white text-[#111111] font-semibold text-[15px] px-5 py-3 rounded-full"
              >
                Solicitar reporte
              </a>
            </div>
          )}
        </header>

        <main className="pt-9 sm:pt-11 px-1 sm:px-2">
          {/* PAGE HEADER */}
          <header className="max-w-[900px]">
            <div className="inline-flex items-center gap-2 bg-white rounded-full px-4 py-2 text-[14px] font-medium text-[#111111]">
              <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#C2410C] shrink-0" />
              <span>Ranking de marcas</span>
            </div>

            <h1 className="mt-[18px] text-[40px] sm:text-[52px] xl:text-[60px] leading-[1.03] font-bold tracking-[-0.02em] text-[#111111]">
              ¿Qué marcas pautan más en streaming?
            </h1>

            <p className="mt-4 text-[17px] sm:text-[20px] leading-[1.45] text-[#444444]">
              Las marcas con más anuncios y PNT detectados, con la audiencia promedio que había
              mirando en cada aparición. Tocá una marca para ver en qué programas salió.
            </p>
          </header>

          {/* 3 KPI SUMMARY CARDS */}
          <section
            aria-label="Resumen del ranking de marcas"
            className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 mt-8 mb-10"
          >
            <div className="bg-[#CC4700] text-white rounded-[22px] px-6 py-5">
              <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-white/85">
                Marcas detectadas
              </div>
              <div className="mt-1.5 text-[40px] sm:text-[44px] font-semibold leading-none tabular-nums">
                {isLoading && summary.total_brands === 0
                  ? '—'
                  : formatNumber(summary.total_brands)}
              </div>
              <div className="mt-2 text-[14px] sm:text-[15px] text-white/90">
                {summary.total_videos > 0
                  ? `En ${formatNumber(summary.total_videos)} emisiones auditadas`
                  : 'Anunciantes con registro en video'}
              </div>
            </div>

            <div className="bg-white text-[#111111] rounded-[22px] px-6 py-5">
              <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
                PNTs y anuncios medidos
              </div>
              <div className="mt-1.5 text-[40px] sm:text-[44px] font-semibold leading-none tabular-nums text-[#CC4700]">
                {isLoading && summary.total_ads === 0 ? '—' : formatNumber(summary.total_ads)}
              </div>
              <div className="mt-2 text-[14px] sm:text-[15px] text-[#555555]">
                Apariciones verificadas con timestamp
              </div>
            </div>

            <div className="bg-white text-[#111111] rounded-[22px] px-6 py-5">
              <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
                Audiencia promedio por marca
              </div>
              <div className="mt-1.5 text-[40px] sm:text-[44px] font-semibold leading-none tabular-nums text-[#111111]">
                {isLoading && summary.avg_viewers_across_brands === 0
                  ? '—'
                  : formatNumber(summary.avg_viewers_across_brands)}
              </div>
              <div className="mt-2 text-[14px] sm:text-[15px] text-[#555555]">
                Espectadores al momento del anuncio
              </div>
            </div>
          </section>

          {/* RANKING SECTION */}
          <section aria-label="Listado de marcas">
            <div className="flex justify-between items-center gap-4 flex-wrap">
              <h2 className="text-[28px] sm:text-[34px] font-bold tracking-[-0.01em] text-[#111111]">
                {sectionHeading}
              </h2>

              <div
                className="flex gap-2 flex-wrap items-center"
                role="group"
                aria-label="Ordenar marcas"
              >
                {SORT_CHIPS.map((chip) => {
                  const isActive = sortBy === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setSortBy(chip.id)}
                      className={`inline-flex items-center h-9 px-3.5 rounded-full border text-[14px] font-medium transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
                          : 'bg-white text-[#1a1a1a] border-[#E4E0DA] hover:bg-[#F1EEE9]'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Search Input */}
            <div className="mt-4 relative max-w-[420px]">
              <label htmlFor="brands-ranking-v2-search" className="sr-only">
                Buscar marca, categoría, canal o programa
              </label>
              <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-[#666666] pointer-events-none" />
              <input
                id="brands-ranking-v2-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar marca, categoría, canal o programa…"
                className="w-full h-[46px] rounded-full border border-[#E4E0DA] bg-white pl-11 pr-10 text-[15px] sm:text-[16px] text-[#111111] placeholder:text-[#777777] focus:outline-none focus:border-[#0E0E0E] transition-colors"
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

            {/* Error State */}
            {error && (
              <div className="mt-5 p-5 bg-white border border-[#B42318]/30 rounded-[22px] text-[#B42318] text-[15px] flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <AlertCircle className="w-5 h-5 shrink-0" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={fetchBrandsRanking}
                  className="inline-flex items-center gap-2 bg-[#0E0E0E] text-white text-[14px] font-semibold px-4 py-2 rounded-full cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reintentar</span>
                </button>
              </div>
            )}

            {/* Desktop Column Header */}
            <div className="hidden lg:grid grid-cols-[64px_minmax(0,1fr)_110px_110px_190px_36px] gap-[18px] pt-[22px] pb-2 px-6 text-[13px] tracking-[0.06em] uppercase text-[#666666] font-medium">
              <span>Puesto</span>
              <span>Marca</span>
              <span>Anuncios</span>
              <span>Emisiones</span>
              <span className="text-right">Espectadores prom.</span>
              <span />
            </div>

            {/* Loading Skeleton */}
            {isLoading && brands.length === 0 ? (
              <div className="mt-4 lg:mt-0 flex flex-col gap-2.5">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    className="bg-white rounded-[22px] px-6 py-[18px] animate-pulse grid grid-cols-[48px_minmax(0,1fr)_auto_36px] lg:grid-cols-[64px_minmax(0,1fr)_110px_110px_190px_36px] gap-[18px] items-center"
                  >
                    <div className="w-12 h-12 rounded-full bg-[#F1EEE9]" />
                    <div className="space-y-2">
                      <div className="h-5 w-44 rounded-full bg-[#F1EEE9]" />
                      <div className="h-3.5 w-32 rounded-full bg-[#F1EEE9]" />
                    </div>
                    <div className="hidden lg:block h-8 w-14 rounded-xl bg-[#F1EEE9]" />
                    <div className="hidden lg:block h-8 w-14 rounded-xl bg-[#F1EEE9]" />
                    <div className="h-8 w-24 rounded-xl bg-[#F1EEE9] justify-self-end" />
                    <div className="w-9 h-9 rounded-full bg-[#F1EEE9]" />
                  </div>
                ))}
              </div>
            ) : visibleBrands.length === 0 ? (
              <div className="mt-4 bg-white rounded-[22px] border border-[#E4E0DA] px-6 py-12 text-center space-y-3">
                <Megaphone className="w-8 h-8 mx-auto text-[#B33F00]" />
                <p className="text-[17px] font-semibold text-[#111111]">
                  {isSearching
                    ? 'No hay marcas que coincidan con esa búsqueda.'
                    : 'Todavía no hay marcas con anuncios medidos en la base de datos.'}
                </p>
                {isSearching && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="inline-flex items-center justify-center bg-[#0E0E0E] text-white font-semibold text-[14px] px-6 py-2.5 rounded-full cursor-pointer"
                  >
                    Limpiar búsqueda
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-4 lg:mt-0 flex flex-col gap-2.5">
                {visibleBrands.map((brand, index) => {
                  const isOpen = expandedBrandKeys.has(brand.brand_key);
                  const rank = index + 1;
                  const rankClasses =
                    rank === 1
                      ? 'bg-[#CC4700] text-white'
                      : rank === 2 || rank === 3
                      ? 'bg-[#0E0E0E] text-white'
                      : 'bg-[#F1EEE9] text-[#111111]';

                  const sortedAppearances = isOpen
                    ? [...brand.appearances].sort((a, b) => {
                        if (b.viewers_at_timestamp !== a.viewers_at_timestamp) {
                          return b.viewers_at_timestamp - a.viewers_at_timestamp;
                        }
                        return a.start_sec - b.start_sec;
                      })
                    : [];

                  const maxAppearanceViewers = isOpen
                    ? Math.max(
                        1,
                        ...sortedAppearances.map((a) => Number(a.viewers_at_timestamp) || 0)
                      )
                    : 1;

                  return (
                    <div
                      key={brand.brand_key}
                      ref={(el) => {
                        rowRefs.current[brand.brand_key] = el;
                      }}
                      className={`bg-white rounded-[22px] border-2 overflow-hidden transition-colors ${
                        isOpen ? 'border-[#CC4700]' : 'border-transparent'
                      }`}
                    >
                      {/* Summary Accordion Trigger */}
                      <button
                        type="button"
                        onClick={() => handleToggleBrand(brand)}
                        aria-expanded={isOpen}
                        aria-controls={`brand-panel-${brand.brand_key}`}
                        className="w-full text-left cursor-pointer grid grid-cols-[44px_minmax(0,1fr)_auto_36px] lg:grid-cols-[64px_minmax(0,1fr)_110px_110px_190px_36px] gap-3 sm:gap-[18px] items-center px-4 py-4 sm:px-6 sm:py-[18px] hover:bg-[#FAF7F3] focus-visible:outline-3 focus-visible:outline-[#0E0E0E] focus-visible:outline-offset-[-3px] transition-colors"
                      >
                        <span
                          className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center font-bold text-[16px] sm:text-[18px] tabular-nums shrink-0 ${rankClasses}`}
                        >
                          {rank}
                        </span>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[18px] sm:text-[21px] font-bold leading-[1.15] tracking-[-0.01em] text-[#111111] truncate">
                              {brand.brand}
                            </span>
                            {brand.is_gov && (
                              <span className="inline-flex items-center bg-[#FEE4E2] text-[#B42318] text-[11px] font-semibold uppercase tracking-wide px-2.5 py-0.5 rounded-full shrink-0">
                                Pauta estatal
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[13px] text-[#666666] flex items-center gap-1.5 flex-wrap">
                            {brand.category && (
                              <>
                                <span>{brand.category}</span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span className="tabular-nums">
                              {brand.channels_count}{' '}
                              {brand.channels_count === 1 ? 'canal' : 'canales'}
                            </span>
                            <span className="lg:hidden" aria-hidden="true">
                              ·
                            </span>
                            <span className="lg:hidden tabular-nums font-medium text-[#444444]">
                              {formatNumber(brand.ads_count)}{' '}
                              {brand.ads_count === 1 ? 'anuncio' : 'anuncios'} ·{' '}
                              {formatNumber(brand.videos_count)}{' '}
                              {brand.videos_count === 1 ? 'emisión' : 'emisiones'}
                            </span>
                            {brand.total_ad_seconds > 0 && (
                              <>
                                <span className="hidden lg:inline" aria-hidden="true">
                                  ·
                                </span>
                                <span className="hidden lg:inline tabular-nums">
                                  ~{formatOffsetTime(brand.total_ad_seconds)} acum.
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="hidden lg:block">
                          <div className="text-[28px] font-bold leading-none tabular-nums text-[#111111]">
                            {formatNumber(brand.ads_count)}
                          </div>
                          <div className="text-[13px] text-[#555555] mt-1">
                            {brand.ads_count === 1 ? 'anuncio' : 'anuncios'}
                          </div>
                        </div>

                        <div className="hidden lg:block">
                          <div className="text-[28px] font-bold leading-none tabular-nums text-[#111111]">
                            {formatNumber(brand.videos_count)}
                          </div>
                          <div className="text-[13px] text-[#555555] mt-1">
                            {brand.videos_count === 1 ? 'emisión' : 'emisiones'}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-[22px] sm:text-[30px] font-bold leading-none tabular-nums text-[#111111]">
                            {formatNumber(brand.avg_viewers)}
                          </div>
                          <div className="text-[12px] sm:text-[13px] text-[#555555] mt-1">
                            espectadores prom.
                          </div>
                          {brand.peak_viewers > 0 && (
                            <div className="hidden sm:block text-[12px] text-[#777777] tabular-nums mt-0.5">
                              pico {formatNumber(brand.peak_viewers)}
                            </div>
                          )}
                        </div>

                        <span
                          aria-hidden="true"
                          className={`w-9 h-9 rounded-full flex items-center justify-center transition-all shrink-0 ${
                            isOpen
                              ? 'rotate-180 bg-[#CC4700] text-white'
                              : 'bg-[#F1EEE9] text-[#111111]'
                          }`}
                        >
                          <ChevronDown className="w-4 h-4 stroke-[2.2]" />
                        </span>
                      </button>

                      {/* Expanded Drilldown with Channel Logos */}
                      {isOpen && (
                        <div
                          id={`brand-panel-${brand.brand_key}`}
                          className="bg-[#FFF8F3] border-t border-[#F0E3D8] px-4 sm:px-6 lg:pl-[106px] lg:pr-6 pt-3 pb-6"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 my-2">
                            <h3 className="text-[13px] sm:text-[14px] tracking-[0.06em] uppercase text-[#555555] font-semibold">
                              Apariciones por emisión · {brand.appearances.length}{' '}
                              {brand.appearances.length === 1 ? 'anuncio' : 'anuncios'} en{' '}
                              {brand.videos_count}{' '}
                              {brand.videos_count === 1 ? 'emisión' : 'emisiones'}
                            </h3>
                            <span className="text-[13px] text-[#666666]">
                              Tocá una aparición para ir al instante exacto
                            </span>
                          </div>

                          <div className="flex flex-col gap-2 mt-2.5">
                            {sortedAppearances.map((app) => {
                              const jumpHref = `/v2/brands/${encodeURIComponent(
                                app.stream_key
                              )}?brand=${encodeURIComponent(brand.brand)}&t=${Math.floor(
                                app.start_sec
                              )}`;
                              const viewersPct = Math.max(
                                6,
                                Math.min(
                                  100,
                                  Math.round(
                                    ((Number(app.viewers_at_timestamp) || 0) /
                                      maxAppearanceViewers) *
                                      100
                                  )
                                )
                              );

                              const handleOpenAppearance = (e: React.MouseEvent) => {
                                e.preventDefault();
                                trackEvent('brands_ranking_open_appearance', {
                                  brand: brand.brand,
                                  stream_key: app.stream_key,
                                  start_sec: Math.floor(app.start_sec),
                                  viewers_at_timestamp: app.viewers_at_timestamp,
                                  version: 'v2',
                                });
                                onNavigateBrandStream(app.stream_key, {
                                  brand: brand.brand,
                                  seekSec: app.start_sec,
                                });
                              };

                              return (
                                <div
                                  key={`${app.stream_key}-${app.id}-${app.start_sec}`}
                                  className="grid grid-cols-1 md:grid-cols-[minmax(0,1.8fr)_auto_185px] gap-3.5 md:gap-5 items-center bg-white rounded-[16px] px-4 py-3.5 sm:px-[18px] border border-transparent hover:border-[#E4E0DA] transition-colors"
                                >
                                  {/* Channel Logo + Program Info */}
                                  <div className="flex items-center gap-3.5 min-w-0">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (app.channel) onNavigateChannel(app.channel);
                                      }}
                                      title={`Ver canal ${app.channel_name}`}
                                      className="shrink-0 cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-[#0E0E0E]"
                                    >
                                      {renderChannelLogo(app)}
                                    </button>

                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (app.channel) onNavigateChannel(app.channel);
                                          }}
                                          className="inline-flex items-center rounded-full bg-[#F1EEE9] hover:bg-[#FFE3D1] hover:text-[#7A2A00] text-[#111111] text-[12px] font-semibold px-2.5 py-0.5 transition-colors cursor-pointer"
                                        >
                                          {app.channel_name}
                                        </button>

                                        <span
                                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-medium ${getAdTypePillClasses(
                                            app.ad_type
                                          )}`}
                                        >
                                          {app.ad_type || 'PNT'}
                                        </span>

                                        <span className="text-[12px] text-[#666666] tabular-nums">
                                          ~{app.duration_sec}s
                                        </span>
                                      </div>

                                      <a
                                        href={jumpHref}
                                        title={app.video_title}
                                        onClick={handleOpenAppearance}
                                        className="block mt-1.5 text-[15px] sm:text-[16px] font-semibold text-[#111111] hover:text-[#CC4700] transition-colors leading-snug line-clamp-2"
                                      >
                                        {extractProgramTitle(app.video_title, app.channel_name)}
                                      </a>

                                      <div className="text-[13px] text-[#666666] mt-0.5">
                                        {formatArgentinaDateTime(app.broadcast_date)}
                                      </div>
                                    </div>
                                  </div>

                                  {/* Timestamp Jump Pill */}
                                  <div className="flex items-center justify-between md:justify-end gap-3 pl-[58px] md:pl-0">
                                    <a
                                      href={jumpHref}
                                      onClick={handleOpenAppearance}
                                      title="Reproducir emisión en este horario"
                                      className="inline-flex items-center justify-center gap-1.5 bg-[#FFF1E8] hover:bg-[#FF6A13] text-[#B33F00] hover:text-white font-semibold text-[14px] px-4 py-2 rounded-full tabular-nums whitespace-nowrap transition-colors"
                                    >
                                      <Clock className="w-3.5 h-3.5 shrink-0" />
                                      <span>
                                        {formatAppearanceClockTime(
                                          app.clock_time_label,
                                          app.broadcast_date
                                        )}
                                      </span>
                                    </a>

                                    {/* Mobile Viewers */}
                                    <div className="md:hidden text-right">
                                      <div className="text-[20px] font-bold leading-none tabular-nums text-[#111111]">
                                        {formatNumber(app.viewers_at_timestamp)}
                                      </div>
                                      <div className="text-[11px] text-[#555555] mt-0.5">
                                        espectadores
                                      </div>
                                    </div>
                                  </div>

                                  {/* Desktop Viewers + Relative Audience Bar */}
                                  <div className="hidden md:block text-right">
                                    <div className="text-[24px] font-bold leading-none tabular-nums text-[#111111]">
                                      {formatNumber(app.viewers_at_timestamp)}
                                    </div>
                                    <div className="text-[12px] text-[#555555] mt-0.5">
                                      espectadores
                                    </div>
                                    <div className="h-[6px] rounded-full bg-[#F1EEE9] mt-2 overflow-hidden">
                                      <div
                                        className="h-full bg-[#CC4700] rounded-full transition-all"
                                        style={{ width: `${viewersPct}%` }}
                                      />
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
            )}

            {/* Show All / Collapse Toggle */}
            {!isSearching && filteredAndSortedBrands.length > INITIAL_VISIBLE_BRANDS && (
              <div className="text-center mt-6">
                <button
                  type="button"
                  onClick={() => setShowAllBrands((prev) => !prev)}
                  className="inline-flex items-center justify-center bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] font-semibold text-[15px] px-7 py-3.5 rounded-full transition-colors cursor-pointer"
                >
                  {showAllBrands
                    ? `Mostrar solo Top ${INITIAL_VISIBLE_BRANDS}`
                    : `Ver las ${formatNumber(filteredAndSortedBrands.length)} marcas`}
                </button>
              </div>
            )}

            <p className="mt-4 text-center text-[14px] text-[#666666]">
              Información de emisiones y audiencia basada en datos de YouTube.
            </p>
          </section>

          {/* BOTTOM DARK CTA */}
          <section className="mt-14 bg-[#0E0E0E] text-white rounded-[36px] px-7 py-10 sm:px-12 sm:py-11 flex justify-between items-center gap-7 flex-wrap">
            <div className="max-w-[680px]">
              <h2 className="text-[28px] sm:text-[34px] font-bold leading-[1.1] tracking-[-0.01em] text-white">
                ¿Querés este reporte para la pauta de tus clientes?
              </h2>
              <p className="mt-3 text-[16px] sm:text-[18px] text-[#cccccc] leading-[1.45]">
                Auditamos los canales donde pautan y te entregamos cada aparición con audiencia y
                evidencia.
              </p>
            </div>

            <a
              href="/contacto?motivo=reporte"
              onClick={(e) => {
                e.preventDefault();
                trackEvent('brands_ranking_bottom_cta_contact');
                onNavigateContact('Reporte de audiencia');
              }}
              className="inline-flex items-center justify-center bg-[#FF6A13] hover:bg-[#ff7d31] text-white font-bold text-[17px] sm:text-[18px] px-8 py-[18px] rounded-full transition-colors whitespace-nowrap"
            >
              Solicitar reporte de muestra
            </a>
          </section>
        </main>
      </div>
    </div>
  );
};
