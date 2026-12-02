import type {
  AdSlotConfig,
  AdminOverrideRecord,
  AnalyzedAnimeCoverageSummary,
  AnalyzedAnimeDetailResponse,
  AnalyzedEpisodeDetail,
  AnalyzedSeasonCoverageSummary,
  AnalyzedSeasonDetail,
  AnimeReportItem,
  AnimeSeasonDetail,
  AnimeSeries,
  HostOptionSummary,
  LanguageMode,
  SiteAnnouncement,
  SourceKey,
  SourceRoutingConfig,
  SourceSlotConfig,
  SourceSlotEngine,
  StaffPickItem,
  StoredIframeMirror,
  StoredIframesMode,
} from '../types/stream.ts';
import {
  hasAnyOverrideCoverage,
  normalizeAdminOverride,
  normalizeAnnouncement,
  normalizeStaffPicks,
  slugifyAnimeId,
  sortReportsByPriority,
} from './adminData.ts';
import { compactSearchKey, isIgnoredVideoHost, isSafePublicHttpUrl } from './source1Parser.ts';

export const AVAILABLE_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const UNAVAILABLE_CACHE_TTL_MS = 45 * 60 * 1000;

export interface RememberedEpisodePlayer {
  animeId: string;
  seasonNumber?: number;
  lang: LanguageMode;
  episodeNumber: number;
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  source?: 'source1' | 'source2' | 'source3';
  embedUrl?: string;
  workingIframes?: StoredIframeMirror[];
  worksCount: number;
  lastWorkedAt: string;
}

export interface RememberedSeriesPlayer {
  animeId: string;
  seasonNumber?: number;
  lang: LanguageMode;
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  source?: 'source1' | 'source2' | 'source3';
  worksCount: number;
  lastWorkedAt: string;
}

export interface AnimeAvailabilityRecord {
  animeId: string;
  title: string;
  available: boolean;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  sourcesFingerprint?: string;
  checkedBy?: 'worker' | 'user';
  verifiedDurationSec?: number;
  scannedEpisodesCount?: number;
  downloadableEpisodesCount?: number;
  lastScannedEpisode?: number;
  scanComplete?: boolean;
  seasonsCount?: number;
  reason?: string;
  checkedAt: string;
}

export interface WorkerTaskLog {
  animeId: string;
  title: string;
  status: 'available' | 'unavailable' | 'bot_blocked' | 'error';
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  scannedEpisodesCount?: number;
  downloadableEpisodesCount?: number;
  bestPlayerLabel?: string;
  bestSource?: 'source1' | 'source2' | 'source3';
  durationSec?: number;
  botId?: number;
  checkedAt: string;
}

export interface WorkerMemoryState {
  totalTasksCompleted: number;
  lastRunAt?: string;
  lastAnimeId?: string;
  lastAnimeTitle?: string;
  lastStatus?: string;
  recentLogs: WorkerTaskLog[];
}

export interface PlaybackMemoryState {
  version: 1;
  playersByEpisode: Record<string, RememberedEpisodePlayer>;
  playersBySeries: Record<string, RememberedSeriesPlayer>;
  downloadPlayersBySeries: Record<string, RememberedSeriesPlayer>;
  watchOnlyHostsByEpisode?: Record<string, string[]>;
  availability: Record<string, AnimeAvailabilityRecord>;
  worker: WorkerMemoryState;
  adminCredentialHash?: string;
  adminOverrides: Record<string, AdminOverrideRecord>;
  reports: AnimeReportItem[];
  announcements: SiteAnnouncement[];
  staffPicksTitle: string;
  staffPicksUpdatedAt?: string;
  staffPicks: StaffPickItem[];
  adConfig?: AdSlotConfig;
  sourceConfig?: SourceRoutingConfig;
}

const MAX_EPISODE_RECORDS = 15000;
const MAX_SERIES_RECORDS = 2000;
const MAX_AVAILABILITY_RECORDS = 3000;
const MAX_WORKER_LOGS = 100;

export function createEmptyMemoryState(): PlaybackMemoryState {
  return {
    version: 1,
    playersByEpisode: {},
    playersBySeries: {},
    downloadPlayersBySeries: {},
    watchOnlyHostsByEpisode: {},
    availability: {},
    worker: {
      totalTasksCompleted: 0,
      recentLogs: [],
    },
    adminOverrides: {},
    reports: [],
    announcements: [],
    staffPicksTitle: 'Suggestions de la semaine',
    staffPicks: [],
  };
}

export function normalizeMemoryState(raw: unknown): PlaybackMemoryState {
  if (!raw || typeof raw !== 'object') {
    return createEmptyMemoryState();
  }
  const obj = raw as Record<string, unknown>;
  const rawWorker =
    obj.worker && typeof obj.worker === 'object'
      ? (obj.worker as Partial<WorkerMemoryState>)
      : {};

  const normalizedOverrides: Record<string, AdminOverrideRecord> = {};
  if (obj.adminOverrides && typeof obj.adminOverrides === 'object') {
    for (const [k, v] of Object.entries(obj.adminOverrides as Record<string, unknown>)) {
      const ov = normalizeAdminOverride(v);
      if (ov) {
        normalizedOverrides[k.toLowerCase()] = ov;
      }
    }
  }

  const normalizedAnnouncements = Array.isArray(obj.announcements)
    ? obj.announcements
        .map((a) => normalizeAnnouncement(a))
        .filter((a): a is SiteAnnouncement => a !== null)
        .slice(0, 30)
    : [];

  const normalizedReports = Array.isArray(obj.reports)
    ? sortReportsByPriority(
        (obj.reports as AnimeReportItem[]).filter(
          (r) => r && typeof r.id === 'string' && typeof r.title === 'string'
        )
      ).slice(0, 250)
    : [];

  const normalizedWatchOnly: Record<string, string[]> = {};
  if (obj.watchOnlyHostsByEpisode && typeof obj.watchOnlyHostsByEpisode === 'object') {
    for (const [epKey, rawList] of Object.entries(
      obj.watchOnlyHostsByEpisode as Record<string, unknown>
    )) {
      if (!Array.isArray(rawList)) continue;
      const cleaned = Array.from(
        new Set(
          rawList
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim())
            .filter(Boolean)
        )
      ).slice(0, 16);
      if (cleaned.length > 0) {
        normalizedWatchOnly[epKey.toLowerCase()] = cleaned;
      }
    }
  }

  const normalizedPlayersByEpisode: Record<string, RememberedEpisodePlayer> = {};
  if (obj.playersByEpisode && typeof obj.playersByEpisode === 'object') {
    for (const [k, rawVal] of Object.entries(obj.playersByEpisode as Record<string, unknown>)) {
      if (!rawVal || typeof rawVal !== 'object') continue;
      const item = rawVal as RememberedEpisodePlayer;
      const cleanUrl = isStableIframeUrl(item.embedUrl) ? item.embedUrl!.trim() : undefined;
      const normalizedMirrors = mergeStoredIframeMirrors(
        item.workingIframes,
        cleanUrl
          ? [
              {
                url: cleanUrl,
                playerLabel: item.playerLabel || 'Lecteur',
                hostIndex: typeof item.hostIndex === 'number' ? item.hostIndex : 0,
                format: item.format,
                quality: item.quality,
                source: item.source,
                lastWorkedAt: item.lastWorkedAt || new Date().toISOString(),
              },
            ]
          : undefined
      );
      normalizedPlayersByEpisode[k] = {
        ...item,
        embedUrl: normalizedMirrors[0]?.url || cleanUrl,
        workingIframes: normalizedMirrors.length > 0 ? normalizedMirrors : undefined,
      };
    }
  }

  return {
    version: 1,
    playersByEpisode: normalizedPlayersByEpisode,
    playersBySeries:
      obj.playersBySeries && typeof obj.playersBySeries === 'object'
        ? (obj.playersBySeries as Record<string, RememberedSeriesPlayer>)
        : {},
    downloadPlayersBySeries:
      obj.downloadPlayersBySeries && typeof obj.downloadPlayersBySeries === 'object'
        ? (obj.downloadPlayersBySeries as Record<string, RememberedSeriesPlayer>)
        : {},
    watchOnlyHostsByEpisode: normalizedWatchOnly,
    availability:
      obj.availability && typeof obj.availability === 'object'
        ? (obj.availability as Record<string, AnimeAvailabilityRecord>)
        : {},
    worker: {
      totalTasksCompleted:
        typeof rawWorker.totalTasksCompleted === 'number' && rawWorker.totalTasksCompleted >= 0
          ? rawWorker.totalTasksCompleted
          : 0,
      lastRunAt: typeof rawWorker.lastRunAt === 'string' ? rawWorker.lastRunAt : undefined,
      lastAnimeId: typeof rawWorker.lastAnimeId === 'string' ? rawWorker.lastAnimeId : undefined,
      lastAnimeTitle:
        typeof rawWorker.lastAnimeTitle === 'string' ? rawWorker.lastAnimeTitle : undefined,
      lastStatus: typeof rawWorker.lastStatus === 'string' ? rawWorker.lastStatus : undefined,
      recentLogs: Array.isArray(rawWorker.recentLogs)
        ? (rawWorker.recentLogs as WorkerTaskLog[]).slice(0, MAX_WORKER_LOGS)
        : [],
    },
    adminCredentialHash:
      typeof obj.adminCredentialHash === 'string' && obj.adminCredentialHash.includes(':')
        ? obj.adminCredentialHash
        : undefined,
    adminOverrides: normalizedOverrides,
    reports: normalizedReports,
    announcements: normalizedAnnouncements,
    staffPicksTitle:
      typeof obj.staffPicksTitle === 'string' && obj.staffPicksTitle.trim()
        ? obj.staffPicksTitle.trim().slice(0, 80)
        : 'Suggestions de la semaine',
    staffPicksUpdatedAt:
      typeof obj.staffPicksUpdatedAt === 'string' && obj.staffPicksUpdatedAt.trim()
        ? obj.staffPicksUpdatedAt.trim()
        : undefined,
    staffPicks: normalizeStaffPicks(obj.staffPicks),
    adConfig:
      obj.adConfig && typeof obj.adConfig === 'object'
        ? (obj.adConfig as AdSlotConfig)
        : undefined,
    sourceConfig: obj.sourceConfig
      ? normalizeSourceRoutingConfig(obj.sourceConfig)
      : undefined,
  };
}

export function makeEpisodeMemoryKey(
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): string {
  const cleanId = animeId.trim().toLowerCase();
  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber > 1 ? Math.floor(seasonNumber) : 1;
  const seasonPart = safeSeason > 1 ? `:s${safeSeason}` : '';
  return `${cleanId}${seasonPart}:${lang}:${Math.floor(episodeNumber)}`;
}

export function makeSeriesMemoryKey(
  animeId: string,
  lang: LanguageMode,
  seasonNumber = 1
): string {
  const cleanId = animeId.trim().toLowerCase();
  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber > 1 ? Math.floor(seasonNumber) : 1;
  const seasonPart = safeSeason > 1 ? `:s${safeSeason}` : '';
  return `${cleanId}${seasonPart}:${lang}`;
}

function pruneOldestEntries<T>(
  record: Record<string, T>,
  maxEntries: number,
  getTimestamp: (item: T) => string
): Record<string, T> {
  const entries = Object.entries(record);
  if (entries.length <= maxEntries) return record;
  entries.sort((a, b) => getTimestamp(b[1]).localeCompare(getTimestamp(a[1])));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

const MAX_IFRAMES_PER_EPISODE = 12;

export function isStableIframeUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || !isSafePublicHttpUrl(trimmed) || isIgnoredVideoHost(trimmed)) return false;
  if (/\.(mp4|m4v|webm|mkv|mov|m3u8|ts)(\?|$|#)/i.test(trimmed)) return false;
  return true;
}

function mirrorFormatRank(fmt: StoredIframeMirror['format']): number {
  if (fmt === 'MP4') return 4;
  if (fmt === 'VIDEO') return 3;
  if (fmt === 'HLS') return 2;
  return 1;
}

export function mergeStoredIframeMirrors(
  existing: StoredIframeMirror[] | undefined,
  incoming: StoredIframeMirror[] | undefined
): StoredIframeMirror[] {
  const byUrl = new Map<string, StoredIframeMirror>();
  const addItem = (item: StoredIframeMirror | undefined) => {
    if (!item || !isStableIframeUrl(item.url)) return;
    const cleanUrl = item.url.trim();
    const candidate: StoredIframeMirror = {
      url: cleanUrl,
      playerLabel: (item.playerLabel || 'Lecteur').trim() || 'Lecteur',
      hostIndex:
        typeof item.hostIndex === 'number' && Number.isFinite(item.hostIndex) && item.hostIndex >= 0
          ? Math.floor(item.hostIndex)
          : 0,
      format:
        item.format === 'MP4' ||
        item.format === 'HLS' ||
        item.format === 'VIDEO' ||
        item.format === 'EMBED'
          ? item.format
          : undefined,
      quality: item.quality ? item.quality.trim() : undefined,
      source:
        item.source === 'source1' || item.source === 'source2' || item.source === 'source3'
          ? item.source
          : undefined,
      lastWorkedAt: item.lastWorkedAt || new Date().toISOString(),
    };
    const prev = byUrl.get(cleanUrl);
    if (!prev) {
      byUrl.set(cleanUrl, candidate);
      return;
    }
    const prevRank = mirrorFormatRank(prev.format);
    const candRank = mirrorFormatRank(candidate.format);
    const useCandidate =
      candRank > prevRank ||
      (candRank === prevRank && candidate.lastWorkedAt >= prev.lastWorkedAt);
    if (useCandidate) {
      byUrl.set(cleanUrl, {
        ...prev,
        ...candidate,
        quality: candidate.quality || prev.quality,
        source: candidate.source || prev.source,
      });
    }
  };

  for (const m of existing || []) addItem(m);
  for (const m of incoming || []) addItem(m);

  return Array.from(byUrl.values())
    .sort((a, b) => {
      const rankDiff = mirrorFormatRank(b.format) - mirrorFormatRank(a.format);
      if (rankDiff !== 0) return rankDiff;
      return b.lastWorkedAt.localeCompare(a.lastWorkedAt);
    })
    .slice(0, MAX_IFRAMES_PER_EPISODE);
}

export interface RecordWorkingPlayerInput {
  animeId: string;
  seasonNumber?: number;
  lang: LanguageMode;
  episodeNumber: number;
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  source?: 'source1' | 'source2' | 'source3';
  embedUrl?: string;
  workingIframes?: StoredIframeMirror[];
  nowIso?: string;
}

export function recordWorkingPlayer(
  state: PlaybackMemoryState,
  input: RecordWorkingPlayerInput
): PlaybackMemoryState {
  const cleanId = input.animeId.trim().toLowerCase();
  if (!cleanId || input.episodeNumber < 1 || input.hostIndex < 0 || isIgnoredVideoHost(input.playerLabel)) {
    return state;
  }

  const seasonNumber =
    typeof input.seasonNumber === 'number' && input.seasonNumber > 1
      ? Math.floor(input.seasonNumber)
      : 1;
  const nowIso = input.nowIso || new Date().toISOString();
  const epKey = makeEpisodeMemoryKey(cleanId, input.lang, input.episodeNumber, seasonNumber);
  const seriesKey = makeSeriesMemoryKey(cleanId, input.lang, seasonNumber);
  const prevEp = state.playersByEpisode[epKey];
  const prevSeries = state.playersBySeries[seriesKey];
  const cleanLabel = input.playerLabel.trim() || `Lecteur ${input.hostIndex + 1}`;

  const singleMirrorFromPrimary: StoredIframeMirror[] =
    input.embedUrl && isStableIframeUrl(input.embedUrl)
      ? [
          {
            url: input.embedUrl.trim(),
            playerLabel: cleanLabel,
            hostIndex: Math.floor(input.hostIndex),
            format: input.format,
            quality: input.quality || '720P',
            source: input.source,
            lastWorkedAt: nowIso,
          },
        ]
      : [];
  const mergedIframes = mergeStoredIframeMirrors(prevEp?.workingIframes, [
    ...(input.workingIframes || []),
    ...singleMirrorFromPrimary,
  ]);
  const primaryStoredEmbedUrl =
    (input.embedUrl && isStableIframeUrl(input.embedUrl) ? input.embedUrl.trim() : undefined) ||
    mergedIframes[0]?.url ||
    (prevEp?.embedUrl && isStableIframeUrl(prevEp.embedUrl) ? prevEp.embedUrl : undefined);

  const nextEpisodeMap: Record<string, RememberedEpisodePlayer> = {
    ...state.playersByEpisode,
    [epKey]: {
      animeId: cleanId,
      seasonNumber,
      lang: input.lang,
      episodeNumber: Math.floor(input.episodeNumber),
      hostIndex: Math.floor(input.hostIndex),
      playerLabel: cleanLabel,
      format: input.format,
      quality: input.quality || '720P',
      source: input.source,
      embedUrl: primaryStoredEmbedUrl,
      workingIframes: mergedIframes.length > 0 ? mergedIframes : undefined,
      worksCount: (prevEp?.worksCount || 0) + 1,
      lastWorkedAt: nowIso,
    },
  };

  const nextSeriesMap: Record<string, RememberedSeriesPlayer> = {
    ...state.playersBySeries,
    [seriesKey]: {
      animeId: cleanId,
      seasonNumber,
      lang: input.lang,
      hostIndex: Math.floor(input.hostIndex),
      playerLabel: cleanLabel,
      format: input.format,
      source: input.source,
      worksCount: (prevSeries?.worksCount || 0) + 1,
      lastWorkedAt: nowIso,
    },
  };

  const isDirectVideoFormat = input.format === 'MP4' || input.format === 'VIDEO';
  const isFusedHlsFormat = input.format === 'HLS';
  const prevDownloadSeries = state.downloadPlayersBySeries[seriesKey];
  const shouldSaveDownloadSeries =
    isDirectVideoFormat ||
    (isFusedHlsFormat && (!prevDownloadSeries || prevDownloadSeries.format === 'HLS'));

  const nextDownloadSeriesMap: Record<string, RememberedSeriesPlayer> = shouldSaveDownloadSeries
    ? {
        ...state.downloadPlayersBySeries,
        [seriesKey]: {
          animeId: cleanId,
          seasonNumber,
          lang: input.lang,
          hostIndex: Math.floor(input.hostIndex),
          playerLabel: cleanLabel,
          format: input.format,
          source: input.source,
          worksCount: (prevDownloadSeries?.worksCount || 0) + 1,
          lastWorkedAt: nowIso,
        },
      }
    : state.downloadPlayersBySeries;

  const prevWatchOnlyMap = state.watchOnlyHostsByEpisode || {};
  const epWatchOnlyList = prevWatchOnlyMap[epKey] || [];
  let nextWatchOnlyMap = prevWatchOnlyMap;
  const cleanLabelLower = cleanLabel.toLowerCase();
  if (input.format === 'EMBED') {
    if (!epWatchOnlyList.some((x) => x.trim().toLowerCase() === cleanLabelLower)) {
      nextWatchOnlyMap = {
        ...prevWatchOnlyMap,
        [epKey]: [...epWatchOnlyList, cleanLabel].slice(0, 16),
      };
    }
  } else if (epWatchOnlyList.some((x) => x.trim().toLowerCase() === cleanLabelLower)) {
    const remaining = epWatchOnlyList.filter((x) => x.trim().toLowerCase() !== cleanLabelLower);
    nextWatchOnlyMap = { ...prevWatchOnlyMap };
    if (remaining.length > 0) {
      nextWatchOnlyMap[epKey] = remaining;
    } else {
      delete nextWatchOnlyMap[epKey];
    }
  }

  return {
    ...state,
    version: 1,
    playersByEpisode: pruneOldestEntries(
      nextEpisodeMap,
      MAX_EPISODE_RECORDS,
      (item) => item.lastWorkedAt
    ),
    playersBySeries: pruneOldestEntries(
      nextSeriesMap,
      MAX_SERIES_RECORDS,
      (item) => item.lastWorkedAt
    ),
    downloadPlayersBySeries: pruneOldestEntries(
      nextDownloadSeriesMap,
      MAX_SERIES_RECORDS,
      (item) => item.lastWorkedAt
    ),
    watchOnlyHostsByEpisode: nextWatchOnlyMap,
  };
}

export interface RememberedPlayerLookup {
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  source?: 'source1' | 'source2' | 'source3';
  scope: 'episode' | 'series';
}

export function getRememberedPlayer(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): RememberedPlayerLookup | null {
  const cleanId = animeId.trim().toLowerCase();
  const epHit =
    state.playersByEpisode[makeEpisodeMemoryKey(cleanId, lang, episodeNumber, seasonNumber)];
  if (epHit && !isIgnoredVideoHost(epHit.playerLabel)) {
    return {
      hostIndex: epHit.hostIndex,
      playerLabel: epHit.playerLabel,
      format: epHit.format,
      source: epHit.source,
      scope: 'episode',
    };
  }

  const seriesHit =
    state.playersBySeries[makeSeriesMemoryKey(cleanId, lang, seasonNumber)];
  if (seriesHit && !isIgnoredVideoHost(seriesHit.playerLabel)) {
    return {
      hostIndex: seriesHit.hostIndex,
      playerLabel: seriesHit.playerLabel,
      format: seriesHit.format,
      source: seriesHit.source,
      scope: 'series',
    };
  }

  return null;
}

export function getRememberedDownloadPlayer(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): RememberedPlayerLookup | null {
  const cleanId = animeId.trim().toLowerCase();
  const epHit =
    state.playersByEpisode[makeEpisodeMemoryKey(cleanId, lang, episodeNumber, seasonNumber)];
  if (
    epHit &&
    (epHit.format === 'MP4' || epHit.format === 'VIDEO') &&
    !isIgnoredVideoHost(epHit.playerLabel)
  ) {
    return {
      hostIndex: epHit.hostIndex,
      playerLabel: epHit.playerLabel,
      format: epHit.format,
      source: epHit.source,
      scope: 'episode',
    };
  }

  const dlSeriesHit =
    state.downloadPlayersBySeries[makeSeriesMemoryKey(cleanId, lang, seasonNumber)];
  if (
    dlSeriesHit &&
    (dlSeriesHit.format === 'MP4' || dlSeriesHit.format === 'VIDEO') &&
    !isIgnoredVideoHost(dlSeriesHit.playerLabel)
  ) {
    return {
      hostIndex: dlSeriesHit.hostIndex,
      playerLabel: dlSeriesHit.playerLabel,
      format: dlSeriesHit.format,
      source: dlSeriesHit.source,
      scope: 'series',
    };
  }

  if (epHit && epHit.format === 'HLS' && !isIgnoredVideoHost(epHit.playerLabel)) {
    return {
      hostIndex: epHit.hostIndex,
      playerLabel: epHit.playerLabel,
      format: epHit.format,
      source: epHit.source,
      scope: 'episode',
    };
  }

  if (dlSeriesHit && dlSeriesHit.format === 'HLS' && !isIgnoredVideoHost(dlSeriesHit.playerLabel)) {
    return {
      hostIndex: dlSeriesHit.hostIndex,
      playerLabel: dlSeriesHit.playerLabel,
      format: dlSeriesHit.format,
      source: dlSeriesHit.source,
      scope: 'series',
    };
  }

  return null;
}

export function getRememberedSeriesPlayerLabel(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  seasonNumber = 1
): string | undefined {
  const cleanId = animeId.trim().toLowerCase();
  const label =
    state.playersBySeries[makeSeriesMemoryKey(cleanId, lang, seasonNumber)]?.playerLabel;
  return label && !isIgnoredVideoHost(label) ? label : undefined;
}

/**
 * Matches a remembered player against an episode's host list.
 * Prefers exact normalized playerLabel match so shifted indices across episodes still resolve the right host.
 */
export function matchHostFromMemory(
  availableHosts: HostOptionSummary[],
  remembered: RememberedPlayerLookup | null
): number | undefined {
  if (!remembered || availableHosts.length === 0) {
    return remembered?.hostIndex;
  }
  const targetLabel = remembered.playerLabel.trim().toLowerCase();
  if (targetLabel) {
    const byLabel = availableHosts.find(
      (h) => h.label.trim().toLowerCase() === targetLabel
    );
    if (byLabel) return byLabel.index;
  }
  const byIndex = availableHosts.find((h) => h.index === remembered.hostIndex);
  return byIndex ? byIndex.index : undefined;
}

export interface RecordAvailabilityInput {
  animeId: string;
  title: string;
  available: boolean;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  sourcesFingerprint?: string;
  checkedBy?: 'worker' | 'user';
  verifiedDurationSec?: number;
  scannedEpisodesCount?: number;
  downloadableEpisodesCount?: number;
  lastScannedEpisode?: number;
  scanComplete?: boolean;
  seasonsCount?: number;
  reason?: string;
  checkedAt?: string;
}

export function recordAnimeAvailability(
  state: PlaybackMemoryState,
  input: RecordAvailabilityInput
): PlaybackMemoryState {
  const cleanId = input.animeId.trim().toLowerCase();
  if (!cleanId) return state;
  const checkedAt = input.checkedAt || new Date().toISOString();
  const prev = state.availability[cleanId];

  const nextAvailability: Record<string, AnimeAvailabilityRecord> = {
    ...state.availability,
    [cleanId]: {
      animeId: cleanId,
      title: input.title,
      available: input.available,
      vfEpisodesCount: Math.max(0, Math.floor(input.vfEpisodesCount)),
      vostfrEpisodesCount: Math.max(0, Math.floor(input.vostfrEpisodesCount)),
      vfPath: input.vfPath ?? prev?.vfPath,
      vostfrPath: input.vostfrPath ?? prev?.vostfrPath,
      source2VfPath: input.source2VfPath ?? prev?.source2VfPath,
      source2VostfrPath: input.source2VostfrPath ?? prev?.source2VostfrPath,
      source3VfPath: input.source3VfPath ?? prev?.source3VfPath,
      source3VostfrPath: input.source3VostfrPath ?? prev?.source3VostfrPath,
      sourcesFingerprint: input.sourcesFingerprint ?? prev?.sourcesFingerprint,
      checkedBy: input.checkedBy ?? prev?.checkedBy,
      verifiedDurationSec: input.verifiedDurationSec ?? prev?.verifiedDurationSec,
      scannedEpisodesCount: input.scannedEpisodesCount ?? prev?.scannedEpisodesCount,
      downloadableEpisodesCount:
        input.downloadableEpisodesCount ?? prev?.downloadableEpisodesCount,
      lastScannedEpisode: input.lastScannedEpisode ?? prev?.lastScannedEpisode,
      scanComplete: input.scanComplete ?? (input.available ? prev?.scanComplete : false),
      seasonsCount: input.seasonsCount ?? prev?.seasonsCount,
      reason: input.reason,
      checkedAt,
    },
  };

  return {
    ...state,
    availability: pruneOldestEntries(
      nextAvailability,
      MAX_AVAILABILITY_RECORDS,
      (item) => item.checkedAt
    ),
  };
}

export function getAnimeAvailability(
  state: PlaybackMemoryState,
  animeId: string,
  maxAgeMs?: number,
  nowMs = Date.now(),
  expectedSourcesFingerprint?: string
): AnimeAvailabilityRecord | null {
  const cleanId = animeId.trim().toLowerCase();
  const record = state.availability[cleanId];
  if (!record) return null;

  // If configured sources changed (e.g. Source 2 added), invalidate stale negative records automatically
  if (
    !record.available &&
    expectedSourcesFingerprint &&
    record.sourcesFingerprint &&
    record.sourcesFingerprint !== expectedSourcesFingerprint
  ) {
    return null;
  }

  const effectiveTtl =
    typeof maxAgeMs === 'number'
      ? maxAgeMs
      : record.available
      ? AVAILABLE_CACHE_TTL_MS
      : UNAVAILABLE_CACHE_TTL_MS;

  if (Number.isFinite(effectiveTtl)) {
    const checkedMs = Date.parse(record.checkedAt);
    if (!Number.isFinite(checkedMs) || nowMs - checkedMs > effectiveTtl) {
      return null;
    }
  }
  return record;
}

export function recordWorkerTaskLog(
  state: PlaybackMemoryState,
  log: WorkerTaskLog
): PlaybackMemoryState {
  const nextLogs = [log, ...state.worker.recentLogs].slice(0, MAX_WORKER_LOGS);
  return {
    ...state,
    worker: {
      totalTasksCompleted: state.worker.totalTasksCompleted + 1,
      lastRunAt: log.checkedAt,
      lastAnimeId: log.animeId,
      lastAnimeTitle: log.title,
      lastStatus: log.status,
      recentLogs: nextLogs,
    },
  };
}

export function hasMeaningfulMemoryData(state: PlaybackMemoryState): boolean {
  return (
    Object.keys(state.playersByEpisode || {}).length > 0 ||
    Object.keys(state.playersBySeries || {}).length > 0 ||
    Object.keys(state.availability || {}).length > 0 ||
    Object.keys(state.adminOverrides || {}).length > 0 ||
    (state.reports || []).length > 0 ||
    (state.announcements || []).length > 0 ||
    (state.staffPicks || []).length > 0 ||
    Boolean(state.staffPicksUpdatedAt) ||
    Boolean(state.adminCredentialHash) ||
    Boolean(state.adConfig) ||
    Boolean(state.sourceConfig)
  );
}

function pickNewerRecordMap<T>(
  remoteMap: Record<string, T>,
  localMap: Record<string, T>,
  getIso: (item: T) => string | undefined
): Record<string, T> {
  const merged: Record<string, T> = { ...remoteMap };
  for (const [k, localVal] of Object.entries(localMap)) {
    const remoteVal = merged[k];
    if (!remoteVal) {
      merged[k] = localVal;
      continue;
    }
    const localTs = getIso(localVal) || '';
    const remoteTs = getIso(remoteVal) || '';
    if (localTs >= remoteTs) {
      merged[k] = localVal;
    }
  }
  return merged;
}

export function mergePlaybackMemoryStates(
  local: PlaybackMemoryState,
  remote: PlaybackMemoryState
): PlaybackMemoryState {
  const normLocal = normalizeMemoryState(local);
  const normRemote = normalizeMemoryState(remote);

  // Merge adConfig by updatedAt (or prefer remote if local has no updatedAt/adConfig)
  let mergedAdConfig = normLocal.adConfig || normRemote.adConfig;
  if (normLocal.adConfig && normRemote.adConfig) {
    const localAdTs = normLocal.adConfig.updatedAt || '';
    const remoteAdTs = normRemote.adConfig.updatedAt || '';
    mergedAdConfig = remoteAdTs > localAdTs ? normRemote.adConfig : normLocal.adConfig;
  }

  let mergedSourceConfig = normLocal.sourceConfig || normRemote.sourceConfig;
  if (normLocal.sourceConfig && normRemote.sourceConfig) {
    const localSrcTs = normLocal.sourceConfig.updatedAt || '';
    const remoteSrcTs = normRemote.sourceConfig.updatedAt || '';
    mergedSourceConfig = remoteSrcTs > localSrcTs ? normRemote.sourceConfig : normLocal.sourceConfig;
  }

  // Merge staff picks & title by staffPicksUpdatedAt so remote custom titles aren't overwritten by default local title
  const localStaffTs = normLocal.staffPicksUpdatedAt || '';
  const remoteStaffTs = normRemote.staffPicksUpdatedAt || '';
  const preferRemoteStaff =
    remoteStaffTs > localStaffTs ||
    (!localStaffTs &&
      (normRemote.staffPicks.length > normLocal.staffPicks.length ||
        (normRemote.staffPicksTitle &&
          normRemote.staffPicksTitle !== 'Suggestions de la semaine' &&
          normLocal.staffPicksTitle === 'Suggestions de la semaine')));

  // Merge reports by id (preferring newest updatedAt)
  const reportById = new Map<string, AnimeReportItem>();
  for (const r of normRemote.reports) reportById.set(r.id, r);
  for (const r of normLocal.reports) {
    const prev = reportById.get(r.id);
    if (!prev || r.updatedAt >= prev.updatedAt) {
      reportById.set(r.id, r);
    }
  }

  // Merge announcements by id
  const annById = new Map<string, SiteAnnouncement>();
  for (const a of normRemote.announcements) annById.set(a.id, a);
  for (const a of normLocal.announcements) {
    const prev = annById.get(a.id);
    if (!prev || a.createdAt >= prev.createdAt) {
      annById.set(a.id, a);
    }
  }

  const mergedWatchOnly: Record<string, string[]> = {};
  const allWatchOnlyKeys = new Set([
    ...Object.keys(normRemote.watchOnlyHostsByEpisode || {}),
    ...Object.keys(normLocal.watchOnlyHostsByEpisode || {}),
  ]);
  for (const key of allWatchOnlyKeys) {
    const union = Array.from(
      new Set([
        ...(normRemote.watchOnlyHostsByEpisode?.[key] || []),
        ...(normLocal.watchOnlyHostsByEpisode?.[key] || []),
      ])
    ).slice(0, 16);
    if (union.length > 0) {
      mergedWatchOnly[key] = union;
    }
  }

  return reconcileMemoryAvailability({
    ...normLocal,
    adminCredentialHash: normLocal.adminCredentialHash || normRemote.adminCredentialHash,
    adminOverrides: pickNewerRecordMap(
      normRemote.adminOverrides,
      normLocal.adminOverrides,
      (o) => o.updatedAt
    ),
    reports: sortReportsByPriority(Array.from(reportById.values())).slice(0, 250),
    announcements: Array.from(annById.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 30),
    staffPicksTitle: preferRemoteStaff
      ? normRemote.staffPicksTitle
      : normLocal.staffPicksTitle || normRemote.staffPicksTitle,
    staffPicksUpdatedAt: preferRemoteStaff
      ? normRemote.staffPicksUpdatedAt
      : normLocal.staffPicksUpdatedAt || normRemote.staffPicksUpdatedAt,
    staffPicks: preferRemoteStaff ? normRemote.staffPicks : normLocal.staffPicks,
    adConfig: mergedAdConfig,
    sourceConfig: mergedSourceConfig,
    playersByEpisode: (() => {
      const mergedEps = pickNewerRecordMap(
        normRemote.playersByEpisode,
        normLocal.playersByEpisode,
        (p) => p.lastWorkedAt
      );
      for (const k of Object.keys(mergedEps)) {
        const lEp = normLocal.playersByEpisode[k];
        const rEp = normRemote.playersByEpisode[k];
        const unionMirrors = mergeStoredIframeMirrors(
          rEp?.workingIframes,
          lEp?.workingIframes
        );
        const fallbackUrl =
          mergedEps[k].embedUrl || lEp?.embedUrl || rEp?.embedUrl;
        mergedEps[k] = {
          ...mergedEps[k],
          embedUrl: unionMirrors[0]?.url || (isStableIframeUrl(fallbackUrl) ? fallbackUrl : undefined),
          workingIframes: unionMirrors.length > 0 ? unionMirrors : undefined,
        };
      }
      return mergedEps;
    })(),
    playersBySeries: pickNewerRecordMap(
      normRemote.playersBySeries,
      normLocal.playersBySeries,
      (p) => p.lastWorkedAt
    ),
    downloadPlayersBySeries: pickNewerRecordMap(
      normRemote.downloadPlayersBySeries,
      normLocal.downloadPlayersBySeries,
      (p) => p.lastWorkedAt
    ),
    watchOnlyHostsByEpisode: mergedWatchOnly,
    availability: pickNewerRecordMap(
      normRemote.availability,
      normLocal.availability,
      (a) => a.checkedAt
    ),
    worker: {
      ...normLocal.worker,
      totalTasksCompleted: Math.max(
        normLocal.worker.totalTasksCompleted,
        normRemote.worker.totalTasksCompleted
      ),
      recentLogs:
        normLocal.worker.recentLogs.length >= normRemote.worker.recentLogs.length
          ? normLocal.worker.recentLogs
          : normRemote.worker.recentLogs,
    },
  });
}

export function normalizeHostExclusionToken(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function recordWatchOnlyHostForEpisode(
  state: PlaybackMemoryState,
  input: {
    animeId: string;
    seasonNumber?: number;
    lang: LanguageMode;
    episodeNumber: number;
    playerLabel?: string;
    embedUrl?: string;
  }
): PlaybackMemoryState {
  const cleanId = input.animeId.trim().toLowerCase();
  if (!cleanId || input.episodeNumber < 1) return state;
  const seasonNumber =
    typeof input.seasonNumber === 'number' && input.seasonNumber > 1
      ? Math.floor(input.seasonNumber)
      : 1;
  const epKey = makeEpisodeMemoryKey(cleanId, input.lang, input.episodeNumber, seasonNumber);

  const tokensToAdd = [input.playerLabel, input.embedUrl]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => v.length > 0 && !isIgnoredVideoHost(v));

  if (tokensToAdd.length === 0) return state;

  const existing = state.watchOnlyHostsByEpisode?.[epKey] || [];
  const lowerExisting = new Set(existing.map((x) => x.trim().toLowerCase()));
  const nextList = [...existing];
  let changed = false;
  for (const tok of tokensToAdd) {
    const low = tok.toLowerCase();
    if (!lowerExisting.has(low)) {
      lowerExisting.add(low);
      nextList.push(tok);
      changed = true;
    }
  }
  if (!changed) return state;

  const nextMap: Record<string, string[]> = {
    ...(state.watchOnlyHostsByEpisode || {}),
    [epKey]: nextList.slice(0, 16),
  };

  return {
    ...state,
    watchOnlyHostsByEpisode: nextMap,
  };
}

export function getWatchOnlyHostsForEpisode(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): string[] {
  const cleanId = animeId.trim().toLowerCase();
  if (!cleanId || episodeNumber < 1) return [];
  const epKey = makeEpisodeMemoryKey(cleanId, lang, episodeNumber, seasonNumber);
  const out: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (raw?: string) => {
    const clean = (raw || '').trim();
    if (!clean) return;
    const low = clean.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(clean);
    }
  };

  for (const token of state.watchOnlyHostsByEpisode?.[epKey] || []) {
    pushUnique(token);
  }
  const epRecord = state.playersByEpisode[epKey];
  if (epRecord && epRecord.format === 'EMBED') {
    pushUnique(epRecord.playerLabel);
  }
  return out;
}

const GENERIC_HOST_WORDS = new Set([
  'lecteur',
  'player',
  'serveur',
  'server',
  'mirror',
  'miroir',
  'stream',
  'video',
  'embed',
  'hd',
  'sd',
  'fhd',
  'vf',
  'vostfr',
]);

function extractBrandKeyword(raw: string): string {
  const words = raw
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .filter((w) => w.length >= 4 && !GENERIC_HOST_WORDS.has(w) && !/^\d+$/.test(w));
  return words[0] || '';
}

export function isHostExcludedForEpisode(
  candidateLabelOrUrl: string | undefined,
  excludedTokens: Iterable<string> | undefined
): boolean {
  if (!candidateLabelOrUrl || !excludedTokens) return false;
  const candidate = candidateLabelOrUrl.trim().toLowerCase();
  if (!candidate) return false;
  const candidateIsUrl = candidate.startsWith('http');

  for (const rawTok of excludedTokens) {
    const tok = rawTok.trim().toLowerCase();
    if (!tok) continue;
    if (candidate === tok) return true;
    const tokIsUrl = tok.startsWith('http');
    if (tokIsUrl && candidate.includes(tok)) return true;
    if (candidateIsUrl && tokIsUrl && candidate === tok) return true;
    if (!tokIsUrl && !candidateIsUrl && tok.length >= 4 && candidate.includes(tok)) return true;
    if (candidateIsUrl && !tokIsUrl) {
      const brand = extractBrandKeyword(tok);
      if (brand && candidate.includes(brand)) return true;
    }
  }
  return false;
}

export function hasStoredIframeUrls(record: RememberedEpisodePlayer | undefined): boolean {
  if (!record) return false;
  if (record.workingIframes && record.workingIframes.some((m) => isStableIframeUrl(m.url))) {
    return true;
  }
  return Boolean(record.embedUrl && isStableIframeUrl(record.embedUrl));
}

export function getRememberedWorkingIframes(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): StoredIframeMirror[] {
  const cleanId = animeId.trim().toLowerCase();
  if (!cleanId || episodeNumber < 1) return [];
  const epKey = makeEpisodeMemoryKey(cleanId, lang, episodeNumber, seasonNumber);
  const rec = state.playersByEpisode[epKey];
  if (!rec) return [];
  const fallback: StoredIframeMirror[] =
    rec.embedUrl && isStableIframeUrl(rec.embedUrl)
      ? [
          {
            url: rec.embedUrl,
            playerLabel: rec.playerLabel,
            hostIndex: rec.hostIndex,
            format: rec.format,
            quality: rec.quality,
            source: rec.source,
            lastWorkedAt: rec.lastWorkedAt,
          },
        ]
      : [];
  return mergeStoredIframeMirrors(rec.workingIframes, fallback);
}

export function getStoredSeasonsDetailForAnime(
  state: PlaybackMemoryState,
  series: AnimeSeries
): AnimeSeasonDetail[] {
  const cleanId = series.id.trim().toLowerCase();
  const candidateIds = new Set<string>([cleanId]);
  if (series.slug) candidateIds.add(series.slug.trim().toLowerCase());
  for (const s of series.seasons || []) {
    if (s.slug) candidateIds.add(s.slug.trim().toLowerCase());
  }
  const bySeason = new Map<number, { VF: Set<number>; VOSTFR: Set<number> }>();

  for (const [epKey, rec] of Object.entries(state.playersByEpisode)) {
    const parsed = parseEpisodeMemoryKey(epKey);
    const id = (rec.animeId || parsed?.animeId || '').trim().toLowerCase();
    if (!candidateIds.has(id)) continue;
    if (!hasStoredIframeUrls(rec)) continue;
    const sNum = rec.seasonNumber || parsed?.seasonNumber || 1;
    const lang = rec.lang || parsed?.lang || 'VF';
    const epNum = rec.episodeNumber || parsed?.episodeNumber || 1;
    let bucket = bySeason.get(sNum);
    if (!bucket) {
      bucket = { VF: new Set<number>(), VOSTFR: new Set<number>() };
      bySeason.set(sNum, bucket);
    }
    bucket[lang].add(epNum);
  }

  return Array.from(bySeason.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, bucket]) => {
      const buildEps = (lang: LanguageMode, nums: Set<number>) =>
        Array.from(nums)
          .sort((a, b) => a - b)
          .map((num) => ({
            number: num,
            title: `Épisode ${String(num).padStart(2, '0')}`,
            slug: `${series.slug}-s${seasonNumber}-ep-${num}-${lang.toLowerCase()}`,
            sourcePath: `stored:${cleanId}:s${seasonNumber}:${lang}:${num}`,
            durationMinutes: 24,
          }));

      const vfList = buildEps('VF', bucket.VF);
      const vostfrList = buildEps('VOSTFR', bucket.VOSTFR);
      const existingSeasonMeta = series.seasons?.find((s) => s.seasonNumber === seasonNumber);

      return {
        seasonNumber,
        label: existingSeasonMeta?.label || `Saison ${seasonNumber}`,
        slug: existingSeasonMeta?.slug || series.slug,
        hasVf: vfList.length > 0,
        hasVostfr: vostfrList.length > 0,
        vfEpisodesCount: vfList.length,
        vostfrEpisodesCount: vostfrList.length,
        tmdbId: existingSeasonMeta?.tmdbId,
        year: existingSeasonMeta?.year,
        episodesByLang: {
          VF: vfList,
          VOSTFR: vostfrList,
        },
      };
    });
}

/**
 * Returns true ONLY if the episode is already finished with a downloadable stream (MP4, VIDEO, HLS).
 * Watch-only (EMBED) and unanalyzed episodes return false so background bots never skip them.
 * When `requireStoredIframes` is true, also returns false if the episode has no stored iframe URLs yet.
 */
export function isEpisodeFinishedForBackgroundBot(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1,
  requireStoredIframes = false
): boolean {
  const cleanId = animeId.trim().toLowerCase();
  if (!cleanId || episodeNumber < 1) return false;
  const epKey = makeEpisodeMemoryKey(cleanId, lang, episodeNumber, seasonNumber);
  const record = state.playersByEpisode[epKey];
  if (!record) return false;
  const isDl = record.format === 'MP4' || record.format === 'VIDEO' || record.format === 'HLS';
  if (!isDl) return false;
  if (requireStoredIframes && !hasStoredIframeUrls(record)) return false;
  return true;
}

export function parseEpisodeMemoryKey(
  epKey: string
): { animeId: string; seasonNumber: number; lang: LanguageMode; episodeNumber: number } | null {
  const match = epKey.match(/^(.+?)(?::s(\d+))?:(VF|VOSTFR):(\d+)$/i);
  if (!match) return null;
  const animeId = match[1].trim().toLowerCase();
  const seasonNumber = match[2] ? Math.max(1, Number.parseInt(match[2], 10)) : 1;
  const lang: LanguageMode = match[3].toUpperCase() === 'VOSTFR' ? 'VOSTFR' : 'VF';
  const episodeNumber = Math.max(1, Number.parseInt(match[4], 10));
  return { animeId, seasonNumber, lang, episodeNumber };
}

export function buildAnalyzedCoverageSummaries(
  state: PlaybackMemoryState,
  catalog: AnimeSeries[]
): AnalyzedAnimeCoverageSummary[] {
  const catalogById = new Map<string, AnimeSeries>();
  for (const s of catalog) {
    catalogById.set(s.id.trim().toLowerCase(), s);
  }

  const playersByAnime = new Map<
    string,
    Array<{
      seasonNumber: number;
      lang: LanguageMode;
      episodeNumber: number;
      record: RememberedEpisodePlayer;
    }>
  >();

  for (const [epKey, record] of Object.entries(state.playersByEpisode)) {
    const parsed = parseEpisodeMemoryKey(epKey);
    const animeId = (record.animeId || parsed?.animeId || '').trim().toLowerCase();
    if (!animeId) continue;
    const seasonNumber = record.seasonNumber || parsed?.seasonNumber || 1;
    const lang = record.lang || parsed?.lang || 'VF';
    const episodeNumber = record.episodeNumber || parsed?.episodeNumber || 1;
    const list = playersByAnime.get(animeId) || [];
    list.push({ seasonNumber, lang, episodeNumber, record });
    playersByAnime.set(animeId, list);
  }

  const allAnimeIds = new Set<string>([
    ...Object.keys(state.availability).map((k) => k.toLowerCase()),
    ...playersByAnime.keys(),
  ]);

  const summaries: AnalyzedAnimeCoverageSummary[] = [];

  for (const animeId of allAnimeIds) {
    const avail = state.availability[animeId];
    const series = catalogById.get(animeId);
    const epEntries = playersByAnime.get(animeId) || [];

    if (!avail && epEntries.length === 0) continue;

    const bySeason = new Map<
      number,
      { label: string; totalEpisodesCount: number; entries: typeof epEntries }
    >();

    if (series?.seasons && series.seasons.length > 0) {
      for (const s of series.seasons) {
        bySeason.set(s.seasonNumber, {
          label: s.label || `Saison ${s.seasonNumber}`,
          totalEpisodesCount: (s.vfEpisodesCount || 0) + (s.vostfrEpisodesCount || 0),
          entries: [],
        });
      }
    }

    for (const item of epEntries) {
      const existing = bySeason.get(item.seasonNumber);
      if (existing) {
        existing.entries.push(item);
      } else {
        bySeason.set(item.seasonNumber, {
          label: `Saison ${item.seasonNumber}`,
          totalEpisodesCount: 0,
          entries: [item],
        });
      }
    }

    const seasons: AnalyzedSeasonCoverageSummary[] = Array.from(bySeason.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([seasonNumber, bucket]) => {
        const downloadableCount = bucket.entries.filter(
          (e) =>
            e.record.format === 'MP4' ||
            e.record.format === 'VIDEO' ||
            e.record.format === 'HLS'
        ).length;
        const watchOnlyCount = bucket.entries.filter((e) => e.record.format === 'EMBED').length;
        const analyzedCount = bucket.entries.length;
        return {
          seasonNumber,
          label: bucket.label,
          analyzedCount,
          downloadableCount,
          watchOnlyCount,
          totalEpisodesCount: Math.max(bucket.totalEpisodesCount, analyzedCount),
        };
      });

    const analyzedCount = epEntries.length;
    const downloadableCount = epEntries.filter(
      (e) =>
        e.record.format === 'MP4' ||
        e.record.format === 'VIDEO' ||
        e.record.format === 'HLS'
    ).length;
    const watchOnlyCount = epEntries.filter((e) => e.record.format === 'EMBED').length;

    const knownTotalFromAvail = avail
      ? (avail.vfEpisodesCount || 0) + (avail.vostfrEpisodesCount || 0)
      : 0;
    const knownTotalFromCatalog = series
      ? (series.vfEpisodesCount || 0) + (series.vostfrEpisodesCount || 0)
      : 0;
    const totalEpisodesCount = Math.max(
      knownTotalFromAvail,
      knownTotalFromCatalog,
      analyzedCount
    );

    const storedIframesEpisodesCount = epEntries.filter((e) =>
      hasStoredIframeUrls(e.record)
    ).length;
    const storedIframesMirrorsCount = epEntries.reduce(
      (acc, e) => acc + (e.record.workingIframes?.length || (e.record.embedUrl ? 1 : 0)),
      0
    );

    summaries.push({
      animeId,
      title: avail?.title || series?.title || animeId,
      posterUrl: series?.posterUrl,
      year: series?.year,
      available: avail ? avail.available : epEntries.length > 0,
      scanComplete: Boolean(avail?.scanComplete && watchOnlyCount === 0 && analyzedCount >= totalEpisodesCount),
      seasonsCount: Math.max(avail?.seasonsCount || 1, seasons.length || 1),
      totalEpisodesCount,
      analyzedCount,
      downloadableCount,
      watchOnlyCount,
      pendingCount: Math.max(0, totalEpisodesCount - analyzedCount),
      storedIframesEpisodesCount,
      storedIframesMirrorsCount,
      checkedAt: avail?.checkedAt,
      seasons,
    });
  }

  return summaries.sort((a, b) => {
    if (b.analyzedCount !== a.analyzedCount) return b.analyzedCount - a.analyzedCount;
    return (b.checkedAt || '').localeCompare(a.checkedAt || '');
  });
}

export function buildAnalyzedAnimeDetail(
  state: PlaybackMemoryState,
  series: AnimeSeries,
  seasonsDetail?: AnimeSeasonDetail[]
): AnalyzedAnimeDetailResponse {
  const cleanId = series.id.trim().toLowerCase();
  const avail = state.availability[cleanId];
  const watchOnlyMap = state.watchOnlyHostsByEpisode || {};

  const discoveredSeasons =
    seasonsDetail && seasonsDetail.length > 0
      ? seasonsDetail
      : (series.seasons && series.seasons.length > 0
          ? series.seasons
          : [
              {
                seasonNumber: 1,
                label: 'Saison 1',
                slug: series.slug,
                hasVf: series.hasVf,
                hasVostfr: series.hasVostfr,
                vfEpisodesCount: series.vfEpisodesCount,
                vostfrEpisodesCount: series.vostfrEpisodesCount,
              },
            ]
        ).map((s) => ({
          ...s,
          episodesByLang: {
            VF: Array.from({ length: s.vfEpisodesCount || 0 }, (_, idx) => ({
              number: idx + 1,
              title: `Épisode ${String(idx + 1).padStart(2, '0')}`,
              slug: `ep-${idx + 1}`,
              sourcePath: '',
              durationMinutes: 24,
            })),
            VOSTFR: Array.from({ length: s.vostfrEpisodesCount || 0 }, (_, idx) => ({
              number: idx + 1,
              title: `Épisode ${String(idx + 1).padStart(2, '0')}`,
              slug: `ep-${idx + 1}`,
              sourcePath: '',
              durationMinutes: 24,
            })),
          },
        }));

  // Also include any analyzed episode records whose season or episode number goes beyond discovered list
  const extraBySeasonLang = new Map<string, Set<number>>();
  for (const [epKey, record] of Object.entries(state.playersByEpisode)) {
    const parsed = parseEpisodeMemoryKey(epKey);
    const id = (record.animeId || parsed?.animeId || '').trim().toLowerCase();
    if (id !== cleanId) continue;
    const sNum = record.seasonNumber || parsed?.seasonNumber || 1;
    const lang = record.lang || parsed?.lang || 'VF';
    const epNum = record.episodeNumber || parsed?.episodeNumber || 1;
    const bucketKey = `${sNum}:${lang}`;
    const set = extraBySeasonLang.get(bucketKey) || new Set<number>();
    set.add(epNum);
    extraBySeasonLang.set(bucketKey, set);
  }

  const seasonNumbersSet = new Set<number>(discoveredSeasons.map((s) => s.seasonNumber));
  for (const key of extraBySeasonLang.keys()) {
    const sNum = Number.parseInt(key.split(':')[0] || '1', 10);
    if (Number.isFinite(sNum) && sNum >= 1) seasonNumbersSet.add(sNum);
  }

  const seasons: AnalyzedSeasonDetail[] = Array.from(seasonNumbersSet)
    .sort((a, b) => a - b)
    .map((seasonNumber) => {
      const matched = discoveredSeasons.find((s) => s.seasonNumber === seasonNumber);
      const label = matched?.label || `Saison ${seasonNumber}`;

      const buildLangList = (lang: LanguageMode): AnalyzedEpisodeDetail[] => {
        const epNums = new Set<number>(
          (matched?.episodesByLang?.[lang] || []).map((e) => e.number)
        );
        for (const extraNum of extraBySeasonLang.get(`${seasonNumber}:${lang}`) || []) {
          epNums.add(extraNum);
        }
        return Array.from(epNums)
          .sort((a, b) => a - b)
          .map((epNum): AnalyzedEpisodeDetail => {
            const epKey = makeEpisodeMemoryKey(cleanId, lang, epNum, seasonNumber);
            const rec = state.playersByEpisode[epKey];
            const watchOnlyHosts = watchOnlyMap[epKey];
            if (!rec) {
              return {
                episodeNumber: epNum,
                status: 'pending',
                watchOnlyHosts: watchOnlyHosts && watchOnlyHosts.length > 0 ? watchOnlyHosts : undefined,
              };
            }
            const isDl =
              rec.format === 'MP4' || rec.format === 'VIDEO' || rec.format === 'HLS';
            return {
              episodeNumber: epNum,
              status: isDl ? 'downloadable' : 'watch_only',
              format: rec.format,
              quality: rec.quality,
              playerLabel: rec.playerLabel,
              source: rec.source,
              lastWorkedAt: rec.lastWorkedAt,
              watchOnlyHosts: watchOnlyHosts && watchOnlyHosts.length > 0 ? watchOnlyHosts : undefined,
              storedIframesCount:
                rec.workingIframes?.length || (rec.embedUrl && isStableIframeUrl(rec.embedUrl) ? 1 : 0),
            };
          });
      };

      const vfList = buildLangList('VF');
      const vostfrList = buildLangList('VOSTFR');
      const allEps = [...vfList, ...vostfrList];
      return {
        seasonNumber,
        label,
        episodesByLang: { VF: vfList, VOSTFR: vostfrList },
        analyzedCount: allEps.filter((e) => e.status !== 'pending').length,
        downloadableCount: allEps.filter((e) => e.status === 'downloadable').length,
        watchOnlyCount: allEps.filter((e) => e.status === 'watch_only').length,
        totalEpisodesCount: allEps.length,
      };
    });

  const analyzedCount = seasons.reduce((acc, s) => acc + s.analyzedCount, 0);
  const downloadableCount = seasons.reduce((acc, s) => acc + s.downloadableCount, 0);
  const watchOnlyCount = seasons.reduce((acc, s) => acc + s.watchOnlyCount, 0);
  const totalEpisodesCount = seasons.reduce((acc, s) => acc + s.totalEpisodesCount, 0);

  return {
    animeId: cleanId,
    title: avail?.title || series.title,
    posterUrl: series.posterUrl,
    year: series.year,
    available: avail ? avail.available : analyzedCount > 0 || totalEpisodesCount > 0,
    scanComplete: Boolean(avail?.scanComplete && watchOnlyCount === 0 && analyzedCount >= totalEpisodesCount),
    analyzedCount,
    downloadableCount,
    watchOnlyCount,
    totalEpisodesCount,
    seasons,
  };
}

export function shouldPushInitialCloudState(
  pullOk: boolean,
  remoteState: PlaybackMemoryState | null,
  localState: PlaybackMemoryState
): boolean {
  if (!pullOk) return false;
  if (remoteState !== null) return false;
  return hasMeaningfulMemoryData(localState);
}

export function summarizeMemoryState(state: PlaybackMemoryState): {
  rememberedEpisodesCount: number;
  rememberedSeriesCount: number;
  unavailableAnimeCount: number;
  availableAnimeCount: number;
  totalEpisodesScanned: number;
  downloadableEpisodesCount: number;
  watchOnlyEpisodesCount: number;
  storedIframesEpisodesCount: number;
  storedIframesMirrorsCount: number;
  episodesMissingStoredIframesCount: number;
  workerTasksCompleted: number;
  workerLastRunAt?: string;
  workerLastAnimeTitle?: string;
  workerLastStatus?: string;
} {
  const availabilityEntries = Object.values(state.availability);
  const episodePlayers = Object.values(state.playersByEpisode);
  const downloadableEpisodesCount = episodePlayers.filter(
    (p) => p.format === 'MP4' || p.format === 'VIDEO' || p.format === 'HLS'
  ).length;
  const watchOnlyEpisodesCount = episodePlayers.filter(
    (p) => p.format === 'EMBED'
  ).length;
  const storedIframesEpisodesCount = episodePlayers.filter((p) =>
    hasStoredIframeUrls(p)
  ).length;
  const storedIframesMirrorsCount = episodePlayers.reduce(
    (acc, p) => acc + (p.workingIframes?.length || (p.embedUrl && isStableIframeUrl(p.embedUrl) ? 1 : 0)),
    0
  );
  const episodesMissingStoredIframesCount = Math.max(
    0,
    episodePlayers.length - storedIframesEpisodesCount
  );

  return {
    rememberedEpisodesCount: episodePlayers.length,
    rememberedSeriesCount: Object.keys(state.playersBySeries).length,
    unavailableAnimeCount: availabilityEntries.filter((a) => !a.available).length,
    availableAnimeCount: availabilityEntries.filter((a) => a.available).length,
    totalEpisodesScanned: episodePlayers.length,
    downloadableEpisodesCount,
    watchOnlyEpisodesCount,
    storedIframesEpisodesCount,
    storedIframesMirrorsCount,
    episodesMissingStoredIframesCount,
    workerTasksCompleted: state.worker.totalTasksCompleted,
    workerLastRunAt: state.worker.lastRunAt,
    workerLastAnimeTitle: state.worker.lastAnimeTitle,
    workerLastStatus: state.worker.lastStatus,
  };
}

export function sanitizeHttpHeaderValue(raw: unknown, maxLen = 4096): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\r\n\0]+/g, ' ').trim();
  if (!cleaned) return undefined;
  // Strip non-ASCII control characters
  const asciiSafe = cleaned.replace(/[^\x20-\x7E]/g, '').trim();
  return asciiSafe ? asciiSafe.slice(0, maxLen) : undefined;
}

export function createDefaultSourceRoutingConfig(): SourceRoutingConfig {
  return {
    balanceMode: 'equal',
    priorityOrder: ['source1', 'source2', 'source3'],
    storeIframesEnabled: true,
    storedIframesMode: 'fallback',
    slots: {
      source1: { enabled: true, engine: 'native' },
      source2: { enabled: true, engine: 'native' },
      source3: { enabled: true, engine: 'native' },
    },
  };
}

function normalizeSlotEngine(raw: unknown): SourceSlotEngine {
  if (
    raw === 'native' ||
    raw === 'source1' ||
    raw === 'source2' ||
    raw === 'source3' ||
    raw === 'disabled'
  ) {
    return raw;
  }
  return 'native';
}

function normalizeSlotConfig(raw: unknown): SourceSlotConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const engine = normalizeSlotEngine(obj.engine);
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : engine !== 'disabled';
  const rawUrl = typeof obj.customBaseUrl === 'string' ? obj.customBaseUrl.trim().replace(/\/+$/, '') : '';
  const customBaseUrl = rawUrl && isSafePublicHttpUrl(rawUrl) ? rawUrl : undefined;
  return {
    enabled: engine === 'disabled' ? false : enabled,
    engine,
    customBaseUrl,
    customCookie: sanitizeHttpHeaderValue(obj.customCookie, 4096),
    customUserAgent: sanitizeHttpHeaderValue(obj.customUserAgent, 512),
  };
}

function normalizeStoredIframesMode(raw: unknown): StoredIframesMode {
  if (raw === 'prefer' || raw === 'off' || raw === 'fallback') return raw;
  return 'fallback';
}

export function normalizeSourceRoutingConfig(raw: unknown): SourceRoutingConfig {
  const def = createDefaultSourceRoutingConfig();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Record<string, unknown>;
  const balanceMode = obj.balanceMode === 'ordered' ? 'ordered' : 'equal';

  const rawOrder = Array.isArray(obj.priorityOrder) ? obj.priorityOrder : [];
  const order: SourceKey[] = [];
  for (const item of rawOrder) {
    if ((item === 'source1' || item === 'source2' || item === 'source3') && !order.includes(item)) {
      order.push(item);
    }
  }
  for (const key of ['source1', 'source2', 'source3'] as const) {
    if (!order.includes(key)) order.push(key);
  }

  const rawSlots = obj.slots && typeof obj.slots === 'object' ? (obj.slots as Record<string, unknown>) : {};

  return {
    balanceMode,
    priorityOrder: order,
    globalCookie: sanitizeHttpHeaderValue(obj.globalCookie, 4096),
    globalUserAgent: sanitizeHttpHeaderValue(obj.globalUserAgent, 512),
    storeIframesEnabled:
      typeof obj.storeIframesEnabled === 'boolean' ? obj.storeIframesEnabled : true,
    storedIframesMode: normalizeStoredIframesMode(obj.storedIframesMode),
    slots: {
      source1: normalizeSlotConfig(rawSlots.source1),
      source2: normalizeSlotConfig(rawSlots.source2),
      source3: normalizeSlotConfig(rawSlots.source3),
    },
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

export interface EffectiveSourceSlot {
  slotKey: SourceKey;
  enabled: boolean;
  effectiveEngine: 'source1' | 'source2' | 'source3';
  baseUrl: string;
  cookie?: string;
  userAgent?: string;
}

export function resolveEffectiveSourceSlots(
  config: SourceRoutingConfig | undefined,
  envUrls: { source1: string; source2: string; source3: string }
): EffectiveSourceSlot[] {
  const cfg = config ? normalizeSourceRoutingConfig(config) : createDefaultSourceRoutingConfig();
  const s1DefaultUrl = (cfg.slots.source1.customBaseUrl || envUrls.source1 || '').replace(/\/+$/, '');
  const s2DefaultUrl = (cfg.slots.source2.customBaseUrl || envUrls.source2 || '').replace(/\/+$/, '');
  const s3DefaultUrl = (cfg.slots.source3.customBaseUrl || envUrls.source3 || '').replace(/\/+$/, '');

  const defaultUrlByEngine: Record<'source1' | 'source2' | 'source3', string> = {
    source1: s1DefaultUrl,
    source2: s2DefaultUrl,
    source3: s3DefaultUrl,
  };

  const out: EffectiveSourceSlot[] = [];
  for (const slotKey of cfg.priorityOrder) {
    const slot = cfg.slots[slotKey];
    if (!slot.enabled || slot.engine === 'disabled') continue;
    const effectiveEngine: 'source1' | 'source2' | 'source3' =
      slot.engine === 'native' ? slotKey : slot.engine;
    const baseUrl = (
      slot.customBaseUrl ||
      defaultUrlByEngine[effectiveEngine] ||
      ''
    ).replace(/\/+$/, '');
    if (!baseUrl || !isSafePublicHttpUrl(baseUrl)) continue;
    out.push({
      slotKey,
      enabled: true,
      effectiveEngine,
      baseUrl,
      cookie: slot.customCookie || cfg.globalCookie,
      userAgent: slot.customUserAgent || cfg.globalUserAgent,
    });
  }
  return out;
}

export function getIncompleteAnalyzedAnimeIds(
  state: PlaybackMemoryState,
  catalog: AnimeSeries[]
): string[] {
  const summaries = buildAnalyzedCoverageSummaries(state, catalog);
  return summaries
    .filter((s) => s.available && (!s.scanComplete || s.pendingCount > 0 || s.watchOnlyCount > 0))
    .map((s) => s.animeId);
}

export function markIncompleteAnimesForRescan(
  state: PlaybackMemoryState,
  animeIds: string[]
): PlaybackMemoryState {
  if (animeIds.length === 0) return state;
  const targetSet = new Set(animeIds.map((id) => id.trim().toLowerCase()));
  const nextAvail: Record<string, AnimeAvailabilityRecord> = { ...state.availability };
  let changed = false;

  for (const [k, rec] of Object.entries(nextAvail)) {
    if (targetSet.has(k.toLowerCase()) && rec.available) {
      nextAvail[k] = {
        ...rec,
        scanComplete: false,
        checkedAt: new Date(0).toISOString(),
      };
      changed = true;
    }
  }

  return changed ? { ...state, availability: nextAvail } : state;
}

export function getAnimesMissingStoredIframesIds(
  state: PlaybackMemoryState,
  catalog: AnimeSeries[]
): string[] {
  const missingByAnime = new Set<string>();
  for (const [epKey, rec] of Object.entries(state.playersByEpisode)) {
    if (hasStoredIframeUrls(rec)) continue;
    const parsed = parseEpisodeMemoryKey(epKey);
    const id = (rec.animeId || parsed?.animeId || '').trim().toLowerCase();
    if (id) missingByAnime.add(id);
  }
  const catalogIds = new Set(catalog.map((s) => s.id.trim().toLowerCase()));
  return Array.from(missingByAnime).filter(
    (id) => catalogIds.has(id) || Boolean(state.availability[id]?.available)
  );
}

export function markAnimesMissingIframesForRescan(
  state: PlaybackMemoryState,
  animeIds: string[]
): PlaybackMemoryState {
  return markIncompleteAnimesForRescan(state, animeIds);
}

/**
 * Reconciles `availability` against `adminOverrides` and stored iframe mirrors (`playersByEpisode`)
 * so manually added or imported links can never remain shadowed by a stale `available: false` entry.
 */
export function reconcileMemoryAvailability(state: PlaybackMemoryState): PlaybackMemoryState {
  const nextAvail: Record<string, AnimeAvailabilityRecord> = { ...state.availability };
  let changed = false;

  const storedIds = new Set<string>();
  for (const [epKey, rec] of Object.entries(state.playersByEpisode || {})) {
    if (!hasStoredIframeUrls(rec)) continue;
    const parsed = parseEpisodeMemoryKey(epKey);
    const id = (rec.animeId || parsed?.animeId || '').trim().toLowerCase();
    if (id) storedIds.add(id);
  }

  for (const [key, rec] of Object.entries(nextAvail)) {
    if (!rec.available && storedIds.has(key.toLowerCase())) {
      delete nextAvail[key];
      changed = true;
    }
  }

  for (const [rawKey, ov] of Object.entries(state.adminOverrides || {})) {
    if (!hasAnyOverrideCoverage(ov)) continue;
    const key = (ov.animeId || rawKey).trim().toLowerCase();
    if (!key) continue;

    const titleSlug = slugifyAnimeId(ov.title || '');
    const titleCompact = compactSearchKey(ov.title || '');

    // Remove stale negative availability records under alias keys or matching titles
    for (const [aKey, aRec] of Object.entries(nextAvail)) {
      if (aRec.available) continue;
      const cleanAKey = aKey.trim().toLowerCase();
      const aCompact = compactSearchKey(aRec.title || '');
      if (
        cleanAKey === key ||
        (titleSlug && cleanAKey === titleSlug) ||
        (titleCompact.length >= 4 && aCompact === titleCompact)
      ) {
        delete nextAvail[aKey];
        changed = true;
      }
    }

    const hasManualLinks =
      ov.vfEpisodes.length > 0 ||
      ov.vostfrEpisodes.length > 0 ||
      Boolean(ov.manualSeasons && ov.manualSeasons.length > 0);
    if (hasManualLinks) {
      const seasonNums = new Set<number>([1]);
      for (const ms of ov.manualSeasons || []) seasonNums.add(ms.seasonNumber);
      for (const ep of ov.vfEpisodes) seasonNums.add(ep.seasonNumber || 1);
      for (const ep of ov.vostfrEpisodes) seasonNums.add(ep.seasonNumber || 1);
      const prev = nextAvail[key];
      const nextVfCount = Math.max(prev?.vfEpisodesCount || 0, ov.vfEpisodes.length);
      const nextVostCount = Math.max(prev?.vostfrEpisodesCount || 0, ov.vostfrEpisodes.length);
      if (
        !prev ||
        !prev.available ||
        prev.vfEpisodesCount !== nextVfCount ||
        prev.vostfrEpisodesCount !== nextVostCount
      ) {
        nextAvail[key] = {
          animeId: key,
          title: ov.title || prev?.title || key,
          available: true,
          vfEpisodesCount: nextVfCount,
          vostfrEpisodesCount: nextVostCount,
          vfPath: ov.source1VfPath ?? prev?.vfPath,
          vostfrPath: ov.source1VostfrPath ?? prev?.vostfrPath,
          source2VfPath: ov.source2VfPath ?? prev?.source2VfPath,
          source2VostfrPath: ov.source2VostfrPath ?? prev?.source2VostfrPath,
          source3VfPath: ov.source3VfPath ?? prev?.source3VfPath,
          source3VostfrPath: ov.source3VostfrPath ?? prev?.source3VostfrPath,
          sourcesFingerprint: prev?.sourcesFingerprint,
          checkedBy: prev?.checkedBy || 'user',
          verifiedDurationSec: prev?.verifiedDurationSec,
          scannedEpisodesCount: prev?.scannedEpisodesCount,
          downloadableEpisodesCount: prev?.downloadableEpisodesCount,
          lastScannedEpisode: prev?.lastScannedEpisode,
          scanComplete: prev?.scanComplete,
          seasonsCount: Math.max(prev?.seasonsCount || 1, seasonNums.size),
          checkedAt: ov.updatedAt || prev?.checkedAt || new Date().toISOString(),
        };
        changed = true;
      }
    }
  }

  return changed ? { ...state, availability: nextAvail } : state;
}


