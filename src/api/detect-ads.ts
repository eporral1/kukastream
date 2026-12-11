import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getPool } from '../utils/serverDb.ts';
import {
  detectVideoAds,
  detectVideoFrameAds,
  cancelVideoAdsAnalysis,
  getCachedVideoAds,
  updateVideoAdsClockOffset,
  adjustStreamStartDateHours,
  updateSingleAd,
  shiftAllAdsTimestamps,
  deleteSingleAd,
  deleteVideoAdsCache,
  testYouTubeStreamAccess,
} from '../utils/serverAdDetector.ts';
import {
  getYouTubeAuthStatus,
  startYouTubeDeviceAuth,
  pollYouTubeDeviceAuth,
  saveYouTubeCookies,
  disconnectYouTubeAuth,
} from '../utils/serverYouTubeAuth.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-App-Client, X-Admin-Token');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const p = getPool();
  if (!p) {
    return res.status(200).json({
      success: false,
      error: 'DB not connected.',
    });
  }

  const sourceParams =
    req.method === 'POST' || req.method === 'PATCH'
      ? (req.body || {})
      : { ...(req.query || {}), ...(req.body && typeof req.body === 'object' ? req.body : {}) };

  const ytAuthAction = String(sourceParams.action || '').trim();
  if (ytAuthAction.startsWith('youtube_auth_')) {
    const providedToken = String(
      sourceParams.admin_token ||
        sourceParams.token ||
        req.headers['x-admin-token'] ||
        ''
    ).trim();

    if (ytAuthAction === 'youtube_auth_status') {
      try {
        const status = await getYouTubeAuthStatus();
        return res.status(200).json({ success: true, ...status });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: err?.message || 'Error leyendo estado de YouTube.',
        });
      }
    }

    if (providedToken !== '31415927') {
      return res.status(403).json({
        success: false,
        error: 'Se requiere token de administrador (?token=...) para modificar la sesión de YouTube.',
      });
    }

    try {
      if (ytAuthAction === 'youtube_auth_start') {
        const started = await startYouTubeDeviceAuth();
        return res.status(200).json({ success: true, ...started });
      }
      if (ytAuthAction === 'youtube_auth_poll') {
        const deviceCode = String(sourceParams.device_code || '').trim();
        if (!deviceCode) {
          return res.status(400).json({ success: false, error: 'device_code requerido.' });
        }
        const pollRes = await pollYouTubeDeviceAuth(deviceCode);
        return res.status(200).json({ success: true, ...pollRes });
      }
      if (ytAuthAction === 'youtube_auth_cookies') {
        const rawCookies = String(sourceParams.cookies || '').trim();
        const saved = await saveYouTubeCookies(rawCookies);
        const testRes = await testYouTubeStreamAccess(String(sourceParams.video_id || '').trim() || undefined);
        const status = await getYouTubeAuthStatus();
        return res.status(200).json({
          success: true,
          cookies_count: saved.parsed.count,
          cookies_format: saved.parsed.format,
          has_sapisid: saved.hasSapisid,
          test_result: testRes,
          auth: status,
        });
      }
      if (ytAuthAction === 'youtube_auth_test') {
        const testRes = await testYouTubeStreamAccess(String(sourceParams.video_id || '').trim() || undefined);
        const status = await getYouTubeAuthStatus();
        return res.status(200).json({ success: true, test_result: testRes, auth: status });
      }
      if (ytAuthAction === 'youtube_auth_disconnect') {
        const target =
          sourceParams.target === 'oauth' || sourceParams.target === 'cookies'
            ? sourceParams.target
            : 'all';
        const status = await disconnectYouTubeAuth(target);
        return res.status(200).json({ success: true, auth: status });
      }
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Error en la autenticación de YouTube.',
      });
    }
  }

  const videoId = String(sourceParams.video_id || '').trim();
  if (!videoId) {
    return res.status(400).json({
      success: false,
      error: 'video_id is required.',
    });
  }

  if (
    sourceParams.action === 'cancel' ||
    sourceParams.cancel === '1' ||
    sourceParams.cancel === 'true' ||
    sourceParams.cancel === true
  ) {
    const cancelled = cancelVideoAdsAnalysis(videoId);
    return res.status(200).json({
      success: true,
      cancelled,
      video_id: videoId,
    });
  }

  if (sourceParams.action === 'adjust_start_date') {
    const providedToken = String(
      sourceParams.admin_token ||
        sourceParams.token ||
        req.headers['x-admin-token'] ||
        ''
    ).trim();

    if (providedToken !== '31415927') {
      return res.status(403).json({
        success: false,
        error: 'Se requiere token de administrador para modificar start_date.',
      });
    }

    const rawDeltaHours = Number(sourceParams.delta_hours ?? 0);
    const safeDeltaHours = Number.isFinite(rawDeltaHours) ? Math.round(rawDeltaHours) : 0;
    if (safeDeltaHours === 0 || Math.abs(safeDeltaHours) > 24) {
      return res.status(400).json({
        success: false,
        error: 'delta_hours debe ser un entero distinto de 0 (entre -24 y +24).',
      });
    }

    try {
      const updated = await adjustStreamStartDateHours(videoId, safeDeltaHours);
      return res.status(200).json({
        success: true,
        video_id: videoId,
        delta_hours: safeDeltaHours,
        ...updated,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Error al actualizar start_date.',
      });
    }
  }

  // DELETE or action=delete: remove a single ad (if ad_id provided) or the whole measurement from public.video_ads_cache
  if (req.method === 'DELETE' || sourceParams.action === 'delete') {
    if (sourceParams.ad_id) {
      const adId = String(sourceParams.ad_id).trim();
      try {
        const deleted = await deleteSingleAd(videoId, adId);
        return res.status(200).json({
          success: true,
          video_id: videoId,
          ...deleted,
        });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: err.message || 'Error al borrar el anuncio.',
        });
      }
    }

    try {
      const deleted = await deleteVideoAdsCache(videoId);
      return res.status(200).json({
        success: true,
        ...deleted,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err.message || 'Error al borrar la medición de anuncios.',
      });
    }
  }

  // PATCH or update_offset_only: save per-ad timestamp OR manual global clock_offset_sec
  const updateOffsetOnly =
    req.method === 'PATCH' ||
    sourceParams.update_offset_only === '1' ||
    sourceParams.update_offset_only === 'true' ||
    sourceParams.update_offset_only === true;

  if (updateOffsetOnly) {
    if (sourceParams.ad_id) {
      const adId = String(sourceParams.ad_id).trim();
      const patch: {
        start_sec?: number;
        end_sec?: number;
        clock_offset_sec?: number | null;
        brand?: string;
        global_clock_offset_sec?: number;
      } = {};
      if (sourceParams.start_sec !== undefined && sourceParams.start_sec !== null) {
        patch.start_sec = Number(sourceParams.start_sec);
      }
      if (sourceParams.end_sec !== undefined && sourceParams.end_sec !== null) {
        patch.end_sec = Number(sourceParams.end_sec);
      }
      if (sourceParams.ad_clock_offset_sec !== undefined) {
        patch.clock_offset_sec =
          sourceParams.ad_clock_offset_sec === null ? 0 : Number(sourceParams.ad_clock_offset_sec);
      }
      if (sourceParams.brand !== undefined && sourceParams.brand !== null) {
        patch.brand = String(sourceParams.brand);
      }
      if (sourceParams.clock_offset_sec !== undefined && sourceParams.clock_offset_sec !== null) {
        patch.global_clock_offset_sec = Number(sourceParams.clock_offset_sec);
      }
      try {
        const updated = await updateSingleAd(videoId, adId, patch);
        return res.status(200).json({
          success: true,
          video_id: videoId,
          ...updated,
        });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: err.message || 'Error al actualizar el anuncio.',
        });
      }
    }

    if (
      sourceParams.shift_timestamps_delta !== undefined ||
      sourceParams.reset_timestamps_offset !== undefined
    ) {
      const isReset =
        sourceParams.reset_timestamps_offset === true ||
        sourceParams.reset_timestamps_offset === '1' ||
        sourceParams.reset_timestamps_offset === 'true';
      const rawDelta = Number(sourceParams.shift_timestamps_delta ?? 0);
      const safeDelta = Number.isFinite(rawDelta) ? Math.round(rawDelta) : 0;
      try {
        const updated = await shiftAllAdsTimestamps(videoId, safeDelta, isReset);
        return res.status(200).json({
          success: true,
          video_id: videoId,
          ...updated,
        });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: err.message || 'Error al ajustar los timestamps.',
        });
      }
    }

    const rawOffset = Number(sourceParams.clock_offset_sec ?? 0);
    const safeOffset = Number.isFinite(rawOffset) ? Math.round(rawOffset) : 0;
    try {
      const updated = await updateVideoAdsClockOffset(videoId, safeOffset);
      return res.status(200).json({
        success: true,
        video_id: videoId,
        ...updated,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err.message || 'Error al guardar el offset horario.',
      });
    }
  }

  // cache_only=1: fast read-only check on page load (never triggers Gemini/Supadata)
  const cacheOnly =
    sourceParams.cache_only === '1' ||
    sourceParams.cache_only === 'true' ||
    sourceParams.cache_only === true;

  if (cacheOnly) {
    try {
      const cached = await getCachedVideoAds(videoId);
      if (!cached) {
        return res.status(200).json({ success: true, found: false });
      }
      return res.status(200).json({ success: true, found: true, ...cached });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err.message || 'Error al consultar caché de anuncios.',
      });
    }
  }

  const force =
    sourceParams.force === '1' ||
    sourceParams.force === 'true' ||
    sourceParams.force === true;
  const startDate = sourceParams.start_date ? String(sourceParams.start_date) : null;
  const endDate = sourceParams.end_date ? String(sourceParams.end_date) : null;
  const videoTitle = sourceParams.video_title ? String(sourceParams.video_title) : undefined;
  const clockOffsetRaw = sourceParams.clock_offset_sec;
  const clockOffsetSec =
    clockOffsetRaw !== undefined && clockOffsetRaw !== null && clockOffsetRaw !== ''
      ? Number(clockOffsetRaw)
      : undefined;
  const saveOffset =
    sourceParams.save_offset === '1' ||
    sourceParams.save_offset === 'true' ||
    sourceParams.save_offset === true;
  const durationSecRaw = sourceParams.duration_sec;
  const durationSec =
    durationSecRaw !== undefined && durationSecRaw !== null && durationSecRaw !== ''
      ? Number(durationSecRaw)
      : undefined;

  try {
    if (sourceParams.action === 'analyze_frames') {
      const result = await detectVideoFrameAds({
        video_id: videoId,
        start_date: startDate,
        end_date: endDate,
        duration_sec: durationSec,
        video_title: videoTitle,
        clock_offset_sec: clockOffsetSec,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    }

    const result = await detectVideoAds({
      video_id: videoId,
      force,
      start_date: startDate,
      end_date: endDate,
      video_title: videoTitle,
      clock_offset_sec: clockOffsetSec,
      save_offset: saveOffset,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err: any) {
    if (err?.message === 'ANALYSIS_ABORTED') {
      return res.status(200).json({
        success: false,
        cancelled: true,
        error: 'Análisis detenido.',
      });
    }
    console.error('[api/detect-ads] Error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Error al analizar anuncios en los subtítulos del video.',
      ...(err?.needs_youtube_auth ? { needs_youtube_auth: true } : {}),
    });
  }
}
