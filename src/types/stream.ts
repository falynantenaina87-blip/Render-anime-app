export type LanguageMode = 'VF' | 'VOSTFR';

export type NavTab = 'discover' | 'latest' | 'catalog' | 'downloads';

export interface EpisodeItem {
  number: number;
  title: string;
  slug: string;
  sourcePath: string;
  durationMinutes: number;
  isManualOverride?: boolean;
}

export interface AnimeSeasonEntry {
  seasonNumber: number;
  label: string;
  slug: string;
  hasVf: boolean;
  hasVostfr: boolean;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  tmdbId?: number;
  year?: number;
}

export interface AnimeSeasonDetail extends AnimeSeasonEntry {
  episodesByLang: Record<LanguageMode, EpisodeItem[]>;
}

export interface AnimeSeries {
  id: string;
  slug: string;
  title: string;
  originalTitle?: string;
  synopsis: string;
  year: number;
  rating: number;
  genres: string[];
  posterUrl: string;
  backdropUrl: string;
  accentHue: string;
  hasVf: boolean;
  hasVostfr: boolean;
  defaultLang: LanguageMode;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  isLatest: boolean;
  latestEpisodeLabel: string;
  sourceSynced: boolean;
  tmdbId?: number;
  isSeed?: boolean;
  isCustomAdmin?: boolean;
  isAvailable?: boolean;
  availabilityMessage?: string;
  rememberedPlayerLabel?: string;
  seasons?: AnimeSeasonEntry[];
  seasonsCount?: number;
}

export interface AnimeDetail extends AnimeSeries {
  episodesByLang: Record<LanguageMode, EpisodeItem[]>;
  seasons?: AnimeSeasonDetail[];
}

export interface PlayerCandidate {
  label: string;
  index: number;
  normalizedType: 'mytv' | 'moon' | 'sb' | 'stape' | 'voe' | 'other';
  priority: number;
}

export type SourceResolveStatus =
  | 'live_mp4'
  | 'live_embed'
  | 'bot_blocked'
  | 'not_found'
  | 'unavailable'
  | 'unconfigured'
  | 'fallback_demo';

export interface HostOptionSummary {
  index: number;
  label: string;
  source?: 'source1' | 'source2' | 'source3';
}

export interface QualityOption {
  quality: string;
  label: string;
  streamUrl: string;
  downloadUrl: string;
  isAutoConverted?: boolean;
}

export interface ResolveResponse {
  token: string;
  animeId: string;
  animeTitle: string;
  seasonNumber?: number;
  episodeNumber: number;
  lang: LanguageMode;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  streamUrl: string;
  downloadUrl: string;
  embedUrl?: string;
  hasDirectDownload?: boolean;
  availableHosts?: HostOptionSummary[];
  selectedHostIndex?: number;
  fallbackHostIndices?: number[];
  availableQualities?: QualityOption[];
  selectedQuality?: string;
  isLiveSource: boolean;
  isAvailable?: boolean;
  fromMemory?: boolean;
  rescuedFromWatchOnly?: boolean;
  sourceOrigin?: 'source1' | 'source2' | 'source3' | 'demo' | 'admin';
  durationSec?: number;
  sourceStatus?: SourceResolveStatus;
  sourceMessage?: string;
}

export type SourceConnectivityState = 'active' | 'antibot' | 'error' | 'unconfigured';

export interface SourceHealthEntry {
  configured: boolean;
  status: SourceConnectivityState;
  hostname?: string;
  lastHttpStatus?: number;
  lastCheckedAt?: string;
  lastOkAt?: string;
  lastError?: string;
  latencyMs?: number;
  hitsCount: number;
  episodesResolvedCount: number;
}

export interface SourceHealthSnapshot {
  source1: SourceHealthEntry;
  source2: SourceHealthEntry;
  source3: SourceHealthEntry;
  tmdb: SourceHealthEntry;
}

export type SourceBalanceMode = 'equal' | 'ordered';

export type SourceSlotEngine = 'native' | 'source1' | 'source2' | 'source3' | 'disabled';

export type SourceKey = 'source1' | 'source2' | 'source3';

export interface SourceSlotConfig {
  enabled: boolean;
  engine: SourceSlotEngine;
  customBaseUrl?: string;
  customCookie?: string;
  customUserAgent?: string;
}

export interface StoredIframeMirror {
  url: string;
  playerLabel: string;
  hostIndex: number;
  format?: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality?: string;
  source?: 'source1' | 'source2' | 'source3';
  lastWorkedAt: string;
}

export type StoredIframesMode = 'fallback' | 'prefer' | 'off';

export interface SourceRoutingConfig {
  balanceMode: SourceBalanceMode;
  priorityOrder: SourceKey[];
  globalCookie?: string;
  globalUserAgent?: string;
  storeIframesEnabled?: boolean;
  storedIframesMode?: StoredIframesMode;
  slots: {
    source1: SourceSlotConfig;
    source2: SourceSlotConfig;
    source3: SourceSlotConfig;
  };
  updatedAt?: string;
}

export type AnalyzedEpisodeStatus = 'downloadable' | 'watch_only' | 'pending';

export interface AnalyzedEpisodeDetail {
  episodeNumber: number;
  status: AnalyzedEpisodeStatus;
  format?: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality?: string;
  playerLabel?: string;
  source?: 'source1' | 'source2' | 'source3';
  lastWorkedAt?: string;
  watchOnlyHosts?: string[];
  storedIframesCount?: number;
}

export interface AnalyzedSeasonCoverageSummary {
  seasonNumber: number;
  label: string;
  analyzedCount: number;
  downloadableCount: number;
  watchOnlyCount: number;
  totalEpisodesCount: number;
}

export interface AnalyzedAnimeCoverageSummary {
  animeId: string;
  title: string;
  posterUrl?: string;
  year?: number;
  available: boolean;
  scanComplete: boolean;
  seasonsCount: number;
  totalEpisodesCount: number;
  analyzedCount: number;
  downloadableCount: number;
  watchOnlyCount: number;
  pendingCount: number;
  storedIframesEpisodesCount?: number;
  storedIframesMirrorsCount?: number;
  checkedAt?: string;
  seasons: AnalyzedSeasonCoverageSummary[];
}

export interface AnalyzedSeasonDetail {
  seasonNumber: number;
  label: string;
  episodesByLang: Record<LanguageMode, AnalyzedEpisodeDetail[]>;
  analyzedCount: number;
  downloadableCount: number;
  watchOnlyCount: number;
  totalEpisodesCount: number;
}

export interface AnalyzedAnimeDetailResponse {
  animeId: string;
  title: string;
  posterUrl?: string;
  year?: number;
  available: boolean;
  scanComplete: boolean;
  analyzedCount: number;
  downloadableCount: number;
  watchOnlyCount: number;
  totalEpisodesCount: number;
  seasons: AnalyzedSeasonDetail[];
}

export interface AdSlotConfig {
  enabled?: boolean;
  durationSeconds: number;
  sponsorName: string;
  headline: string;
  ctaLabel: string;
  targetUrl: string;
  updatedAt?: string;
}

export interface DownloadedEpisode {
  key: string;
  animeId: string;
  animeTitle: string;
  posterUrl: string;
  seasonNumber?: number;
  episodeNumber: number;
  lang: LanguageMode;
  playerLabel: string;
  quality: string;
  downloadUrl: string;
  streamUrl: string;
  downloadedAt: string;
}

export interface ActiveBotTask {
  botId: number;
  animeId: string;
  title: string;
  phase: string;
  seasonNumber?: number;
  episodeNumber?: number;
  startedAt: string;
}

export interface BotWorkerStatus {
  botId: number;
  state: 'running' | 'antibot_pause' | 'idle';
  animeId?: string;
  title?: string;
  phase?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  startedAt?: string;
  antiBotPauseUntil?: number;
  lastBlockedAnime?: string;
  lastFinishedAt?: string;
}

export interface MemorySummary {
  rememberedEpisodesCount: number;
  rememberedSeriesCount: number;
  unavailableAnimeCount: number;
  availableAnimeCount: number;
  workerTasksCompleted?: number;
  workerLastRunAt?: string;
  workerLastAnimeTitle?: string;
  workerLastStatus?: string;
  activeBotsCount?: number;
  maxBotsCount?: number;
  totalEpisodesScanned?: number;
  downloadableEpisodesCount?: number;
  watchOnlyEpisodesCount?: number;
  storedIframesEpisodesCount?: number;
  storedIframesMirrorsCount?: number;
  episodesMissingStoredIframesCount?: number;
  activeBotTasks?: ActiveBotTask[];
  botStatuses?: BotWorkerStatus[];
  serverNowMs?: number;
  storageWritable: boolean;
  storagePathLabel: string;
}

export interface AdminEpisodeLink {
  seasonNumber?: number;
  episodeNumber: number;
  url: string;
  label?: string;
}

export interface AdminSeasonOverride {
  seasonNumber: number;
  label?: string;
  source1VfPath?: string;
  source1VostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
}

export interface AdminOverrideRecord {
  animeId: string;
  title: string;
  synopsis?: string;
  posterUrl?: string;
  backdropUrl?: string;
  year?: number;
  genres?: string[];
  isCustomSeries?: boolean;
  source1VfPath?: string;
  source1VostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  manualSeasons?: AdminSeasonOverride[];
  vfEpisodes: AdminEpisodeLink[];
  vostfrEpisodes: AdminEpisodeLink[];
  updatedAt: string;
}

export type ReportStatus = 'pending' | 'resolved' | 'dismissed';

export type ReportKind = 'missing_anime' | 'unavailable_anime' | 'broken_episode';

export interface AnimeReportItem {
  id: string;
  kind: ReportKind;
  animeId?: string;
  title: string;
  lang?: LanguageMode;
  episodeNumber?: number;
  note?: string;
  count: number;
  status: ReportStatus;
  createdAt: string;
  updatedAt: string;
}

export type AnnouncementVariant = 'release' | 'info' | 'warning';

export interface SiteAnnouncement {
  id: string;
  message: string;
  variant: AnnouncementVariant;
  animeId?: string;
  animeTitle?: string;
  active: boolean;
  createdAt: string;
}

export interface StaffPickItem {
  animeId: string;
  title: string;
  note?: string;
  order: number;
  addedAt: string;
}

export interface SiteHighlightsResponse {
  announcements: SiteAnnouncement[];
  staffPicksTitle: string;
  staffPicks: Array<StaffPickItem & { series?: AnimeSeries }>;
}

export interface BatchResolveEpisodeResult {
  episodeNumber: number;
  lang: LanguageMode;
  downloadable: boolean;
  token?: string;
  downloadUrl?: string;
  streamUrl?: string;
  playerLabel?: string;
  quality?: string;
  format?: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  sourceOrigin?: 'source1' | 'source2' | 'source3' | 'demo' | 'admin';
  reason?: string;
  botLane?: number;
}

export interface BatchResolveResponse {
  animeId: string;
  animeTitle: string;
  seasonNumber?: number;
  lang: LanguageMode;
  botsUsed: number;
  downloadableCount: number;
  totalRequested: number;
  results: BatchResolveEpisodeResult[];
}

export type AdminEpisodeProbeKind =
  | 'mp4'
  | 'hls'
  | 'embed'
  | 'page_episodes'
  | 'antibot'
  | 'unreachable';

export interface AdminEpisodeProbeResult {
  ok: boolean;
  detected: boolean;
  kind: AdminEpisodeProbeKind;
  format?: string;
  quality?: string;
  durationSec?: number;
  downloadable: boolean;
  episodesCount: number;
  sampleEpisodeNumbers?: number[];
  httpStatus?: number;
  reason?: string;
}

export interface SupabaseStatusInfo {
  configured: boolean;
  connected: boolean;
  url?: string;
  hasKey: boolean;
  lastSyncAt?: string;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastError?: string;
  syncedStreamsCount?: number;
  syncedSeriesCount?: number;
  postgresConfigured?: boolean;
  postgresConnected?: boolean;
  postgresLastSyncAt?: string;
  postgresLastError?: string;
  postgresSyncStatus?: 'idle' | 'syncing' | 'synced' | 'error';
  activeBackend?: 'render_postgres' | 'supabase' | 'both' | 'local';
}

export interface WatchProgressRecord {
  userId: string;
  animeId: string;
  episodeNumber: number;
  seasonNumber: number;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  updatedAt: string;
}


