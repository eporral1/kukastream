import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import React from 'react';
import { renderToString } from 'react-dom/server';
import App, { InitialPrerenderData } from '../src/App.tsx';
import { CHANNELS } from '../src/data/mockData.ts';
import { SITE_NAME } from '../src/config/site.ts';
import { formatArgentinaTime, isOctober2026OrLater } from '../src/utils/dateFilter.ts';
import { getPool, executeQuery, resetPool } from '../src/utils/serverDb.ts';
import { isStreamTitleBlocked } from '../src/config/streamFilters.ts';
import { resolveProductionBaseUrl } from '../src/utils/sitemap.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OCT_2026_CUTOFF = '2026-10-01 00:00:00';

async function fetchPrerenderData(): Promise<InitialPrerenderData> {
  // 1. Try direct PostgreSQL connection during Vercel build if env vars are available
  const pool = getPool();
  if (pool) {
    try {
      const liveQuery = `
        SELECT 
          l.video_id, l.channel_id, l.concurrent_viewers, l.old_viewers,
          l.current_likes, l.old_likes, l.scrape_date, l.start_date, l.live,
          COALESCE(NULLIF(l.video_title, ''), m_meta.video_title, 'Transmisión en vivo') AS video_title,
          c.channel, c.channel_name, c.description, c.subs, c.thumb, c.tags, c.twitter, c.type,
          COALESCE(m_meta.comments_count, 0)::int AS comments_count,
          COALESCE(v_max.max_viewers, l.concurrent_viewers, 0)::int AS max_viewers,
          COALESCE(sc.superchats_total, 0)::numeric AS superchats_total,
          COALESCE(sc.superchats_count, 0)::int AS superchats_count
        FROM public.live l
        JOIN public.channels c ON l.channel_id = c.channel_id
        LEFT JOIN LATERAL (
          SELECT m.video_title, COALESCE(m.comments_count, 0) AS comments_count
          FROM public.minute m
          WHERE m.video_id = l.video_id AND m.scrape_date >= '${OCT_2026_CUTOFF}'
          ORDER BY m.scrape_date DESC, m.id DESC
          LIMIT 1
        ) m_meta ON true
        LEFT JOIN LATERAL (
          SELECT MAX(m2.concurrent_viewers) AS max_viewers
          FROM public.minute m2
          WHERE m2.video_id = l.video_id AND m2.scrape_date >= '${OCT_2026_CUTOFF}'
        ) v_max ON true
        LEFT JOIN LATERAL (
          SELECT 
            SUM(CASE WHEN s.currency = 'ARS' OR UPPER(s.currency) LIKE '%ARS%' THEN s.amount ELSE 0 END) AS superchats_total,
            COUNT(s.id) AS superchats_count
          FROM public.superchats s
          WHERE s.video_id = l.video_id AND s.created_at >= '${OCT_2026_CUTOFF}'
        ) sc ON true
        WHERE l.live = 'live'
          AND l.concurrent_viewers > 0
          AND (l.scrape_date >= '${OCT_2026_CUTOFF}' OR l.start_date >= '${OCT_2026_CUTOFF}')
          AND c.active::text IN ('1', 'true')
          AND c.channel <> '@Radio10am'
        ORDER BY l.concurrent_viewers DESC
        LIMIT 30;
      `;

      const recentQuery = `
        SELECT 
          l.video_id, l.channel_id, l.concurrent_viewers, l.old_viewers,
          l.current_likes, l.old_likes, l.scrape_date, l.start_date, l.live,
          COALESCE(NULLIF(l.video_title, ''), 'Emisión finalizada') AS video_title,
          c.channel, c.channel_name, c.description, c.subs, c.thumb, c.tags, c.twitter, c.type,
          COALESCE(l.old_viewers, l.concurrent_viewers, 0)::int AS max_viewers,
          0::int AS comments_count,
          0::numeric AS superchats_total
        FROM public.live l
        JOIN public.channels c ON l.channel_id = c.channel_id
        WHERE l.live <> 'live'
          AND l.scrape_date >= NOW() - INTERVAL '24 hours'
          AND l.scrape_date >= '${OCT_2026_CUTOFF}'
          AND c.active::text IN ('1', 'true')
          AND c.channel <> '@Radio10am'
        ORDER BY l.scrape_date DESC
        LIMIT 12;
      `;

      const channelsQuery = `
        SELECT channel, channel_name, description, subs, channel_id, thumb, tags, twitter, active, type,
               0::int AS avg_viewers, 0::int AS avg_likes
        FROM public.channels
        WHERE active::text IN ('1', 'true') AND channel <> '@Radio10am'
        ORDER BY subs DESC NULLS LAST;
      `;

      const liveRes: any = await executeQuery(liveQuery).catch(() => ({ rows: [] }));
      const recentRes: any = await executeQuery(recentQuery).catch(() => ({ rows: [] }));
      const chRes: any = await executeQuery(channelsQuery).catch(() => ({ rows: [] }));

      resetPool();

      const streams = (liveRes.rows || []).filter(
        (s: any) =>
          !isStreamTitleBlocked(s.video_title) &&
          (isOctober2026OrLater(s.scrape_date) || isOctober2026OrLater(s.start_date))
      );
      const recentStreams = (recentRes.rows || []).filter(
        (s: any) =>
          !isStreamTitleBlocked(s.video_title) &&
          (isOctober2026OrLater(s.scrape_date) || isOctober2026OrLater(s.start_date))
      );
      const channelsList = chRes.rows && chRes.rows.length > 0 ? chRes.rows : [];

      const allDates = [...streams, ...recentStreams].map((s: any) => s.scrape_date).filter(Boolean);
      const lastUpdate = allDates.length > 0 ? formatArgentinaTime(allDates.sort().reverse()[0]) : 'En vivo';

      if (streams.length > 0 || recentStreams.length > 0 || channelsList.length > 0) {
        console.log(`[prerender] Loaded ${streams.length} live streams, ${recentStreams.length} recent streams, ${channelsList.length} channels from PostgreSQL.`);
        return {
          streams,
          recentStreams,
          channelsList,
          lastUpdate,
          isPrerendered: true,
        };
      }
    } catch (err: any) {
      console.warn('[prerender] Direct PostgreSQL query skipped:', err?.message);
      resetPool();
    }
  }

  // 2. Try local running server on port 3000 if available
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    const [liveRes, chRes] = await Promise.all([
      fetch('http://localhost:3000/api/live?tag=all', {
        headers: { 'X-App-Client': 'streamingargy' },
        signal: controller.signal,
      }),
      fetch('http://localhost:3000/api/channels', {
        headers: { 'X-App-Client': 'streamingargy' },
        signal: controller.signal,
      }),
    ]);
    clearTimeout(timeout);

    if (liveRes.ok || chRes.ok) {
      const liveData: any = liveRes.ok ? await liveRes.json() : null;
      const chData: any = chRes.ok ? await chRes.json() : null;
      const streams = (Array.isArray(liveData?.streams) ? liveData.streams : []).filter(
        (s: any) => !isStreamTitleBlocked(s.video_title)
      );
      const recentStreams = (Array.isArray(liveData?.recent_streams) ? liveData.recent_streams : []).filter(
        (s: any) => !isStreamTitleBlocked(s.video_title)
      );
      const channelsList = Array.isArray(chData?.channels) && chData.channels.length > 0 ? chData.channels : [];
      const allDates = [...streams, ...recentStreams].map((s: any) => s.scrape_date).filter(Boolean);
      const lastUpdate = allDates.length > 0 ? formatArgentinaTime(allDates.sort().reverse()[0]) : 'En vivo';

      console.log(`[prerender] Loaded ${streams.length} live streams, ${recentStreams.length} recent streams, ${channelsList.length} channels from local API.`);
      return {
        streams,
        recentStreams,
        channelsList,
        lastUpdate,
        isPrerendered: true,
      };
    }
  } catch {
    // Local API not running during isolated build
  }

  console.log('[prerender] Using empty initial state fallback for prerender.');
  return {
    streams: [],
    recentStreams: [],
    channelsList: [],
    lastUpdate: 'En vivo',
    isPrerendered: false,
  };
}

function buildJsonLd(data: InitialPrerenderData, productionBaseUrl: string | null): string {
  const channels = data.channelsList && data.channelsList.length > 0 ? data.channelsList : CHANNELS;
  const homeUrl = productionBaseUrl ? `${productionBaseUrl}/` : undefined;
  const schema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        ...(homeUrl ? { '@id': homeUrl, url: homeUrl } : {}),
        name: SITE_NAME,
        alternateName: 'StreamingArgy Argentina',
        description:
          'Ranking en vivo, métricas de audiencia en tiempo real, superchats y estadísticas de canales de streaming en Argentina.',
        inLanguage: 'es-AR',
      },
      {
        '@type': 'WebApplication',
        name: `${SITE_NAME} - Ranking de Streaming en Vivo`,
        applicationCategory: 'EntertainmentApplication',
        operatingSystem: 'All',
        description:
          'Monitoreo continuo de espectadores concurrentes, likes, mensajes por emisión y recaudación en superchats (ARS) de los principales canales de streaming de Argentina.',
      },
      {
        '@type': 'ItemList',
        name: 'Canales de Streaming Monitoreados en Argentina',
        itemListElement: channels.slice(0, 25).map((ch, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: ch.channel_name,
          url: `/channel/${ch.channel}`,
        })),
      },
    ],
  };

  return `<script id="schema-jsonld" type="application/ld+json">${JSON.stringify(schema)}</script>`;
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildHomeMetaDescription(data: InitialPrerenderData): string {
  const channelsList = data.channelsList && data.channelsList.length > 0 ? data.channelsList : [];
  const visibleChannelNames = Array.from(
    new Set(
      channelsList
        .map((c) => (c.channel_name || c.channel || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 12);

  const base = `${SITE_NAME}: auditoría automática de PNTs, spots, menciones comerciales y audiencia concurrente en canales de streaming de Argentina.`;
  return visibleChannelNames.length > 0
    ? `${base} Canales monitoreados: ${visibleChannelNames.join(', ')}.`
    : base;
}

function injectPrerenderIntoHtml(
  rawHtml: string,
  appHtml: string,
  jsonLdTag: string,
  metaDescription: string,
  productionBaseUrl: string | null
): string {
  let html = rawHtml;

  // 0. If GA_ID is provided in environment (e.g. Vercel GA_ID), replace G-XXXXXXXXXX placeholder in <head>
  const envGaId = process.env.GA_ID || process.env.VITE_GA_ID || process.env.GA_MEASUREMENT_ID;
  if (envGaId && envGaId !== 'G-XXXXXXXXXX') {
    html = html.replace(/G-XXXXXXXXXX/g, envGaId.trim());
  }

  // 0b. Update meta description, og:description, and twitter:description with visible channels and emissions
  const escapedDesc = escapeHtmlAttr(metaDescription);
  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="description" content="${escapedDesc}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:description" content="${escapedDesc}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="twitter:description" content="${escapedDesc}" />`
  );

  // 0c. Inject Home <link rel="canonical"> & <meta property="og:url"> when a production base URL is known
  if (productionBaseUrl) {
    const homeCanonical = `${escapeHtmlAttr(productionBaseUrl)}/`;
    const canonicalTag = `<link rel="canonical" href="${homeCanonical}" data-canonical-origin="locked" />`;
    const ogUrlTag = `<meta property="og:url" content="${homeCanonical}" />`;

    if (/<link\b[^>]*\brel=["']canonical["'][^>]*>/i.test(html)) {
      html = html.replace(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i, canonicalTag);
    } else {
      html = html.replace('</head>', `    ${canonicalTag}\n  </head>`);
    }

    if (/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i.test(html)) {
      html = html.replace(/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i, ogUrlTag);
    } else {
      html = html.replace('</head>', `    ${ogUrlTag}\n  </head>`);
    }
  }

  // Ensure explicit index, follow robots tag is present
  const robotsTag = `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />`;
  if (!/<meta\s+name="robots"/i.test(html)) {
    html = html.replace('</head>', `    ${robotsTag}\n  </head>`);
  }

  // 1. Inject or update JSON-LD in <head>
  if (html.includes('id="schema-jsonld"')) {
    html = html.replace(/<script id="schema-jsonld" type="application\/ld\+json">[\s\S]*?<\/script>/, jsonLdTag);
  } else {
    html = html.replace('</head>', `    ${jsonLdTag}\n  </head>`);
  }

  // 2. Remove any exposed prerender-data script if present
  html = html.replace(/\s*<script id="prerender-data">[\s\S]*?<\/script>/g, '');

  // 3. Inject prerendered HTML into <div id="root">...</div>
  if (html.includes('<!--PRERENDER_START-->')) {
    html = html.replace(
      /<div id="root">[\s\S]*?<!--PRERENDER_END--><\/div>/,
      `<div id="root"><!--PRERENDER_START-->${appHtml}<!--PRERENDER_END--></div>`
    );
  } else {
    html = html.replace(
      /<div id="root"><\/div>/,
      `<div id="root"><!--PRERENDER_START-->${appHtml}<!--PRERENDER_END--></div>`
    );
  }

  return html;
}

async function runPrerender() {
  const initialData = await fetchPrerenderData();
  const productionBaseUrl = resolveProductionBaseUrl();
  const appHtml = renderToString(<App initialData={initialData} />);
  const jsonLdTag = buildJsonLd(initialData, productionBaseUrl);
  const metaDescription = buildHomeMetaDescription(initialData);

  // Update dist/index.html if built (for Vercel deployment)
  const distIndexPath = path.join(ROOT_DIR, 'dist', 'index.html');
  if (fs.existsSync(distIndexPath)) {
    const distHtml = fs.readFileSync(distIndexPath, 'utf-8');
    const updatedDistHtml = injectPrerenderIntoHtml(
      distHtml,
      appHtml,
      jsonLdTag,
      metaDescription,
      productionBaseUrl
    );
    fs.writeFileSync(distIndexPath, updatedDistHtml, 'utf-8');
    console.log(`[prerender] Successfully injected prerendered Home HTML (${appHtml.length} chars) into dist/index.html`);

    // Save compiled dist/index.html into src/utils/indexHtmlTemplate.ts for Vercel serverless SSR routes
    const templateModulePath = path.join(ROOT_DIR, 'src', 'utils', 'indexHtmlTemplate.ts');
    const templateModuleContent = `// Auto-updated by scripts/prerender.tsx during \`npm run build\`\nexport const INDEX_HTML_TEMPLATE = ${JSON.stringify(updatedDistHtml)};\n`;
    fs.writeFileSync(templateModulePath, templateModuleContent, 'utf-8');
    console.log('[prerender] Updated src/utils/indexHtmlTemplate.ts for serverless SEO routes.');
  }

  // Also update root index.html so initial load in dev/source has prerendered HTML (keep root portable without baking deployment-specific canonical)
  const rootIndexPath = path.join(ROOT_DIR, 'index.html');
  if (fs.existsSync(rootIndexPath)) {
    const rootHtml = fs.readFileSync(rootIndexPath, 'utf-8');
    const rootJsonLdTag = buildJsonLd(initialData, null);
    const updatedRootHtml = injectPrerenderIntoHtml(
      rootHtml,
      appHtml,
      rootJsonLdTag,
      metaDescription,
      null
    );
    fs.writeFileSync(rootIndexPath, updatedRootHtml, 'utf-8');
    console.log(`[prerender] Successfully injected prerendered Home HTML (${appHtml.length} chars) into index.html`);
  }
}

runPrerender().catch((err) => {
  console.error('[prerender] Error during prerender:', err);
  process.exit(0); // Do not fail Vercel build if DB is unreachable
});
