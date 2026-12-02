import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, ExternalLink, Film, Play, X } from 'lucide-react';
import type {
  AdSlotConfig,
  AnimeSeries,
  BatchResolveResponse,
  LanguageMode,
  ResolveResponse,
} from '../types/stream';
import { isSafePublicHttpUrl } from '../utils/source1Parser';

export type GateIntent = 'watch' | 'download' | 'batch_download';

interface AdGateModalProps {
  series: AnimeSeries;
  seasonNumber?: number;
  episodeNumber: number;
  batchEpisodeNumbers?: number[];
  lang: LanguageMode;
  intent: GateIntent;
  adConfig: AdSlotConfig;
  onCancel: () => void;
  onComplete: (resolved: ResolveResponse, intent: GateIntent) => void;
  onBatchComplete?: (batchResult: BatchResolveResponse) => void;
}

export function AdGateModal({
  series,
  seasonNumber = 1,
  episodeNumber,
  batchEpisodeNumbers,
  lang,
  intent,
  adConfig,
  onCancel,
  onComplete,
  onBatchComplete,
}: AdGateModalProps) {
  const adsDisabled = adConfig.enabled === false || adConfig.durationSeconds <= 0;
  const [secondsLeft, setSecondsLeft] = useState(adsDisabled ? 0 : adConfig.durationSeconds);
  const [resolved, setResolved] = useState<ResolveResponse | null>(null);
  const [batchResult, setBatchResult] = useState<BatchResolveResponse | null>(null);
  const [selectedQuality, setSelectedQuality] = useState<string>('');
  const [resolveError, setResolveError] = useState<string | null>(null);

  const batchKey = (batchEpisodeNumbers || []).join(',');

  useEffect(() => {
    let active = true;
    setResolved(null);
    setBatchResult(null);
    setSelectedQuality('');
    setResolveError(null);

    if (intent === 'batch_download') {
      const eps =
        batchEpisodeNumbers && batchEpisodeNumbers.length > 0
          ? batchEpisodeNumbers
          : [episodeNumber];
      fetch('/api/batch-resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: series.id,
          seasonNumber,
          lang,
          episodeNumbers: eps,
        }),
      })
        .then(async (res) => {
          const data = (await res.json().catch(() => ({}))) as BatchResolveResponse & {
            error?: string;
          };
          if (!res.ok) {
            throw new Error(data.error || `HTTP ${res.status}`);
          }
          return data;
        })
        .then((data) => {
          if (active) {
            setBatchResult(data);
          }
        })
        .catch((err: unknown) => {
          if (active) {
            const msg =
              err instanceof Error && err.message
                ? err.message
                : 'Impossible de vérifier les téléchargements pour le moment.';
            setResolveError(msg);
          }
        });

      return () => {
        active = false;
      };
    }

    fetch('/api/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        animeId: series.id,
        seasonNumber,
        episodeNumber,
        lang,
        intent,
      }),
    })
      .then(async (res) => {
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as ResolveResponse;
      })
      .then((data) => {
        if (active) {
          setResolved(data);
          const native480p =
            intent === 'download' &&
            data.availableQualities?.some((q) => q.quality === '480P' && !q.isAutoConverted);
          setSelectedQuality(
            native480p
              ? '480P'
              : data.selectedQuality || data.quality || data.availableQualities?.[0]?.quality || ''
          );
        }
      })
      .catch(() => {
        if (active) {
          setResolveError('Chargement momentanément occupé. Réessayez dans quelques secondes.');
        }
      });

    return () => {
      active = false;
    };
  }, [series.id, seasonNumber, episodeNumber, lang, intent, batchKey]);

  useEffect(() => {
    const dur = adsDisabled ? 0 : adConfig.durationSeconds;
    setSecondsLeft(dur);
    if (dur === 0) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [adsDisabled, adConfig.durationSeconds, series.id, seasonNumber, episodeNumber, lang, intent, batchKey]);

  const isBatch = intent === 'batch_download';
  const isUnavailable =
    !isBatch &&
    (resolved?.isAvailable === false || resolved?.sourceStatus === 'unavailable');
  const isDataReady = isBatch ? batchResult !== null : resolved !== null && !isUnavailable;
  const unlocked = secondsLeft === 0 && isDataReady;
  const progressPct = adsDisabled
    ? isDataReady
      ? 100
      : 50
    : Math.round(
        ((adConfig.durationSeconds - secondsLeft) / Math.max(1, adConfig.durationSeconds)) * 100
      );
  const safeSponsorHref = isSafePublicHttpUrl(adConfig.targetUrl) ? adConfig.targetUrl : '#';
  const activeQualityOption =
    resolved?.availableQualities?.find((q) => q.quality === selectedQuality) ||
    resolved?.availableQualities?.[0];
  const displayQuality = activeQualityOption?.quality || resolved?.quality || '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ad-gate-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-white/[0.12] bg-[#131722]">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#9CA3AF] tabular-nums">
              {isBatch
                ? `${series.title}${seasonNumber > 1 ? ` · Saison ${seasonNumber}` : ''} · ${batchEpisodeNumbers?.length || 1} épisode(s) sélectionné(s) · ${lang}`
                : `${series.title}${seasonNumber > 1 ? ` · Saison ${seasonNumber}` : ''} · Épisode ${String(episodeNumber).padStart(2, '0')} · ${lang}`}
            </p>
            <h2
              id="ad-gate-title"
              className="mt-0.5 font-display text-lg font-bold text-[#F4F5F7]"
            >
              {isUnavailable
                ? 'Animé indisponible'
                : isBatch
                ? 'Préparation du téléchargement multiple'
                : intent === 'watch'
                ? 'Préparation de la lecture HD'
                : resolved && resolved.hasDirectDownload === false
                ? 'Lecture en ligne disponible'
                : resolved?.format === 'VIDEO'
                ? 'Préparation du téléchargement vidéo'
                : 'Préparation du téléchargement MP4'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onCancel}
            aria-label="Fermer la fenêtre publicitaire"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#191F2E] text-[#D1D5DB] hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {isUnavailable ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-6 text-center">
              <AlertCircle
                className="mx-auto h-7 w-7 text-[#FB923C]"
                aria-hidden="true"
              />
              <p className="mt-3 font-display text-base font-bold text-[#F4F5F7]">
                L’animé n’est pas disponible dans StreamApp
              </p>
              <p className="mt-1 text-xs text-[#9CA3AF]">
                Aucun épisode disponible pour cet animé pour le moment.
              </p>
            </div>
          ) : (
            <>
              {!adsDisabled && (
                <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0B0D12]">
                  <div className="relative">
                    <video
                      src="/api/ad-media"
                      autoPlay
                      muted
                      loop
                      playsInline
                      aria-label="Aperçu vidéo sponsorisé"
                      className="aspect-video w-full object-cover"
                    />
                    <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-[#0B0D12]/80 to-transparent px-4 py-3 text-xs">
                      <span className="font-semibold text-[#F4F5F7]">{adConfig.sponsorName}</span>
                      <span className="font-mono font-bold text-[#FB923C] tabular-nums">
                        {secondsLeft > 0 ? `Déblocage dans ${secondsLeft} s` : 'Prêt'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0B0D12] px-4 py-3.5">
                    <p className="max-w-sm text-sm font-medium leading-snug text-[#F4F5F7]">
                      {adConfig.headline}
                    </p>
                    {safeSponsorHref !== '#' && (
                      <a
                        href={safeSponsorHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316] whitespace-nowrap shrink-0"
                      >
                        <span>{adConfig.ctaLabel}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              )}

              {isBatch && (
                <div className="flex items-center justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-[#0B0D12] px-3.5 py-3 text-xs">
                  <div className="flex items-center gap-2 text-[#D1D5DB]">
                    <Film className="h-4 w-4 shrink-0 text-[#FB923C]" aria-hidden="true" />
                    <span>
                      {batchResult
                        ? `${batchResult.downloadableCount}/${batchResult.totalRequested} épisode(s) MP4 prêt(s)`
                        : 'Préparation des épisodes en cours…'}
                    </span>
                  </div>
                </div>
              )}

              {!isBatch &&
                resolved?.availableQualities &&
                resolved.availableQualities.length > 0 &&
                resolved.hasDirectDownload !== false && (
                  <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-[#0B0D12] px-3.5 py-3">
                    <span className="text-xs font-semibold text-[#D1D5DB]">
                      {intent === 'download'
                        ? resolved.format === 'VIDEO'
                          ? 'Choix de qualité :'
                          : 'Choix de qualité MP4 :'
                        : 'Qualité vidéo :'}
                    </span>
                    <div
                      role="group"
                      aria-label="Choisir la qualité vidéo"
                      className="flex flex-wrap gap-1.5"
                    >
                      {resolved.availableQualities.map((opt) => {
                        const isSelected = displayQuality === opt.quality;
                        return (
                          <button
                            key={opt.quality}
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() => setSelectedQuality(opt.quality)}
                            className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
                              isSelected
                                ? 'bg-[#F97316] text-[#0B0D12]'
                                : 'border border-white/10 bg-[#191F2E] text-[#D1D5DB] hover:border-[#F97316] hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

              <div>
                <div className="flex items-center justify-between text-xs text-[#9CA3AF] tabular-nums">
                  <span>
                    {resolveError
                      ? resolveError
                      : unlocked
                      ? isBatch
                        ? 'Épisodes prêts'
                        : intent === 'download'
                        ? 'Téléchargement prêt'
                        : 'Lecture prête'
                      : isBatch
                      ? 'Préparation des téléchargements…'
                      : 'Préparation de votre épisode…'}
                  </span>
                  <span>{progressPct}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#0B0D12]">
                  <div
                    className="h-full bg-[#F97316] transition-all duration-500"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[42px] rounded-lg px-4 py-2 text-xs font-semibold text-[#9CA3AF] hover:text-white"
            >
              {isUnavailable ? 'Fermer' : 'Annuler'}
            </button>

            {!isUnavailable && (
              <button
                type="button"
                disabled={!unlocked}
                onClick={() => {
                  if (isBatch) {
                    if (batchResult) {
                      onBatchComplete?.(batchResult);
                    }
                    return;
                  }
                  if (!resolved) return;
                  const finalResolved: ResolveResponse = activeQualityOption
                    ? {
                        ...resolved,
                        quality: activeQualityOption.quality,
                        selectedQuality: activeQualityOption.quality,
                        streamUrl: activeQualityOption.streamUrl,
                        downloadUrl: activeQualityOption.downloadUrl,
                      }
                    : resolved;
                  onComplete(finalResolved, intent);
                }}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-5 py-2 text-sm font-bold transition-colors whitespace-nowrap shrink-0 ${
                  unlocked
                    ? 'bg-[#F97316] text-[#0B0D12] hover:bg-[#FB923C]'
                    : 'cursor-not-allowed bg-[#191F2E] text-[#6B7280]'
                }`}
              >
                {unlocked ? (
                  isBatch ? (
                    <>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {batchResult && batchResult.downloadableCount > 0
                          ? `Télécharger les ${batchResult.downloadableCount} MP4`
                          : 'Voir le récapitulatif'}
                      </span>
                    </>
                  ) : intent === 'watch' || resolved?.hasDirectDownload === false ? (
                    <>
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                      <span>
                        {intent === 'download' ? 'Ouvrir la lecture en ligne' : 'Lancer la lecture'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {resolved?.format === 'VIDEO'
                          ? `Télécharger (${displayQuality})`
                          : `Télécharger le MP4 (${displayQuality})`}
                      </span>
                    </>
                  )
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span className="tabular-nums">Patientez {secondsLeft} s…</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
