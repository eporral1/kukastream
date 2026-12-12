import { executeQuery, getPool, getCachedResponse, setCachedResponse } from './serverDb.ts';
import { SITE_NAME } from '../config/site.ts';
import {
  listMeasuredBrandStreams,
  getBrandStreamDetail,
  getBrandsRanking,
} from './serverBrands.ts';
import { isStreamTitleBlocked, getBlockedTitleSqlClause } from '../config/streamFilters.ts';
import { buildChannelFixedDescription } from './channelSeo.ts';

export interface SitemapChannelEntry {
  channel: string;
  channel_name?: string;
  description?: string;
  subs?: number;
  thumb?: string;
  tags?: string;
}

export interface RouteSeoData {
  title?: string;
  description?: string;
  canonicalUrl?: string;
  ogImage?: string;
  jsonLd?: string;
  prerenderBody?: string;
  channelData?: Record<string, any>;
}

/**
 * Lista de canales activos conocidos en producción (respaldo si la DB no responde en un entorno aislado).
 * Cuando la base de datos está conectada, se combinan y actualizan dinámicamente desde `public.channels`.
 */
export const PRODUCTION_CHANNELS_FALLBACK: SitemapChannelEntry[] = [
  { channel: '@agustinlajeok', channel_name: 'Agustín Laje Arrigoni' },
  { channel: '@Infobae', channel_name: 'Infobae' },
  { channel: '@BreakPointMP', channel_name: 'BREAK POINT' },
  { channel: '@UrbanaPlayFM', channel_name: 'Urbana Play 104.3 FM' },
  { channel: '@ElDestapeTV', channel_name: 'El Destape' },
  { channel: '@SomosGelatina', channel_name: 'GELATINA' },
  { channel: '@estoesblender', channel_name: 'BLENDER' },
  { channel: '@NeuraMedia', channel_name: 'Neura Media' },
  { channel: '@elprestook', channel_name: 'El Presto' },
  { channel: '@TipitoEnojado', channel_name: 'Tipito Enojado' },
  { channel: '@RadioConVos89.9', channel_name: 'Radio Con Vos 89.9' },
  { channel: '@futurock', channel_name: 'Futurock FM' },
  { channel: '@carajostream', channel_name: 'Carajo' },
  { channel: '@santiagocuneo_oficial', channel_name: 'Santiago Cúneo - Oficial' },
  { channel: '@ElObservador107.9', channel_name: 'El Observador 107.9' },
  { channel: '@CarnavalStream', channel_name: 'Carnaval Stream' },
  { channel: '@LongobardiM', channel_name: 'Marcelo Longobardi' },
  { channel: '@elduka', channel_name: 'El Duka' },
  { channel: '@border.periodismo', channel_name: 'BorderPeriodismo' },
  { channel: '@Cenitalcom', channel_name: 'Cenital' },
  { channel: '@nicoguthmann', channel_name: 'Nico Guthmann' },
  { channel: '@KalinaAnn', channel_name: 'Kalina EN VIVO' },
  { channel: '@planmmaximontenegro', channel_name: 'Plan M - Maxi Montenegro' },
  { channel: '@Ahora_Play', channel_name: 'AHORA PLAY' },
  { channel: '@lhdapodcast', channel_name: 'LHDA PODCAST' },
  { channel: '@AnimaDigital-yt', channel_name: 'Anima en Vivo' },
  { channel: '@maledelosrios', channel_name: 'Malena de los Ríos' },
  { channel: '@lacasadelstreaming', channel_name: 'La Casa del Streaming' },
  { channel: '@Veredictumm', channel_name: 'Veredictum: reus' },
  { channel: '@LauraDiMarco_', channel_name: 'Laura Di Marco' },
];

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Devuelve la URL base de producción configurada explícitamente por entorno (Vercel / hosting),
 * o null si solo se conoce un host local/efímero de desarrollo.
 */
export function resolveProductionBaseUrl(): string | null {
  const explicitSiteUrl = process.env.SITE_URL || process.env.PUBLIC_SITE_URL;
  if (
    explicitSiteUrl &&
    !explicitSiteUrl.includes('localhost') &&
    !explicitSiteUrl.includes('127.0.0.1')
  ) {
    return explicitSiteUrl.replace(/\/+$/, '');
  }

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`.replace(/\/+$/, '');
  }

  return null;
}

/**
 * Obtiene la URL base del sitio a partir del request actual o variables de entorno.
 */
export function resolveBaseUrl(headers?: Record<string, string | string[] | undefined>): string {
  const explicitSiteUrl = process.env.SITE_URL || process.env.PUBLIC_SITE_URL;
  if (explicitSiteUrl) {
    return explicitSiteUrl.replace(/\/+$/, '');
  }

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`.replace(/\/+$/, '');
  }

  if (headers) {
    const rawHost = headers['x-forwarded-host'] || headers['host'];
    const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.split(',')[0]?.trim();
    if (host && !host.includes('localhost') && !host.startsWith('127.0.0.1')) {
      const rawProto = headers['x-forwarded-proto'];
      const protoHeader = Array.isArray(rawProto) ? rawProto[0] : rawProto;
      const protocol = protoHeader?.split(',')[0]?.trim() || 'https';
      return `${protocol}://${host}`.replace(/\/+$/, '');
    }
  }

  if (
    process.env.APP_URL &&
    !process.env.APP_URL.includes('localhost') &&
    !process.env.APP_URL.includes('MY_APP_URL')
  ) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }

  if (headers) {
    const rawHost = headers['x-forwarded-host'] || headers['host'];
    const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.split(',')[0]?.trim();
    if (host) {
      return `http://${host}`.replace(/\/+$/, '');
    }
  }

  return 'http://localhost:3000';
}

/**
 * Obtiene todos los canales activos desde PostgreSQL (o el listado de producción como respaldo).
 */
export async function getSitemapChannels(): Promise<SitemapChannelEntry[]> {
  const cached = getCachedResponse<SitemapChannelEntry[]>('sitemap:channels');
  if (cached && cached.length > 0) {
    return cached;
  }

  const pool = getPool();
  if (pool) {
    try {
      const query = `
        SELECT channel, channel_name
        FROM public.channels
        WHERE active::text IN ('1', 'true')
          AND channel IS NOT NULL
          AND channel <> ''
          AND channel <> '@Radio10am'
        ORDER BY subs DESC NULLS LAST;
      `;
      const result: any = await executeQuery(query);
      if (result?.rows && result.rows.length > 0) {
        const seen = new Set<string>();
        const channels: SitemapChannelEntry[] = [];
        for (const row of result.rows) {
          const rawHandle = String(row.channel || '').trim();
          if (!rawHandle) continue;
          const normalized = rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`;
          const lowerKey = normalized.toLowerCase();
          if (!seen.has(lowerKey)) {
            seen.add(lowerKey);
            channels.push({
              channel: normalized,
              channel_name: row.channel_name || normalized,
            });
          }
        }
        if (channels.length > 0) {
          setCachedResponse('sitemap:channels', channels, 300_000);
          return channels;
        }
      }
    } catch (err: any) {
      console.warn('[sitemap] Fallback to static production channel list:', err?.message);
    }
  }

  // Deduplicate fallback list just in case
  const seen = new Set<string>();
  const fallback: SitemapChannelEntry[] = [];
  for (const ch of PRODUCTION_CHANNELS_FALLBACK) {
    const normalized = ch.channel.startsWith('@') ? ch.channel : `@${ch.channel}`;
    const lowerKey = normalized.toLowerCase();
    if (!seen.has(lowerKey)) {
      seen.add(lowerKey);
      fallback.push({ channel: normalized, channel_name: ch.channel_name });
    }
  }
  return fallback;
}

/**
 * Obtiene las emisiones medidas con marcas/PNTs para incluirlas en el sitemap (/brands/:stream_key).
 */
async function getSitemapBrandStreams(): Promise<Array<{ stream_key: string; lastmod?: string }>> {
  const cached = getCachedResponse<Array<{ stream_key: string; lastmod?: string }>>('sitemap:brand-streams');
  if (cached) {
    return cached;
  }

  const pool = getPool();
  if (!pool) {
    return [];
  }

  try {
    const res = await listMeasuredBrandStreams();
    const seen = new Set<string>();
    const items: Array<{ stream_key: string; lastmod?: string }> = [];

    for (const s of res?.streams || []) {
      const key = String(s.stream_key || s.video_id || '').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const rawDate = s.analyzed_at || s.scrape_date || s.start_date;
      let lastmod: string | undefined;
      if (rawDate) {
        const parsed = new Date(rawDate);
        if (!Number.isNaN(parsed.getTime())) {
          lastmod = parsed.toISOString().split('T')[0];
        }
      }

      items.push({ stream_key: key, lastmod });
    }

    setCachedResponse('sitemap:brand-streams', items, 300_000);
    return items;
  } catch (err: any) {
    console.warn('[sitemap] Skipping measured brand streams due to error:', err?.message);
    return [];
  }
}

/**
 * Genera el documento XML completo del sitemap incluyendo las secciones activas,
 * canales monitoreados (/channel/@handle) y auditorías de emisiones medidas (/brands/:stream_key).
 */
export async function generateSitemapXml(baseUrl: string): Promise<string> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const nowIso = new Date().toISOString().split('T')[0];

  const staticSections = [
    { path: '/', changefreq: 'hourly', priority: '1.0' },
    { path: '/brands/ranking', changefreq: 'hourly', priority: '0.9' },
    { path: '/ranking', changefreq: 'always', priority: '0.9' },
    { path: '/channels', changefreq: 'hourly', priority: '0.9' },
    { path: '/contacto', changefreq: 'monthly', priority: '0.6' },
  ];

  const [channels, brandStreams] = await Promise.all([
    getSitemapChannels(),
    getSitemapBrandStreams(),
  ]);

  const urlEntries: string[] = [];
  const seenLocs = new Set<string>();

  const pushUrl = (loc: string, lastmod: string, changefreq: string, priority: string) => {
    if (seenLocs.has(loc)) return;
    seenLocs.add(loc);
    urlEntries.push(`  <url>
    <loc>${escapeXml(loc)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>`);
  };

  // 1. Secciones principales actuales
  for (const section of staticSections) {
    const loc = section.path === '/' ? `${cleanBase}/` : `${cleanBase}${section.path}`;
    pushUrl(loc, nowIso, section.changefreq, section.priority);
  }

  // 2. Páginas individuales de emisiones medidas con marcas (/brands/:stream_key)
  for (const item of brandStreams) {
    const loc = `${cleanBase}/brands/${encodeURIComponent(item.stream_key)}`;
    pushUrl(loc, item.lastmod || nowIso, 'daily', '0.8');
  }

  // 3. Páginas individuales de cada canal (/channel/@handle)
  for (const ch of channels) {
    const handle = ch.channel.startsWith('@') ? ch.channel : `@${ch.channel}`;
    const loc = `${cleanBase}/channel/${encodeURI(handle)}`;
    pushUrl(loc, nowIso, 'hourly', '0.8');
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlEntries.join('\n')}
</urlset>
`;
}

/**
 * Genera el contenido de robots.txt apuntando al sitemap del dominio actual.
 * Importante: NO bloquear /api/ con Disallow, ya que Googlebot (Web Rendering Service)
 * necesita consultar /api/channel, /api/channels y /api/live al renderizar el SPA.
 */
export function generateRobotsTxt(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `User-agent: *
Allow: /
Disallow: /old
Disallow: /v2

Sitemap: ${cleanBase}/sitemap.xml
`;
}

export function escapeHtmlAttrServer(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatDurationBadge(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function buildPrerenderShell(mainHtml: string): string {
  return `<div class="min-h-screen bg-gray-50 text-gray-900">
      <header class="bg-white border-b border-gray-200 px-6 py-4">
        <nav class="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4" aria-label="Navegación principal">
          <a href="/" class="text-xl font-black text-gray-900">${escapeHtmlAttrServer(SITE_NAME)}</a>
          <div class="flex flex-wrap gap-4 text-sm font-medium text-gray-700">
            <a href="/">Emisiones medidas</a>
            <a href="/brands/ranking">Marcas</a>
            <a href="/ranking">Ranking en vivo</a>
            <a href="/channels">Canales</a>
          </div>
        </nav>
      </header>
      <main class="max-w-6xl mx-auto px-4 py-8 space-y-6">
        ${mainHtml}
      </main>
      <footer class="max-w-6xl mx-auto px-4 py-6 border-t border-gray-200 text-center text-xs text-gray-500">
        <a href="/contacto">${escapeHtmlAttrServer(SITE_NAME)} · Contacto</a>
      </footer>
    </div>`;
}

/**
 * Resuelve título, meta description, canonical URL, JSON-LD y HTML prerenderizado
 * para cualquier ruta (/channels, /channel/:id, /streams, /brands, /brands/:key, etc.) tanto en Express como en Vercel.
 */
export async function resolveRouteSeoMeta(
  pathname: string,
  baseUrl?: string
): Promise<RouteSeoData> {
  const cleanPath = ((pathname || '/').split('?')[0].replace(/\/+$/, '') || '/');
  const cleanBase = (baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const canonicalUrl = `${cleanBase}${cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`}`;
  const p = getPool();

  if (cleanPath === '/channels') {
    const title = `${SITE_NAME} - Canales`;
    let rows: any[] = [];
    const cached = getCachedResponse<{ channels?: any[] }>('channels:viewers');
    if (cached?.channels && cached.channels.length > 0) {
      rows = cached.channels;
    } else if (p) {
      try {
        const res = await p.query(
          `SELECT channel_name, channel, description, subs, thumb, tags
           FROM public.channels
           WHERE active::text IN ('1', 'true') AND channel <> '@Radio10am'
           ORDER BY subs DESC NULLS LAST`
        );
        rows = res.rows || [];
      } catch {
        // Fallback to static channels list below
      }
    }
    if (!rows || rows.length === 0) {
      rows = PRODUCTION_CHANNELS_FALLBACK;
    }

    const names = Array.from(
      new Set(
        rows
          .map((c: any) => String(c.channel_name || c.channel || '').trim())
          .filter(Boolean)
      )
    );
    const description =
      names.length > 0
        ? names.join(', ')
        : `Directorio completo de canales de streaming monitoreados en ${SITE_NAME}.`;

    const channelLinksHtml = rows
      .map((c: any) => {
        const handle = String(c.channel || '').startsWith('@')
          ? String(c.channel)
          : `@${c.channel}`;
        const label = escapeHtmlAttrServer(c.channel_name || handle);
        const desc = escapeHtmlAttrServer(
          String(c.description || '').replace(/\s+/g, ' ').trim()
        );
        return `<article class="bg-white rounded-xl p-5 border border-gray-100 shadow-xs">
          <h2 class="text-lg font-bold text-gray-900"><a href="/channel/${encodeURI(handle)}">${label}</a></h2>
          <p class="text-xs text-gray-500">${escapeHtmlAttrServer(handle)}</p>
          ${desc ? `<p class="text-sm text-gray-600 mt-2">${desc}</p>` : ''}
        </article>`;
      })
      .join('');

    const prerenderBody = `<div class="min-h-screen bg-gray-50 text-gray-900">
      <header class="bg-white border-b border-gray-200 px-6 py-4">
        <nav class="max-w-6xl mx-auto flex items-center justify-between">
          <a href="/" class="text-xl font-black text-gray-900">${escapeHtmlAttrServer(SITE_NAME)}</a>
          <div class="flex gap-4 text-sm font-medium text-gray-700">
            <a href="/">Emisiones medidas</a>
            <a href="/brands/ranking">Marcas</a>
            <a href="/ranking">Ranking en vivo</a>
            <a href="/channels">Canales</a>
          </div>
        </nav>
      </header>
      <main class="max-w-6xl mx-auto px-4 py-8 space-y-6">
        <h1 class="text-3xl font-extrabold text-gray-900">Canales de Streaming Monitoreados</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(description)}</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">${channelLinksHtml}</div>
      </main>
    </div>`;

    return {
      title,
      description,
      canonicalUrl,
      prerenderBody,
    };
  }

  if (cleanPath.startsWith('/channel/')) {
    let rawId = cleanPath.replace('/channel/', '');
    try {
      rawId = decodeURIComponent(rawId);
    } catch {
      // Keep as is
    }
    rawId = rawId.trim();

    if (!rawId) {
      return {
        title: `${SITE_NAME} - Canal`,
        canonicalUrl,
      };
    }

    const withAt = rawId.startsWith('@') ? rawId : `@${rawId}`;
    const withoutAt = rawId.startsWith('@') ? rawId.substring(1) : rawId;

    let ch: any = null;
    if (p) {
      try {
        const res = await p.query(
          `SELECT channel, channel_name, description, subs, channel_id, thumb, tags, twitter, type
           FROM public.channels
           WHERE LOWER(channel) = LOWER($1)
              OR LOWER(channel) = LOWER($2)
              OR LOWER(channel_id) = LOWER($3)
              OR LOWER(channel_name) = LOWER($3)
           LIMIT 1`,
          [withAt, withoutAt, rawId]
        );
        ch = res.rows?.[0] || null;
      } catch {
        // Fallback below
      }
    }

    if (!ch) {
      const fb = PRODUCTION_CHANNELS_FALLBACK.find(
        (item) =>
          item.channel.toLowerCase() === withAt.toLowerCase() ||
          item.channel.toLowerCase() === withoutAt.toLowerCase() ||
          (item.channel_name || '').toLowerCase() === rawId.toLowerCase()
      );
      if (fb) {
        ch = {
          channel: fb.channel,
          channel_name: fb.channel_name || withoutAt,
          description: fb.description || '',
          subs: fb.subs || 0,
          channel_id: fb.channel,
          thumb: fb.thumb || '',
          tags: fb.tags || 'stream',
        };
      }
    }

    const label = String(ch?.channel_name || ch?.channel || withoutAt).trim();
    const handle = String(ch?.channel || withAt).trim();

    const emissionTitles: string[] = [];
    if (p && (ch?.channel_id || handle)) {
      try {
        const emissionsRes = await p.query(
          `SELECT DISTINCT ON (video_title) video_title, live, scrape_date
           FROM public.live
           WHERE (channel_id = $1 OR channel_id = $2)
             AND video_title IS NOT NULL
             AND TRIM(video_title) <> ''
           ORDER BY video_title, (live = 'live') DESC, scrape_date DESC
           LIMIT 20`,
          [ch?.channel_id, handle]
        );
        const sortedRows = (emissionsRes.rows || [])
          .filter((r: any) => !isStreamTitleBlocked(r.video_title))
          .sort((a: any, b: any) => {
            const aLive = a.live === 'live' ? 1 : 0;
            const bLive = b.live === 'live' ? 1 : 0;
            if (aLive !== bLive) return bLive - aLive;
            return new Date(b.scrape_date || 0).getTime() - new Date(a.scrape_date || 0).getTime();
          });
        for (const r of sortedRows) {
          if (r.video_title) emissionTitles.push(String(r.video_title));
        }
      } catch {
        // ignore
      }
    }

    const rawDesc = String(ch?.description || '').replace(/\s+/g, ' ').trim();
    const description = buildChannelFixedDescription({
      channelName: label,
      emissionTitles,
    });
    const title = `${SITE_NAME} - ${label}`;
    const ogImage = ch?.thumb && String(ch.thumb).startsWith('http') ? String(ch.thumb) : undefined;

    const schema = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': canonicalUrl,
          url: canonicalUrl,
          name: title,
          description,
          inLanguage: 'es-AR',
          isPartOf: {
            '@type': 'WebSite',
            name: SITE_NAME,
            url: `${cleanBase}/`,
          },
        },
        {
          '@type': 'BroadcastChannel',
          name: label,
          alternateName: handle,
          description,
          url: canonicalUrl,
          ...(ogImage ? { image: ogImage } : {}),
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            {
              '@type': 'ListItem',
              position: 1,
              name: SITE_NAME,
              item: `${cleanBase}/`,
            },
            {
              '@type': 'ListItem',
              position: 2,
              name: 'Canales',
              item: `${cleanBase}/channels`,
            },
            {
              '@type': 'ListItem',
              position: 3,
              name: label,
              item: canonicalUrl,
            },
          ],
        },
      ],
    };

    const jsonLd = `<script id="schema-jsonld" type="application/ld+json">${JSON.stringify(schema)}</script>`;

    const channelData = {
      channel_id: ch?.channel_id || handle,
      channel: handle.startsWith('@') ? handle : `@${handle}`,
      channel_name: label,
      description: rawDesc,
      subs: Number(ch?.subs || 0),
      thumb: ch?.thumb || 'https://yt3.ggpht.com/',
      tags: ch?.tags || 'stream',
      twitter: ch?.twitter || '',
      type: ch?.type || 'normal',
      avg_viewers: 0,
      avg_likes: 0,
    };

    const prerenderBody = `<div class="min-h-screen bg-gray-50 text-gray-900">
      <header class="bg-white border-b border-gray-200 px-6 py-4">
        <nav class="max-w-6xl mx-auto flex items-center justify-between">
          <a href="/" class="text-xl font-black text-gray-900">${escapeHtmlAttrServer(SITE_NAME)}</a>
          <div class="flex gap-4 text-sm font-medium text-gray-700">
            <a href="/">Emisiones medidas</a>
            <a href="/brands/ranking">Marcas</a>
            <a href="/ranking">Ranking en vivo</a>
            <a href="/channels">Canales</a>
          </div>
        </nav>
      </header>
      <main class="max-w-6xl mx-auto px-4 py-8 space-y-6">
        <a href="/" class="inline-flex items-center text-sm font-semibold text-gray-600 hover:text-blue-600">← Volver al Ranking</a>
        <article class="bg-white rounded-xl shadow-xs border border-gray-100 p-6 md:p-8 space-y-4">
          <div class="flex items-center gap-4">
            ${ogImage ? `<img src="${escapeHtmlAttrServer(ogImage)}" alt="${escapeHtmlAttrServer(label)}" class="w-20 h-20 rounded-full object-cover" />` : ''}
            <div>
              <h1 class="text-2xl sm:text-3xl font-extrabold text-gray-900">${escapeHtmlAttrServer(label)}</h1>
              <p class="text-sm text-gray-500">${escapeHtmlAttrServer(handle)}</p>
            </div>
          </div>
          <p class="text-sm text-gray-700 leading-relaxed">${escapeHtmlAttrServer(description)}</p>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2">
            <div class="bg-gray-50 rounded-xl p-4 border border-gray-100">
              <div class="text-xs text-gray-500">Suscriptores</div>
              <div class="text-lg font-extrabold text-gray-900">${Number(ch?.subs || 0).toLocaleString('es-AR')}</div>
            </div>
            <div class="bg-gray-50 rounded-xl p-4 border border-gray-100">
              <div class="text-xs text-gray-500">Categoría</div>
              <div class="text-lg font-extrabold text-gray-900">${escapeHtmlAttrServer(ch?.tags || 'Streaming')}</div>
            </div>
          </div>
        </article>
        <section class="space-y-3">
          <h2 class="text-xl font-bold text-gray-900">Emisiones y estadísticas en tiempo real de ${escapeHtmlAttrServer(label)}</h2>
          <p class="text-sm text-gray-600">Monitoreo minuto a minuto de espectadores concurrentes, picos de audiencia, likes, superchats y comentaristas únicos en el chat en vivo de ${escapeHtmlAttrServer(label)}.</p>
        </section>
      </main>
    </div>`;

    return {
      title,
      description,
      canonicalUrl,
      ogImage,
      jsonLd,
      prerenderBody,
      channelData,
    };
  }

  if (cleanPath === '/streams') {
    const title = `${SITE_NAME} - Streams`;
    let streamRows: any[] = [];
    const cachedStreams = getCachedResponse<{ streams?: any[] }>('api:streams:v5:7bdays:all::engagement');
    if (cachedStreams?.streams && cachedStreams.streams.length > 0) {
      streamRows = cachedStreams.streams.slice(0, 25);
    } else if (p) {
      try {
        const res = await executeQuery(
          `SELECT
             l.video_id,
             l.video_title,
             l.live,
             COALESCE(l.concurrent_viewers, 0)::int AS concurrent_viewers,
             COALESCE(l.old_viewers, l.concurrent_viewers, 0)::int AS max_viewers,
             COALESCE(l.current_likes, l.old_likes, 0)::int AS current_likes,
             l.start_date,
             l.scrape_date,
             c.channel,
             c.channel_name
           FROM public.live l
           JOIN public.channels c ON l.channel_id = c.channel_id
           WHERE c.active::text IN ('1', 'true')
             AND c.channel <> '@Radio10am'
             AND l.scrape_date >= NOW() - INTERVAL '7 days'
             ${getBlockedTitleSqlClause('l.video_title')}
           ORDER BY COALESCE(l.old_viewers, l.concurrent_viewers, 0) DESC, l.scrape_date DESC
           LIMIT 30`
        );
        streamRows = (res.rows || []).filter((r: any) => !isStreamTitleBlocked(r.video_title)).slice(0, 25);
      } catch {
        // Fallback below
      }
    }

    const topSummaryLabels = streamRows
      .slice(0, 8)
      .map((s: any) => `${s.channel_name || s.channel}: "${s.video_title || 'Emisión'}"`)
      .filter(Boolean);
    const description =
      topSummaryLabels.length > 0
        ? `Ranking de emisiones de streaming en Argentina: ${topSummaryLabels.join(' | ')}.`
        : `Ranking completo de emisiones de streaming en Argentina por espectadores pico, promedio de audiencia, likes y actividad en chat en ${SITE_NAME}.`;

    const listHtml =
      streamRows.length > 0
        ? streamRows
            .map((s: any, idx: number) => {
              const chHandle = String(s.channel || '').startsWith('@') ? String(s.channel) : `@${s.channel || ''}`;
              const chName = escapeHtmlAttrServer(s.channel_name || chHandle || 'Canal');
              const vTitle = escapeHtmlAttrServer(s.video_title || 'Emisión de streaming');
              const peak = Number(s.max_viewers || s.concurrent_viewers || 0).toLocaleString('es-AR');
              const likes = Number(s.current_likes || 0).toLocaleString('es-AR');
              return `<article class="bg-white rounded-xl p-4 border border-gray-100 shadow-xs space-y-1">
                <div class="text-xs font-semibold text-gray-500">#${idx + 1} · <a href="/channel/${encodeURI(chHandle)}">${chName}</a></div>
                <h2 class="text-base font-bold text-gray-900">${vTitle}</h2>
                <div class="text-xs text-gray-600">Pico de espectadores: ${peak} · Likes: ${likes}</div>
              </article>`;
            })
            .join('')
        : `<p class="text-sm text-gray-600">Ranking histórico y en vivo de las emisiones de streaming más vistas en Argentina.</p>`;

    const schema = {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      '@id': canonicalUrl,
      url: canonicalUrl,
      name: title,
      description,
      inLanguage: 'es-AR',
    };

    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-2">
        <h1 class="text-3xl font-extrabold text-gray-900">Ranking de Emisiones (Streams)</h1>
        <p class="text-sm text-gray-600">Top emisiones de canales de streaming de Argentina ordenadas por audiencia, likes, mensajes en chat y superchats.</p>
      </div>
      <div class="space-y-3">${listHtml}</div>
    `);

    return {
      title,
      description,
      canonicalUrl,
      jsonLd: `<script id="schema-jsonld" type="application/ld+json">${JSON.stringify(schema)}</script>`,
      prerenderBody,
    };
  }

  if (cleanPath === '/' || cleanPath === '/brands' || cleanPath === '/index.html' || cleanPath === '/home') {
    const homeCanonicalUrl = `${cleanBase}/`;
    const title = `${SITE_NAME} - Brands & Auditoría de Pauta en Streaming`;
    let summary = {
      total_streams: 0,
      total_ads: 0,
      unique_brands_count: 0,
      total_ad_seconds: 0,
      avg_viewers_across_streams: 0,
      top_brands: [] as string[],
    };
    let brandStreams: any[] = [];

    if (p) {
      try {
        const res = await listMeasuredBrandStreams();
        summary = res.summary || summary;
        brandStreams = (res.streams || []).slice(0, 30);
      } catch {
        // Fallback below
      }
    }

    const topBrandsText = summary.top_brands.slice(0, 10).join(', ');
    const description =
      summary.total_streams > 0
        ? `Auditoría de pauta publicitaria y PNTs en streaming argentino: ${summary.total_streams} emisiones medidas, ${summary.total_ads} anuncios detectados y ${summary.unique_brands_count} marcas únicas${topBrandsText ? ` (${topBrandsText})` : ''}.`
        : `StreamingArgy Brands: auditoría automática de PNTs, menciones comerciales, auspicios y audiencia minuto a minuto en canales de streaming de Argentina.`;

    const itemsHtml =
      brandStreams.length > 0
        ? brandStreams
            .map((s: any) => {
              const streamHref = `/brands/${encodeURIComponent(String(s.stream_key || s.video_id || ''))}`;
              const chName = escapeHtmlAttrServer(s.channel_name || s.channel || 'Canal');
              const vTitle = escapeHtmlAttrServer(s.video_title || 'Emisión auditada');
              const brandsList = Array.isArray(s.unique_brands) ? s.unique_brands.slice(0, 8).join(', ') : '';
              return `<article class="bg-white rounded-xl p-4 border border-gray-100 shadow-xs space-y-1.5">
                <div class="text-xs font-semibold text-gray-500">${chName} · ${Number(s.avg_viewers || 0).toLocaleString('es-AR')} espectadores prom. · ${Number(s.ads_count || 0)} anuncios</div>
                <h2 class="text-base font-bold text-gray-900"><a href="${streamHref}">${vTitle}</a></h2>
                ${brandsList ? `<p class="text-xs text-gray-600">Marcas detectadas: ${escapeHtmlAttrServer(brandsList)}</p>` : ''}
              </article>`;
            })
            .join('')
        : `<p class="text-sm text-gray-600">Explorá emisiones auditadas con detección automática de marcas, timestamps exactos y audiencia simultánea.</p>`;

    const schema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      '@id': homeCanonicalUrl,
      url: homeCanonicalUrl,
      name: title,
      description,
      inLanguage: 'es-AR',
    };

    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-2">
        <h1 class="text-3xl font-extrabold text-gray-900">StreamData Brands — Auditoría de Pauta y PNTs</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(description)}</p>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div class="bg-white rounded-xl p-4 border border-gray-100"><div class="text-xs text-gray-500">Emisiones medidas</div><div class="text-xl font-black text-gray-900">${summary.total_streams}</div></div>
        <div class="bg-white rounded-xl p-4 border border-gray-100"><div class="text-xs text-gray-500">Anuncios detectados</div><div class="text-xl font-black text-gray-900">${summary.total_ads}</div></div>
        <div class="bg-white rounded-xl p-4 border border-gray-100"><div class="text-xs text-gray-500">Marcas únicas</div><div class="text-xl font-black text-gray-900">${summary.unique_brands_count}</div></div>
        <div class="bg-white rounded-xl p-4 border border-gray-100"><div class="text-xs text-gray-500">Audiencia promedio</div><div class="text-xl font-black text-gray-900">${Number(summary.avg_viewers_across_streams || 0).toLocaleString('es-AR')}</div></div>
      </div>
      <div class="space-y-3">${itemsHtml}</div>
    `);

    return {
      title,
      description,
      canonicalUrl: homeCanonicalUrl,
      jsonLd: `<script id="schema-jsonld" type="application/ld+json">${JSON.stringify(schema)}</script>`,
      prerenderBody,
    };
  }

  if (cleanPath === '/brands/ranking') {
    const title = `${SITE_NAME} - Ranking de Marcas y PNTs`;
    let rankingSummary = {
      total_brands: 0,
      total_ads: 0,
      total_videos: 0,
      avg_viewers_across_brands: 0,
    };
    let topBrands: any[] = [];

    if (p) {
      try {
        const res = await getBrandsRanking();
        rankingSummary = res.summary || rankingSummary;
        topBrands = (res.brands || []).slice(0, 40);
      } catch {
        // Fallback below
      }
    }

    const description =
      rankingSummary.total_brands > 0
        ? `Ranking de ${rankingSummary.total_brands} marcas y ${rankingSummary.total_ads} PNTs detectados en canales de streaming de Argentina con audiencia concurrente promedio al instante de detección.`
        : `Ranking completo de marcas anunciantes, PNTs y audiencia en tiempo real en emisiones de streaming de Argentina en ${SITE_NAME}.`;

    const itemsHtml =
      topBrands.length > 0
        ? topBrands
            .map((b: any, idx: number) => {
              const name = escapeHtmlAttrServer(b.brand || 'Marca');
              const avgV = Number(b.avg_viewers || 0).toLocaleString('es-AR');
              const adsCount = Number(b.ads_count || 0);
              return `<article class="bg-white rounded-xl p-4 border border-gray-200 flex items-center justify-between gap-3">
                <div><strong>#${idx + 1} ${name}</strong> · ${adsCount} anuncios en ${Number(b.videos_count || 0)} emisiones</div>
                <div class="text-sm font-bold text-blue-700">${avgV} espectadores prom.</div>
              </article>`;
            })
            .join('')
        : `<p class="text-sm text-gray-600">Listado de marcas con PNTs detectados, promedio de espectadores y detalle de cada aparición en video.</p>`;

    const schema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      '@id': canonicalUrl,
      url: canonicalUrl,
      name: title,
      description,
      inLanguage: 'es-AR',
    };

    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-2">
        <h1 class="text-3xl font-extrabold text-gray-900">Ranking de Marcas y PNTs Detectados</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(description)}</p>
      </div>
      <div class="space-y-2.5">${itemsHtml}</div>
    `);

    return {
      title,
      description,
      canonicalUrl,
      jsonLd: `<script id="schema-jsonld" type="application/ld+json">${JSON.stringify(schema)}</script>`,
      prerenderBody,
    };
  }

  if (cleanPath.startsWith('/brands/')) {
    let rawKey = cleanPath.slice('/brands/'.length);
    try {
      rawKey = decodeURIComponent(rawKey);
    } catch {
      // Keep raw
    }
    rawKey = rawKey.trim();

    let detail: any = null;
    if (p && rawKey) {
      try {
        detail = await getBrandStreamDetail(rawKey);
      } catch {
        // Fallback below
      }
    }

    if (detail?.stream) {
      const chName = String(detail.channel?.channel_name || detail.stream.channel_name || 'Canal').trim();
      const chHandle = String(detail.channel?.channel || detail.stream.channel || '').trim();
      const vTitle = String(detail.stream.video_title || 'Emisión auditada').trim();
      const ads = Array.isArray(detail.ads_analysis?.ads) ? detail.ads_analysis.ads : [];
      const totalAds = Number(detail.ads_analysis?.total_ads ?? ads.length);
      const avgViewers = Number(detail.stream.avg_viewers || detail.stream.concurrent_viewers || 0);
      const peakViewers = Number(detail.stream.max_users || avgViewers || 0);
      const uniqueBrands = Array.isArray(detail.ads_analysis?.unique_brands) ? detail.ads_analysis.unique_brands : [];
      const ogImage =
        detail.channel?.thumb && String(detail.channel.thumb).startsWith('http')
          ? String(detail.channel.thumb)
          : undefined;

      const title = `${SITE_NAME} - Brands · ${chName}: ${vTitle}`;
      const description = `Auditoría de ${totalAds} anuncios y PNTs en "${vTitle}" (${chName}) con promedio de ${avgViewers.toLocaleString('es-AR')} espectadores${
        uniqueBrands.length > 0 ? `. Marcas: ${uniqueBrands.slice(0, 12).join(', ')}` : ''
      }.`;

      const adsHtml =
        ads.length > 0
          ? ads
              .map((ad: any) => {
                const ts = formatDurationBadge(Number(ad.start_sec || 0));
                const brand = escapeHtmlAttrServer(ad.brand || 'Marca');
                const adType = escapeHtmlAttrServer(ad.ad_type || 'PNT');
                const category = escapeHtmlAttrServer(ad.category || '');
                const excerpt = escapeHtmlAttrServer(ad.excerpt || '');
                return `<article class="bg-white rounded-xl p-4 border border-gray-200 space-y-1">
                  <div class="text-sm font-bold text-gray-900">[${ts}] ${brand} · ${adType}${category ? ` · ${category}` : ''} (~${Number(ad.duration_sec || 0)}s)</div>
                  ${excerpt ? `<p class="text-xs text-gray-700 italic">“${excerpt}”</p>` : ''}
                </article>`;
              })
              .join('')
          : `<p class="text-sm text-gray-600">No se registraron anuncios detectados para esta emisión.</p>`;

      const schema = {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'WebPage',
            '@id': canonicalUrl,
            url: canonicalUrl,
            name: title,
            description,
            inLanguage: 'es-AR',
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: SITE_NAME, item: `${cleanBase}/` },
              { '@type': 'ListItem', position: 2, name: 'Brands', item: `${cleanBase}/brands` },
              { '@type': 'ListItem', position: 3, name: `${chName}: ${vTitle}`, item: canonicalUrl },
            ],
          },
        ],
      };

      const chLinkHandle = chHandle.startsWith('@') ? chHandle : `@${chHandle}`;
      const prerenderBody = buildPrerenderShell(`
        <div><a href="/brands" class="text-sm font-semibold text-gray-600">← Volver a Brands</a></div>
        <article class="bg-white rounded-xl p-6 border border-gray-100 space-y-3">
          <div class="text-sm font-bold text-gray-700">${chHandle ? `<a href="/channel/${encodeURI(chLinkHandle)}">${escapeHtmlAttrServer(chName)}</a>` : escapeHtmlAttrServer(chName)}</div>
          <h1 class="text-2xl sm:text-3xl font-extrabold text-gray-900">${escapeHtmlAttrServer(vTitle)}</h1>
          <div class="text-xs sm:text-sm text-gray-600">Anuncios detectados: ${totalAds} · Marcas únicas: ${uniqueBrands.length} · Espectadores prom.: ${avgViewers.toLocaleString('es-AR')} · Pico: ${peakViewers.toLocaleString('es-AR')}</div>
        </article>
        <section class="space-y-3">
          <h2 class="text-xl font-bold text-gray-900">Anuncios y PNTs detectados (${totalAds})</h2>
          ${adsHtml}
        </section>
      `);

      return {
        title,
        description,
        canonicalUrl,
        ogImage,
        jsonLd: `<script id="schema-jsonld" type="application/ld+json">${JSON.stringify(schema)}</script>`,
        prerenderBody,
      };
    }

    const fallbackTitle = `${SITE_NAME} - Brands · Emisión Auditada`;
    const fallbackDesc = `Detalle de auditoría de anuncios, PNTs, menciones y métricas de audiencia en ${SITE_NAME} Brands.`;
    return {
      title: fallbackTitle,
      description: fallbackDesc,
      canonicalUrl,
      prerenderBody: buildPrerenderShell(`
        <div><a href="/brands" class="text-sm font-semibold text-gray-600">← Volver a Brands</a></div>
        <h1 class="text-2xl font-extrabold text-gray-900">Auditoría de Emisión — Brands</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(fallbackDesc)}</p>
      `),
    };
  }

  if (cleanPath === '/superchats') {
    const title = `${SITE_NAME} - Superchats`;
    let totalArs = 0;
    let totalCount = 0;
    let topChannels: any[] = [];
    let topVideos: any[] = [];

    if (p) {
      try {
        const [totalRes, chRes, vidRes] = await Promise.all([
          executeQuery(`
            SELECT COALESCE(SUM(amount), 0)::numeric AS total_ars_all, COUNT(id)::int AS total_superchats_count
            FROM public.superchats
            WHERE (currency = 'ARS' OR currency ILIKE '%ARS%') AND created_at >= '2026-10-01 00:00:00'
          `),
          executeQuery(`
            SELECT c.channel, c.channel_name, SUM(s.amount)::numeric AS total_ars, COUNT(s.id)::int AS superchats_count
            FROM public.superchats s
            JOIN public.live l ON s.video_id = l.video_id
            JOIN public.channels c ON l.channel_id = c.channel_id
            WHERE c.active::text IN ('1', 'true')
              AND COALESCE(c.enable_comments, 1) <> 0
              AND (s.currency = 'ARS' OR s.currency ILIKE '%ARS%')
              AND s.created_at >= '2026-10-01 00:00:00'
              ${getBlockedTitleSqlClause('l.video_title')}
            GROUP BY c.channel, c.channel_name
            ORDER BY total_ars DESC
            LIMIT 15
          `),
          executeQuery(`
            SELECT s.video_id, SUM(s.amount)::numeric AS total_ars, COUNT(s.id)::int AS superchats_count,
                   COALESCE(MAX(l.video_title), 'Transmisión en vivo') AS video_title,
                   COALESCE(MAX(c.channel), '') AS channel,
                   COALESCE(MAX(c.channel_name), 'Canal') AS channel_name
            FROM public.superchats s
            LEFT JOIN public.live l ON s.video_id = l.video_id
            LEFT JOIN public.channels c ON l.channel_id = c.channel_id
            WHERE c.active::text IN ('1', 'true')
              AND COALESCE(c.enable_comments, 1) <> 0
              AND (s.currency = 'ARS' OR s.currency ILIKE '%ARS%')
              AND s.created_at >= '2026-10-01 00:00:00'
              ${getBlockedTitleSqlClause('l.video_title')}
            GROUP BY s.video_id
            ORDER BY total_ars DESC
            LIMIT 15
          `),
        ]);
        totalArs = Number((totalRes as any).rows?.[0]?.total_ars_all || 0);
        totalCount = Number((totalRes as any).rows?.[0]?.total_superchats_count || 0);
        topChannels = (chRes as any).rows || [];
        topVideos = ((vidRes as any).rows || []).filter((r: any) => !isStreamTitleBlocked(r.video_title));
      } catch {
        // Fallback below
      }
    }

    const description =
      totalCount > 0
        ? `Ranking de Superchats (ARS) en streaming argentino: $${Math.round(totalArs).toLocaleString('es-AR')} ARS en ${totalCount.toLocaleString('es-AR')} superchats acumulados.`
        : `Ranking de ingresos por Superchats (ARS) por canal y por emisión en los principales streamings de Argentina.`;

    const channelsHtml = topChannels
      .map((c: any, idx: number) => {
        const handle = String(c.channel || '').startsWith('@') ? String(c.channel) : `@${c.channel || ''}`;
        return `<li class="bg-white rounded-xl p-3.5 border border-gray-100 flex items-center justify-between gap-3">
          <span class="font-bold text-gray-900">#${idx + 1} <a href="/channel/${encodeURI(handle)}">${escapeHtmlAttrServer(c.channel_name || handle)}</a></span>
          <span class="text-sm font-semibold text-amber-700">$${Math.round(Number(c.total_ars || 0)).toLocaleString('es-AR')} ARS (${Number(c.superchats_count || 0)} mensajes)</span>
        </li>`;
      })
      .join('');

    const videosHtml = topVideos
      .map((v: any, idx: number) => {
        return `<li class="bg-white rounded-xl p-3.5 border border-gray-100 space-y-1">
          <div class="text-xs text-gray-500">#${idx + 1} · ${escapeHtmlAttrServer(v.channel_name || v.channel || 'Canal')}</div>
          <div class="font-bold text-gray-900">${escapeHtmlAttrServer(v.video_title || 'Emisión')}</div>
          <div class="text-xs font-semibold text-amber-700">$${Math.round(Number(v.total_ars || 0)).toLocaleString('es-AR')} ARS (${Number(v.superchats_count || 0)} superchats)</div>
        </li>`;
      })
      .join('');

    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-2">
        <h1 class="text-3xl font-extrabold text-gray-900">Ranking de Superchats (ARS)</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(description)}</p>
      </div>
      ${channelsHtml ? `<section class="space-y-3"><h2 class="text-xl font-bold text-gray-900">Top Canales por Superchats</h2><ol class="space-y-2">${channelsHtml}</ol></section>` : ''}
      ${videosHtml ? `<section class="space-y-3"><h2 class="text-xl font-bold text-gray-900">Top Emisiones por Superchats</h2><ol class="space-y-2">${videosHtml}</ol></section>` : ''}
    `);

    return {
      title,
      description,
      canonicalUrl,
      prerenderBody,
    };
  }

  if (cleanPath === '/usuarios' || cleanPath === '/comentaristas' || cleanPath === '/bots') {
    const title = `${SITE_NAME} - Usuarios y Bots`;
    const cachedUsers = getCachedResponse<{
      total_comments?: number;
      unique_commentators?: number;
      multi_channel_users_count?: number;
      suspected_bots_count?: number;
      cross_channel_commentators?: any[];
    }>('top-commentators:global:v2:20');

    const totalComments = Number(cachedUsers?.total_comments || 0);
    const uniqueUsers = Number(cachedUsers?.unique_commentators || 0);
    const multiChannel = Number(cachedUsers?.multi_channel_users_count || 0);
    const description =
      uniqueUsers > 0
        ? `Análisis de comunidad y bots en el chat en vivo de streamings argentinos: ${uniqueUsers.toLocaleString('es-AR')} usuarios únicos, ${totalComments.toLocaleString('es-AR')} mensajes y ${multiChannel.toLocaleString('es-AR')} comentaristas multicanal.`
        : `Análisis de comentaristas activos en múltiples canales de streaming de Argentina, detección de actividad coordinada y patrones de bots en el chat en vivo.`;

    const usersHtml = Array.isArray(cachedUsers?.cross_channel_commentators)
      ? cachedUsers.cross_channel_commentators
          .slice(0, 15)
          .map(
            (u: any) => `<li class="bg-white rounded-xl p-3 border border-gray-100 text-sm">
              <strong>${escapeHtmlAttrServer(u.author_name || u.author || 'Usuario')}</strong> · ${Number(u.total_comments || 0).toLocaleString('es-AR')} mensajes en ${Number(u.channels_count || 0)} canales
            </li>`
          )
          .join('')
      : '';

    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-2">
        <h1 class="text-3xl font-extrabold text-gray-900">Análisis de Usuarios, Comentaristas y Bots</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(description)}</p>
      </div>
      ${usersHtml ? `<ul class="space-y-2">${usersHtml}</ul>` : ''}
    `);

    return {
      title,
      description,
      canonicalUrl,
      prerenderBody,
    };
  }

  if (cleanPath === '/face-off' || cleanPath.startsWith('/face-off/')) {
    const title = `${SITE_NAME} - Face-Off`;
    const channels = await getSitemapChannels().catch(() => PRODUCTION_CHANNELS_FALLBACK);
    const sampleNames = channels.slice(0, 12).map((c) => c.channel_name || c.channel).join(', ');
    const description = `Comparación cara a cara de audiencia en vivo, suscriptores, likes y métricas históricas entre canales de streaming de Argentina${
      sampleNames ? ` (${sampleNames})` : ''
    }.`;

    const channelLinks = channels
      .slice(0, 25)
      .map((c) => {
        const handle = c.channel.startsWith('@') ? c.channel : `@${c.channel}`;
        return `<a href="/channel/${encodeURI(handle)}" class="inline-block bg-white border border-gray-200 rounded-lg px-3 py-1.5 text-sm font-medium text-gray-800">${escapeHtmlAttrServer(c.channel_name || handle)}</a>`;
      })
      .join(' ');

    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-2">
        <h1 class="text-3xl font-extrabold text-gray-900">Face-Off — Comparativa de Canales</h1>
        <p class="text-sm text-gray-600">${escapeHtmlAttrServer(description)}</p>
      </div>
      <div class="flex flex-wrap gap-2">${channelLinks}</div>
    `);

    return {
      title,
      description,
      canonicalUrl,
      prerenderBody,
    };
  }

  if (cleanPath === '/contacto' || cleanPath === '/contact') {
    const title = `${SITE_NAME} - Contacto`;
    const description = `Contactate con el equipo de ${SITE_NAME} para consultas comerciales, auditorías de marcas, reportes de audiencia y métricas de streaming en Argentina.`;
    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-3">
        <h1 class="text-3xl font-extrabold text-gray-900">Contacto — ${escapeHtmlAttrServer(SITE_NAME)}</h1>
        <p class="text-sm text-gray-700">${escapeHtmlAttrServer(description)}</p>
      </div>
    `);

    return {
      title,
      description,
      canonicalUrl,
      prerenderBody,
    };
  }

  if (cleanPath === '/ranking') {
    const title = `${SITE_NAME} - Ranking en vivo de streamings`;
    const description = `Ranking en vivo, métricas de audiencia concurrente en tiempo real, likes, superchats y estadísticas de canales de streaming de Argentina.`;
    const prerenderBody = buildPrerenderShell(`
      <div class="space-y-3">
        <h1 class="text-3xl font-extrabold text-gray-900">Ranking En Vivo — ${escapeHtmlAttrServer(SITE_NAME)}</h1>
        <p class="text-sm text-gray-700">${escapeHtmlAttrServer(description)}</p>
      </div>
    `);

    return {
      title,
      description,
      canonicalUrl,
      prerenderBody,
    };
  }

  return {
    canonicalUrl,
  };
}

export function applySeoToHtml(html: string, seo: RouteSeoData): string {
  let out = html;

  if (seo.title) {
    const escapedTitle = escapeHtmlAttrServer(seo.title);
    out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapedTitle}</title>`);
    out = out.replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:title" content="${escapedTitle}" />`
    );
    out = out.replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:title" content="${escapedTitle}" />`
    );
  }

  if (seo.description) {
    const escapedDesc = escapeHtmlAttrServer(seo.description);
    out = out.replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="description" content="${escapedDesc}" />`
    );
    out = out.replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:description" content="${escapedDesc}" />`
    );
    out = out.replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:description" content="${escapedDesc}" />`
    );
  }

  if (seo.ogImage) {
    const escapedImg = escapeHtmlAttrServer(seo.ogImage);
    out = out.replace(
      /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:image" content="${escapedImg}" />`
    );
    out = out.replace(
      /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:image" content="${escapedImg}" />`
    );
  }

  if (seo.canonicalUrl) {
    const escapedCanonical = escapeHtmlAttrServer(seo.canonicalUrl);
    const isLockedOrigin = Boolean(resolveProductionBaseUrl());
    const canonicalTag = isLockedOrigin
      ? `<link rel="canonical" href="${escapedCanonical}" data-canonical-origin="locked" />`
      : `<link rel="canonical" href="${escapedCanonical}" />`;
    const ogUrlTag = `<meta property="og:url" content="${escapedCanonical}" />`;

    if (/<link\b[^>]*\brel=["']canonical["'][^>]*>/i.test(out)) {
      out = out.replace(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i, () => canonicalTag);
    } else {
      out = out.replace('</head>', () => `    ${canonicalTag}\n  </head>`);
    }

    if (/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i.test(out)) {
      out = out.replace(/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i, () => ogUrlTag);
    } else {
      out = out.replace('</head>', () => `    ${ogUrlTag}\n  </head>`);
    }
  }

  // Ensure explicit index, follow robots tag is present
  const robotsTag = `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />`;
  if (!/<meta\s+name="robots"/i.test(out)) {
    out = out.replace('</head>', () => `    ${robotsTag}\n  </head>`);
  }

  if (seo.jsonLd) {
    if (out.includes('id="schema-jsonld"')) {
      out = out.replace(
        /<script id="schema-jsonld" type="application\/ld\+json">[\s\S]*?<\/script>/i,
        () => seo.jsonLd!
      );
    } else {
      out = out.replace('</head>', () => `    ${seo.jsonLd}\n  </head>`);
    }
  }

  if (seo.channelData) {
    const safeJson = JSON.stringify(seo.channelData).replace(/</g, '\\u003c');
    const channelScript = `<script id="prerender-channel" type="application/json">${safeJson}</script>`;
    if (out.includes('id="prerender-channel"')) {
      out = out.replace(
        /<script id="prerender-channel" type="application\/json">[\s\S]*?<\/script>/i,
        () => channelScript
      );
    } else {
      out = out.replace('</head>', () => `    ${channelScript}\n  </head>`);
    }
  }

  if (seo.prerenderBody) {
    if (out.includes('<!--PRERENDER_START-->')) {
      out = out.replace(
        /<div id="root">[\s\S]*?<!--PRERENDER_END--><\/div>/,
        () => `<div id="root"><!--PRERENDER_START-->${seo.prerenderBody}<!--PRERENDER_END--></div>`
      );
    } else {
      out = out.replace(
        /<div id="root"><\/div>/,
        () => `<div id="root"><!--PRERENDER_START-->${seo.prerenderBody}<!--PRERENDER_END--></div>`
      );
    }
  }

  return out;
}

