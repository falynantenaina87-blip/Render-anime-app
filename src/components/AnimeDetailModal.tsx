import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  Flag,
  ListChecks,
  Play,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import type {
  AnimeDetail,
  AnimeSeries,
  BatchResolveEpisodeResult,
  BatchResolveResponse,
  EpisodeItem,
  LanguageMode,
  ReportKind,
  ResolveResponse,
} from '../types/stream';

interface AnimeDetailModalProps {
  series: AnimeSeries;
  initialLang: LanguageMode;
  activePlayback: {
    series: AnimeSeries;
    resolved: ResolveResponse;
  } | null;
  onClose: () => void;
  onWatch: (
    series: AnimeSeries,
    episodeNumber: number,
    lang: LanguageMode,
    seasonNumber?: number
  ) => void;
  onDownload: (
    series: AnimeSeries,
    episodeNumber: number,
    lang: LanguageMode,
    seasonNumber?: number
  ) => void;
  onChangeEpisodeDirect: (
    episodeNumber: number,
    lang: LanguageMode,
    hostIndex?: number,
    seasonNumber?: number
  ) => void;
  onDownloadResolved: (resolved: ResolveResponse) => void;
  onConfirmPlayerWorked?: (resolved: ResolveResponse) => void;
  onAvailabilityUpdated?: (detail: AnimeDetail) => void;
  onOpenReport: (opts: {
    kind: ReportKind;
    title: string;
    animeId?: string;
    lang?: LanguageMode;
    episodeNumber?: number;
  }) => void;
  onRecordBatchDownloads?: (
    series: AnimeSeries,
    results: BatchResolveEpisodeResult[],
    seasonNumber?: number
  ) => void;
  onRequestBatchDownload?: (
    series: AnimeSeries,
    episodeNumbers: number[],
    lang: LanguageMode,
    seasonNumber?: number
  ) => void;
  externalBatchResult?: {
    seriesId: string;
    seasonNumber?: number;
    lang: LanguageMode;
    response: BatchResolveResponse;
  } | null;
}

const CHUNK_SIZE = 50;
const MAX_BATCH_EPISODES = 24;

export function AnimeDetailModal({
  series,
  initialLang,
  activePlayback,
  onClose,
  onWatch,
  onDownload,
  onChangeEpisodeDirect,
  onDownloadResolved,
  onConfirmPlayerWorked,
  onAvailabilityUpdated,
  onOpenReport,
  onRecordBatchDownloads,
  onRequestBatchDownload,
  externalBatchResult,
}: AnimeDetailModalProps) {
  const [detail, setDetail] = useState<AnimeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [selectedSeason, setSelectedSeason] = useState<number>(
    () => series.seasons?.[0]?.seasonNumber || 1
  );
  const [lang, setLang] = useState<LanguageMode>(() => {
    if (initialLang === 'VF' && series.hasVf) return 'VF';
    if (initialLang === 'VOSTFR' && series.hasVostfr) return 'VOSTFR';
    return series.defaultLang;
  });
  const [chunkIndex, setChunkIndex] = useState(0);

  // Batch selection & multi-bot probing state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedEpisodes, setSelectedEpisodes] = useState<number[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchReport, setBatchReport] = useState<BatchResolveResponse | null>(null);

  // Embedded top-stage player state
  const resolvedForThisSeries =
    activePlayback && activePlayback.series.id === series.id
      ? activePlayback.resolved
      : null;

  const [activeQuality, setActiveQuality] = useState<string>(
    resolvedForThisSeries?.selectedQuality || resolvedForThisSeries?.quality || ''
  );
  const failedHostsRef = useRef<Set<number>>(new Set());
  const episodeKeyRef = useRef<string>('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onConfirmRef = useRef(onConfirmPlayerWorked);
  const onChangeDirectRef = useRef(onChangeEpisodeDirect);
  onConfirmRef.current = onConfirmPlayerWorked;
  onChangeDirectRef.current = onChangeEpisodeDirect;

  useEffect(() => {
    setSelectedSeason(series.seasons?.[0]?.seasonNumber || 1);
  }, [series.id]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const refreshSuffix = refreshNonce > 0 ? '?refresh=1' : '';
    fetch(`/api/anime/${encodeURIComponent(series.id)}${refreshSuffix}`)
      .then((res) => {
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<AnimeDetail>;
      })
      .then((data) => {
        if (active) {
          setDetail(data);
          setLoading(false);
          if (data.seasons && data.seasons.length > 0) {
            setSelectedSeason((cur) =>
              data.seasons!.some((s) => s.seasonNumber === cur)
                ? cur
                : data.seasons![0].seasonNumber
            );
          }
          if (data.isAvailable !== false) {
            if (lang === 'VF' && !data.hasVf && data.hasVostfr) setLang('VOSTFR');
            if (lang === 'VOSTFR' && !data.hasVostfr && data.hasVf) setLang('VF');
          }
          onAvailabilityUpdated?.(data);
        }
      })
      .catch(() => {
        if (active) {
          setError('Impossible de charger la liste des épisodes.');
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [series.id, refreshNonce]);

  useEffect(() => {
    setChunkIndex(0);
    setSelectedEpisodes([]);
    setBatchReport(null);
    setBatchError(null);
  }, [lang, selectedSeason, series.id]);

  useEffect(() => {
    if (
      externalBatchResult &&
      externalBatchResult.seriesId === series.id &&
      (externalBatchResult.seasonNumber || 1) === selectedSeason &&
      externalBatchResult.lang === lang
    ) {
      setBatchReport(externalBatchResult.response);
      setBatchError(null);
      setSelectionMode(true);
    }
  }, [externalBatchResult, series.id, selectedSeason, lang]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  useEffect(() => {
    if (!resolvedForThisSeries) return;
    const nextKey = `${resolvedForThisSeries.animeId}:${resolvedForThisSeries.lang}:${resolvedForThisSeries.episodeNumber}`;
    if (episodeKeyRef.current !== nextKey) {
      episodeKeyRef.current = nextKey;
      failedHostsRef.current.clear();
    }
    setActiveQuality(
      resolvedForThisSeries.selectedQuality || resolvedForThisSeries.quality || ''
    );
  }, [
    resolvedForThisSeries?.token,
    resolvedForThisSeries?.animeId,
    resolvedForThisSeries?.lang,
    resolvedForThisSeries?.episodeNumber,
    resolvedForThisSeries?.selectedQuality,
    resolvedForThisSeries?.quality,
  ]);

  const currentQualityOpt =
    resolvedForThisSeries?.availableQualities?.find((q) => q.quality === activeQuality) ||
    resolvedForThisSeries?.availableQualities?.[0];
  const effectiveStreamUrl =
    currentQualityOpt?.streamUrl || resolvedForThisSeries?.streamUrl || '';
  const effectiveDownloadUrl =
    currentQualityOpt?.downloadUrl || resolvedForThisSeries?.downloadUrl || '';
  const effectiveQuality =
    currentQualityOpt?.quality || resolvedForThisSeries?.quality || '';
  const isHlsSource = Boolean(
    resolvedForThisSeries &&
      !resolvedForThisSeries.embedUrl &&
      (resolvedForThisSeries.format === 'HLS' ||
        effectiveStreamUrl.includes('/api/hls-proxy/'))
  );

  const triggerSilentFallback = () => {
    if (!resolvedForThisSeries) return;
    if (resolvedForThisSeries.selectedHostIndex !== undefined) {
      failedHostsRef.current.add(resolvedForThisSeries.selectedHostIndex);
    }
    const nextFallback = resolvedForThisSeries.fallbackHostIndices?.find(
      (idx) => !failedHostsRef.current.has(idx)
    );
    if (nextFallback !== undefined) {
      failedHostsRef.current.add(nextFallback);
      onChangeDirectRef.current(
        resolvedForThisSeries.episodeNumber,
        resolvedForThisSeries.lang,
        nextFallback,
        resolvedForThisSeries.seasonNumber || selectedSeason
      );
    }
  };

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !resolvedForThisSeries || !isHlsSource || !effectiveStreamUrl) return;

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
        onConfirmRef.current?.(resolvedForThisSeries);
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
  }, [isHlsSource, effectiveStreamUrl, resolvedForThisSeries]);

  const effectiveSeries = detail || series;
  const seasonsList =
    detail?.seasons && detail.seasons.length > 0
      ? detail.seasons
      : series.seasons && series.seasons.length > 0
      ? series.seasons
      : null;
  const activeSeasonDetail =
    detail?.seasons?.find((s) => s.seasonNumber === selectedSeason) || null;
  const activeSeasonEntry =
    seasonsList?.find((s) => s.seasonNumber === selectedSeason) || null;

  const seasonHasVf = activeSeasonDetail
    ? activeSeasonDetail.hasVf
    : activeSeasonEntry
    ? activeSeasonEntry.hasVf
    : effectiveSeries.hasVf;
  const seasonHasVostfr = activeSeasonDetail
    ? activeSeasonDetail.hasVostfr
    : activeSeasonEntry
    ? activeSeasonEntry.hasVostfr
    : effectiveSeries.hasVostfr;

  const vfCount = activeSeasonDetail
    ? activeSeasonDetail.episodesByLang.VF.length
    : activeSeasonEntry
    ? activeSeasonEntry.vfEpisodesCount
    : detail
    ? detail.episodesByLang.VF.length
    : effectiveSeries.vfEpisodesCount;
  const vostfrCount = activeSeasonDetail
    ? activeSeasonDetail.episodesByLang.VOSTFR.length
    : activeSeasonEntry
    ? activeSeasonEntry.vostfrEpisodesCount
    : detail
    ? detail.episodesByLang.VOSTFR.length
    : effectiveSeries.vostfrEpisodesCount;

  useEffect(() => {
    if (lang === 'VF' && !seasonHasVf && seasonHasVostfr) {
      setLang('VOSTFR');
    } else if (lang === 'VOSTFR' && !seasonHasVostfr && seasonHasVf) {
      setLang('VF');
    }
  }, [lang, seasonHasVf, seasonHasVostfr]);

  const totalSeriesVf = detail ? detail.vfEpisodesCount : effectiveSeries.vfEpisodesCount;
  const totalSeriesVostfr = detail ? detail.vostfrEpisodesCount : effectiveSeries.vostfrEpisodesCount;
  const isUnavailable =
    !loading &&
    !error &&
    detail !== null &&
    (detail.isAvailable === false || (totalSeriesVf === 0 && totalSeriesVostfr === 0));

  const episodes: EpisodeItem[] = activeSeasonDetail
    ? activeSeasonDetail.episodesByLang[lang] || []
    : detail
    ? detail.episodesByLang[lang] || []
    : [];
  const totalChunks = Math.max(1, Math.ceil(episodes.length / CHUNK_SIZE));
  const safeChunk = Math.min(chunkIndex, totalChunks - 1);
  const visibleEpisodes = episodes.slice(
    safeChunk * CHUNK_SIZE,
    safeChunk * CHUNK_SIZE + CHUNK_SIZE
  );

  const firstPlayableEpisode = episodes[0]?.number || 1;
  const playingSeasonNum = resolvedForThisSeries?.seasonNumber || 1;
  const playingSeasonDetail =
    detail?.seasons?.find((s) => s.seasonNumber === playingSeasonNum) || null;
  const maxActiveEpisodes = playingSeasonDetail
    ? resolvedForThisSeries?.lang === 'VF'
      ? playingSeasonDetail.episodesByLang.VF.length
      : playingSeasonDetail.episodesByLang.VOSTFR.length
    : resolvedForThisSeries?.lang === 'VF'
    ? vfCount
    : vostfrCount;
  const hasPrev = Boolean(
    resolvedForThisSeries && resolvedForThisSeries.episodeNumber > 1
  );
  const hasNext = Boolean(
    resolvedForThisSeries && resolvedForThisSeries.episodeNumber < maxActiveEpisodes
  );
  const canDownloadPlaying = Boolean(resolvedForThisSeries);

  function toggleEpisodeSelection(epNum: number) {
    setSelectedEpisodes((prev) => {
      if (prev.includes(epNum)) {
        return prev.filter((n) => n !== epNum);
      }
      if (prev.length >= MAX_BATCH_EPISODES) {
        return prev;
      }
      return [...prev, epNum].sort((a, b) => a - b);
    });
  }

  function handleSelectVisiblePage() {
    const nums = visibleEpisodes.map((e) => e.number).slice(0, MAX_BATCH_EPISODES);
    setSelectedEpisodes(nums);
  }

  async function handleRunBatchDownload() {
    if (selectedEpisodes.length === 0) return;
    if (onRequestBatchDownload) {
      setBatchError(null);
      onRequestBatchDownload(series, selectedEpisodes, lang, selectedSeason);
      return;
    }
    setBatchRunning(true);
    setBatchError(null);
    setBatchReport(null);
    try {
      const res = await fetch('/api/batch-resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: series.id,
          seasonNumber: selectedSeason,
          lang,
          episodeNumbers: selectedEpisodes,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as BatchResolveResponse & {
        error?: string;
      };
      if (!res.ok) {
        setBatchError(payload.error || 'Impossible de préparer la sélection pour le moment.');
        return;
      }
      setBatchReport(payload);

      const downloadableResults = payload.results.filter(
        (r) => r.downloadable && r.downloadUrl && r.token
      );
      if (downloadableResults.length > 0) {
        const verifiedDownloads: typeof downloadableResults = [];
        const seasonTag = selectedSeason > 1 ? `-s${selectedSeason}` : '';
        for (let index = 0; index < downloadableResults.length; index++) {
          const item = downloadableResults[index];
          if (!item.downloadUrl || !item.token) continue;
          const qualityTag = (item.quality || '720p').toUpperCase();
          try {
            const checkRes = await fetch(
              `/api/download-check/${encodeURIComponent(item.token)}?q=${encodeURIComponent(qualityTag)}&animeId=${encodeURIComponent(series.id)}&s=${selectedSeason}&ep=${item.episodeNumber}&lang=${item.lang}`
            );
            if (!checkRes.ok) continue;
          } catch {
            continue;
          }
          verifiedDownloads.push(item);
          const link = document.createElement('a');
          link.href = item.downloadUrl;
          link.download = `${series.slug}${seasonTag}-ep-${String(item.episodeNumber).padStart(3, '0')}-${item.lang.toLowerCase()}-${qualityTag.toLowerCase()}.mp4`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          if (index < downloadableResults.length - 1) {
            await new Promise((r) => setTimeout(r, 2200));
          }
        }
        if (verifiedDownloads.length > 0) {
          onRecordBatchDownloads?.(series, verifiedDownloads, selectedSeason);
        }
      }
    } catch {
      setBatchError('Impossible de préparer les téléchargements pour le moment.');
    } finally {
      setBatchRunning(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="anime-detail-title"
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/80 p-0 backdrop-blur-sm sm:items-center sm:p-5"
    >
      <div className="relative flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-white/[0.1] bg-[#131722] sm:rounded-2xl">
        {/* Top Modal Header */}
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] bg-[#0B0D12] px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-[#9CA3AF] tabular-nums">
              {series.year} · {series.genres.join(' / ')} · {series.rating.toFixed(1)} ★
            </p>
            <h2
              id="anime-detail-title"
              className="truncate font-display text-lg font-extrabold text-[#F4F5F7] sm:text-xl"
            >
              {series.title}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                onOpenReport({
                  kind: isUnavailable ? 'unavailable_anime' : 'broken_episode',
                  title: series.title,
                  animeId: series.id,
                  lang,
                  episodeNumber: resolvedForThisSeries?.episodeNumber,
                })
              }
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] hover:border-[#F97316] hover:text-white whitespace-nowrap"
            >
              <Flag className="h-3.5 w-3.5 text-[#FB923C]" aria-hidden="true" />
              <span className="hidden sm:inline">Signaler</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={`Fermer la fiche ${series.title}`}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#191F2E] text-[#F4F5F7] hover:border-[#F97316]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {/* 1. TOP PLAYER STAGE (Always shown at the top of the anime page) */}
          <section aria-label="Lecteur vidéo" className="border-b border-white/[0.08] bg-black">
            {resolvedForThisSeries ? (
              <div>
                <div className="bg-black">
                  {resolvedForThisSeries.embedUrl ? (
                    <iframe
                      key={resolvedForThisSeries.embedUrl}
                      src={resolvedForThisSeries.embedUrl}
                      title={`${resolvedForThisSeries.animeTitle} Épisode ${resolvedForThisSeries.episodeNumber}`}
                      allowFullScreen
                      sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
                      referrerPolicy="origin"
                      className="aspect-video max-h-[46vh] w-full border-0"
                    />
                  ) : (
                    <video
                      ref={videoRef}
                      key={
                        isHlsSource
                          ? `hls-${resolvedForThisSeries.token}`
                          : effectiveStreamUrl
                      }
                      src={isHlsSource ? undefined : effectiveStreamUrl}
                      controls
                      autoPlay
                      playsInline
                      onLoadedData={() =>
                        onConfirmPlayerWorked?.(resolvedForThisSeries)
                      }
                      onError={triggerSilentFallback}
                      className="aspect-video max-h-[46vh] w-full"
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0B0D12] px-4 py-3 sm:px-6">
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold text-[#F4F5F7] tabular-nums">
                      {(resolvedForThisSeries.seasonNumber || 1) > 1
                        ? `Saison ${resolvedForThisSeries.seasonNumber} · `
                        : ''}
                      Épisode{' '}
                      {String(resolvedForThisSeries.episodeNumber).padStart(2, '0')} ·{' '}
                      {resolvedForThisSeries.lang} · {effectiveQuality}
                    </p>
                    <p className="text-xs text-[#9CA3AF]">
                      Lecture en cours · {resolvedForThisSeries.lang} · {effectiveQuality}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!hasPrev}
                      onClick={() =>
                        onWatch(
                          series,
                          resolvedForThisSeries.episodeNumber - 1,
                          resolvedForThisSeries.lang,
                          resolvedForThisSeries.seasonNumber || selectedSeason
                        )
                      }
                      className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        hasPrev
                          ? 'border-white/15 bg-[#191F2E] text-[#F4F5F7] hover:border-[#F97316]'
                          : 'cursor-not-allowed border-white/[0.05] text-[#4B5563]'
                      }`}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Préc.</span>
                    </button>

                    <button
                      type="button"
                      disabled={!hasNext}
                      onClick={() =>
                        onWatch(
                          series,
                          resolvedForThisSeries.episodeNumber + 1,
                          resolvedForThisSeries.lang,
                          resolvedForThisSeries.seasonNumber || selectedSeason
                        )
                      }
                      className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        hasNext
                          ? 'border-white/15 bg-[#191F2E] text-[#F4F5F7] hover:border-[#F97316]'
                          : 'cursor-not-allowed border-white/[0.05] text-[#4B5563]'
                      }`}
                    >
                      <span>Suiv.</span>
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>

                    {resolvedForThisSeries.availableQualities &&
                      resolvedForThisSeries.availableQualities.length > 1 && (
                        <div
                          role="group"
                          aria-label="Qualité vidéo"
                          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#131722] p-0.5"
                        >
                          {resolvedForThisSeries.availableQualities.map((q) => (
                            <button
                              key={q.quality}
                              type="button"
                              onClick={() => setActiveQuality(q.quality)}
                              className={`min-h-[30px] rounded-md px-2 py-1 text-xs font-bold ${
                                effectiveQuality === q.quality
                                  ? 'bg-[#F97316] text-[#0B0D12]'
                                  : 'text-[#9CA3AF] hover:text-white'
                              }`}
                            >
                              {q.quality}
                            </button>
                          ))}
                        </div>
                      )}

                    <button
                      type="button"
                      disabled={!canDownloadPlaying}
                      onClick={() =>
                        onDownloadResolved({
                          ...resolvedForThisSeries,
                          quality: effectiveQuality,
                          selectedQuality: effectiveQuality,
                          streamUrl: effectiveStreamUrl,
                          downloadUrl: effectiveDownloadUrl,
                        })
                      }
                      className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap ${
                        canDownloadPlaying
                          ? 'bg-[#F97316] text-[#0B0D12] hover:bg-[#FB923C]'
                          : 'cursor-not-allowed border border-white/10 bg-[#191F2E] text-[#6B7280]'
                      }`}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{canDownloadPlaying ? 'Télécharger' : 'Lecture seule'}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="relative flex min-h-[210px] items-end overflow-hidden sm:min-h-[260px]">
                <img
                  src={series.backdropUrl || series.posterUrl}
                  alt={series.title}
                  className="absolute inset-0 h-full w-full object-cover opacity-55"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-t from-[#0B0D12] via-[#0B0D12]/65 to-[#0B0D12]/25"
                />
                <div className="relative z-10 flex w-full flex-col gap-3 p-5 sm:flex-row sm:items-end sm:justify-between sm:p-6">
                  <div className="max-w-2xl">
                    <p className="text-xs font-semibold text-[#FB923C]">
                      {isUnavailable
                        ? 'Aucun épisode disponible pour le moment'
                        : 'Lecteur prêt · Sélectionnez un épisode ci-dessous'}
                    </p>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#D1D5DB] sm:text-sm">
                      {series.synopsis}
                    </p>
                  </div>

                  {!isUnavailable && !loading && episodes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onWatch(series, firstPlayableEpisode, lang, selectedSeason)}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl bg-[#F97316] px-5 py-2.5 text-sm font-bold text-[#0B0D12] transition-colors hover:bg-[#FB923C] whitespace-nowrap"
                    >
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                      <span>
                        Regarder {seasonsList && seasonsList.length > 1 ? `S${selectedSeason} ` : ''}Ép.{' '}
                        {String(firstPlayableEpisode).padStart(2, '0')} ({lang})
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 2. CONTROLS BAR (Season switcher + Language + Multi-select toggle + Chunk tabs) */}
          {!isUnavailable && (
            <div className="flex flex-col gap-3 border-b border-white/[0.08] bg-[#0B0D12]/60 px-4 py-3 sm:px-6">
              {seasonsList && seasonsList.length > 1 && (
                <div
                  role="group"
                  aria-label="Choisir la saison"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {seasonsList.map((s) => {
                    const isActiveSeason = s.seasonNumber === selectedSeason;
                    const seasonEpCount = lang === 'VF' ? s.vfEpisodesCount : s.vostfrEpisodesCount;
                    return (
                      <button
                        key={`season-tab-${s.seasonNumber}`}
                        type="button"
                        onClick={() => setSelectedSeason(s.seasonNumber)}
                        className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                          isActiveSeason
                            ? 'bg-[#F97316] text-[#0B0D12]'
                            : 'border border-white/10 bg-[#0B0D12] text-[#D1D5DB] hover:border-[#F97316]/60 hover:text-white'
                        }`}
                      >
                        {s.label}
                        {seasonEpCount > 0 ? ` (${seasonEpCount})` : ''}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div
                  role="group"
                  aria-label="Choisir la langue"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0B0D12] p-1"
                >
                  <button
                    type="button"
                    disabled={!seasonHasVf}
                    onClick={() => setLang('VF')}
                    className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                      lang === 'VF'
                        ? 'bg-[#F97316] text-[#0B0D12]'
                        : seasonHasVf
                        ? 'text-[#D1D5DB] hover:text-white'
                        : 'cursor-not-allowed text-[#4B5563]'
                    }`}
                  >
                    VF {seasonHasVf ? `(${vfCount})` : '(Indisp.)'}
                  </button>
                  <button
                    type="button"
                    disabled={!seasonHasVostfr}
                    onClick={() => setLang('VOSTFR')}
                    className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                      lang === 'VOSTFR'
                        ? 'bg-[#F97316] text-[#0B0D12]'
                        : seasonHasVostfr
                        ? 'text-[#D1D5DB] hover:text-white'
                        : 'cursor-not-allowed text-[#4B5563]'
                    }`}
                  >
                    VOSTFR {seasonHasVostfr ? `(${vostfrCount})` : '(Indisp.)'}
                  </button>
                </div>

                {episodes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode((prev) => !prev);
                      setBatchReport(null);
                      setBatchError(null);
                    }}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                      selectionMode
                        ? 'border-[#F97316] bg-[#191F2E] text-[#FB923C]'
                        : 'border-white/10 bg-[#191F2E] text-[#D1D5DB] hover:border-[#F97316]/60 hover:text-white'
                    }`}
                  >
                    <ListChecks className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {selectionMode ? 'Quitter la sélection' : 'Sélection téléchargement'}
                    </span>
                  </button>
                )}
              </div>

              {totalChunks > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {Array.from({ length: totalChunks }, (_, idx) => {
                    const start = idx * CHUNK_SIZE + 1;
                    const end = Math.min((idx + 1) * CHUNK_SIZE, episodes.length);
                    const active = safeChunk === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setChunkIndex(idx)}
                        className={`min-h-[36px] rounded-lg px-3 py-1 text-xs font-semibold tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'border border-[#F97316]/50 bg-[#191F2E] text-[#FB923C]'
                            : 'border border-white/[0.08] bg-[#0B0D12] text-[#9CA3AF] hover:text-white'
                        }`}
                      >
                        {start}–{end}
                      </button>
                    );
                  })}
                </div>
              )}
              </div>
            </div>
          )}

          {/* 3. MULTI-BOT BATCH DOWNLOAD BAR & REPORT */}
          {selectionMode && !isUnavailable && episodes.length > 0 && (
            <div className="border-b border-white/[0.08] bg-[#191F2E]/70 px-4 py-3.5 sm:px-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-[#D1D5DB]">
                  <ListChecks className="h-4 w-4 shrink-0 text-[#FB923C]" aria-hidden="true" />
                  <span className="tabular-nums font-semibold">
                    {selectedEpisodes.length} épisode(s) sélectionné(s) (max {MAX_BATCH_EPISODES})
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSelectVisiblePage}
                    className="min-h-[34px] rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-1 text-xs font-semibold text-[#D1D5DB] hover:border-[#F97316]"
                  >
                    Tout sélectionner (page)
                  </button>
                  {selectedEpisodes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedEpisodes([])}
                      className="min-h-[34px] rounded-lg border border-white/10 bg-[#0B0D12] px-3 py-1 text-xs font-semibold text-[#9CA3AF] hover:text-white"
                    >
                      Effacer
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={selectedEpisodes.length === 0 || batchRunning}
                    onClick={handleRunBatchDownload}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#F97316] px-4 py-1.5 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-40 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {batchRunning
                        ? 'Préparation en cours…'
                        : `Télécharger la sélection (${selectedEpisodes.length})`}
                    </span>
                  </button>
                </div>
              </div>

              {batchError && (
                <p className="text-xs font-medium text-[#FCA5A5]">{batchError}</p>
              )}

              {batchReport && (
                <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <p className="font-bold text-[#F4F5F7] tabular-nums">
                      {batchReport.downloadableCount}/{batchReport.totalRequested} épisode(s) prêt(s) en MP4
                    </p>
                    <span className="text-[#9CA3AF]">
                      Seuls les épisodes téléchargeables en MP4 sont inclus
                    </span>
                  </div>

                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {batchReport.results.map((item) => (
                      <li
                        key={`batch-${item.episodeNumber}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#131722] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-[#F4F5F7] tabular-nums">
                            Épisode {String(item.episodeNumber).padStart(2, '0')}
                          </p>
                          <p
                            className={`truncate text-[11px] ${
                              item.downloadable ? 'text-[#4ADE80]' : 'text-[#9CA3AF]'
                            }`}
                          >
                            {item.downloadable
                              ? `Prêt (${item.quality || 'HD'})`
                              : item.reason || 'Lecture en ligne uniquement'}
                          </p>
                        </div>

                        {item.downloadable && item.downloadUrl && (
                          <a
                            href={item.downloadUrl}
                            download
                            className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-md bg-[#F97316] px-2.5 py-1 text-[11px] font-bold text-[#0B0D12] hover:bg-[#FB923C]"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                            <span>MP4</span>
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* 4. BOTTOM EPISODE LIST */}
          <div className="p-4 sm:p-6">
            {loading && (
              <p className="py-12 text-center text-sm text-[#9CA3AF]">
                Chargement des épisodes…
              </p>
            )}

            {error && (
              <p className="py-12 text-center text-sm text-[#FCA5A5]">{error}</p>
            )}

            {isUnavailable && (
              <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D12] p-8 text-center">
                <AlertCircle
                  className="mx-auto h-8 w-8 text-[#FB923C]"
                  aria-hidden="true"
                />
                <h3 className="mt-3 font-display text-lg font-bold text-[#F4F5F7]">
                  L’animé n’est pas disponible dans StreamApp
                </h3>
                <p className="mx-auto mt-1.5 max-w-md text-sm text-[#9CA3AF]">
                  {detail?.availabilityMessage ||
                    'Aucun épisode disponible pour cet animé pour le moment. Vous pouvez notifier l’administrateur pour qu’il ajoute les liens.'}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReport({
                        kind: 'unavailable_anime',
                        title: series.title,
                        animeId: series.id,
                        lang,
                      })
                    }
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C]"
                  >
                    <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Signaler à l’administrateur</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRefreshNonce((n) => n + 1)}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-white/15 bg-[#191F2E] px-4 py-2 text-xs font-semibold text-[#F4F5F7] transition-colors hover:border-[#F97316]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Actualiser les épisodes</span>
                  </button>
                </div>
              </div>
            )}

            {!loading && !error && !isUnavailable && visibleEpisodes.length === 0 && (
              <p className="py-12 text-center text-sm text-[#9CA3AF]">
                Aucun épisode disponible dans cette langue.
              </p>
            )}

            {!loading && !error && !isUnavailable && visibleEpisodes.length > 0 && (
              <ul className="divide-y divide-white/[0.06]">
                {visibleEpisodes.map((ep) => {
                  const isSelected = selectedEpisodes.includes(ep.number);
                  const isPlaying =
                    resolvedForThisSeries?.episodeNumber === ep.number &&
                    resolvedForThisSeries?.lang === lang &&
                    (resolvedForThisSeries?.seasonNumber || 1) === selectedSeason;

                  return (
                    <li
                      key={`s${selectedSeason}-${lang}-${ep.number}`}
                      className={`flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between ${
                        isPlaying ? 'bg-[#191F2E]/50 -mx-3 px-3 rounded-xl' : ''
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {selectionMode && (
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={isSelected}
                            aria-label={`Sélectionner ${ep.title}`}
                            onClick={() => toggleEpisodeSelection(ep.number)}
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                              isSelected
                                ? 'border-[#F97316] bg-[#F97316] text-[#0B0D12]'
                                : 'border-white/15 bg-[#0B0D12] text-[#9CA3AF] hover:border-[#F97316]'
                            }`}
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Square className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        )}

                        <div className="min-w-0">
                          <p className="font-display text-sm font-bold text-[#F4F5F7] tabular-nums">
                            {ep.title}
                            {isPlaying && (
                              <span className="ml-2 text-xs font-semibold text-[#FB923C]">
                                · En lecture
                              </span>
                            )}
                          </p>
                          <p className="mt-0.5 text-xs text-[#9CA3AF] tabular-nums">
                            {ep.durationMinutes} min
                            {ep.isManualOverride ? ' · Disponible' : ''}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onWatch(series, ep.number, lang, selectedSeason)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] transition-colors hover:bg-[#FB923C] whitespace-nowrap shrink-0"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          <span>Regarder</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onDownload(series, ep.number, lang, selectedSeason)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#191F2E] px-4 py-2 text-xs font-semibold text-[#F4F5F7] transition-colors hover:border-[#F97316]/60 whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Télécharger</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
