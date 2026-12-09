import { Channel } from '../types';

const STORAGE_KEY = 'sa_channel_meta_cache_v1';

interface CachedChannelMeta {
  channel_id?: string;
  channel: string;
  channel_name: string;
  thumb: string;
  subs?: number;
  twitter?: string;
  tags?: string;
  type?: string;
  description?: string;
}

const memoryCache = new Map<string, CachedChannelMeta>();
let initialized = false;

function normalizeKey(str?: string | null): string {
  return (str || '').trim().toLowerCase();
}

export function isValidChannelThumb(thumb?: string | null): boolean {
  if (!thumb) return false;
  const trimmed = thumb.trim();
  if (!trimmed) return false;
  if (trimmed === 'https://yt3.ggpht.com/' || trimmed === 'https://yt3.ggpht.com') return false;
  return true;
}

function initCache() {
  if (initialized) return;
  initialized = true;
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && item.channel && item.channel_name) {
          storeInMemory(item);
        }
      }
    }
  } catch {
    // ignore storage errors
  }
}

function storeInMemory(meta: CachedChannelMeta) {
  const chKey = normalizeKey(meta.channel);
  if (chKey) {
    const withAt = chKey.startsWith('@') ? chKey : `@${chKey}`;
    const withoutAt = chKey.startsWith('@') ? chKey.slice(1) : chKey;
    memoryCache.set(withAt, { ...memoryCache.get(withAt), ...meta, channel: meta.channel.startsWith('@') ? meta.channel : `@${meta.channel}` });
    memoryCache.set(withoutAt, { ...memoryCache.get(withoutAt), ...meta, channel: meta.channel.startsWith('@') ? meta.channel : `@${meta.channel}` });
  }
  const idKey = normalizeKey(meta.channel_id);
  if (idKey) {
    memoryCache.set(idKey, { ...memoryCache.get(idKey), ...meta });
  }
}

function persistCache() {
  if (typeof window === 'undefined') return;
  try {
    const uniqueByHandle = new Map<string, CachedChannelMeta>();
    for (const val of memoryCache.values()) {
      if (val && val.channel) {
        uniqueByHandle.set(normalizeKey(val.channel), val);
      }
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(uniqueByHandle.values())));
  } catch {
    // ignore storage quota errors
  }
}

export function registerChannelsInCache(items: Array<Partial<Channel> & { channel?: string; channel_name?: string; thumb?: string; channel_id?: string; subs?: number; twitter?: string; tags?: string; type?: string }>) {
  initCache();
  let updated = false;
  for (const item of items) {
    if (!item) continue;
    const handle = (item.channel || '').trim();
    const name = (item.channel_name || '').trim();
    const thumb = isValidChannelThumb(item.thumb) ? item.thumb!.trim() : '';
    if (!handle && !item.channel_id) continue;
    if (!name && !thumb) continue;

    const existing = getCachedChannelMeta(handle || item.channel_id || '');
    const merged: CachedChannelMeta = {
      channel_id: item.channel_id || existing?.channel_id,
      channel: handle || existing?.channel || '',
      channel_name: name || existing?.channel_name || '',
      thumb: thumb || existing?.thumb || '',
      subs: item.subs && item.subs > 0 ? item.subs : existing?.subs,
      twitter: item.twitter || existing?.twitter,
      tags: item.tags || existing?.tags,
      type: item.type || existing?.type,
      description: item.description || existing?.description,
    };
    if (merged.channel && merged.channel_name) {
      storeInMemory(merged);
      updated = true;
    }
  }
  if (updated) {
    persistCache();
  }
}

export function getCachedChannelMeta(identifier?: string | null): CachedChannelMeta | null {
  initCache();
  const key = normalizeKey(identifier);
  if (!key) return null;
  const direct = memoryCache.get(key);
  if (direct) return direct;
  const withAt = key.startsWith('@') ? key : `@${key}`;
  const withoutAt = key.startsWith('@') ? key.slice(1) : key;
  return memoryCache.get(withAt) || memoryCache.get(withoutAt) || null;
}
