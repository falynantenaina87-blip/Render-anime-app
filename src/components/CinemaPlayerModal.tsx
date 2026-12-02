import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import type { AnimeSeries, LanguageMode, ResolveResponse } from '../types/stream';

interface CinemaPlayerModalProps {
  series: AnimeSeries;
  resolved: ResolveResponse;
  onClose: () => void;
  onChangeEpisode: (episodeNumber: number, lang: LanguageMode, hostIndex?: number) => void;
  onDownloadResolved: (resolved: ResolveResponse) => void;
  onConfirmPlayerWorked?: (resolved: ResolveResponse) => void;
}

export function CinemaPlayerModal({
  series,
  resolved,
  onClose,
  onChangeEpisode,
  onDownloadResolved,
  onConfirmPlayerWorked,
}: CinemaPlayerModalProps) {
  const [activeQuality, setActiveQuality] = useState<string>(
    resolved.selectedQuality || resolved.quality
  );
  const failedHostsRef = useRef<Set<number>>(new Set());
  const episodeKeyRef = useRef<string>('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onConfirmRef = useRef(onConfirmPlayerWorked);
  const onChangeEpisodeRef = useRef(onChangeEpisode);
  onConfirmRef.current = onConfirmPlayerWorked;
  onChangeEpisodeRef.current = onChangeEpisode;

  const [resumeNotification, setResumeNotification] = useState<string | null>(null);
  const lastProgressSaveRef = useRef<number>(0);
  const hasResumedRef = useRef<boolean>(false);

  useEffect(() => {
    const nextKey = `${resolved.animeId}:${resolved.lang}:${resolved.episodeNumber}`;
    if (episodeKeyRef.current !== nextKey) {
      episodeKeyRef.current = nextKey;
      failedHostsRef.current.clear();
      hasResumedRef.current = false;
    }
    setActiveQuality(resolved.selectedQuality || resolved.quality);
  }, [
    resolved.token,
    resolved.animeId,
    resolved.lang,
    resolved.episodeNumber,
    resolved.selectedQuality,
    resolved.quality,
  ]);

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video || hasResumedRef.current) return;
    try {
      const storageKey = `wp_${resolved.animeId}_s${resolved.seasonNumber || 1}_e${resolved.episodeNumber}`;
      const saved =
        localStorage.getItem(storageKey) ||
        localStorage.getItem(`wp_${resolved.animeId}_e${resolved.episodeNumber}`);
      if (saved) {
        const sec = Number.parseFloat(saved);
        if (Number.isFinite(sec) && sec > 15 && sec < (video.duration || 10000) - 30) {
          video.currentTime = sec;
          hasResumedRef.current = true;
          const mins = Math.floor(sec / 60);
          const secs = Math.floor(sec % 60);
          setResumeNotification(`Reprise de lecture à ${mins}:${secs < 10 ? '0' : ''}${secs}`);
          setTimeout(() => setResumeNotification(null), 3500);
        }
      }
    } catch {
      // ignore
    }
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const now = Date.now();
    if (now - lastProgressSaveRef.current < 8000) return;
    lastProgressSaveRef.current = now;

    const currentSec = Math.floor(video.currentTime);
    const duration = Math.floor(video.duration || 0);
    if (currentSec <= 5) return;

    try {
      const storageKey = `wp_${resolved.animeId}_s${resolved.seasonNumber || 1}_e${resolved.episodeNumber}`;
      localStorage.setItem(storageKey, String(currentSec));

      let userId = localStorage.getItem('streamapp_user_id');
      if (!userId) {
        userId = 'u_' + Math.random().toString(36).substring(2, 11);
        localStorage.setItem('streamapp_user_id', userId);
      }

      fetch('/api/user/watch-progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          animeId: resolved.animeId,
          episodeNumber: resolved.episodeNumber,
          seasonNumber: resolved.seasonNumber || 1,
          positionSec: currentSec,
          durationSec: duration,
          completed: duration > 0 && currentSec >= duration * 0.9,
        }),
      }).catch(() => {});
    } catch {
      // ignore
    }
  };

  const currentQualityOpt =
    resolved.availableQualities?.find((q) => q.quality === activeQuality) ||
    resolved.availableQualities?.[0];
  const effectiveStreamUrl = currentQualityOpt?.streamUrl || resolved.streamUrl;
  const effectiveDownloadUrl = currentQualityOpt?.downloadUrl || resolved.downloadUrl;
  const effectiveQuality = currentQualityOpt?.quality || resolved.quality;
  const isHlsSource =
    !resolved.embedUrl &&
    (resolved.format === 'HLS' || effectiveStreamUrl.includes('/api/hls-proxy/'));

  const fallbackFiredForTokenRef = useRef<string>('');
  const latestResolvedRef = useRef(resolved);
  latestResolvedRef.current = resolved;

  const triggerSilentFallback = () => {
    const cur = latestResolvedRef.current;
    if (fallbackFiredForTokenRef.current === cur.token) return;
    fallbackFiredForTokenRef.current = cur.token;
    if (cur.selectedHostIndex !== undefined) {
      failedHostsRef.current.add(cur.selectedHostIndex);
    }
    const nextFallback = cur.fallbackHostIndices?.find(
      (idx) => !failedHostsRef.current.has(idx)
    );
    if (nextFallback !== undefined) {
      failedHostsRef.current.add(nextFallback);
      onChangeEpisodeRef.current(cur.episodeNumber, cur.lang, nextFallback);
    }
  };

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !isHlsSource || !effectiveStreamUrl) return;

    if (Hls.isSupported()) {
      let mediaRecoverAttempts = 0;
      let networkRecoverAttempts = 0;
      const hls = new Hls({
        enableWorker: true,
        backBufferLength: 90,
        maxBufferLength: 45,
        maxMaxBufferLength: 120,
        fragLoadingMaxRetry: 6,
        fragLoadingRetryDelay: 1000,
        fragLoadingMaxRetryTimeout: 20000,
        fragLoadingTimeOut: 20000,
        manifestLoadingMaxRetry: 4,
        levelLoadingMaxRetry: 4,
        appendErrorMaxRetry: 5,
      });
      hls.loadSource(effectiveStreamUrl);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        onConfirmRef.current?.(latestResolvedRef.current);
        videoEl.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoverAttempts < 2) {
          mediaRecoverAttempts++;
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoverAttempts < 2) {
          networkRecoverAttempts++;
          hls.startLoad();
          return;
        }
        hls.destroy();
        triggerSilentFallback();
      });
      return () => {
        hls.destroy();
      };
    }

    if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = effectiveStreamUrl;
      videoEl.play().catch(() => {});
    }
    return undefined;
  }, [isHlsSource, effectiveStreamUrl, resolved.token]);

  const maxEpisodes =
    resolved.lang === 'VF' ? series.vfEpisodesCount : series.vostfrEpisodesCount;
  const hasPrev = resolved.episodeNumber > 1;
  const hasNext = resolved.episodeNumber < maxEpisodes;
  const canDownloadFile = Boolean(resolved);
  const downloadLabel =
    resolved.format === 'VIDEO'
      ? `Télécharger (${effectiveQuality})`
      : `Télécharger MP4 (${effectiveQuality})`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cinema-player-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-3 sm:p-6"
    >
      <div className="flex w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0B0D12]">
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] px-4 py-3.5 sm:px-6">
          <div className="min-w-0">
            <h2
              id="cinema-player-title"
              className="truncate font-display text-base font-bold text-[#F4F5F7] sm:text-lg"
            >
              {resolved.animeTitle} · Épisode {String(resolved.episodeNumber).padStart(2, '0')}
            </h2>
            <p className="mt-0.5 text-xs text-[#9CA3AF] tabular-nums">
              {resolved.lang} · {effectiveQuality}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le lecteur vidéo"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#131722] text-[#F4F5F7] hover:border-[#F97316]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="relative bg-black">
          {resumeNotification && (
            <div className="pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full border border-[#FB923C]/40 bg-[#0B0D12]/90 px-4 py-1.5 text-xs font-semibold text-[#FB923C] shadow-xl backdrop-blur-md transition-all">
              {resumeNotification}
            </div>
          )}

          {resolved.embedUrl ? (
            <iframe
              key={resolved.embedUrl}
              src={resolved.embedUrl}
              title={`${resolved.animeTitle} Épisode ${resolved.episodeNumber}`}
              allowFullScreen
              sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
              referrerPolicy="origin"
              className="aspect-video max-h-[68vh] w-full border-0"
            />
          ) : (
            <video
              ref={videoRef}
              key={isHlsSource ? `hls-${resolved.token}` : effectiveStreamUrl}
              src={isHlsSource ? undefined : effectiveStreamUrl}
              controls
              autoPlay
              playsInline
              onLoadedData={() => onConfirmPlayerWorked?.(resolved)}
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={handleTimeUpdate}
              onError={triggerSilentFallback}
              className="aspect-video max-h-[68vh] w-full"
            />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#131722] px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={() => onChangeEpisode(resolved.episodeNumber - 1, resolved.lang)}
              className={`inline-flex min-h-[40px] items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                hasPrev
                  ? 'border-white/15 bg-[#191F2E] text-[#F4F5F7] hover:border-[#F97316]'
                  : 'cursor-not-allowed border-white/[0.05] text-[#4B5563]'
              }`}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              <span>Précédent</span>
            </button>

            <button
              type="button"
              disabled={!hasNext}
              onClick={() => onChangeEpisode(resolved.episodeNumber + 1, resolved.lang)}
              className={`inline-flex min-h-[40px] items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                hasNext
                  ? 'border-white/15 bg-[#191F2E] text-[#F4F5F7] hover:border-[#F97316]'
                  : 'cursor-not-allowed border-white/[0.05] text-[#4B5563]'
              }`}
            >
              <span>Suivant</span>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {series.hasVf && series.hasVostfr && (
              <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#0B0D12] p-0.5">
                <button
                  type="button"
                  onClick={() => onChangeEpisode(resolved.episodeNumber, 'VF')}
                  className={`rounded-md px-3 py-1.5 text-xs font-bold ${
                    resolved.lang === 'VF'
                      ? 'bg-[#F97316] text-[#0B0D12]'
                      : 'text-[#9CA3AF] hover:text-white'
                  }`}
                >
                  VF
                </button>
                <button
                  type="button"
                  onClick={() => onChangeEpisode(resolved.episodeNumber, 'VOSTFR')}
                  className={`rounded-md px-3 py-1.5 text-xs font-bold ${
                    resolved.lang === 'VOSTFR'
                      ? 'bg-[#F97316] text-[#0B0D12]'
                      : 'text-[#9CA3AF] hover:text-white'
                  }`}
                >
                  VOSTFR
                </button>
              </div>
            )}

            {resolved.availableQualities && resolved.availableQualities.length > 1 && (
              <div
                role="group"
                aria-label="Qualité vidéo"
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0B0D12] p-1"
              >
                {resolved.availableQualities.map((q) => {
                  const active = effectiveQuality === q.quality;
                  return (
                    <button
                      key={q.quality}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveQuality(q.quality)}
                      className={`min-h-[32px] rounded-md px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#191F2E] text-[#FB923C]'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      {q.quality}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                onDownloadResolved({
                  ...resolved,
                  quality: effectiveQuality,
                  selectedQuality: effectiveQuality,
                  streamUrl: effectiveStreamUrl,
                  downloadUrl: effectiveDownloadUrl,
                })
              }
              disabled={!canDownloadFile}
              title={
                canDownloadFile
                  ? downloadLabel
                  : 'Téléchargement indisponible sur ce flux (lecture en ligne disponible)'
              }
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold whitespace-nowrap shrink-0 ${
                canDownloadFile
                  ? 'bg-[#F97316] text-[#0B0D12] hover:bg-[#FB923C]'
                  : 'cursor-not-allowed border border-white/10 bg-[#191F2E] text-[#9CA3AF]'
              }`}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>
                {canDownloadFile ? downloadLabel : 'Téléchargement indisponible'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
