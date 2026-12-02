import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Flag, Search, Sparkles, X } from 'lucide-react';
import { AdGateModal, type GateIntent } from './components/AdGateModal';
import { AdminConsoleModal } from './components/AdminConsoleModal';
import { AnimeCard } from './components/AnimeCard';
import { AnimeDetailModal } from './components/AnimeDetailModal';
import { AnnouncementBanner } from './components/AnnouncementBanner';
import { CinemaPlayerModal } from './components/CinemaPlayerModal';
import { DownloadsView } from './components/DownloadsView';
import { Header } from './components/Header';
import { HeroSpotlight } from './components/HeroSpotlight';
import { ReportAnimeModal } from './components/ReportAnimeModal';
import type {
  AdSlotConfig,
  AnimeDetail,
  AnimeSeries,
  BatchResolveEpisodeResult,
  BatchResolveResponse,
  DownloadedEpisode,
  LanguageMode,
  NavTab,
  ReportKind,
  ResolveResponse,
  SiteHighlightsResponse,
} from './types/stream';
import {
  createInitialWatchAdState,
  recordWatchAdShown,
  recordWatchWithoutAd,
  shouldShowWatchAd,
} from './utils/adCadence';

const SECRET_ADMIN_HASH = '#/__adm_7x9k2';

const DOWNLOADS_STORAGE_KEY = 'streamapp_downloads_v1';

const GENRE_FILTERS = [
  'Tous',
  'Action',
  'Aventure',
  'Shōnen',
  'Seinen',
  'Dark Fantasy',
  'Fantastique',
  'Surnaturel',
  'Science-Fiction',
  'Isekai',
  'Comédie',
  'Drame',
  'Romance',
  'Mystère',
  'Thriller',
  'Sport',
  'Horreur',
  'Slice of Life',
];

type SortMode = 'default' | 'rating' | 'recent' | 'title';

function loadSavedDownloads(): DownloadedEpisode[] {
  try {
    const raw = localStorage.getItem(DOWNLOADS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DownloadedEpisode[]) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('discover');
  const [catalog, setCatalog] = useState<AnimeSeries[]>([]);
  const [tmdbPages, setTmdbPages] = useState(3);
  const [hasMoreTmdb, setHasMoreTmdb] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [langFilter, setLangFilter] = useState<LanguageMode | 'ALL'>('VF');
  const [genreFilter, setGenreFilter] = useState('Tous');
  const [sortMode, setSortMode] = useState<SortMode>('default');

  const [selectedSeries, setSelectedSeries] = useState<AnimeSeries | null>(null);
  const [gateRequest, setGateRequest] = useState<{
    series: AnimeSeries;
    seasonNumber?: number;
    episodeNumber: number;
    batchEpisodeNumbers?: number[];
    lang: LanguageMode;
    intent: GateIntent;
  } | null>(null);
  const [watchAdState, setWatchAdState] = useState(createInitialWatchAdState);
  const [externalBatchResult, setExternalBatchResult] = useState<{
    seriesId: string;
    seasonNumber?: number;
    lang: LanguageMode;
    response: BatchResolveResponse;
  } | null>(null);

  const [activePlayback, setActivePlayback] = useState<{
    series: AnimeSeries;
    resolved: ResolveResponse;
  } | null>(null);

  const [downloads, setDownloads] = useState<DownloadedEpisode[]>(loadSavedDownloads);
  const [adConfig, setAdConfig] = useState<AdSlotConfig>({
    durationSeconds: 15,
    sponsorName: 'Partenaire Cinéma · Sponsor',
    headline: 'Lecture HD et téléchargement MP4 offerts grâce au sponsor de la séance',
    ctaLabel: 'Découvrir l’offre partenaire',
    targetUrl: 'https://example.org/sponsor',
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Discreet admin state (Bearer token strictly in React memory)
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [catalogRefreshNonce, setCatalogRefreshNonce] = useState(0);

  // Public site highlights (announcements + staff picks)
  const [highlights, setHighlights] = useState<SiteHighlightsResponse>({
    announcements: [],
    staffPicksTitle: 'Suggestions de la semaine',
    staffPicks: [],
  });

  // User report modal state
  const [reportModal, setReportModal] = useState<{
    kind: ReportKind;
    title: string;
    animeId?: string;
    lang?: LanguageMode;
    episodeNumber?: number;
  } | null>(null);

  function notify(msg: string) {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 3500);
  }

  const loadHighlights = useCallback(() => {
    fetch('/api/site-highlights')
      .then((res) => (res.ok ? (res.json() as Promise<SiteHighlightsResponse>) : null))
      .then((data) => {
        if (data) setHighlights(data);
      })
      .catch(() => {
        // Non-blocking
      });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(DOWNLOADS_STORAGE_KEY, JSON.stringify(downloads));
    } catch {
      // Ignore storage quota errors
    }
  }, [downloads]);

  useEffect(() => {
    fetch('/api/ads/config')
      .then((res) => (res.ok ? (res.json() as Promise<AdSlotConfig>) : null))
      .then((cfg) => {
        if (cfg) setAdConfig(cfg);
      })
      .catch(() => {
        // Keep defaults
      });
    loadHighlights();
  }, [loadHighlights]);

  // Discreet admin triggers: secret URL hash or Ctrl+Shift+Alt+A
  useEffect(() => {
    const checkHash = () => {
      if (window.location.hash === SECRET_ADMIN_HASH) {
        setAdminOpen(true);
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}`
        );
      }
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);

    const handleKeyCombo = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setAdminOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyCombo);

    return () => {
      window.removeEventListener('hashchange', checkHash);
      window.removeEventListener('keydown', handleKeyCombo);
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'downloads') return;
    let active = true;
    if (catalog.length === 0) {
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    setError(null);

    const params = new URLSearchParams();
    if (activeTab === 'catalog') {
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (langFilter !== 'ALL') params.set('lang', langFilter);
      if (genreFilter !== 'Tous') params.set('genre', genreFilter);
      if (sortMode !== 'default') params.set('sort', sortMode);
    } else if (activeTab === 'latest') {
      params.set('section', 'latest');
      if (langFilter !== 'ALL') params.set('lang', langFilter);
    } else {
      // Découvrir: load broad catalog (ALL languages so VOSTFR-only highlights like Frieren appear too)
      params.set('lang', 'ALL');
    }
    params.set('pages', String(tmdbPages));

    const timer = window.setTimeout(() => {
      fetch(`/api/catalog?${params.toString()}`)
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return (await res.json()) as { items: AnimeSeries[]; hasMoreTmdb?: boolean };
        })
        .then((data) => {
          if (active) {
            setCatalog(data.items || []);
            setHasMoreTmdb(Boolean(data.hasMoreTmdb));
            setLoading(false);
            setLoadingMore(false);
          }
        })
        .catch(() => {
          if (active) {
            setError('Impossible de charger le catalogue pour le moment.');
            setLoading(false);
            setLoadingMore(false);
          }
        });
    }, activeTab === 'catalog' && searchQuery ? 180 : 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [searchQuery, langFilter, genreFilter, sortMode, activeTab, tmdbPages, catalogRefreshNonce]);

  const heroSeries = useMemo(() => {
    return (
      catalog.find((s) => !s.isCustomAdmin && s.posterUrl) ||
      catalog.find((s) => s.posterUrl) ||
      catalog[0] ||
      null
    );
  }, [catalog]);

  const latestItems = useMemo(() => {
    return catalog
      .filter((item) => item.isLatest || item.year >= 2022)
      .sort((a, b) => b.year - a.year || b.rating - a.rating);
  }, [catalog]);

  const topRatedItems = useMemo(() => {
    return [...catalog]
      .filter((item) => item.id !== heroSeries?.id)
      .sort((a, b) => b.rating - a.rating || b.year - a.year)
      .slice(0, 4);
  }, [catalog, heroSeries?.id]);

  function handleFocusSearch() {
    setActiveTab('catalog');
    window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  }

  function handleExploreGenreFromDiscover(genre: string) {
    setGenreFilter(genre);
    setLangFilter('ALL');
    setActiveTab('catalog');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleRequestWatch(
    series: AnimeSeries,
    episodeNumber: number,
    lang: LanguageMode,
    seasonNumber = 1
  ) {
    if (
      adConfig.enabled !== false &&
      adConfig.durationSeconds > 0 &&
      shouldShowWatchAd(watchAdState, series.id, episodeNumber)
    ) {
      setGateRequest({ series, seasonNumber, episodeNumber, lang, intent: 'watch' });
      return;
    }

    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: series.id,
          seasonNumber,
          episodeNumber,
          lang,
          intent: 'watch',
        }),
      });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      const resolved = (await res.json()) as ResolveResponse;
      if (resolved.isAvailable === false || resolved.sourceStatus === 'unavailable') {
        notify("Cet animé n'est pas disponible dans StreamApp.");
        return;
      }
      setWatchAdState((prev) => recordWatchWithoutAd(prev));
      setActivePlayback({ series, resolved });
    } catch {
      notify('Impossible de charger cet épisode.');
    }
  }

  function handleRequestDownload(
    series: AnimeSeries,
    episodeNumber: number,
    lang: LanguageMode,
    seasonNumber = 1
  ) {
    setGateRequest({ series, seasonNumber, episodeNumber, lang, intent: 'download' });
  }

  function handleRequestBatchDownload(
    series: AnimeSeries,
    episodeNumbers: number[],
    lang: LanguageMode,
    seasonNumber = 1
  ) {
    if (episodeNumbers.length === 0) return;
    setGateRequest({
      series,
      seasonNumber,
      episodeNumber: episodeNumbers[0],
      batchEpisodeNumbers: episodeNumbers,
      lang,
      intent: 'batch_download',
    });
  }

  async function triggerFileDownload(resolved: ResolveResponse, seriesPoster: string) {
    let activeResolved = resolved;
    const activeSeason = activeResolved.seasonNumber || 1;

    if (activeResolved.hasDirectDownload === false || activeResolved.format === 'EMBED') {
      notify('Recherche d’un autre lecteur pour le téléchargement…');
      try {
        const rescueRes = await fetch('/api/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: activeResolved.animeId,
            seasonNumber: activeSeason,
            episodeNumber: activeResolved.episodeNumber,
            lang: activeResolved.lang,
            intent: 'download',
            excludePlayerLabel: activeResolved.playerLabel,
          }),
        });
        if (!rescueRes.ok) {
          notify('Téléchargement indisponible pour cet épisode, lecture en ligne disponible.');
          return;
        }
        const rescued = (await rescueRes.json()) as ResolveResponse;
        if (
          rescued.isAvailable === false ||
          rescued.sourceStatus === 'unavailable' ||
          rescued.hasDirectDownload === false ||
          rescued.format === 'EMBED' ||
          !rescued.token
        ) {
          notify('Téléchargement indisponible pour cet épisode, lecture en ligne disponible.');
          return;
        }
        activeResolved = rescued;
        setActivePlayback((prev) =>
          prev &&
          prev.resolved.animeId === rescued.animeId &&
          (prev.resolved.seasonNumber || 1) === activeSeason &&
          prev.resolved.episodeNumber === rescued.episodeNumber &&
          prev.resolved.lang === rescued.lang
            ? { ...prev, resolved: rescued }
            : prev
        );
      } catch {
        notify('Téléchargement indisponible pour cet épisode, lecture en ligne disponible.');
        return;
      }
    }

    const chosenQuality = (
      activeResolved.selectedQuality ||
      activeResolved.quality ||
      '720P'
    ).toUpperCase();

    try {
      const checkRes = await fetch(
        `/api/download-check/${encodeURIComponent(activeResolved.token)}?q=${encodeURIComponent(chosenQuality)}&animeId=${encodeURIComponent(activeResolved.animeId)}&s=${activeSeason}&ep=${activeResolved.episodeNumber}&lang=${activeResolved.lang}`
      );
      if (checkRes.status === 404) {
        const refreshRes = await fetch('/api/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: activeResolved.animeId,
            seasonNumber: activeSeason,
            episodeNumber: activeResolved.episodeNumber,
            lang: activeResolved.lang,
            hostIndex: activeResolved.selectedHostIndex,
            intent: 'download',
          }),
        });
        if (refreshRes.ok) {
          const fresh = (await refreshRes.json()) as ResolveResponse;
          if (fresh.hasDirectDownload === false || fresh.format === 'EMBED') {
            notify('Téléchargement indisponible pour cet épisode, lecture en ligne disponible.');
            return;
          }
          const matchingQ =
            fresh.availableQualities?.find((q) => q.quality === chosenQuality) ||
            fresh.availableQualities?.[0];
          activeResolved = matchingQ
            ? {
                ...fresh,
                quality: matchingQ.quality,
                selectedQuality: matchingQ.quality,
                streamUrl: matchingQ.streamUrl,
                downloadUrl: matchingQ.downloadUrl,
              }
            : fresh;
        } else {
          notify('Session expirée, relancez le téléchargement.');
          return;
        }
      } else if (!checkRes.ok) {
        const errPayload = (await checkRes.json().catch(() => ({}))) as { error?: string };
        notify(
          errPayload.error ||
            'Téléchargement indisponible sur ce lecteur externe.'
        );
        return;
      }
    } catch {
      notify('Impossible de démarrer le téléchargement.');
      return;
    }

    const finalQuality = (
      activeResolved.selectedQuality ||
      activeResolved.quality ||
      chosenQuality
    ).toUpperCase();
    const seasonTag = activeSeason > 1 ? `-s${activeSeason}` : '';
    const link = document.createElement('a');
    link.href = activeResolved.downloadUrl;
    link.download = `${activeResolved.animeId}${seasonTag}-ep-${String(activeResolved.episodeNumber).padStart(3, '0')}-${activeResolved.lang.toLowerCase()}-${finalQuality.toLowerCase()}.mp4`;
    document.body.appendChild(link);
    link.click();
    link.remove();

    const key = `${activeResolved.animeId}${seasonTag}-${activeResolved.lang}-${activeResolved.episodeNumber}`;
    const dateLabel = new Date().toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: 'short',
    });

    setDownloads((prev) => {
      const filtered = prev.filter((d) => d.key !== key);
      return [
        {
          key,
          animeId: activeResolved.animeId,
          animeTitle: activeResolved.animeTitle,
          posterUrl: seriesPoster,
          seasonNumber: activeSeason,
          episodeNumber: activeResolved.episodeNumber,
          lang: activeResolved.lang,
          playerLabel: activeResolved.playerLabel,
          quality: finalQuality,
          downloadUrl: activeResolved.downloadUrl,
          streamUrl: activeResolved.streamUrl,
          downloadedAt: dateLabel,
        },
        ...filtered,
      ];
    });

    notify(
      `Téléchargement lancé : ${activeResolved.animeTitle}${activeSeason > 1 ? ` S${activeSeason}` : ''} Ép. ${String(activeResolved.episodeNumber).padStart(2, '0')} (${activeResolved.lang} · ${finalQuality})`
    );
  }

  function handleGateComplete(resolved: ResolveResponse, intent: GateIntent) {
    const series = gateRequest?.series;
    setGateRequest(null);
    if (!series) return;

    if (resolved.isAvailable === false || resolved.sourceStatus === 'unavailable') {
      notify("Cet animé n'est pas disponible dans StreamApp.");
      return;
    }

    if (intent === 'watch') {
      setWatchAdState((prev) =>
        recordWatchAdShown(prev, series.id, resolved.episodeNumber)
      );
      setActivePlayback({ series, resolved });
    } else if (resolved.hasDirectDownload === false || resolved.format === 'EMBED') {
      notify('Téléchargement indisponible pour cet épisode, lecture en ligne ouverte.');
      setActivePlayback({ series, resolved });
    } else {
      triggerFileDownload(resolved, series.posterUrl);
    }
  }

  async function handleBatchGateComplete(batchResult: BatchResolveResponse) {
    const series = gateRequest?.series;
    const lang = gateRequest?.lang;
    const seasonNumber = gateRequest?.seasonNumber || batchResult.seasonNumber || 1;
    setGateRequest(null);
    if (!series || !lang) return;

    setExternalBatchResult({
      seriesId: series.id,
      seasonNumber,
      lang,
      response: batchResult,
    });

    const downloadableResults = batchResult.results.filter(
      (r) => r.downloadable && r.downloadUrl && r.token
    );
    if (downloadableResults.length === 0) {
      notify('Aucun épisode téléchargeable n’est disponible dans cette sélection.');
      return;
    }

    const verifiedDownloads: typeof downloadableResults = [];
    const seasonTag = seasonNumber > 1 ? `-s${seasonNumber}` : '';
    for (let index = 0; index < downloadableResults.length; index++) {
      const item = downloadableResults[index];
      if (!item.downloadUrl || !item.token) continue;
      const qualityTag = (item.quality || '720p').toUpperCase();
      try {
        const checkRes = await fetch(
          `/api/download-check/${encodeURIComponent(item.token)}?q=${encodeURIComponent(qualityTag)}&animeId=${encodeURIComponent(series.id)}&s=${seasonNumber}&ep=${item.episodeNumber}&lang=${item.lang}`
        );
        if (!checkRes.ok) {
          continue;
        }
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
      handleRecordBatchDownloads(series, verifiedDownloads, seasonNumber);
    } else {
      notify('Téléchargement momentanément indisponible pour cette sélection.');
    }
  }

  async function handleConfirmPlayerWorked(resolved: ResolveResponse) {
    if (resolved.selectedHostIndex === undefined) return;
    try {
      await fetch('/api/memory/player', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: resolved.animeId,
          seasonNumber: resolved.seasonNumber || 1,
          lang: resolved.lang,
          episodeNumber: resolved.episodeNumber,
          hostIndex: resolved.selectedHostIndex,
          playerLabel: resolved.playerLabel,
          format: resolved.format,
          quality: resolved.quality,
          source:
            resolved.sourceOrigin === 'source1' || resolved.sourceOrigin === 'source2'
              ? resolved.sourceOrigin
              : undefined,
        }),
      });
    } catch {
      // Non-blocking memory sync
    }
  }

  function handleAvailabilityUpdated(detail: AnimeDetail) {
    setCatalog((prev) =>
      prev.map((item) =>
        item.id === detail.id
          ? {
              ...item,
              isAvailable: detail.isAvailable,
              availabilityMessage: detail.availabilityMessage,
              hasVf: detail.hasVf,
              hasVostfr: detail.hasVostfr,
              vfEpisodesCount: detail.vfEpisodesCount,
              vostfrEpisodesCount: detail.vostfrEpisodesCount,
              seasons: detail.seasons ?? item.seasons,
              seasonsCount: detail.seasonsCount ?? item.seasonsCount,
              rememberedPlayerLabel: detail.rememberedPlayerLabel,
            }
          : item
      )
    );
  }

  async function handlePlayerSwitchEpisode(
    episodeNumber: number,
    lang: LanguageMode,
    hostIndex?: number,
    seasonNumber?: number
  ) {
    const targetSeries = activePlayback?.series || selectedSeries;
    if (!targetSeries) return;
    const effectiveSeason = seasonNumber ?? activePlayback?.resolved.seasonNumber ?? 1;
    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: targetSeries.id,
          seasonNumber: effectiveSeason,
          episodeNumber,
          lang,
          hostIndex,
        }),
      });
      if (!res.ok) throw new Error('Resolve failed');
      const resolved = (await res.json()) as ResolveResponse;
      setActivePlayback({ series: targetSeries, resolved });
    } catch {
      notify('Impossible de charger cet épisode.');
    }
  }

  function handleRecordBatchDownloads(
    series: AnimeSeries,
    results: BatchResolveEpisodeResult[],
    seasonNumber = 1
  ) {
    const dateLabel = new Date().toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: 'short',
    });
    const seasonTag = seasonNumber > 1 ? `-s${seasonNumber}` : '';

    setDownloads((prev) => {
      const next = [...prev];
      for (const item of results) {
        if (!item.downloadable || !item.downloadUrl) continue;
        const key = `${series.id}${seasonTag}-${item.lang}-${item.episodeNumber}`;
        const existingIdx = next.findIndex((d) => d.key === key);
        if (existingIdx >= 0) next.splice(existingIdx, 1);
        next.unshift({
          key,
          animeId: series.id,
          animeTitle: series.title,
          posterUrl: series.posterUrl,
          seasonNumber,
          episodeNumber: item.episodeNumber,
          lang: item.lang,
          playerLabel: item.playerLabel || 'Lecteur MP4',
          quality: (item.quality || '720P').toUpperCase(),
          downloadUrl: item.downloadUrl,
          streamUrl: item.streamUrl || item.downloadUrl,
          downloadedAt: dateLabel,
        });
      }
      return next;
    });

    if (results.length > 0) {
      notify(
        `${results.length} téléchargement(s) lancé(s) pour ${series.title}${seasonNumber > 1 ? ` (Saison ${seasonNumber})` : ''}.`
      );
    }
  }

  async function handleOpenAnimeById(animeId: string) {
    const found = catalog.find((s) => s.id.toLowerCase() === animeId.toLowerCase());
    if (found) {
      setSelectedSeries(found);
      return;
    }
    try {
      const res = await fetch(`/api/anime/${encodeURIComponent(animeId)}`);
      if (res.ok) {
        const detail = (await res.json()) as AnimeDetail;
        setSelectedSeries(detail);
      }
    } catch {
      notify('Impossible d’ouvrir cet animé.');
    }
  }

  function handleReplaySavedDownload(item: DownloadedEpisode) {
    const matchedSeries =
      catalog.find((s) => s.id === item.animeId) || {
        id: item.animeId,
        slug: item.animeId,
        title: item.animeTitle,
        synopsis: '',
        year: 2024,
        rating: 8.5,
        genres: ['Animation'],
        posterUrl: item.posterUrl,
        backdropUrl: '',
        accentHue: '#F97316',
        hasVf: item.lang === 'VF',
        hasVostfr: item.lang === 'VOSTFR',
        defaultLang: item.lang,
        vfEpisodesCount: item.episodeNumber,
        vostfrEpisodesCount: item.episodeNumber,
        isLatest: false,
        latestEpisodeLabel: '',
        sourceSynced: true,
      };

    setActivePlayback({
      series: matchedSeries,
      resolved: {
        token: item.key,
        animeId: item.animeId,
        animeTitle: item.animeTitle,
        seasonNumber: item.seasonNumber || 1,
        episodeNumber: item.episodeNumber,
        lang: item.lang,
        playerLabel: item.playerLabel,
        format: 'MP4',
        quality: item.quality,
        streamUrl: item.streamUrl,
        downloadUrl: item.downloadUrl,
        isLiveSource: false,
      },
    });
  }

  const preferredCardLang: LanguageMode = langFilter === 'VOSTFR' ? 'VOSTFR' : 'VF';

  return (
    <div id="top" className="min-h-screen bg-[#0B0D12] text-[#F4F5F7] pb-20 md:pb-12">
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onFocusSearch={handleFocusSearch}
        downloadsCount={downloads.length}
      />

      <AnnouncementBanner
        announcements={highlights.announcements}
        onOpenAnime={handleOpenAnimeById}
      />

      <main className="mx-auto max-w-[1280px] space-y-10 px-4 pt-6 sm:px-6 lg:pt-8">
        {activeTab === 'downloads' && (
          <DownloadsView
            downloads={downloads}
            onReplayDownload={handleReplaySavedDownload}
            onRemoveDownload={(key) =>
              setDownloads((prev) => prev.filter((item) => item.key !== key))
            }
          />
        )}

        {activeTab === 'discover' && (
          <>
            {heroSeries && (
              <HeroSpotlight
                series={heroSeries}
                preferredLang={preferredCardLang}
                onWatch={handleRequestWatch}
                onDownload={handleRequestDownload}
                onOpenDetail={setSelectedSeries}
              />
            )}

            {highlights.staffPicks.length > 0 && (
              <section aria-label={highlights.staffPicksTitle}>
                <div className="mb-4 flex items-baseline justify-between gap-4">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-5 w-5 text-[#FB923C]" aria-hidden="true" />
                    <div>
                      <h2 className="font-display text-xl font-extrabold text-[#F4F5F7] sm:text-2xl">
                        {highlights.staffPicksTitle}
                      </h2>
                      <p className="mt-0.5 text-xs text-[#9CA3AF]">
                        Sélection recommandée à regarder cette semaine
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4">
                  {highlights.staffPicks.map((pick) => {
                    const pickSeries =
                      pick.series ||
                      catalog.find((s) => s.id.toLowerCase() === pick.animeId.toLowerCase());
                    if (!pickSeries) return null;
                    return (
                      <div key={`pick-${pick.animeId}`} className="space-y-1.5">
                        <AnimeCard
                          series={pickSeries}
                          preferredLang="ALL"
                          subtitleOverride={pick.note || undefined}
                          onSelect={setSelectedSeries}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {loading && catalog.length === 0 && (
              <p className="py-12 text-center text-sm text-[#9CA3AF]">
                Chargement de la sélection…
              </p>
            )}

            {error && <p className="py-12 text-center text-sm text-[#FCA5A5]">{error}</p>}

            {!loading && !error && latestItems.length > 0 && (
              <section aria-label="Dernières sorties">
                <div className="mb-4 flex items-baseline justify-between gap-4">
                  <div>
                    <h2 className="font-display text-xl font-extrabold text-[#F4F5F7] sm:text-2xl">
                      Dernières sorties
                    </h2>
                    <p className="mt-0.5 text-xs text-[#9CA3AF]">
                      Épisodes récents ajoutés en VF et VOSTFR
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('latest')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#FB923C] hover:underline whitespace-nowrap shrink-0"
                  >
                    <span>Toutes les nouveautés</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4">
                  {latestItems.slice(0, 4).map((series) => (
                    <AnimeCard
                      key={`discover-latest-${series.id}`}
                      series={series}
                      preferredLang="ALL"
                      subtitleOverride={`${series.latestEpisodeLabel} · ${series.rating.toFixed(1)} ★`}
                      onSelect={setSelectedSeries}
                    />
                  ))}
                </div>
              </section>
            )}

            {!loading && !error && topRatedItems.length > 0 && (
              <section aria-label="Sélection les mieux notés">
                <div className="mb-4 flex items-baseline justify-between gap-4">
                  <div>
                    <h2 className="font-display text-xl font-extrabold text-[#F4F5F7] sm:text-2xl">
                      Sélection les mieux notés
                    </h2>
                    <p className="mt-0.5 text-xs text-[#9CA3AF]">
                      Classiques incontournables et séries plébiscitées
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSortMode('rating');
                      setGenreFilter('Tous');
                      setActiveTab('catalog');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#FB923C] hover:underline whitespace-nowrap shrink-0"
                  >
                    <span>Tout le catalogue</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4">
                  {topRatedItems.map((series) => (
                    <AnimeCard
                      key={`discover-top-${series.id}`}
                      series={series}
                      preferredLang="ALL"
                      onSelect={setSelectedSeries}
                    />
                  ))}
                </div>
              </section>
            )}

            <section
              aria-label="Explorer par catégorie"
              className="rounded-2xl border border-white/[0.08] bg-[#131722] p-5 sm:p-6"
            >
              <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-[#F4F5F7] sm:text-xl">
                    Explorer par catégorie
                  </h2>
                  <p className="mt-0.5 text-xs text-[#9CA3AF]">
                    Accédez directement aux animés d’un genre précis dans le catalogue
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setGenreFilter('Tous');
                    setActiveTab('catalog');
                  }}
                  className="text-xs font-semibold text-[#FB923C] hover:underline whitespace-nowrap shrink-0"
                >
                  Ouvrir le catalogue complet
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {GENRE_FILTERS.filter((g) => g !== 'Tous').map((genre) => (
                  <button
                    key={`discover-genre-${genre}`}
                    type="button"
                    onClick={() => handleExploreGenreFromDiscover(genre)}
                    className="min-h-[38px] rounded-lg border border-white/[0.08] bg-[#0B0D12] px-3.5 py-2 text-xs font-semibold text-[#D1D5DB] transition-colors hover:border-[#F97316]/60 hover:text-[#FB923C] whitespace-nowrap shrink-0"
                  >
                    {genre}
                  </button>
                ))}
              </div>
            </section>
          </>
        )}

        {activeTab === 'latest' && (
          <section aria-label="Nouveautés et sorties récentes" className="space-y-6">
            <div className="flex flex-col gap-4 border-b border-white/[0.08] pb-5 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h1 className="font-display text-2xl font-extrabold text-[#F4F5F7] sm:text-3xl">
                  Nouveautés &amp; sorties récentes
                </h1>
                <p className="mt-1 text-sm text-[#9CA3AF]">
                  Séries en cours et mises à jour récentes classées par date de sortie.
                </p>
              </div>

              <div
                role="group"
                aria-label="Filtrer les nouveautés par langue"
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#131722] p-1 self-start sm:self-auto"
              >
                {(
                  [
                    { id: 'VF', label: 'VF' },
                    { id: 'VOSTFR', label: 'VOSTFR' },
                    { id: 'ALL', label: 'Tout' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={`latest-lang-${opt.id}`}
                    type="button"
                    onClick={() => setLangFilter(opt.id)}
                    className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                      langFilter === opt.id
                        ? 'bg-[#F97316] text-[#0B0D12]'
                        : 'text-[#D1D5DB] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {loading && (
              <p className="py-14 text-center text-sm text-[#9CA3AF]">
                Chargement des nouveautés…
              </p>
            )}

            {error && <p className="py-14 text-center text-sm text-[#FCA5A5]">{error}</p>}

            {!loading && !error && catalog.length === 0 && (
              <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-10 text-center">
                <p className="font-display text-base font-bold text-[#F4F5F7]">
                  Aucune nouveauté dans cette langue
                </p>
                <p className="mt-1 text-sm text-[#9CA3AF]">
                  Passez sur « Tout » pour voir aussi les nouveautés disponibles en VOSTFR.
                </p>
              </div>
            )}

            {!loading && !error && catalog.length > 0 && (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4">
                {catalog.map((series) => (
                  <AnimeCard
                    key={`latest-${series.id}`}
                    series={series}
                    preferredLang={langFilter}
                    subtitleOverride={`${series.year} · ${series.latestEpisodeLabel} · ${series.rating.toFixed(1)} ★`}
                    onSelect={setSelectedSeries}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'catalog' && (
          <div className="space-y-6">
            <div className="flex flex-col gap-2 border-b border-white/[0.08] pb-4 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h1 className="font-display text-2xl font-extrabold text-[#F4F5F7] sm:text-3xl">
                  {searchQuery.trim()
                    ? `Catalogue · « ${searchQuery.trim()} »`
                    : genreFilter !== 'Tous'
                    ? `Catalogue · ${genreFilter}`
                    : 'Catalogue complet'}
                </h1>
                <p className="mt-1 text-sm text-[#9CA3AF]">
                  Recherchez parmi des milliers d’animés et explorez {GENRE_FILTERS.length - 1} catégories.
                </p>
              </div>
              <span className="text-xs font-semibold text-[#D1D5DB] tabular-nums">
                {catalog.length} {catalog.length > 1 ? 'séries' : 'série'}
              </span>
            </div>

            <section
              aria-label="Recherche et filtres du catalogue"
              className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#131722] p-4 sm:p-5"
            >
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex-1">
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    aria-label="Rechercher une série animée"
                    placeholder="Rechercher un animé (ex. Death Note, Haikyu, Steins;Gate)…"
                    className="h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] pl-10 pr-10 text-sm text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Effacer la recherche"
                      className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-[#9CA3AF] hover:text-white"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div
                    role="group"
                    aria-label="Filtrer par langue"
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0B0D12] p-1"
                  >
                    {(
                      [
                        { id: 'VF', label: 'VF (défaut)' },
                        { id: 'VOSTFR', label: 'VOSTFR' },
                        { id: 'ALL', label: 'Tout' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setLangFilter(opt.id)}
                        className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                          langFilter === opt.id
                            ? 'bg-[#F97316] text-[#0B0D12]'
                            : 'text-[#D1D5DB] hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <select
                    aria-label="Trier le catalogue"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    className="min-h-[44px] rounded-lg border border-white/[0.08] bg-[#0B0D12] px-3 py-2 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                  >
                    <option value="default">Tri : Recommandés</option>
                    <option value="rating">Tri : Mieux notés</option>
                    <option value="recent">Tri : Plus récents</option>
                    <option value="title">Tri : A–Z</option>
                  </select>
                </div>
              </div>

              <div
                role="group"
                aria-label="Catégories d'animés"
                className="flex flex-wrap items-center gap-2"
              >
                {GENRE_FILTERS.map((genre) => {
                  const active = genreFilter === genre;
                  return (
                    <button
                      key={genre}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGenreFilter(genre)}
                      className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'border border-[#F97316]/60 bg-[#191F2E] text-[#FB923C]'
                          : 'border border-white/[0.08] bg-[#0B0D12] text-[#9CA3AF] hover:text-[#F4F5F7]'
                      }`}
                    >
                      {genre}
                    </button>
                  );
                })}
              </div>
            </section>

            <section aria-label="Résultats du catalogue">
              {loading && (
                <p className="py-14 text-center text-sm text-[#9CA3AF]">
                  Chargement du catalogue…
                </p>
              )}

              {error && <p className="py-14 text-center text-sm text-[#FCA5A5]">{error}</p>}

              {!loading && !error && catalog.length === 0 && (
                <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-10 text-center">
                  <p className="font-display text-base font-bold text-[#F4F5F7]">
                    Aucune série disponible avec ces filtres
                  </p>
                  <p className="mt-1 text-sm text-[#9CA3AF]">
                    Essayez « Tout » dans les langues, réinitialisez la catégorie ou signalez cet animé à l’administrateur.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                    {genreFilter !== 'Tous' && (
                      <button
                        type="button"
                        onClick={() => setGenreFilter('Tous')}
                        className="inline-flex min-h-[40px] items-center rounded-lg border border-white/15 bg-[#0B0D12] px-4 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316]"
                      >
                        Afficher toutes les catégories
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setReportModal({
                          kind: 'missing_anime',
                          title: searchQuery.trim(),
                          lang: langFilter !== 'ALL' ? langFilter : undefined,
                        })
                      }
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C]"
                    >
                      <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Signaler / Demander cet animé</span>
                    </button>
                  </div>
                </div>
              )}

              {!loading && !error && catalog.length > 0 && (
                <>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4">
                    {catalog.map((series) => (
                      <AnimeCard
                        key={series.id}
                        series={series}
                        preferredLang={langFilter}
                        onSelect={setSelectedSeries}
                      />
                    ))}
                  </div>

                  {hasMoreTmdb && !searchQuery.trim() && (
                    <div className="mt-8 flex justify-center">
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={() => setTmdbPages((prev) => Math.min(50, prev + 3))}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-white/15 bg-[#131722] px-6 py-2.5 text-sm font-bold text-[#F4F5F7] transition-colors hover:border-[#F97316] hover:text-[#FB923C] disabled:opacity-50"
                      >
                        {loadingMore ? 'Chargement…' : 'Charger plus d’animés'}
                      </button>
                    </div>
                  )}

                  <div className="mt-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#131722] px-5 py-4">
                    <p className="text-xs text-[#9CA3AF]">
                      Un animé recherché est introuvable ou incomplet dans le catalogue ?
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        setReportModal({
                          kind: 'missing_anime',
                          title: searchQuery.trim(),
                          lang: langFilter !== 'ALL' ? langFilter : undefined,
                        })
                      }
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0B0D12] px-4 py-1.5 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316] whitespace-nowrap"
                    >
                      <Flag className="h-3.5 w-3.5 text-[#FB923C]" aria-hidden="true" />
                      <span>Demander l’ajout à l’administrateur</span>
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </main>

      {selectedSeries && (
        <AnimeDetailModal
          series={selectedSeries}
          initialLang={preferredCardLang}
          activePlayback={activePlayback}
          onClose={() => {
            if (activePlayback?.series.id === selectedSeries.id) {
              setActivePlayback(null);
            }
            setExternalBatchResult(null);
            setSelectedSeries(null);
          }}
          onWatch={handleRequestWatch}
          onDownload={handleRequestDownload}
          onChangeEpisodeDirect={handlePlayerSwitchEpisode}
          onDownloadResolved={(res) =>
            triggerFileDownload(res, selectedSeries.posterUrl)
          }
          onConfirmPlayerWorked={handleConfirmPlayerWorked}
          onAvailabilityUpdated={handleAvailabilityUpdated}
          onOpenReport={(opts) => setReportModal(opts)}
          onRecordBatchDownloads={handleRecordBatchDownloads}
          onRequestBatchDownload={handleRequestBatchDownload}
          externalBatchResult={externalBatchResult}
        />
      )}

      {gateRequest && (
        <AdGateModal
          series={gateRequest.series}
          seasonNumber={gateRequest.seasonNumber}
          episodeNumber={gateRequest.episodeNumber}
          batchEpisodeNumbers={gateRequest.batchEpisodeNumbers}
          lang={gateRequest.lang}
          intent={gateRequest.intent}
          adConfig={adConfig}
          onCancel={() => setGateRequest(null)}
          onComplete={handleGateComplete}
          onBatchComplete={handleBatchGateComplete}
        />
      )}

      {activePlayback &&
        (!selectedSeries || selectedSeries.id !== activePlayback.series.id) && (
          <CinemaPlayerModal
            series={activePlayback.series}
            resolved={activePlayback.resolved}
            onClose={() => setActivePlayback(null)}
            onChangeEpisode={handlePlayerSwitchEpisode}
            onDownloadResolved={(res) =>
              triggerFileDownload(res, activePlayback.series.posterUrl)
            }
            onConfirmPlayerWorked={handleConfirmPlayerWorked}
          />
        )}

      {reportModal && (
        <ReportAnimeModal
          initialKind={reportModal.kind}
          initialTitle={reportModal.title}
          initialAnimeId={reportModal.animeId}
          initialLang={reportModal.lang}
          initialEpisodeNumber={reportModal.episodeNumber}
          onClose={() => setReportModal(null)}
          onSubmitted={(msg) => notify(msg)}
        />
      )}

      {adminOpen && (
        <AdminConsoleModal
          adminToken={adminToken}
          onTokenChange={setAdminToken}
          onClose={() => setAdminOpen(false)}
          onCatalogUpdated={() => {
            setCatalogRefreshNonce((n) => n + 1);
            loadHighlights();
          }}
          onAdConfigUpdated={(cfg) => setAdConfig(cfg)}
          onNotify={notify}
        />
      )}

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 right-4 z-50 rounded-xl border border-white/15 bg-[#191F2E] px-4 py-3 text-xs font-semibold text-[#F4F5F7] md:bottom-6"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
