import React, { useState } from 'react';
import { Stream } from '../types';
import { formatNumber } from '../data/mockData';
import { Copy, Check, X, Twitter } from 'lucide-react';
import { getCachedChannelMeta } from '../utils/channelCache';

export function buildTop3RankingTweetText(streams: Stream[]): string {
  const top3 = streams.slice(0, 3);

  const blocks = top3.map((s, i) => {
    const cached = getCachedChannelMeta(s.channel || s.channel_id);
    const rawTwitter = (s.twitter || cached?.twitter || '').trim();
    const handleOrName = rawTwitter
      ? rawTwitter.startsWith('@')
        ? rawTwitter
        : `@${rawTwitter}`
      : (s.channel_name || cached?.channel_name || s.channel || '').trim();

    const isLive = s.live === 'live';
    const viewers =
      Number(isLive ? s.concurrent_viewers : s.avg_viewers || s.concurrent_viewers) || 0;
    const uniqueCommentators = Number(s.unique_commentators || 0);
    const peakViewers =
      Number(
        s.max_viewers ||
          s.max_users ||
          (isLive ? s.concurrent_viewers : s.avg_viewers || s.concurrent_viewers)
      ) || 0;
    const uniqueRatio =
      s.chatters_per_viewer !== undefined && Number(s.chatters_per_viewer) > 0
        ? Math.min(1, Number(s.chatters_per_viewer))
        : peakViewers > 0
        ? Math.min(1, uniqueCommentators / peakViewers)
        : 0;
    const rawPct = uniqueRatio * 100;
    const chatPct =
      rawPct > 0 && Math.round(rawPct) === 0 ? Number(rawPct.toFixed(1)) : Math.round(rawPct);

    return `${i + 1}. ${handleOrName}\n📺 ${formatNumber(viewers)} espect.\n💬 ${chatPct}% en el chat`;
  });

  return [
    '📊 TOP 3 STREAMINGS EN VIVO streamingargy.live',
    '',
    blocks.join('\n\n'),
    '',
    'Mirá todo el ranking en https://streamingargy.live/ranking',
  ].join('\n');
}

interface DevSocialModalProps {
  isOpen: boolean;
  onClose: () => void;
  streams: Stream[];
  lastUpdate: string;
}

export const DevSocialModal: React.FC<DevSocialModalProps> = ({
  isOpen,
  onClose,
  streams,
}) => {
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const tweetText = buildTop3RankingTweetText(streams);

  const handleCopy = () => {
    navigator.clipboard.writeText(tweetText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-gray-100 overflow-hidden transform transition-all">
        {/* Header */}
        <div className="p-5 border-b border-gray-100 flex items-center justify-between bg-gray-50/80">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-black text-white flex items-center justify-center">
              <Twitter className="w-4 h-4 fill-current" />
            </div>
            <div>
              <h3 className="font-bold text-gray-900 text-sm sm:text-base">
                Generador de Tweet / Ranking X
              </h3>
              <p className="text-xs text-gray-500">
                Formato automático extraído del módulo ?dev de Laravel
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          <div className="bg-gray-50 rounded-xl p-4 font-mono text-xs sm:text-sm text-gray-800 border border-gray-200 whitespace-pre-line leading-relaxed shadow-inner">
            {tweetText}
          </div>

          <div className="mt-5 flex items-center justify-between gap-3">
            <span className="text-xs text-gray-400">
              {tweetText.length} caracteres
            </span>
            <div className="flex items-center space-x-2">
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-600 hover:bg-gray-100 transition-colors"
              >
                Cerrar
              </button>
              <button
                onClick={handleCopy}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  copied
                    ? 'bg-green-600 text-white border-green-600'
                    : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-300'
                }`}
              >
                {copied ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>¡Copiado!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    <span>Copiar texto</span>
                  </>
                )}
              </button>
              <a
                href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(tweetText)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-black hover:bg-gray-800 shadow-xs transition-all cursor-pointer"
              >
                <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
                <span>Publicar en X</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
