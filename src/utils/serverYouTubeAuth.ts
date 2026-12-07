import crypto from 'crypto';
import vm from 'vm';
import { Innertube, ClientType, Platform } from 'youtubei.js';
import type { WebPoMinter as WebPoMinterType } from 'bgutils-js/webpo';
import { getPool, executeQuery } from './serverDb.ts';

let youtubeJsEvalConfigured = false;

export function ensureYouTubeJsEvaluator(): void {
  if (youtubeJsEvalConfigured) return;
  youtubeJsEvalConfigured = true;
  (Platform.shim as any).eval = async (data: { output?: string }, _env?: any) => {
    const code = String(data?.output || '');
    if (!code) {
      throw new Error('Empty player eval script');
    }
    const wrapped = `(function(){\n${code}\n})()`;
    return vm.runInNewContext(
      wrapped,
      {
        URL,
        URLSearchParams,
        decodeURIComponent,
        encodeURIComponent,
        escape,
        unescape,
        atob,
        btoa,
        TextEncoder,
        TextDecoder,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        Math,
        Date,
        JSON,
        Array,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        Map,
        Set,
        Uint8Array,
        Int8Array,
        Uint16Array,
        Int32Array,
        Error,
        TypeError,
        RangeError,
        Symbol,
        Promise,
      },
      { timeout: 3000 }
    );
  };
}

export type OAuth2ClientID = {
  client_id: string;
  client_secret: string;
};

export type OAuth2Tokens = {
  access_token: string;
  expiry_date: string;
  expires_in?: number;
  refresh_token: string;
  scope?: string;
  token_type?: string;
  client?: OAuth2ClientID;
};

export const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export interface ParsedYouTubeCookies {
  cookieHeader: string;
  cookiesMap: Map<string, string>;
  format: 'header' | 'netscape' | 'json';
  count: number;
}

export type StoredOAuthTokens = OAuth2Tokens;

export interface YouTubeAuthStatus {
  connected: boolean;
  oauth_connected: boolean;
  oauth_expires_at: string | null;
  cookies_connected: boolean;
  cookies_source: 'db' | 'env' | null;
  cookies_count: number;
  has_sapisid: boolean;
}

const SETTING_OAUTH_TOKENS = 'youtube_oauth_tokens';
const SETTING_DEVICE_PENDING = 'youtube_device_pending';
const SETTING_COOKIES = 'youtube_cookies';

let appSettingsInitialized = false;

export async function ensureAppSettingsTable(): Promise<void> {
  if (appSettingsInitialized) return;
  const p = getPool();
  if (!p) return;
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS public.app_settings (
        setting_key VARCHAR(64) PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    appSettingsInitialized = true;
  } catch (err) {
    console.warn('[youtubeAuth] Could not ensure app_settings table:', err);
  }
}

async function readSetting(key: string): Promise<string | null> {
  const p = getPool();
  if (!p) return null;
  await ensureAppSettingsTable();
  try {
    const res: any = await executeQuery(
      `SELECT value_json FROM public.app_settings WHERE setting_key = $1 LIMIT 1`,
      [key]
    );
    if (res.rows?.length > 0 && res.rows[0].value_json) {
      return String(res.rows[0].value_json);
    }
  } catch {
    // ignore read error
  }
  return null;
}

async function writeSetting(key: string, valueJson: string): Promise<void> {
  const p = getPool();
  if (!p) {
    throw new Error('Base de datos no disponible para guardar la sesión de YouTube.');
  }
  await ensureAppSettingsTable();
  await executeQuery(
    `INSERT INTO public.app_settings (setting_key, value_json, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (setting_key)
     DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
    [key, valueJson]
  );
}

async function deleteSetting(key: string): Promise<void> {
  const p = getPool();
  if (!p) return;
  await ensureAppSettingsTable();
  try {
    await executeQuery(`DELETE FROM public.app_settings WHERE setting_key = $1`, [key]);
  } catch {
    // ignore
  }
}

export async function createYouTubeProxyFetch(): Promise<typeof fetch | undefined> {
  const proxyUrl = (process.env.YOUTUBE_PROXY_URL || '').trim();
  if (!proxyUrl) return undefined;
  try {
    const undiciMod: any = await import('undici');
    if (undiciMod?.ProxyAgent) {
      const dispatcher = new undiciMod.ProxyAgent(proxyUrl);
      return ((input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...(init || {}), dispatcher } as any)) as typeof fetch;
    }
  } catch {
    // ignore proxy setup failure
  }
  return undefined;
}

/**
 * Parses YouTube cookies from:
 * - Cookie header string ("SAPISID=...; SID=...;")
 * - Netscape cookies.txt / TSV spreadsheet rows (Domain, Subdomains, Path, Secure, Expiry, Name, Value)
 * - JSON array (Cookie-Editor / EditThisCookie exports)
 * - Optional base64-encoded payload
 */
export function parseYouTubeCookiesInput(rawInput: string): ParsedYouTubeCookies | null {
  let raw = String(rawInput || '').trim();
  if (!raw) return null;

  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  if (!raw) return null;

  if (
    !raw.includes('=') &&
    !raw.includes('\t') &&
    !raw.startsWith('[') &&
    !raw.startsWith('{') &&
    raw.length > 40
  ) {
    try {
      const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
      if (decoded.includes('=') || decoded.includes('\t') || decoded.startsWith('[')) {
        raw = decoded;
      }
    } catch {
      // keep raw
    }
  }

  if (!raw.includes('\n') && raw.includes('\\n')) {
    raw = raw.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
  }
  if (!raw.includes('\t') && raw.includes('\\t')) {
    raw = raw.replace(/\\t/g, '\t');
  }

  const cookiesMap = new Map<string, string>();
  let format: 'header' | 'netscape' | 'json' = 'header';

  const isRelevantDomain = (domain: string) => {
    const d = domain.toLowerCase().trim();
    if (!d) return true;
    return (
      d.includes('youtube.com') ||
      d.includes('google.com') ||
      d.includes('youtu.be') ||
      d.includes('ytimg.com')
    );
  };

  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        format = 'json';
        for (const item of arr) {
          const name = String(item?.name || '').trim();
          const value = String(item?.value ?? '').trim();
          const domain = String(item?.domain || '').trim();
          if (!name || !isRelevantDomain(domain)) continue;
          cookiesMap.set(name, value);
        }
      }
    } catch {
      // fall through
    }
  }

  const looksLikeNetscape =
    raw.includes('# Netscape') ||
    raw.includes('#HttpOnly_') ||
    /^[^\n]*\t[^\n]*\t/m.test(raw) ||
    /(?:TRUE|FALSE)\s+\/[^\s]*\s+(?:TRUE|FALSE)\s+\d{8,}/i.test(raw);

  if (cookiesMap.size === 0 && looksLikeNetscape) {
    format = 'netscape';
    let normalized = raw.replace(/\r\n/g, '\n');
    if (!normalized.includes('\n')) {
      normalized = normalized
        .replace(/(#HttpOnly_)/g, '\n$1')
        .replace(
          /((?:\.[a-z0-9-]+|[a-z0-9.-]+\.)(?:youtube|google|youtu|ytimg)\.(?:com|be)\s+(?:TRUE|FALSE)\s+\/[^\s]*\s+(?:TRUE|FALSE)\s+\d+)/gi,
          '\n$1'
        )
        .replace(
          /\s+([a-z0-9.-]+\.[a-z]{2,}\s+(?:TRUE|FALSE)\s+\/[^\s]*\s+(?:TRUE|FALSE)\s+\d+)/gi,
          '\n$1'
        );
    }

    const lines = normalized.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_')) continue;
      if (/^domain\b/i.test(trimmed) && /\bname\b/i.test(trimmed)) continue;

      const cleanLine = trimmed.startsWith('#HttpOnly_')
        ? trimmed.slice('#HttpOnly_'.length)
        : trimmed;
      const hasTabs = cleanLine.includes('\t');
      const cols = hasTabs ? cleanLine.split('\t') : cleanLine.split(/\s+/);
      if (cols.length >= 7) {
        const domain = cols[0];
        const name = String(cols[5] || '').trim();
        const value = (hasTabs ? cols.slice(6).join('\t') : cols[6] || '').trim();
        if (name && name.toLowerCase() !== 'name' && value && isRelevantDomain(domain)) {
          cookiesMap.set(name, value);
        }
      }
    }
  }

  if (cookiesMap.size === 0) {
    format = 'header';
    const stripped = raw.replace(/^cookie:\s*/i, '').replace(/[\r\n]+/g, '; ');
    for (const part of stripped.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      if (name && value) cookiesMap.set(name, value);
    }
  }

  if (cookiesMap.size === 0) return null;

  const cookieHeader = Array.from(cookiesMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    cookieHeader,
    cookiesMap,
    format,
    count: cookiesMap.size,
  };
}

export function buildYouTubeAuthHeaders(
  parsed: ParsedYouTubeCookies,
  videoId: string
): Record<string, string> {
  const origin = 'https://www.youtube.com';
  const headers: Record<string, string> = {
    Cookie: parsed.cookieHeader,
    Origin: origin,
    Referer: `${origin}/watch?v=${encodeURIComponent(videoId)}`,
    'X-Origin': origin,
    'X-Goog-AuthUser': '0',
    'User-Agent': DESKTOP_CHROME_UA,
  };

  const ts = Math.floor(Date.now() / 1000);
  const makeToken = (scheme: string, secret: string) => {
    const hash = crypto.createHash('sha1').update(`${ts} ${secret} ${origin}`).digest('hex');
    return `${scheme} ${ts}_${hash}`;
  };

  const authParts: string[] = [];
  const sapisid = parsed.cookiesMap.get('SAPISID') || parsed.cookiesMap.get('__Secure-3PAPISID');
  if (sapisid) authParts.push(makeToken('SAPISIDHASH', sapisid));
  const sapisid1p = parsed.cookiesMap.get('__Secure-1PAPISID');
  if (sapisid1p) authParts.push(makeToken('SAPISID1PHASH', sapisid1p));
  const sapisid3p = parsed.cookiesMap.get('__Secure-3PAPISID') || sapisid;
  if (sapisid3p) authParts.push(makeToken('SAPISID3PHASH', sapisid3p));

  if (authParts.length > 0) {
    headers.Authorization = authParts.join(' ');
  }

  return headers;
}

export async function getEffectiveYouTubeCookies(): Promise<{
  parsed: ParsedYouTubeCookies | null;
  source: 'db' | 'env' | null;
  rawError?: string;
}> {
  const dbRaw = await readSetting(SETTING_COOKIES);
  if (dbRaw) {
    try {
      const obj = JSON.parse(dbRaw);
      const rawStr = typeof obj?.raw === 'string' ? obj.raw : dbRaw;
      const parsed = parseYouTubeCookiesInput(rawStr);
      if (parsed) return { parsed, source: 'db' };
      return { parsed: null, source: 'db', rawError: 'formato no reconocido' };
    } catch {
      const parsed = parseYouTubeCookiesInput(dbRaw);
      if (parsed) return { parsed, source: 'db' };
    }
  }

  const envRaw = (process.env.YOUTUBE_COOKIES || '').trim();
  if (envRaw) {
    const parsed = parseYouTubeCookiesInput(envRaw);
    if (parsed) return { parsed, source: 'env' };
    return { parsed: null, source: 'env', rawError: 'YOUTUBE_COOKIES presente pero formato no reconocido' };
  }

  return { parsed: null, source: null };
}

export async function saveYouTubeCookies(rawInput: string): Promise<{
  parsed: ParsedYouTubeCookies;
  hasSapisid: boolean;
}> {
  const parsed = parseYouTubeCookiesInput(rawInput);
  if (!parsed) {
    throw new Error(
      'No se reconocieron cookies válidas. Pegá en formato Netscape/tabla, JSON (Cookie-Editor) o header (SAPISID=...; SID=...).'
    );
  }
  const hasSapisid = Boolean(
    parsed.cookiesMap.get('SAPISID') ||
      parsed.cookiesMap.get('__Secure-3PAPISID') ||
      parsed.cookiesMap.get('__Secure-1PAPISID')
  );
  await writeSetting(
    SETTING_COOKIES,
    JSON.stringify({
      raw: parsed.cookieHeader,
      count: parsed.count,
      format: parsed.format,
      saved_at: new Date().toISOString(),
    })
  );
  return { parsed, hasSapisid };
}

export async function saveYouTubeOAuthTokens(tokens: StoredOAuthTokens): Promise<void> {
  await writeSetting(SETTING_OAUTH_TOKENS, JSON.stringify(tokens));
}

export async function getStoredYouTubeOAuthTokens(): Promise<StoredOAuthTokens | null> {
  const raw = await readSetting(SETTING_OAUTH_TOKENS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredOAuthTokens;
    if (!parsed?.access_token || !parsed?.refresh_token) return null;

    const expMs = parsed.expiry_date ? Date.parse(parsed.expiry_date) : 0;
    const needsRefresh = !expMs || Date.now() > expMs - 3 * 60 * 1000;

    if (needsRefresh && parsed.client?.client_id && parsed.client?.client_secret) {
      try {
        const proxyFetch = await createYouTubeProxyFetch();
        const f = proxyFetch || fetch;
        const resp = await f('https://www.youtube.com/o/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: parsed.client.client_id,
            client_secret: parsed.client.client_secret,
            refresh_token: parsed.refresh_token,
            grant_type: 'refresh_token',
          }),
        });
        if (resp.ok) {
          const data: any = await resp.json().catch(() => null);
          if (data?.access_token) {
            const refreshed: StoredOAuthTokens = {
              ...parsed,
              access_token: String(data.access_token),
              expiry_date: new Date(
                Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000
              ).toISOString(),
              token_type: data.token_type || parsed.token_type,
            };
            await saveYouTubeOAuthTokens(refreshed);
            return refreshed;
          }
        }
      } catch (err) {
        console.warn('[youtubeAuth] Failed to refresh OAuth token:', err);
      }
    }

    return parsed;
  } catch {
    return null;
  }
}

export async function startYouTubeDeviceAuth(): Promise<{
  verification_url: string;
  user_code: string;
  device_code: string;
  interval: number;
  expires_in: number;
}> {
  const proxyFetch = await createYouTubeProxyFetch();
  const yt = await Innertube.create({
    retrieve_player: false,
    generate_session_locally: true,
    client_type: ClientType.TV,
    ...(proxyFetch ? { fetch: proxyFetch as any } : {}),
  });

  const clientIdObj = await yt.session.oauth.getClientID();
  yt.session.oauth.client_id = clientIdObj;
  const deviceCodes = await yt.session.oauth.getDeviceAndUserCode();

  await writeSetting(
    SETTING_DEVICE_PENDING,
    JSON.stringify({
      device_code: deviceCodes.device_code,
      user_code: deviceCodes.user_code,
      verification_url: deviceCodes.verification_url,
      interval: deviceCodes.interval,
      expires_at: Date.now() + (Number(deviceCodes.expires_in) || 1800) * 1000,
      client: clientIdObj,
    })
  );

  return {
    verification_url: deviceCodes.verification_url,
    user_code: deviceCodes.user_code,
    device_code: deviceCodes.device_code,
    interval: Number(deviceCodes.interval) || 5,
    expires_in: Number(deviceCodes.expires_in) || 1800,
  };
}

export async function pollYouTubeDeviceAuth(deviceCode: string): Promise<{
  status: 'pending' | 'authorized' | 'expired' | 'denied';
  error?: string;
  auth?: YouTubeAuthStatus;
}> {
  const pendingRaw = await readSetting(SETTING_DEVICE_PENDING);
  if (!pendingRaw) {
    return {
      status: 'expired',
      error: 'No hay una autorización pendiente activa. Generá un código nuevo.',
    };
  }

  let pending: any;
  try {
    pending = JSON.parse(pendingRaw);
  } catch {
    return { status: 'expired', error: 'Estado de autorización inválido.' };
  }

  if (String(pending.device_code || '') !== String(deviceCode || '').trim()) {
    return {
      status: 'expired',
      error: 'El código quedó desactualizado. Generá uno nuevo.',
    };
  }

  if (pending.expires_at && Date.now() > Number(pending.expires_at)) {
    await deleteSetting(SETTING_DEVICE_PENDING);
    return { status: 'expired', error: 'El código venció. Generá uno nuevo.' };
  }

  const client: OAuth2ClientID | undefined = pending.client;
  if (!client?.client_id || !client?.client_secret) {
    return { status: 'expired', error: 'Faltan credenciales de cliente TV OAuth.' };
  }

  const proxyFetch = await createYouTubeProxyFetch();
  const f = proxyFetch || fetch;
  const resp = await f('https://www.youtube.com/o/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: client.client_id,
      client_secret: client.client_secret,
      code: pending.device_code,
      grant_type: 'http://oauth.net/grant_type/device/1.0',
    }),
  });

  const data: any = await resp.json().catch(() => null);
  if (!data) {
    return { status: 'pending' };
  }

  if (data.error) {
    if (data.error === 'authorization_pending' || data.error === 'slow_down') {
      return { status: 'pending' };
    }
    if (data.error === 'access_denied') {
      await deleteSetting(SETTING_DEVICE_PENDING);
      return { status: 'denied', error: 'Acceso denegado en Google.' };
    }
    if (data.error === 'expired_token') {
      await deleteSetting(SETTING_DEVICE_PENDING);
      return { status: 'expired', error: 'El código venció. Generá uno nuevo.' };
    }
    return { status: 'denied', error: String(data.error_description || data.error) };
  }

  if (data.access_token && data.refresh_token) {
    const tokens: StoredOAuthTokens = {
      access_token: String(data.access_token),
      refresh_token: String(data.refresh_token),
      expiry_date: new Date(
        Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000
      ).toISOString(),
      scope: data.scope ? String(data.scope) : undefined,
      token_type: data.token_type ? String(data.token_type) : 'Bearer',
      client,
    };
    await saveYouTubeOAuthTokens(tokens);
    await deleteSetting(SETTING_DEVICE_PENDING);
    return {
      status: 'authorized',
      auth: await getYouTubeAuthStatus(),
    };
  }

  return { status: 'pending' };
}

export async function getYouTubeAuthStatus(): Promise<YouTubeAuthStatus> {
  const [oauthTokens, cookiesInfo] = await Promise.all([
    getStoredYouTubeOAuthTokens(),
    getEffectiveYouTubeCookies(),
  ]);

  const parsedCookies = cookiesInfo.parsed;
  const hasSapisid = Boolean(
    parsedCookies &&
      (parsedCookies.cookiesMap.get('SAPISID') ||
        parsedCookies.cookiesMap.get('__Secure-3PAPISID') ||
        parsedCookies.cookiesMap.get('__Secure-1PAPISID'))
  );

  const oauthConnected = Boolean(oauthTokens?.access_token && oauthTokens?.refresh_token);
  const cookiesConnected = Boolean(parsedCookies && parsedCookies.count > 0);

  return {
    connected: oauthConnected || cookiesConnected,
    oauth_connected: oauthConnected,
    oauth_expires_at: oauthTokens?.expiry_date || null,
    cookies_connected: cookiesConnected,
    cookies_source: cookiesConnected ? cookiesInfo.source : null,
    cookies_count: parsedCookies?.count || 0,
    has_sapisid: hasSapisid,
  };
}

export async function disconnectYouTubeAuth(
  target: 'all' | 'oauth' | 'cookies' = 'all'
): Promise<YouTubeAuthStatus> {
  if (target === 'all' || target === 'oauth') {
    const existing = await getStoredYouTubeOAuthTokens();
    if (existing?.access_token) {
      try {
        const proxyFetch = await createYouTubeProxyFetch();
        const f = proxyFetch || fetch;
        await f(
          `https://www.youtube.com/o/oauth2/revoke?token=${encodeURIComponent(existing.access_token)}`,
          { method: 'POST' }
        );
      } catch {
        // ignore revoke error
      }
    }
    await deleteSetting(SETTING_OAUTH_TOKENS);
    await deleteSetting(SETTING_DEVICE_PENDING);
  }
  if (target === 'all' || target === 'cookies') {
    await deleteSetting(SETTING_COOKIES);
  }
  return getYouTubeAuthStatus();
}

export function buildYouTubeJsOAuth2Tokens(stored: StoredOAuthTokens): OAuth2Tokens {
  return {
    access_token: stored.access_token,
    refresh_token: stored.refresh_token,
    expiry_date: stored.expiry_date,
    token_type: stored.token_type,
    scope: stored.scope,
    client: stored.client,
  };
}

let cachedMinterState: {
  minter: WebPoMinterType;
  visitorData: string;
  expiresAt: number;
} | null = null;
let minterInitPromise: Promise<{ minter: WebPoMinterType; visitorData: string } | null> | null = null;

async function getOrCreateWebPoMinter(): Promise<{ minter: WebPoMinterType; visitorData: string } | null> {
  if (cachedMinterState && Date.now() < cachedMinterState.expiresAt) {
    return { minter: cachedMinterState.minter, visitorData: cachedMinterState.visitorData };
  }
  if (minterInitPromise) return minterInitPromise;

  minterInitPromise = (async () => {
    try {
      const [{ JSDOM }, { BotGuardClient }, { WebPoMinter }, { buildURL, getHeaders }] = await Promise.all([
        import('jsdom'),
        import('bgutils-js/botguard'),
        import('bgutils-js/webpo'),
        import('bgutils-js/utils'),
      ]);

      const proxyFetch = await createYouTubeProxyFetch();
      const yt0 = await Innertube.create({
        retrieve_player: false,
        ...(proxyFetch ? { fetch: proxyFetch as any } : {}),
      });
      const visitorData = yt0.session.context.client.visitorData || '';
      const challenge = await yt0.getAttestationChallenge('ENGAGEMENT_TYPE_UNBOUND');
      const bg = challenge?.bg_challenge;
      if (!bg?.program || !bg?.global_name) return null;

      const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
        url: 'https://www.youtube.com/',
        referrer: 'https://www.youtube.com/',
      });
      Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        location: dom.window.location,
        origin: dom.window.origin,
      });
      try {
        Object.defineProperty(globalThis, 'navigator', {
          value: dom.window.navigator,
          configurable: true,
        });
      } catch {
        // ignore if non-configurable
      }

      const bgAny = bg as any;
      const interpUrl =
        bg.interpreter_url?.private_do_not_access_or_else_trusted_resource_url_wrapped_value;
      const safeScript =
        bgAny.interpreter_javascript?.private_do_not_access_or_else_safe_script_wrapped_value;
      const f = proxyFetch || fetch;
      const code =
        safeScript ||
        (interpUrl
          ? await (await f(interpUrl.startsWith('//') ? `https:${interpUrl}` : interpUrl)).text()
          : '');
      if (!code) return null;

      new Function(code)();

      const botguard = await BotGuardClient.create({
        globalName: bg.global_name,
        globalObject: globalThis,
        program: bg.program,
      });
      const webPoSignalOutput: any[] = [];
      const botguardResponse = await botguard.snapshot({ webPoSignalOutput });
      const itRes = await f(buildURL('GenerateIT', true), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify([bgAny.request_key || 'O43z0dpjhgX20SCx4KAo', botguardResponse]),
      });
      if (!itRes.ok) return null;
      const itJson: any = await itRes.json();
      if (!Array.isArray(itJson) || !itJson[0]) return null;

      const ttlSec = Math.max(300, Math.min(21600, Number(itJson[1] || 3600)));
      const minter = await WebPoMinter.create(
        {
          integrityToken: String(itJson[0]),
          estimatedTtlSecs: Number(itJson[1] || 3600),
          mintRefreshThreshold: Number(itJson[2] || 600),
          websafeFallbackToken: itJson[3] ? String(itJson[3]) : undefined,
        },
        webPoSignalOutput
      );

      cachedMinterState = {
        minter,
        visitorData,
        expiresAt: Date.now() + Math.floor(ttlSec * 0.75) * 1000,
      };
      return { minter, visitorData };
    } catch (err) {
      console.warn('[youtubeAuth] Failed to initialize WebPoMinter:', err);
      return null;
    } finally {
      minterInitPromise = null;
    }
  })();

  return minterInitPromise;
}

export async function mintYouTubePoTokens(videoId?: string): Promise<{
  visitorData: string;
  sessionPoToken: string;
  contentPoToken?: string;
} | null> {
  try {
    const state = await getOrCreateWebPoMinter();
    if (!state) return null;
    const sessionPoToken = state.visitorData
      ? await state.minter.mintAsWebsafeString(state.visitorData)
      : '';
    const contentPoToken = videoId
      ? await state.minter.mintAsWebsafeString(videoId)
      : undefined;
    if (!sessionPoToken && !contentPoToken) return null;
    return {
      visitorData: state.visitorData,
      sessionPoToken: sessionPoToken || contentPoToken || '',
      contentPoToken,
    };
  } catch (err) {
    console.warn('[youtubeAuth] Failed to mint PO token:', err);
    return null;
  }
}
