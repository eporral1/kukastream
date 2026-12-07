import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  Youtube,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  ExternalLink,
  Copy,
  Check,
  Cookie,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import { CHANNEL_ADMIN_TOKEN } from '../utils/channelAdminToken';

export interface YouTubeAuthStatusInfo {
  connected: boolean;
  oauth_connected: boolean;
  oauth_expires_at: string | null;
  cookies_connected: boolean;
  cookies_source: 'db' | 'env' | null;
  cookies_count: number;
  has_sapisid: boolean;
}

interface YouTubeSignInModalProps {
  isOpen: boolean;
  onClose: () => void;
  testVideoId?: string;
  onAuthChanged?: (status: YouTubeAuthStatusInfo) => void;
}

export const YouTubeSignInModal: React.FC<YouTubeSignInModalProps> = ({
  isOpen,
  onClose,
  testVideoId,
  onAuthChanged,
}) => {
  const [activeTab, setActiveTab] = useState<'device' | 'cookies'>('device');
  const [status, setStatus] = useState<YouTubeAuthStatusInfo | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  // Device OAuth2 state
  const [startingDevice, setStartingDevice] = useState(false);
  const [deviceSession, setDeviceSession] = useState<{
    verification_url: string;
    user_code: string;
    device_code: string;
    interval: number;
    expires_in: number;
  } | null>(null);
  const [pollingState, setPollingState] = useState<'idle' | 'waiting' | 'authorized' | 'error'>('idle');
  const [copiedCode, setCopiedCode] = useState(false);

  // Cookies state
  const [cookiesInput, setCookiesInput] = useState('');
  const [savingCookies, setSavingCookies] = useState(false);

  // Test & feedback
  const [testing, setTesting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string; details?: string[] } | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/detect-ads?action=youtube_auth_status', {
        headers: { 'X-App-Client': 'streamingargy' },
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextStatus: YouTubeAuthStatusInfo = {
          connected: Boolean(data.connected),
          oauth_connected: Boolean(data.oauth_connected),
          oauth_expires_at: data.oauth_expires_at || null,
          cookies_connected: Boolean(data.cookies_connected),
          cookies_source: data.cookies_source || null,
          cookies_count: Number(data.cookies_count || 0),
          has_sapisid: Boolean(data.has_sapisid),
        };
        setStatus(nextStatus);
        onAuthChanged?.(nextStatus);
      }
    } catch {
      // ignore
    } finally {
      setLoadingStatus(false);
    }
  }, [onAuthChanged]);

  useEffect(() => {
    if (!isOpen) {
      clearPollTimer();
      return;
    }
    setFeedback(null);
    fetchStatus();
    return () => clearPollTimer();
  }, [isOpen, fetchStatus, clearPollTimer]);

  const schedulePoll = useCallback(
    (deviceCode: string, intervalSec: number) => {
      clearPollTimer();
      const waitMs = Math.max(4000, (intervalSec || 5) * 1000);
      pollTimerRef.current = window.setTimeout(async () => {
        try {
          const res = await fetch('/api/detect-ads', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-App-Client': 'streamingargy',
              'X-Admin-Token': CHANNEL_ADMIN_TOKEN,
            },
            body: JSON.stringify({
              action: 'youtube_auth_poll',
              device_code: deviceCode,
              admin_token: CHANNEL_ADMIN_TOKEN,
            }),
          });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data?.success) {
            setPollingState('error');
            setFeedback({
              type: 'err',
              text: data?.error || 'Error verificando la autorización de YouTube.',
            });
            return;
          }
          if (data.status === 'authorized') {
            setPollingState('authorized');
            setDeviceSession(null);
            if (data.auth) {
              setStatus(data.auth);
              onAuthChanged?.(data.auth);
            } else {
              fetchStatus();
            }
            setFeedback({
              type: 'ok',
              text: '¡Cuenta de YouTube conectada correctamente! Ya podés analizar banners y subtítulos.',
            });
            return;
          }
          if (data.status === 'expired' || data.status === 'denied') {
            setPollingState('error');
            setDeviceSession(null);
            setFeedback({
              type: 'err',
              text: data.error || 'La autorización expiró o fue cancelada.',
            });
            return;
          }
          // Still pending
          schedulePoll(deviceCode, intervalSec);
        } catch {
          schedulePoll(deviceCode, intervalSec);
        }
      }, waitMs);
    },
    [clearPollTimer, fetchStatus, onAuthChanged]
  );

  const handleStartDeviceAuth = async () => {
    clearPollTimer();
    setStartingDevice(true);
    setFeedback(null);
    setPollingState('idle');
    try {
      const res = await fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
          'X-Admin-Token': CHANNEL_ADMIN_TOKEN,
        },
        body: JSON.stringify({
          action: 'youtube_auth_start',
          admin_token: CHANNEL_ADMIN_TOKEN,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.user_code) {
        setFeedback({
          type: 'err',
          text: data?.error || 'No se pudo iniciar el login de YouTube.',
        });
        return;
      }
      const nextSession = {
        verification_url: String(data.verification_url || 'https://www.google.com/device'),
        user_code: String(data.user_code),
        device_code: String(data.device_code),
        interval: Number(data.interval || 5),
        expires_in: Number(data.expires_in || 1800),
      };
      setDeviceSession(nextSession);
      setPollingState('waiting');
      schedulePoll(nextSession.device_code, nextSession.interval);
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: err?.message || 'Error de conexión iniciando login de YouTube.',
      });
    } finally {
      setStartingDevice(false);
    }
  };

  const handleSaveCookies = async () => {
    if (!cookiesInput.trim()) return;
    setSavingCookies(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
          'X-Admin-Token': CHANNEL_ADMIN_TOKEN,
        },
        body: JSON.stringify({
          action: 'youtube_auth_cookies',
          cookies: cookiesInput,
          video_id: testVideoId || undefined,
          admin_token: CHANNEL_ADMIN_TOKEN,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({
          type: 'err',
          text: data?.error || 'No se pudieron guardar las cookies.',
        });
        return;
      }
      if (data.auth) {
        setStatus(data.auth);
        onAuthChanged?.(data.auth);
      }
      setCookiesInput('');
      const testOk = Boolean(data.test_result?.ok);
      setFeedback({
        type: testOk || data.has_sapisid ? 'ok' : 'err',
        text: testOk
          ? `Se guardaron ${data.cookies_count} cookies y YouTube respondió OK para extraer video.`
          : data.has_sapisid
          ? `Se guardaron ${data.cookies_count} cookies (${data.cookies_format}), pero la prueba devolvió error.`
          : `Se guardaron ${data.cookies_count} cookies, pero falta SAPISID / __Secure-3PAPISID (asegurate de copiar todas las cookies de .youtube.com).`,
        details: Array.isArray(data.test_result?.diagnostics)
          ? data.test_result.diagnostics
          : undefined,
      });
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: err?.message || 'Error de conexión guardando cookies.',
      });
    } finally {
      setSavingCookies(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
          'X-Admin-Token': CHANNEL_ADMIN_TOKEN,
        },
        body: JSON.stringify({
          action: 'youtube_auth_test',
          video_id: testVideoId || undefined,
          admin_token: CHANNEL_ADMIN_TOKEN,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setFeedback({
          type: 'err',
          text: data?.error || 'Falló la prueba de conexión con YouTube.',
        });
        return;
      }
      if (data.auth) {
        setStatus(data.auth);
        onAuthChanged?.(data.auth);
      }
      const ok = Boolean(data.test_result?.ok);
      setFeedback({
        type: ok ? 'ok' : 'err',
        text: ok
          ? `Conexión verificada OK (${data.test_result?.video_id || 'YouTube'}): el servidor ya puede leer frames y subtítulos.`
          : 'YouTube sigue rechazando el stream con las credenciales actuales.',
        details: Array.isArray(data.test_result?.diagnostics)
          ? data.test_result.diagnostics
          : undefined,
      });
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: err?.message || 'Error probando conexión.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDisconnect = async () => {
    clearPollTimer();
    setDisconnecting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/detect-ads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
          'X-Admin-Token': CHANNEL_ADMIN_TOKEN,
        },
        body: JSON.stringify({
          action: 'youtube_auth_disconnect',
          target: 'all',
          admin_token: CHANNEL_ADMIN_TOKEN,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && data.auth) {
        setStatus(data.auth);
        onAuthChanged?.(data.auth);
        setDeviceSession(null);
        setPollingState('idle');
        setFeedback({ type: 'ok', text: 'Sesión de YouTube desconectada.' });
      }
    } catch {
      // ignore
    } finally {
      setDisconnecting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-lg w-full overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-gray-950 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-red-600 flex items-center justify-center">
              <Youtube className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-bold leading-tight">Sesión de YouTube</h3>
              <p className="text-[11px] text-gray-400">
                Evita el bloqueo anti-bot para extraer frames y subtítulos
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {/* Status Summary */}
          <div
            className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
              status?.connected
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-gray-50 border-gray-200 text-gray-700'
            }`}
          >
            <div className="flex items-center gap-2">
              {loadingStatus ? (
                <RefreshCw className="w-4 h-4 animate-spin text-gray-500" />
              ) : status?.connected ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-gray-400 shrink-0" />
              )}
              <div>
                <div className="font-bold">
                  {status?.connected ? 'YouTube conectado' : 'Sin sesión de YouTube configurada'}
                </div>
                {status?.connected && (
                  <div className="text-[11px] text-emerald-700">
                    {status.oauth_connected ? 'OAuth TV activo' : ''}
                    {status.oauth_connected && status.cookies_connected ? ' · ' : ''}
                    {status.cookies_connected
                      ? `Cookies (${status.cookies_count}, ${status.cookies_source === 'db' ? 'DB' : 'Env'}${
                          status.has_sapisid ? ', SAPISID ✓' : ', sin SAPISID'
                        })`
                      : ''}
                  </div>
                )}
              </div>
            </div>

            {status?.connected && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testing}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100 font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                >
                  {testing ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3 h-3" />
                  )}
                  <span>{testing ? 'Probando...' : 'Probar'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 hover:bg-rose-50 font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                  title="Desconectar sesión guardada"
                >
                  <LogOut className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          {/* Method Tabs */}
          <div className="grid grid-cols-2 gap-2 bg-gray-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('device')}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'device'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Sign-In con Google</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cookies')}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'cookies'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Cookie className="w-3.5 h-3.5" />
              <span>Pegar Cookies</span>
            </button>
          </div>

          {activeTab === 'device' ? (
            <div className="space-y-3">
              <p className="text-xs text-gray-600 leading-relaxed">
                Iniciá sesión con tu cuenta de Google/YouTube usando un código de dispositivo (sin extensiones ni tocar variables de entorno). La sesión queda guardada en la base de datos.
              </p>

              {!deviceSession ? (
                <button
                  type="button"
                  onClick={handleStartDeviceAuth}
                  disabled={startingDevice}
                  className="w-full py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {startingDevice ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Youtube className="w-4 h-4" />
                  )}
                  <span>
                    {startingDevice
                      ? 'Generando código...'
                      : status?.oauth_connected
                      ? 'Reconectar cuenta de YouTube'
                      : 'Iniciar sesión en YouTube'}
                  </span>
                </button>
              ) : (
                <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 space-y-3">
                  <div className="text-xs font-bold text-blue-950">
                    1. Copiá este código y abrilo en Google:
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-white px-3.5 py-2.5 rounded-lg border border-blue-200">
                    <span className="font-mono text-lg font-black tracking-wider text-gray-900 select-all">
                      {deviceSession.user_code}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(deviceSession.user_code);
                        setCopiedCode(true);
                        window.setTimeout(() => setCopiedCode(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold cursor-pointer"
                    >
                      {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedCode ? 'Copiado' : 'Copiar'}</span>
                    </button>
                  </div>

                  <a
                    href={deviceSession.verification_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    <span>2. Abrir {deviceSession.verification_url}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>

                  {pollingState === 'waiting' && (
                    <div className="flex items-center justify-center gap-2 text-[11px] text-blue-800 font-medium pt-1">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Esperando que confirmes el código en Google...</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-gray-600 leading-relaxed">
                Pegá las cookies de <strong className="text-gray-800">.youtube.com</strong> (incluyendo{' '}
                <code className="text-[11px] bg-gray-100 px-1 rounded">SAPISID</code> y{' '}
                <code className="text-[11px] bg-gray-100 px-1 rounded">SID</code>). Acepta formato{' '}
                <strong>Netscape cookies.txt</strong>, <strong>JSON</strong> (Cookie-Editor),{' '}
                <strong>tabla copiada</strong> o string <code className="text-[11px] bg-gray-100 px-1 rounded">Cookie:</code>.
              </p>
              <textarea
                value={cookiesInput}
                onChange={(e) => setCookiesInput(e.target.value)}
                rows={5}
                placeholder="Pegá acá cookies.txt, JSON, tabla o SAPISID=...; SID=..."
                className="w-full rounded-xl border border-gray-300 px-3 py-2 text-xs font-mono text-gray-900 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
              <button
                type="button"
                onClick={handleSaveCookies}
                disabled={savingCookies || !cookiesInput.trim()}
                className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {savingCookies ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Cookie className="w-4 h-4" />
                )}
                <span>{savingCookies ? 'Guardando y probando...' : 'Guardar y probar cookies'}</span>
              </button>
            </div>
          )}

          {feedback && (
            <div
              className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-start gap-2 font-semibold">
                {feedback.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <span>{feedback.text}</span>
              </div>
              {feedback.details && feedback.details.length > 0 && (
                <div className="pl-6 text-[10px] font-mono opacity-80 break-all">
                  {feedback.details.join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
