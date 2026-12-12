import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  Menu,
  X,
  Megaphone,
  ArrowRight,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { DetectedAdItem } from './VideoAdsPanel';
import { BrandMeasuredStream, BrandsListSummary } from './BrandsPage';
import { formatNumber } from '../data/mockData';
import { formatArgentinaDateTime, formatUtcToArgentinaDateTime } from '../utils/dateFilter';
import { SITE_NAME } from '../config/site';
import { trackEvent, updateSeoMeta } from '../utils/analytics';
import { isStreamTitleBlocked } from '../config/streamFilters';
import brandsHeroSamplesData from '../data/brandsHeroSamples.json';
import { registerChannelsInCache } from '../utils/channelCache';
import { hasChannelAdminToken } from '../utils/channelAdminToken';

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

interface PrecalculatedHeroAdSample {
  id: string;
  brand: string;
  category: string;
  ad_type: DetectedAdItem['ad_type'] | string;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  excerpt: string;
  clock_time_label: string | null;
  viewers: number;
}

interface PrecalculatedHeroSample {
  stream_key: string;
  video_id: string;
  channel: string;
  channel_name: string;
  thumb: string;
  video_title: string;
  total_ads: number;
  avg_viewers: number;
  ads: PrecalculatedHeroAdSample[];
}

const CLIENT_GOV_BRAND_REGEX =
  /\b(gobierno|municipalidad|municipio|ministerio|secretar[ií]a|subsecretar[ií]a|intendencia|presidencia\s+de\s+la\s+naci[oó]n|estado\s+nacional|provincia\s+de|ciudad\s+de\s+buenos\s+aires|buenos\s+aires\s+ciudad|gcba|pba|anses|afip|arca|pami|renaper|conicet|enacom|senasa|inta|inti|banco\s+naci[oó]n|banco\s+provincia|banco\s+ciudad|bna|bapro|cuenta\s+dni|loter[ií]a\s+de\s+la\s+(provincia|ciudad)|aysa|trenes\s+argentinos|aerol[ií]neas\s+argentinas|correo\s+argentino|legislatura|senado|c[aá]mara\s+de\s+diputados|defensor[ií]a|ente\s+de\s+turismo)\b/i;

function getStreamGovernmentBrands(stream: BrandMeasuredStream): string[] {
  if (Array.isArray(stream.gov_brands) && stream.gov_brands.length > 0) {
    return stream.gov_brands;
  }
  return (stream.unique_brands || []).filter((b) => CLIENT_GOV_BRAND_REGEX.test(String(b || '')));
}

function streamHasGovernmentAds(stream: BrandMeasuredStream): boolean {
  if (stream.has_gov_ads || (stream.gov_ads_count && stream.gov_ads_count > 0)) {
    return true;
  }
  return getStreamGovernmentBrands(stream).length > 0;
}

type BrandsSortOption = 'recent' | 'ads' | 'viewers';

function normalizeBrandMatchText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function findFirstMatchingBrand(candidates: string[], query: string): string | null {
  const normQuery = normalizeBrandMatchText(query);
  if (!normQuery || candidates.length === 0) return null;

  const exact = candidates.find((c) => normalizeBrandMatchText(c) === normQuery);
  if (exact) return exact;

  const startsWith = candidates.find((c) => normalizeBrandMatchText(c).startsWith(normQuery));
  if (startsWith) return startsWith;

  const includes = candidates.find((c) => normalizeBrandMatchText(c).includes(normQuery));
  return includes || null;
}

interface HeroBrandMatch {
  sampleIndex: number;
  streamKey: string;
  adId: string;
  adIndex: number;
  brand: string;
}

function findHeroSampleBrandMatch(
  pool: PrecalculatedHeroSample[],
  query: string
): HeroBrandMatch | null {
  const normQuery = normalizeBrandMatchText(query);
  if (!normQuery || pool.length === 0) return null;

  const matchers: Array<(candidate: string) => boolean> = [
    (c) => normalizeBrandMatchText(c) === normQuery,
    (c) => normalizeBrandMatchText(c).startsWith(normQuery),
    (c) => normalizeBrandMatchText(c).includes(normQuery),
  ];

  for (const matcher of matchers) {
    for (let sampleIndex = 0; sampleIndex < pool.length; sampleIndex++) {
      const sample = pool[sampleIndex];
      const adIndex = sample.ads.findIndex((ad) => matcher(ad.brand));
      if (adIndex !== -1) {
        const ad = sample.ads[adIndex];
        return {
          sampleIndex,
          streamKey: sample.stream_key,
          adId: ad.id,
          adIndex,
          brand: ad.brand,
        };
      }
    }
  }

  return null;
}

interface HomeV2PageProps {
  initialBrand?: string;
  onNavigate: (path: string) => void;
  onNavigateBrandStream: (
    streamKey: string,
    options?: { brand?: string; seekSec?: number }
  ) => void;
  onNavigateBrandsRanking: () => void;
  onNavigateChannel: (channelHandle: string) => void;
  onNavigateContact: (reason?: string) => void;
}

const NAV_ITEMS = [
  { label: 'Home', path: '/', isActive: true },
  { label: 'Marcas', path: '/brands/ranking', isActive: false },
  { label: 'Ranking en vivo', path: '/ranking', isActive: false },
  { label: 'Canales', path: '/channels', isActive: false },
  // { label: 'Streams', path: '/streams', isActive: false },
  // { label: 'Superchats', path: '/superchats', isActive: false },
  // { label: 'Face-Off', path: '/face-off', isActive: false },
];

const INITIAL_VISIBLE_ROWS = 12;
const MAX_MEASURED_BRAND_CHIPS = 12;

interface TwoLineBrandChipsProps {
  brands: string[];
  streamKey: string;
  channel: string;
  onSelectBrand: (brand: string) => void;
}

const TwoLineBrandChips: React.FC<TwoLineBrandChipsProps> = ({
  brands,
  streamKey,
  channel,
  onSelectBrand,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const candidateBrands = useMemo(
    () => (brands || []).slice(0, MAX_MEASURED_BRAND_CHIPS),
    [brands]
  );
  const [visibleCount, setVisibleCount] = useState<number>(() =>
    Math.min(candidateBrands.length, 3)
  );

  useEffect(() => {
    const container = containerRef.current;
    const measureEl = measureRef.current;
    if (!container || !measureEl) return;

    const computeVisible = () => {
      const availableWidth = container.clientWidth;
      if (availableWidth <= 0 || candidateBrands.length === 0) return;

      const chipEls = measureEl.querySelectorAll<HTMLElement>('[data-brand-chip]');
      const plusEl = measureEl.querySelector<HTMLElement>('[data-plus-chip]');
      const gap = 6; // Tailwind gap-1.5
      const chipWidths = Array.from(chipEls).map((el) =>
        Math.ceil(el.getBoundingClientRect().width)
      );
      const plusWidth = plusEl ? Math.ceil(plusEl.getBoundingClientRect().width) : 38;

      const fitsTwoLines = (count: number, includePlus: boolean): boolean => {
        let row = 1;
        let used = 0;

        const place = (w: number): boolean => {
          const itemW = Math.min(w, availableWidth);
          if (used === 0) {
            used = itemW;
            return true;
          }
          if (used + gap + itemW <= availableWidth) {
            used += gap + itemW;
            return true;
          }
          if (row < 2) {
            row = 2;
            used = itemW;
            return true;
          }
          return false;
        };

        for (let i = 0; i < count; i++) {
          if (!place(chipWidths[i] || 0)) return false;
        }
        if (includePlus) {
          if (!place(plusWidth)) return false;
        }
        return true;
      };

      const totalCount = brands.length;
      let best = 1;
      for (let k = candidateBrands.length; k >= 1; k--) {
        const hasExtra = totalCount > k;
        if (fitsTwoLines(k, hasExtra)) {
          best = k;
          break;
        }
      }
      setVisibleCount((prev) => (prev === best ? prev : best));
    };

    computeVisible();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => computeVisible());
      ro.observe(container);
      return () => ro.disconnect();
    }

    window.addEventListener('resize', computeVisible);
    return () => window.removeEventListener('resize', computeVisible);
  }, [brands.length, candidateBrands]);

  const visibleBrands = brands.slice(0, visibleCount);
  const extraCount = Math.max(0, brands.length - visibleBrands.length);

  return (
    <div ref={containerRef} className="relative flex-1 flex gap-1.5 flex-wrap min-w-0">
      <div
        ref={measureRef}
        aria-hidden="true"
        className="invisible pointer-events-none absolute left-0 top-0 flex flex-nowrap gap-1.5 h-0 overflow-hidden"
      >
        {candidateBrands.map((brand) => (
          <span
            key={brand}
            data-brand-chip
            className="rounded-full px-2.5 py-1 text-[13px] font-medium whitespace-nowrap max-w-[130px] truncate shrink-0"
          >
            {brand}
          </span>
        ))}
        <span
          data-plus-chip
          className="rounded-full px-2.5 py-1 text-[13px] font-medium tabular-nums whitespace-nowrap shrink-0"
        >
          +{Math.max(9, brands.length)}
        </span>
      </div>

      {visibleBrands.map((brand) => (
        <button
          key={brand}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            trackEvent('open_brand_stream_detail', {
              stream_key: streamKey,
              channel,
              brand,
              source: 'v2_home_brand_chip',
            });
            onSelectBrand(brand);
          }}
          className="rounded-full px-2.5 py-1 text-[13px] font-medium transition-colors cursor-pointer max-w-[130px] truncate bg-[#F1EEE9] text-[#111111] hover:bg-[#FFE3D1] hover:text-[#7A2A00]"
          title={`Ver apariciones de ${brand}`}
        >
          {brand}
        </button>
      ))}
      {extraCount > 0 && (
        <span className="rounded-full px-2.5 py-1 text-[13px] font-medium tabular-nums bg-[#F7F5F2] text-[#555555]">
          +{extraCount}
        </span>
      )}
    </div>
  );
};

export const HomeV2Page: React.FC<HomeV2PageProps> = ({
  initialBrand,
  onNavigate,
  onNavigateBrandStream,
  onNavigateBrandsRanking,
  onNavigateContact,
}) => {
  const [streams, setStreams] = useState<BrandMeasuredStream[]>([]);
  const [summary, setSummary] = useState<BrandsListSummary>({
    total_streams: 0,
    total_ads: 0,
    unique_brands_count: 0,
    total_ad_seconds: 0,
    avg_viewers_across_streams: 0,
    top_brands: [],
  });
  const [liveVideoIds, setLiveVideoIds] = useState<Set<string>>(() => new Set());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [sortBy, setSortBy] = useState<BrandsSortOption>('viewers');
  const [showAllRows, setShowAllRows] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [failedThumbKeys, setFailedThumbKeys] = useState<Record<string, boolean>>({});

  // Precalculated emission measurements pool from JSON for rotating Hero preview
  const heroSamplesPool = useMemo<PrecalculatedHeroSample[]>(() => {
    const samples = (brandsHeroSamplesData as PrecalculatedHeroSample[]).filter(
      (s) => s && Array.isArray(s.ads) && s.ads.length > 0 && !isStreamTitleBlocked(s.video_title)
    );
    registerChannelsInCache(samples);
    const withThree = samples.filter((s) => s.ads.length >= 3);
    return withThree.length > 0 ? withThree : samples;
  }, []);

  const heroBrandMatch = useMemo(
    () => (initialBrand ? findHeroSampleBrandMatch(heroSamplesPool, initialBrand) : null),
    [heroSamplesPool, initialBrand]
  );

  const [heroSampleIndex, setHeroSampleIndex] = useState<number>(() =>
    heroBrandMatch ? heroBrandMatch.sampleIndex : 0
  );
  const [isHeroPaused, setIsHeroPaused] = useState<boolean>(() => Boolean(heroBrandMatch));
  const appliedHeroBrandRef = useRef<string>(initialBrand ? initialBrand.trim() : '');
  const appliedListBrandRef = useRef<string>('');

  useEffect(() => {
    const trimmed = (initialBrand || '').trim();
    if (!trimmed) {
      appliedHeroBrandRef.current = '';
      return;
    }
    if (appliedHeroBrandRef.current === trimmed) return;
    appliedHeroBrandRef.current = trimmed;
    if (heroBrandMatch) {
      setHeroSampleIndex(heroBrandMatch.sampleIndex);
      setIsHeroPaused(true);
    }
  }, [initialBrand, heroBrandMatch]);

  useEffect(() => {
    if (heroSamplesPool.length <= 1 || isHeroPaused) return;
    const timer = window.setInterval(() => {
      setHeroSampleIndex((prev) => (prev + 1) % heroSamplesPool.length);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [heroSamplesPool.length, isHeroPaused]);

  const heroSample =
    heroSamplesPool.length > 0
      ? heroSamplesPool[heroSampleIndex % heroSamplesPool.length]
      : null;

  const heroVisibleAds = useMemo(() => {
    if (!heroSample) return [];
    if (
      heroBrandMatch &&
      heroBrandMatch.streamKey === heroSample.stream_key &&
      heroBrandMatch.adIndex >= 3
    ) {
      const matchedAd = heroSample.ads[heroBrandMatch.adIndex];
      const others = heroSample.ads.filter((_, idx) => idx !== heroBrandMatch.adIndex).slice(0, 2);
      return [matchedAd, ...others];
    }
    return heroSample.ads.slice(0, 3);
  }, [heroSample, heroBrandMatch]);

  const handlePrevHeroSample = useCallback(() => {
    if (heroSamplesPool.length <= 1) return;
    setHeroSampleIndex((prev) => (prev - 1 + heroSamplesPool.length) % heroSamplesPool.length);
  }, [heroSamplesPool.length]);

  const handleNextHeroSample = useCallback(() => {
    if (heroSamplesPool.length <= 1) return;
    setHeroSampleIndex((prev) => (prev + 1) % heroSamplesPool.length);
  }, [heroSamplesPool.length]);

  const fetchMeasuredStreams = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [brandsRes, liveRes] = await Promise.all([
        fetch('/api/brands', {
          headers: { 'X-App-Client': 'streamingargy' },
        }),
        fetch('/api/streams', {
          headers: { 'X-App-Client': 'streamingargy' },
        }).catch(() => null),
      ]);

      const data = await brandsRes.json().catch(() => null);
      if (brandsRes.ok && data?.success) {
        const list = Array.isArray(data.streams) ? data.streams : [];
        setStreams(list);
        registerChannelsInCache(list);
        if (data.summary) {
          setSummary(data.summary);
        }
      } else {
        setError(data?.error || 'No se pudieron cargar las emisiones auditadas.');
      }

      if (liveRes && liveRes.ok) {
        const liveData = await liveRes.json().catch(() => null);
        if (liveData?.success && Array.isArray(liveData.streams)) {
          const ids = new Set<string>();
          for (const item of liveData.streams) {
            if (item?.live === 'live' && item?.video_id) {
              ids.add(String(item.video_id));
            }
          }
          setLiveVideoIds(ids);
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Error de conexión al consultar emisiones medidas.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMeasuredStreams();
  }, [fetchMeasuredStreams]);

  useEffect(() => {
    updateSeoMeta({
      title: `${SITE_NAME} - Auditoría de pauta en streaming`,
      description:
        'Auditoría automática de PNTs, spots y menciones comerciales con audiencia concurrente en streamings de Argentina.',
    });
  }, []);

  const allBrands = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of streams) {
      for (const b of s.unique_brands || []) {
        counts.set(b, (counts.get(b) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);
  }, [streams]);

  const orderedBrandsByStream = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    const byViewers = [...streams].sort(
      (a, b) => b.avg_viewers - a.avg_viewers || b.ads_count - a.ads_count
    );
    for (const s of byViewers) {
      for (const b of s.unique_brands || []) {
        if (!seen.has(b)) {
          seen.add(b);
          ordered.push(b);
        }
      }
    }
    return ordered;
  }, [streams]);

  useEffect(() => {
    const trimmed = (initialBrand || '').trim();
    if (!trimmed) {
      if (appliedListBrandRef.current || appliedHeroBrandRef.current) {
        setSelectedBrand('all');
        setSearchQuery('');
        setIsHeroPaused(false);
      }
      appliedListBrandRef.current = '';
      return;
    }
    if (isLoading || streams.length === 0) return;
    if (appliedListBrandRef.current === trimmed) return;

    appliedListBrandRef.current = trimmed;
    const matchedBrand = findFirstMatchingBrand(orderedBrandsByStream, trimmed);
    if (matchedBrand) {
      setSelectedBrand(matchedBrand);
      setSearchQuery('');
    } else {
      setSelectedBrand('all');
      setSearchQuery(trimmed);
    }

    if (!heroBrandMatch) {
      window.setTimeout(() => {
        document.getElementById('emisiones-auditadas')?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    }
  }, [initialBrand, isLoading, streams.length, orderedBrandsByStream, heroBrandMatch]);

  const filteredStreams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = streams.filter((s) => {
      if (selectedBrand !== 'all') {
        const hasBrand = (s.unique_brands || []).some(
          (b) => b.toLowerCase() === selectedBrand.toLowerCase()
        );
        if (!hasBrand) return false;
      }
      if (!q) return true;
      const inTitle = (s.video_title || '').toLowerCase().includes(q);
      const inChannel = (s.channel_name || '').toLowerCase().includes(q);
      const inHandle = (s.channel || '').toLowerCase().includes(q);
      const inBrands = (s.unique_brands || []).some((b) => b.toLowerCase().includes(q));
      return inTitle || inChannel || inHandle || inBrands;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'viewers') {
        return b.avg_viewers - a.avg_viewers || b.ads_count - a.ads_count;
      }
      if (sortBy === 'ads') {
        return b.ads_count - a.ads_count || b.avg_viewers - a.avg_viewers;
      }
      const aTime = new Date(a.start_date || a.analyzed_at).getTime() || 0;
      const bTime = new Date(b.start_date || b.analyzed_at).getTime() || 0;
      return bTime - aTime || b.avg_viewers - a.avg_viewers;
    });
  }, [streams, searchQuery, selectedBrand, sortBy]);

  const hasActiveFilter = searchQuery.trim().length > 0 || selectedBrand !== 'all';
  const visibleStreams = useMemo(() => {
    if (showAllRows || hasActiveFilter) return filteredStreams;
    return filteredStreams.slice(0, INITIAL_VISIBLE_ROWS);
  }, [filteredStreams, showAllRows, hasActiveFilter]);

  const isHeroSampleLive = heroSample ? liveVideoIds.has(heroSample.video_id) : false;

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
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
              href="/"
              onClick={(e) => handleNavClick(e, '/')}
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
                  trackEvent('brands_nav_cta_contact');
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
                  trackEvent('brands_nav_cta_contact');
                  onNavigateContact('Reporte de audiencia');
                }}
                className="sm:hidden mt-2 text-center bg-white text-[#111111] font-semibold text-[15px] px-5 py-3 rounded-full"
              >
                Solicitar reporte
              </a>
            </div>
          )}
        </header>

        {/* HERO */}
        <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-10 items-center pt-10 sm:pt-14 pb-10 px-1 sm:px-2">
          {/* Left Copy */}
          <div>
            <div className="inline-flex items-center gap-2 bg-white rounded-full px-4 py-2 text-[14px] font-medium text-[#111111]">
              <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#C2410C] shrink-0" />
              <span>Auditoría de pauta para agencias y marcas</span>
            </div>

            <h1 className="mt-5 text-[clamp(28px,6.8vw,46px)] lg:text-[clamp(34px,3.55vw,52px)] leading-[1.06] font-bold tracking-[-0.025em] text-[#111111]">
              <span className="block">El PNT salió al aire.</span>
              <span className="block sm:whitespace-nowrap">
                ¿<span className="text-[#FF6A13]">Cuántos</span> estaban mirando?
              </span>
            </h1>

            <p className="mt-[22px] text-[18px] sm:text-[21px] leading-[1.45] text-[#444444] max-w-[560px]">
              Detectamos automáticamente PNT, spots y menciones de marca en streamings argentinos y
              medimos cuánta gente los vio, minuto a minuto.
            </p>

            <div className="flex flex-wrap gap-3 mt-[30px]">
              <a
                href="/contacto?motivo=reporte"
                onClick={(e) => {
                  e.preventDefault();
                  trackEvent('brands_hero_cta_contact');
                  onNavigateContact('Reporte de audiencia');
                }}
                className="inline-flex items-center justify-center bg-[#0E0E0E] hover:bg-[#242424] text-white font-semibold text-[16px] sm:text-[17px] px-7 py-4 rounded-full transition-colors cursor-pointer"
              >
                Solicitar reporte de muestra
              </a>

              <a
                href="/brands/ranking"
                onClick={(e) => {
                  e.preventDefault();
                  trackEvent('brands_hero_cta_ranking');
                  onNavigateBrandsRanking();
                }}
                className="inline-flex items-center justify-center bg-white hover:bg-[#F1EEE9] text-[#111111] font-semibold text-[16px] sm:text-[17px] px-7 py-4 rounded-full border border-[#E4E0DA] transition-colors cursor-pointer"
              >
                Ver ranking de marcas
              </a>
            </div>

            {/*
            <ol className="list-none mt-10 p-0 flex flex-wrap gap-7">
              <li className="flex gap-3 items-start max-w-[205px]">
                <span className="flex-none w-[34px] h-[34px] rounded-full bg-[#FF6A13] text-white flex items-center justify-center font-bold text-[15px]">
                  1
                </span>
                <span className="text-[15px] sm:text-[16px] leading-[1.35] text-[#111111]">
                  <b className="font-semibold">Detectamos</b> anuncios y menciones en canales de
                  YouTube
                </span>
              </li>
              <li className="flex gap-3 items-start max-w-[205px]">
                <span className="flex-none w-[34px] h-[34px] rounded-full bg-[#FF6A13] text-white flex items-center justify-center font-bold text-[15px]">
                  2
                </span>
                <span className="text-[15px] sm:text-[16px] leading-[1.35] text-[#111111]">
                  <b className="font-semibold">Identificamos</b> qué marca aparece y en qué momento
                </span>
              </li>
              <li className="flex gap-3 items-start max-w-[205px]">
                <span className="flex-none w-[34px] h-[34px] rounded-full bg-[#FF6A13] text-white flex items-center justify-center font-bold text-[15px]">
                  3
                </span>
                <span className="text-[15px] sm:text-[16px] leading-[1.35] text-[#111111]">
                  <b className="font-semibold">Medimos</b> los espectadores concurrentes en ese
                  instante
                </span>
              </li>
            </ol>
            */}
          </div>

          {/* Right Live/Sample Measurement Card */}
          <div
            className="bg-white text-[#111111] border border-[#E4E0DA] rounded-[32px] p-6 sm:p-[26px] flex flex-col gap-[18px]"
            onMouseEnter={() => setIsHeroPaused(true)}
            onMouseLeave={() => setIsHeroPaused(false)}
            onFocus={() => setIsHeroPaused(true)}
            onBlur={() => setIsHeroPaused(false)}
          >
            {!heroSample ? (
              <div className="py-12 text-center text-[15px] text-[#555555]">
                No hay emisiones auditadas disponibles.
              </div>
            ) : (
              <>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={heroSample.stream_key}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                    className="flex flex-col gap-[18px]"
                  >
                    <div className="flex justify-between items-center gap-3 flex-wrap">
                      <div className="flex items-center gap-2.5 text-[15px] font-medium text-[#111111] min-w-0">
                        {heroSample.thumb && !failedThumbKeys[`hero-${heroSample.stream_key}`] ? (
                          <img
                            src={heroSample.thumb}
                            alt={heroSample.channel_name}
                            onError={() =>
                              setFailedThumbKeys((prev) => ({
                                ...prev,
                                [`hero-${heroSample.stream_key}`]: true,
                              }))
                            }
                            className="w-9 h-9 rounded-full object-cover border border-[#E4E0DA] bg-[#F1EEE9] shrink-0"
                          />
                        ) : (
                          <span className="w-9 h-9 rounded-full bg-[#F1EEE9] text-[#111111] border border-[#E4E0DA] font-bold text-[13px] flex items-center justify-center shrink-0">
                            {getChannelInitials(heroSample.channel_name)}
                          </span>
                        )}
                        <span className="truncate font-semibold text-[16px]">
                          {heroSample.channel_name}
                        </span>
                        {isHeroSampleLive && (
                          <span className="bg-[#B42318] text-white font-bold text-[11px] px-2.5 py-0.5 rounded-full shrink-0 tracking-wide">
                            EN VIVO
                          </span>
                        )}
                      </div>
                      <span className="text-[#555555] text-[14px] tabular-nums shrink-0">
                        {formatNumber(heroSample.total_ads)}{' '}
                        {heroSample.total_ads === 1 ? 'anuncio detectado' : 'anuncios detectados'}
                      </span>
                    </div>

                    <a
                      href={`/brands/${encodeURIComponent(heroSample.stream_key)}`}
                      onClick={(e) => {
                        e.preventDefault();
                        trackEvent('open_brand_stream_detail', {
                          stream_key: heroSample.stream_key,
                          channel: heroSample.channel,
                          ads_count: heroSample.total_ads,
                          source: 'hero_v2_header',
                        });
                        onNavigateBrandStream(heroSample.stream_key);
                      }}
                      className="text-[18px] sm:text-[19px] font-semibold leading-[1.3] text-[#111111] hover:text-[#CC4700] transition-colors line-clamp-2"
                    >
                      {heroSample.video_title}
                    </a>

                    <div className="flex flex-col gap-2.5">
                      {heroVisibleAds.map((ad) => {
                        const isMatchedAd =
                          heroBrandMatch?.streamKey === heroSample.stream_key &&
                          heroBrandMatch.adId === ad.id;
                        const adDetailHref = `/brands/${encodeURIComponent(heroSample.stream_key)}?brand=${encodeURIComponent(ad.brand)}&t=${Math.floor(ad.start_sec)}`;

                        return (
                          <a
                            key={ad.id}
                            href={adDetailHref}
                            onClick={(e) => {
                              e.preventDefault();
                              trackEvent('open_brand_stream_detail', {
                                stream_key: heroSample.stream_key,
                                channel: heroSample.channel,
                                brand: ad.brand,
                                source: 'hero_v2_ad_row',
                              });
                              onNavigateBrandStream(heroSample.stream_key, {
                                brand: ad.brand,
                                seekSec: ad.start_sec,
                              });
                            }}
                            className={`grid grid-cols-[64px_1fr_auto] gap-3.5 items-center rounded-[18px] px-4 py-3.5 transition-colors group ${
                              isMatchedAd
                                ? 'bg-[#F1EEE9] ring-1 ring-[#CC4700]'
                                : 'bg-[#F7F5F2] hover:bg-[#F1EEE9]'
                            }`}
                          >
                            <span className="text-[#555555] font-semibold text-[15px] tabular-nums">
                              {formatOffsetTime(ad.start_sec)}
                            </span>
                            <span className="font-semibold text-[15px] sm:text-[16px] text-[#111111] group-hover:text-[#CC4700] transition-colors truncate">
                              {ad.brand}
                            </span>
                            <span className="text-[14px] sm:text-[15px] text-[#555555] whitespace-nowrap tabular-nums">
                              <b className="text-[#CC4700] text-[18px] sm:text-[20px] font-bold">
                                {formatNumber(ad.viewers)}
                              </b>{' '}
                              <span className="hidden sm:inline">espectadores</span>
                            </span>
                          </a>
                        );
                      })}
                    </div>
                  </motion.div>
                </AnimatePresence>

                <div className="flex items-center justify-between gap-3 flex-wrap pt-0.5">
                  <a
                    href={`/brands/${encodeURIComponent(heroSample.stream_key)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      trackEvent('open_brand_stream_detail', {
                        stream_key: heroSample.stream_key,
                        channel: heroSample.channel,
                        ads_count: heroSample.total_ads,
                        source: 'hero_v2_cta',
                      });
                      onNavigateBrandStream(heroSample.stream_key);
                    }}
                    className="inline-flex items-center justify-center bg-[#FF6A13] hover:bg-[#f05c07] text-white font-semibold px-[22px] py-3 rounded-full text-[15px] transition-colors"
                  >
                    Ver medición completa →
                  </a>

                  {heroSamplesPool.length > 1 && (
                    <div className="flex items-center gap-2.5">
                      <div className="flex items-center gap-1.5" aria-label="Mediciones de ejemplo">
                        {heroSamplesPool.map((sample, idx) => {
                          const isActive = idx === heroSampleIndex % heroSamplesPool.length;
                          return (
                            <button
                              key={sample.stream_key}
                              type="button"
                              onClick={() => setHeroSampleIndex(idx)}
                              aria-label={`Ver medición de ${sample.channel_name}`}
                              className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer ${
                                isActive
                                  ? 'w-5 bg-[#0E0E0E]'
                                  : 'w-1.5 bg-[#D4CEC6] hover:bg-[#9E978E]'
                              }`}
                            />
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={handlePrevHeroSample}
                          aria-label="Medición anterior"
                          className="w-8 h-8 rounded-full border border-[#E4E0DA] bg-white hover:bg-[#F1EEE9] text-[#111111] flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={handleNextHeroSample}
                          aria-label="Siguiente medición"
                          className="w-8 h-8 rounded-full border border-[#E4E0DA] bg-white hover:bg-[#F1EEE9] text-[#111111] flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </section>

        {/* STATS STRIP */}
        <section
          aria-label="Resumen de auditoría"
          className="grid grid-cols-2 lg:grid-cols-4 gap-4 mx-1 sm:mx-2 mb-14"
        >
          <div className="bg-white rounded-[24px] px-5 py-5 sm:px-[26px] sm:py-[22px]">
            <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
              Emisiones auditadas
            </div>
            <div className="mt-2 text-[36px] sm:text-[46px] font-semibold leading-none text-[#111111] tabular-nums">
              {isLoading && summary.total_streams === 0 ? '—' : formatNumber(summary.total_streams)}
            </div>
            <div className="mt-2 text-[14px] sm:text-[15px] text-[#555555]">
              Programas con pauta medida
            </div>
          </div>

          <div className="bg-white rounded-[24px] px-5 py-5 sm:px-[26px] sm:py-[22px]">
            <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
              Anuncios detectados
            </div>
            <div className="mt-2 text-[36px] sm:text-[46px] font-semibold leading-none text-[#CC4700] tabular-nums">
              {isLoading && summary.total_ads === 0 ? '—' : formatNumber(summary.total_ads)}
            </div>
            <div className="mt-2 text-[14px] sm:text-[15px] text-[#555555]">
              PNT y menciones con timestamp
            </div>
          </div>

          <div className="bg-white rounded-[24px] px-5 py-5 sm:px-[26px] sm:py-[22px]">
            <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
              Marcas identificadas
            </div>
            <div className="mt-2 text-[36px] sm:text-[46px] font-semibold leading-none text-[#111111] tabular-nums">
              {isLoading && summary.unique_brands_count === 0
                ? '—'
                : formatNumber(summary.unique_brands_count)}
            </div>
            <div className="mt-2 text-[14px] sm:text-[15px] text-[#555555]">
              Anunciantes activos relevados
            </div>
          </div>

          <div className="bg-white rounded-[24px] px-5 py-5 sm:px-[26px] sm:py-[22px]">
            <div className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#666666]">
              Audiencia promedio
            </div>
            <div className="mt-2 text-[36px] sm:text-[46px] font-semibold leading-none text-[#111111] tabular-nums">
              {isLoading && summary.avg_viewers_across_streams === 0
                ? '—'
                : formatNumber(summary.avg_viewers_across_streams)}
            </div>
            <div className="mt-2 text-[14px] sm:text-[15px] text-[#555555]">
              Prom. espectadores por mención
            </div>
          </div>
        </section>

        {/* MEASURED EMISSIONS LISTING */}
        <section id="emisiones-auditadas" className="px-1 sm:px-2 scroll-mt-8">
          <div className="flex justify-between items-end gap-5 flex-wrap">
            <div>
              <h2 className="text-[32px] sm:text-[40px] font-bold tracking-[-0.01em] leading-tight text-[#111111]">
                Últimas emisiones auditadas
              </h2>
              <p className="mt-2 text-[16px] sm:text-[18px] text-[#555555]">
                Menciones detectadas y métricas de audiencia en cada transmisión.
              </p>
            </div>

            <div className="flex gap-2 flex-wrap" role="group" aria-label="Ordenar emisiones">
              {(
                [
                  { id: 'viewers', label: 'Mayor audiencia' },
                  { id: 'recent', label: 'Más recientes' },
                  { id: 'ads', label: 'Más anuncios' },
                ] as const
              ).map((chip) => {
                const isActive = sortBy === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setSortBy(chip.id)}
                    className={`inline-flex items-center h-10 px-[18px] rounded-full border text-[15px] font-medium transition-colors cursor-pointer ${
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

          {/* Search & Brand Filter Controls */}
          <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-[#666666]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por canal, programa o marca anunciante..."
                className="w-full h-11 pl-11 pr-10 rounded-full border border-[#E4E0DA] bg-white text-[15px] text-[#111111] placeholder:text-[#777777] focus:outline-none focus:border-[#0E0E0E] transition-colors"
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

            {allBrands.length > 0 && (
              <select
                aria-label="Filtrar por marca"
                value={selectedBrand}
                onChange={(e) => setSelectedBrand(e.target.value)}
                className="h-11 rounded-full border border-[#E4E0DA] bg-white px-4 text-[14px] font-medium text-[#111111] focus:outline-none focus:border-[#0E0E0E] cursor-pointer sm:max-w-[240px]"
              >
                <option value="all">Todas las marcas ({allBrands.length})</option>
                {allBrands.map((brand) => (
                  <option key={brand} value={brand}>
                    {brand}
                  </option>
                ))}
              </select>
            )}

            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedBrand('all');
                }}
                className="h-11 px-4 rounded-full border border-[#E4E0DA] bg-[#F1EEE9] hover:bg-[#E4E0DA] text-[14px] font-semibold text-[#111111] transition-colors cursor-pointer whitespace-nowrap"
              >
                Limpiar filtros
              </button>
            )}
          </div>

          {/* Desktop Column Headers */}
          <div className="hidden lg:grid grid-cols-[minmax(0,1fr)_105px_130px_240px_52px] xl:grid-cols-[minmax(0,1fr)_110px_135px_260px_52px] gap-5 pt-7 pb-2.5 px-6 text-[13px] tracking-[0.06em] uppercase text-[#666666] font-medium">
            <span>Emisión</span>
            <span>Anuncios</span>
            <span>Audiencia prom.</span>
            <span>Marcas</span>
            <span />
          </div>

          {/* Error State */}
          {error && (
            <div className="mt-4 p-5 bg-white border border-[#B42318]/30 rounded-[24px] text-[#B42318] text-[15px] flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={fetchMeasuredStreams}
                className="inline-flex items-center gap-2 bg-[#0E0E0E] text-white text-[14px] font-semibold px-4 py-2 rounded-full cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
            </div>
          )}

          {/* Loading Skeleton */}
          {isLoading && streams.length === 0 ? (
            <div className="mt-4 lg:mt-0 flex flex-col gap-3">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="bg-white rounded-[24px] px-6 py-5 animate-pulse grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_105px_130px_240px_52px] xl:grid-cols-[minmax(0,1fr)_110px_135px_260px_52px] gap-5 items-center"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="w-[52px] h-[52px] rounded-full bg-[#F1EEE9] shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-28 rounded-full bg-[#F1EEE9]" />
                      <div className="h-5 w-4/5 rounded-full bg-[#F1EEE9]" />
                    </div>
                  </div>
                  <div className="h-9 w-16 rounded-xl bg-[#F1EEE9]" />
                  <div className="h-9 w-24 rounded-xl bg-[#F1EEE9]" />
                  <div className="flex gap-2">
                    <div className="h-8 w-24 rounded-full bg-[#F1EEE9]" />
                    <div className="h-8 w-20 rounded-full bg-[#F1EEE9]" />
                  </div>
                  <div className="w-11 h-11 rounded-full bg-[#F1EEE9] justify-self-end" />
                </div>
              ))}
            </div>
          ) : filteredStreams.length === 0 ? (
            <div className="mt-4 bg-white rounded-[24px] border border-[#E4E0DA] px-6 py-14 text-center space-y-3">
              <Megaphone className="w-8 h-8 mx-auto text-[#B33F00]" />
              <p className="text-[17px] font-semibold text-[#111111]">
                {hasActiveFilter
                  ? 'No se encontraron emisiones auditadas con ese filtro.'
                  : 'Todavía no hay emisiones con anuncios medidos en la base de datos.'}
              </p>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedBrand('all');
                  }}
                  className="inline-flex items-center justify-center bg-[#0E0E0E] text-white font-semibold text-[14px] px-6 py-2.5 rounded-full cursor-pointer"
                >
                  Ver todas las emisiones auditadas
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mt-4 lg:mt-0 flex flex-col gap-3">
                {visibleStreams.map((stream) => {
                  const isLive = liveVideoIds.has(stream.video_id);
                  const activeBrandFilter = selectedBrand !== 'all' ? selectedBrand : undefined;
                  const detailHref = activeBrandFilter
                    ? `/brands/${encodeURIComponent(stream.stream_key)}?brand=${encodeURIComponent(activeBrandFilter)}`
                    : `/brands/${encodeURIComponent(stream.stream_key)}`;

                  const hasGovAds = streamHasGovernmentAds(stream);
                  const govBrands = getStreamGovernmentBrands(stream);
                  const govAdsTitle =
                    govBrands.length > 0
                      ? `Pauta estatal detectada: ${govBrands.join(', ')}`
                      : 'Pauta estatal / gubernamental detectada';
                  const formattedDate =
                    stream.channel_type === 'eternal'
                      ? formatArgentinaDateTime(stream.start_date)
                      : formatUtcToArgentinaDateTime(stream.start_date);
                  const thumbFailed = Boolean(failedThumbKeys[stream.stream_key]);

                  return (
                    <div
                      key={stream.stream_key}
                      role="link"
                      tabIndex={0}
                      onClick={() => {
                        trackEvent('open_brand_stream_detail', {
                          stream_key: stream.stream_key,
                          channel: stream.channel,
                          ads_count: stream.ads_count,
                          source: 'v2_home_list',
                        });
                        onNavigateBrandStream(
                          stream.stream_key,
                          activeBrandFilter ? { brand: activeBrandFilter } : undefined
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onNavigateBrandStream(
                            stream.stream_key,
                            activeBrandFilter ? { brand: activeBrandFilter } : undefined
                          );
                        }
                      }}
                      className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_105px_130px_240px_52px] xl:grid-cols-[minmax(0,1fr)_110px_135px_260px_52px] gap-4 lg:gap-5 items-center rounded-[24px] px-5 py-4 lg:px-6 lg:py-[18px] bg-white text-[#111111] border border-transparent hover:bg-[#FAF7F3] hover:border-[#E4E0DA] transition-colors duration-150 cursor-pointer group"
                    >
                      {/* Col 1: Emisión */}
                      <div className="flex gap-3.5 items-center min-w-0">
                        {stream.thumb && !thumbFailed ? (
                          <img
                            src={stream.thumb}
                            alt={stream.channel_name}
                            onError={() =>
                              setFailedThumbKeys((prev) => ({
                                ...prev,
                                [stream.stream_key]: true,
                              }))
                            }
                            className="flex-none w-[52px] h-[52px] rounded-full object-cover bg-[#F1EEE9] border border-[#E4E0DA] transition-colors"
                          />
                        ) : (
                          <span className="flex-none w-[52px] h-[52px] rounded-full flex items-center justify-center font-bold text-[16px] bg-[#F1EEE9] text-[#111111] transition-colors">
                            {getChannelInitials(stream.channel_name)}
                          </span>
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap text-[13px] font-semibold text-[#555555]">
                            <span>
                              {isLive ? `● EN VIVO · ${stream.channel_name}` : stream.channel_name}
                            </span>
                            {formattedDate && (
                              <span className="font-normal text-[#777777]">
                                · {formattedDate}
                              </span>
                            )}
                            {hasGovAds && (
                              <span
                                title={govAdsTitle}
                                className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide bg-[#B42318] text-white"
                              >
                                Pauta estatal
                              </span>
                            )}
                          </div>

                          <a
                            href={detailHref}
                            onClick={(e) => e.preventDefault()}
                            className="block mt-0.5 text-[17px] lg:text-[18px] font-semibold leading-[1.25] text-[#111111] group-hover:text-[#CC4700] transition-colors line-clamp-2"
                            title={stream.video_title}
                          >
                            {stream.video_title || 'Emisión'}
                          </a>
                        </div>
                      </div>

                      {/* Col 2 & 3 on mobile side-by-side, desktop separate grid cells */}
                      <div className="grid grid-cols-2 gap-4 lg:contents">
                        <div>
                          <div className="text-[26px] lg:text-[30px] font-bold leading-none tabular-nums text-[#111111]">
                            {formatNumber(stream.ads_count)}
                          </div>
                          <div className="mt-1 text-[13px] text-[#555555]">
                            {stream.ads_count === 1 ? 'anuncio' : 'anuncios'}
                          </div>
                        </div>

                        <div>
                          <div className="text-[26px] lg:text-[30px] font-bold leading-none tabular-nums text-[#CC4700]">
                            {formatNumber(stream.avg_viewers)}
                          </div>
                          <div className="mt-1 text-[13px] text-[#555555]">
                            espectadores
                          </div>
                        </div>
                      </div>

                      {/* Col 4 & 5: Marcas + Compact Arrow Button */}
                      <div className="flex items-center justify-between gap-3 lg:contents">
                        <TwoLineBrandChips
                          brands={stream.unique_brands || []}
                          streamKey={stream.stream_key}
                          channel={stream.channel}
                          onSelectBrand={(brand) =>
                            onNavigateBrandStream(stream.stream_key, { brand })
                          }
                        />

                        {/* Compact Arrow CTA */}
                        <span
                          aria-label="Ver medición"
                          title="Ver medición"
                          className="flex-none inline-flex items-center justify-center w-11 h-11 rounded-full bg-[#0E0E0E] group-hover:bg-[#FF6A13] text-white lg:justify-self-end transition-all group-hover:translate-x-0.5"
                        >
                          <ArrowRight className="w-5 h-5" />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {!hasActiveFilter && filteredStreams.length > INITIAL_VISIBLE_ROWS && (
                <div className="text-center mt-5">
                  {hasChannelAdminToken() ? (
                    <button
                      type="button"
                      onClick={() => setShowAllRows((prev) => !prev)}
                      className="inline-flex items-center justify-center bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] font-semibold text-[15px] px-7 py-3.5 rounded-full transition-colors cursor-pointer"
                    >
                      {showAllRows ? 'Mostrar menos emisiones' : 'Ver todas las emisiones'}
                    </button>
                  ) : (
                    <a
                      href="/contacto?motivo=emisiones"
                      onClick={(e) => {
                        e.preventDefault();
                        trackEvent('brands_view_all_cta_contact');
                        onNavigateContact('Ver todas las emisiones');
                      }}
                      className="inline-flex items-center justify-center bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] text-[#111111] font-semibold text-[15px] px-7 py-3.5 rounded-full transition-colors cursor-pointer"
                    >
                      Ver todas las emisiones
                    </a>
                  )}
                </div>
              )}
            </>
          )}

          <p className="mt-[18px] text-center text-[14px] text-[#666666]">
            Información de emisiones y audiencia basada en datos de YouTube.
          </p>
        </section>

        {/* DARK CTA SECTION */}
        <section
          id="contacto"
          className="mt-14 mx-1 sm:mx-2 bg-[#0E0E0E] text-white rounded-[36px] px-7 py-10 sm:px-12 sm:py-12 flex justify-between items-center gap-8 flex-wrap"
        >
          <div className="max-w-[700px]">
            <div className="text-[#FF8A4C] text-[14px] font-semibold tracking-[0.06em] uppercase">
              Planes para agencias de medios y marcas
            </div>
            <h2 className="mt-3 text-[28px] sm:text-[38px] leading-[1.1] font-bold">
              ¿Querés auditar toda la pauta de tus clientes en streaming?
            </h2>
            <p className="mt-3.5 text-[16px] sm:text-[18px] leading-[1.45] text-[#cccccc]">
              Monitoreamos los canales donde pautan tus clientes, detectamos menciones de marca y
              de la competencia, y te entregamos reportes con audiencia y evidencia de cada
              aparición.
            </p>
          </div>

          <a
            href="/contacto?motivo=reporte"
            onClick={(e) => {
              e.preventDefault();
              trackEvent('brands_footer_cta_contact');
              onNavigateContact('Reporte de audiencia');
            }}
            className="inline-flex items-center justify-center bg-[#FF6A13] hover:bg-[#ff7d31] text-white font-bold text-[17px] sm:text-[18px] px-8 py-[18px] rounded-full transition-colors whitespace-nowrap cursor-pointer"
          >
            Solicitar reporte de muestra
          </a>
        </section>
      </div>
    </div>
  );
};
