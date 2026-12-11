import dns from 'dns';
import { Pool } from 'pg';

try {
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes without setDefaultResultOrder
}

const GLOBAL_POOL_KEY = '__kukastreamPgPool';
const GLOBAL_FORCE_5432_KEY = '__kukastreamForcePort5432';
const GLOBAL_CACHE_KEY = '__kukastreamApiCache';
const GLOBAL_DB_COOLDOWN_KEY = '__kukastreamDbCooldownUntil';

interface CacheEntry<T = any> {
  data: T;
  expiresAt: number;
}

function getGlobalCache(): Map<string, CacheEntry> {
  if (!(globalThis as any)[GLOBAL_CACHE_KEY]) {
    (globalThis as any)[GLOBAL_CACHE_KEY] = new Map<string, CacheEntry>();
  }
  return (globalThis as any)[GLOBAL_CACHE_KEY];
}

export function getCachedResponse<T = any>(key: string): T | null {
  const cache = getGlobalCache();
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

export function setCachedResponse<T = any>(key: string, data: T, ttlMs = 10000): void {
  const cache = getGlobalCache();
  if (cache.size > 300) {
    const now = Date.now();
    for (const [k, v] of cache.entries()) {
      if (now > v.expiresAt) cache.delete(k);
    }
  }
  cache.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

/**
 * Safely closes and clears the global PostgreSQL pool so no connections leak in Session Mode.
 * If `expectedPool` is provided, only resets when it still matches the active singleton pool
 * (prevents concurrent retries from tearing down a freshly created healthy pool).
 */
export function resetPool(fallbackTo5432 = false, expectedPool?: Pool | null): void {
  if (fallbackTo5432) {
    (globalThis as any)[GLOBAL_FORCE_5432_KEY] = true;
  }
  const existing: Pool | null = (globalThis as any)[GLOBAL_POOL_KEY] || null;
  if (expectedPool && existing && existing !== expectedPool) {
    return;
  }
  (globalThis as any)[GLOBAL_POOL_KEY] = null;
  if (existing) {
    existing.end().catch(() => {});
  }
}

/**
 * Converts a Supabase Session Mode pooler URL (:5432) to Transaction Mode (:6543)
 * unless DB_FORCE_SESSION_MODE=true or a fallback was triggered.
 */
function optimizeSupabaseConnectionString(connStr: string): {
  connectionString: string;
  upgradedTo6543: boolean;
} {
  const force5432 =
    process.env.DB_FORCE_SESSION_MODE === 'true' ||
    Boolean((globalThis as any)[GLOBAL_FORCE_5432_KEY]);

  if (!force5432 && connStr.includes('.pooler.supabase.com:5432')) {
    return {
      connectionString: connStr.replace('.pooler.supabase.com:5432', '.pooler.supabase.com:6543'),
      upgradedTo6543: true,
    };
  }
  return { connectionString: connStr, upgradedTo6543: false };
}

/**
 * Returns a process-wide singleton PostgreSQL Pool optimized for both Vercel Serverless
 * and persistent Express servers (prevents pool starvation & EMAXCONNSESSION in Supabase).
 */
export function getPool(): Pool | null {
  const existing: Pool | null = (globalThis as any)[GLOBAL_POOL_KEY] || null;
  if (existing) return existing;

  const rawConnectionString =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.SUPABASE_DATABASE_URL ||
    process.env.SUPABASE_DB_URL;

  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const isForced5432 =
    process.env.DB_FORCE_SESSION_MODE === 'true' ||
    Boolean((globalThis as any)[GLOBAL_FORCE_5432_KEY]);

  const defaultMax = isServerless ? 2 : isForced5432 ? 2 : 4;
  const maxConnections = Math.max(
    1,
    Math.min(parseInt(process.env.DB_POOL_MAX || String(defaultMax), 10) || defaultMax, 6)
  );

  const poolConfig: any = {
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 6000,
    idleTimeoutMillis: isServerless ? 5000 : 30000,
    max: maxConnections,
    allowExitOnIdle: isServerless,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  };

  let createdPool: Pool | null = null;
  let upgradedTo6543 = false;

  if (rawConnectionString && !rawConnectionString.includes('hjkhjk')) {
    const optimized = optimizeSupabaseConnectionString(rawConnectionString);
    upgradedTo6543 = optimized.upgradedTo6543;
    createdPool = new Pool({
      ...poolConfig,
      connectionString: optimized.connectionString,
    });
  } else {
    const host =
      process.env.DB_HOST ||
      process.env.POSTGRES_HOST ||
      process.env.PGHOST;

    const user =
      process.env.DB_USERNAME ||
      process.env.DB_USER ||
      process.env.POSTGRES_USER ||
      process.env.PGUSER;

    const password =
      process.env.DB_PASSWORD ||
      process.env.POSTGRES_PASSWORD ||
      process.env.PGPASSWORD;

    const database =
      process.env.DB_DATABASE ||
      process.env.DB_NAME ||
      process.env.POSTGRES_DATABASE ||
      process.env.PGDATABASE;

    let port = parseInt(
      process.env.DB_PORT ||
      process.env.POSTGRES_PORT ||
      process.env.PGPORT ||
      '5432',
      10
    );

    if (!host || !password || host.includes('hjkhjk') || password.includes('hjkhjk')) {
      return null;
    }

    // Automatically use Supabase Transaction Mode (6543) instead of Session Mode (5432)
    // to avoid "(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15"
    if (!isForced5432 && host.includes('.pooler.supabase.com') && port === 5432) {
      port = 6543;
      upgradedTo6543 = true;
    }

    createdPool = new Pool({
      ...poolConfig,
      host,
      user,
      password,
      database,
      port,
    });
  }

  (createdPool as any).__upgradedTo6543 = upgradedTo6543;

  createdPool.on('error', (err) => {
    console.warn('PostgreSQL pool idle client error, resetting pool:', err.message);
    resetPool(false, createdPool);
  });

  // Preserve raw query method and wrap pool.query so direct p.query() calls also retry on transient errors
  const rawQuery = createdPool.query.bind(createdPool);
  (createdPool as any).__rawQuery = rawQuery;
  (createdPool as any).query = (text: any, params?: any) => {
    if (typeof text === 'string') {
      return executeQuery(text, Array.isArray(params) ? params : []);
    }
    return rawQuery(text, params);
  };

  (globalThis as any)[GLOBAL_POOL_KEY] = createdPool;
  return createdPool;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resilient query executor that:
 * 1. Retries with exponential backoff + jitter on EMAXCONNSESSION / max clients reached / transient socket resets
 * 2. Falls back from auto-upgraded Supabase port 6543 to 5432 if 6543 is refused or times out
 * 3. Protects against cascading pool teardown across concurrent requests and applies a short cooldown when unreachable
 */
export async function executeQuery<T = any>(text: string, params: any[] = []): Promise<T> {
  const cooldownUntil: number = Number((globalThis as any)[GLOBAL_DB_COOLDOWN_KEY] || 0);
  if (cooldownUntil > Date.now()) {
    throw new Error('La base de datos no respondió al conectar (reintentando automáticamente en unos segundos).');
  }

  const maxAttempts = 3;
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const p = getPool();
    if (!p) {
      throw new Error('Base de datos no configurada en Vercel.');
    }

    try {
      const queryFn = (p as any).__rawQuery || p.query.bind(p);
      const result = (await queryFn(text, params)) as T;
      if ((globalThis as any)[GLOBAL_DB_COOLDOWN_KEY]) {
        (globalThis as any)[GLOBAL_DB_COOLDOWN_KEY] = 0;
      }
      return result;
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || '').toLowerCase();
      const code = String(err?.code || '').toLowerCase();

      const isMaxClientsError =
        msg.includes('max clients reached') ||
        msg.includes('emaxconnsession') ||
        msg.includes('too many clients') ||
        msg.includes('remaining connection slots') ||
        msg.includes('pool_size') ||
        code === '53300' ||
        code === 'emaxconnsession';

      const isConnectTimeout =
        msg.includes('connection timeout') ||
        msg.includes('timeout exceeded when trying to connect') ||
        code === 'etimedout';

      const isPortUnreachable =
        msg.includes('econnrefused') ||
        msg.includes('enotfound') ||
        code === 'econnrefused';

      const isTransientConnectionError =
        isMaxClientsError ||
        isPortUnreachable ||
        isConnectTimeout ||
        msg.includes('connection terminated') ||
        msg.includes('timeout') ||
        msg.includes('closed') ||
        msg.includes('socket') ||
        msg.includes('econnreset');

      const wasUpgradedTo6543 = Boolean((p as any).__upgradedTo6543);
      const shouldFallbackTo5432 =
        isPortUnreachable || (wasUpgradedTo6543 && isConnectTimeout);

      // For pure connect timeouts (not max-clients saturation), fail fast after trying both 6543 and 5432
      const effectiveMaxAttempts = isMaxClientsError ? maxAttempts : 2;

      if (!isTransientConnectionError || attempt >= effectiveMaxAttempts) {
        if (isConnectTimeout || isPortUnreachable) {
          (globalThis as any)[GLOBAL_DB_COOLDOWN_KEY] = Date.now() + 30000;
        }
        throw err;
      }

      // Only reset the pool if this specific pool instance failed to connect or broke a socket,
      // or if we need to fall back from port 6543 -> 5432.
      const isPureQueueWait =
        msg.includes('timeout exceeded when trying to connect') &&
        !wasUpgradedTo6543 &&
        p.totalCount > 0;

      if (!isPureQueueWait || shouldFallbackTo5432) {
        resetPool(shouldFallbackTo5432, p);
      }

      // Backoff with jitter so concurrent requests don't retry at the exact same millisecond
      const delayMs = shouldFallbackTo5432
        ? 150
        : attempt * 350 + Math.floor(Math.random() * 250);
      await sleep(delayMs);
    }
  }

  throw lastError;
}
