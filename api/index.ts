import type { VercelRequest, VercelResponse } from '@vercel/node';

type ApiHandler = (req: VercelRequest, res: VercelResponse) => Promise<any> | any;
type HandlerLoader = () => Promise<{ default: ApiHandler }>;

const HANDLERS: Record<string, HandlerLoader> = {
  brands: () => import('../src/api/brands.ts'),
  channel: () => import('../src/api/channel.ts'),
  channels: () => import('../src/api/channels.ts'),
  'comments-query': () => import('../src/api/comments-query.ts'),
  comments: () => import('../src/api/comments.ts'),
  contact: () => import('../src/api/contact.ts'),
  'detect-ads': () => import('../src/api/detect-ads.ts'),
  'generate-captions': () => import('../src/api/generate-captions.ts'),
  live: () => import('../src/api/live.ts'),
  status: () => import('../src/api/status.ts'),
  streams: () => import('../src/api/streams.ts'),
  'superchats-ranking': () => import('../src/api/superchats-ranking.ts'),
  'top-commentators': () => import('../src/api/top-commentators.ts'),
  'unique-commentators': () => import('../src/api/unique-commentators.ts'),
  'video-captions': () => import('../src/api/video-captions.ts'),
};

function resolveEndpoint(req: VercelRequest): string {
  const rawQueryEndpoint = req.query?.__endpoint;
  const fromQuery = Array.isArray(rawQueryEndpoint)
    ? rawQueryEndpoint[0]
    : typeof rawQueryEndpoint === 'string'
    ? rawQueryEndpoint
    : '';

  if (fromQuery) {
    return fromQuery.replace(/^\/+|\/+$/g, '').toLowerCase();
  }

  const pathname = String(req.url || '')
    .split('?')[0]
    .replace(/^\/api\/?/, '')
    .replace(/^\/+|\/+$/g, '');

  if (!pathname || pathname === 'index') {
    return 'status';
  }

  const segments = pathname.split('/').filter(Boolean);
  const first = (segments[0] || '').toLowerCase();

  if (first === 'channel' && segments[1] && !req.query.id) {
    req.query.id = decodeURIComponent(segments.slice(1).join('/'));
  } else if (first === 'brands' && segments[1] && !req.query.key) {
    req.query.key = decodeURIComponent(segments.slice(1).join('/'));
  }

  return first;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const endpoint = resolveEndpoint(req);

  if (req.query && '__endpoint' in req.query) {
    delete req.query.__endpoint;
  }

  const loadTarget = HANDLERS[endpoint];
  if (!loadTarget) {
    return res.status(404).json({
      success: false,
      error: `API endpoint '${endpoint}' not found`,
    });
  }

  try {
    const mod = await loadTarget();
    const target = mod?.default;
    if (typeof target !== 'function') {
      return res.status(500).json({
        success: false,
        error: `Handler inválido para '${endpoint}'.`,
      });
    }
    return await target(req, res);
  } catch (err: any) {
    console.error(`[api/index] Endpoint '${endpoint}' failed:`, err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: err?.message || `Error interno en /api/${endpoint}`,
      });
    }
  }
}
