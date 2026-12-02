import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdSlotConfig,
  AdminOverrideRecord,
  AnalyzedAnimeCoverageSummary,
  AnalyzedAnimeDetailResponse,
  AnimeReportItem,
  AnimeSeasonDetail,
  AnimeSeries,
  LanguageMode,
  MemorySummary,
  ReportStatus,
  SiteAnnouncement,
  SourceRoutingConfig,
  StaffPickItem,
  StoredIframeMirror,
  SupabaseStatusInfo,
  WatchProgressRecord,
} from '../src/types/stream.ts';
import { postgresService } from './postgresClient.ts';
import { supabaseService } from './supabaseClient.ts';
import {
  normalizeAdminOverride,
  normalizeAnnouncement,
  normalizeStaffPicks,
  slugifyAnimeId,
  sortReportsByPriority,
  upsertAnimeReport,
  type UpsertReportInput,
} from '../src/utils/adminData.ts';
import { compactSearchKey } from '../src/utils/source1Parser.ts';
import {
  buildAnalyzedAnimeDetail,
  buildAnalyzedCoverageSummaries,
  createDefaultSourceRoutingConfig,
  createEmptyMemoryState,
  getAnimeAvailability,
  getAnimesMissingStoredIframesIds,
  getIncompleteAnalyzedAnimeIds,
  getRememberedDownloadPlayer,
  getRememberedPlayer,
  getRememberedSeriesPlayerLabel,
  getRememberedWorkingIframes,
  getStoredSeasonsDetailForAnime,
  getWatchOnlyHostsForEpisode,
  isEpisodeFinishedForBackgroundBot,
  markAnimesMissingIframesForRescan,
  markIncompleteAnimesForRescan,
  mergePlaybackMemoryStates,
  normalizeMemoryState,
  normalizeSourceRoutingConfig,
  reconcileMemoryAvailability,
  recordAnimeAvailability,
  recordWatchOnlyHostForEpisode,
  recordWorkerTaskLog,
  recordWorkingPlayer,
  shouldPushInitialCloudState,
  summarizeMemoryState,
  type AnimeAvailabilityRecord,
  type PlaybackMemoryState,
  type RecordAvailabilityInput,
  type RecordWorkingPlayerInput,
  type RememberedPlayerLookup,
  type WorkerMemoryState,
  type WorkerTaskLog,
} from '../src/utils/playbackMemory.ts';

const MEMORY_FILENAME = 'streamapp-memory.json';

function resolveMemoryDirectory(): { dir: string; writable: boolean; label: string } {
  const candidates = [
    process.env.MEMORY_DIR,
    process.env.RENDER_DISK_PATH,
    path.resolve(process.cwd(), 'data'),
    path.join(os.tmpdir(), 'streamapp-data'),
  ].filter((v): v is string => Boolean(v && v.trim()));

  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate.trim());
      fs.mkdirSync(resolved, { recursive: true });
      const probe = path.join(resolved, '.write-check');
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
      return {
        dir: resolved,
        writable: true,
        label:
          resolved === path.resolve(process.cwd(), 'data')
            ? 'data/streamapp-memory.json'
            : `${path.basename(resolved)}/${MEMORY_FILENAME}`,
      };
    } catch {
      // Try next storage candidate
    }
  }

  return {
    dir: os.tmpdir(),
    writable: false,
    label: 'mémoire vive uniquement',
  };
}

class ServerMemoryStore {
  private state: PlaybackMemoryState = createEmptyMemoryState();
  private storageDir: string;
  private storageFile: string;
  private storageWritable: boolean;
  private storageLabel: string;
  private cloudSyncTimer: NodeJS.Timeout | null = null;
  private initialSyncDone = false;
  private initialSyncPromise: Promise<void>;
  private pendingPushAfterInit = false;

  constructor() {
    const resolved = resolveMemoryDirectory();
    this.storageDir = resolved.dir;
    this.storageFile = path.join(resolved.dir, MEMORY_FILENAME);
    this.storageWritable = resolved.writable;
    this.storageLabel = resolved.label;
    this.loadFromDisk();
    this.initialSyncPromise = this.initCloudSync().catch(() => {
      this.initialSyncDone = true;
    });
  }

  public async waitForInitialSync(): Promise<void> {
    await this.initialSyncPromise;
  }

  private isAnyCloudConfigured(): boolean {
    return postgresService.isConfigured() || supabaseService.isConfigured();
  }

  private async pushToAllConfiguredClouds(): Promise<void> {
    const tasks: Array<Promise<unknown>> = [];
    if (postgresService.isConfigured()) {
      tasks.push(postgresService.pushState(this.state));
    }
    if (supabaseService.isConfigured()) {
      tasks.push(supabaseService.pushState(this.state));
    }
    await Promise.allSettled(tasks);
  }

  private async initCloudSync(): Promise<void> {
    if (!this.isAnyCloudConfigured()) {
      this.initialSyncDone = true;
      return;
    }
    try {
      let mergedAnyRemote = false;

      const pgPull = postgresService.isConfigured()
        ? await postgresService.pullState()
        : null;
      if (pgPull?.ok && pgPull.state) {
        this.mergeState(pgPull.state);
        mergedAnyRemote = true;
      }

      const sbPull = supabaseService.isConfigured()
        ? await supabaseService.pullState()
        : null;
      if (sbPull?.ok && sbPull.state) {
        this.mergeState(sbPull.state);
        mergedAnyRemote = true;
      }

      if (mergedAnyRemote) {
        this.writeStateToDiskOnly();
      }

      // Only seed an explicitly empty DB when pull succeeded cleanly and local state is non-empty
      if (
        pgPull &&
        shouldPushInitialCloudState(pgPull.ok, pgPull.state, this.state)
      ) {
        await postgresService.pushState(this.state);
      }
      if (
        sbPull &&
        shouldPushInitialCloudState(sbPull.ok, sbPull.state, this.state)
      ) {
        await supabaseService.pushState(this.state);
      }
    } catch {
      // Keep local state running without overwriting cloud
    } finally {
      this.initialSyncDone = true;
      if (this.pendingPushAfterInit) {
        this.pendingPushAfterInit = false;
        void this.pushToAllConfiguredClouds();
      }
    }
  }

  public mergeState(remote: PlaybackMemoryState): void {
    this.state = reconcileMemoryAvailability(mergePlaybackMemoryStates(this.state, remote));
  }

  private scheduleCloudPush(immediate = false): void {
    if (!this.isAnyCloudConfigured()) return;
    if (!this.initialSyncDone) {
      this.pendingPushAfterInit = true;
      return;
    }
    if (this.cloudSyncTimer) {
      clearTimeout(this.cloudSyncTimer);
      this.cloudSyncTimer = null;
    }
    if (immediate) {
      void this.pushToAllConfiguredClouds();
      return;
    }
    this.cloudSyncTimer = setTimeout(() => {
      this.cloudSyncTimer = null;
      void this.pushToAllConfiguredClouds();
    }, 3500);
    this.cloudSyncTimer.unref?.();
  }

  private loadFromDisk(): void {
    if (!this.storageWritable) return;
    try {
      if (!fs.existsSync(this.storageFile)) return;
      const raw = fs.readFileSync(this.storageFile, 'utf8');
      if (!raw.trim()) return;
      this.state = reconcileMemoryAvailability(normalizeMemoryState(JSON.parse(raw)));
    } catch {
      this.state = createEmptyMemoryState();
    }
  }

  private writeStateToDiskOnly(): void {
    if (!this.storageWritable) return;
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      const tmpFile = `${this.storageFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmpFile, this.storageFile);
    } catch {
      // Keep in-memory state intact even if disk write fails transiently
    }
  }

  private flushToDisk(immediateCloud = false): void {
    this.scheduleCloudPush(immediateCloud);
    this.writeStateToDiskOnly();
  }

  getRememberedPlayer(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): RememberedPlayerLookup | null {
    return getRememberedPlayer(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  getRememberedDownloadPlayer(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): RememberedPlayerLookup | null {
    return getRememberedDownloadPlayer(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  getRememberedSeriesPlayerLabel(
    animeId: string,
    lang: LanguageMode,
    seasonNumber = 1
  ): string | undefined {
    return getRememberedSeriesPlayerLabel(this.state, animeId, lang, seasonNumber);
  }

  saveWorkingPlayer(input: RecordWorkingPlayerInput): void {
    this.state = recordWorkingPlayer(this.state, input);
    this.flushToDisk();
  }

  getWatchOnlyHostsForEpisode(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): string[] {
    return getWatchOnlyHostsForEpisode(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  saveWatchOnlyHostForEpisode(input: {
    animeId: string;
    seasonNumber?: number;
    lang: LanguageMode;
    episodeNumber: number;
    playerLabel?: string;
    embedUrl?: string;
  }): void {
    const next = recordWatchOnlyHostForEpisode(this.state, input);
    if (next !== this.state) {
      this.state = next;
      this.flushToDisk();
    }
  }

  getRememberedWorkingIframes(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): StoredIframeMirror[] {
    return getRememberedWorkingIframes(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  getStoredSeasonsDetailForAnime(series: AnimeSeries): AnimeSeasonDetail[] {
    return getStoredSeasonsDetailForAnime(this.state, series);
  }

  isEpisodeFinishedForBackgroundBot(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1,
    requireStoredIframes = false
  ): boolean {
    return isEpisodeFinishedForBackgroundBot(
      this.state,
      animeId,
      lang,
      episodeNumber,
      seasonNumber,
      requireStoredIframes
    );
  }

  getAnalyzedCoverageSummaries(catalog: AnimeSeries[]): AnalyzedAnimeCoverageSummary[] {
    return buildAnalyzedCoverageSummaries(this.state, catalog);
  }

  getAnalyzedAnimeDetail(
    series: AnimeSeries,
    seasonsDetail?: AnimeSeasonDetail[]
  ): AnalyzedAnimeDetailResponse {
    return buildAnalyzedAnimeDetail(this.state, series, seasonsDetail);
  }

  getState(): PlaybackMemoryState {
    return this.state;
  }

  getAvailability(
    animeId: string,
    maxAgeMs?: number,
    expectedSourcesFingerprint?: string
  ): AnimeAvailabilityRecord | null {
    return getAnimeAvailability(
      this.state,
      animeId,
      maxAgeMs,
      Date.now(),
      expectedSourcesFingerprint
    );
  }

  saveAvailability(input: RecordAvailabilityInput): void {
    this.state = recordAnimeAvailability(this.state, input);
    this.flushToDisk();
  }

  recordWorkerTask(log: WorkerTaskLog): void {
    this.state = recordWorkerTaskLog(this.state, log);
    this.flushToDisk();
  }

  clearAll(): void {
    // Preserve admin credentials, manual overrides, announcements, staff picks, adConfig, and sourceConfig when resetting playback/worker memory
    const preserved = {
      adminCredentialHash: this.state.adminCredentialHash,
      adminOverrides: this.state.adminOverrides,
      reports: this.state.reports,
      announcements: this.state.announcements,
      staffPicksTitle: this.state.staffPicksTitle,
      staffPicks: this.state.staffPicks,
      adConfig: this.state.adConfig,
      sourceConfig: this.state.sourceConfig,
    };
    this.state = {
      ...createEmptyMemoryState(),
      ...preserved,
    };
    this.flushToDisk(true);
  }

  // --- Admin Credential Hash (first-run claim fallback when ADMIN_PASSCODE env is unset) ---
  getAdminCredentialHash(): string | undefined {
    return this.state.adminCredentialHash;
  }

  claimAdminCredentialHash(hash: string): boolean {
    if (this.state.adminCredentialHash) return false;
    this.state = {
      ...this.state,
      adminCredentialHash: hash,
    };
    this.flushToDisk(true);
    return true;
  }

  // --- Admin Manual Overrides ---
  getOverrides(): Record<string, AdminOverrideRecord> {
    return this.state.adminOverrides;
  }

  getOverride(animeId: string): AdminOverrideRecord | undefined {
    return this.state.adminOverrides[animeId.trim().toLowerCase()];
  }

  saveOverride(raw: unknown): AdminOverrideRecord | null {
    const normalized = normalizeAdminOverride(raw);
    if (!normalized) return null;
    const key = normalized.animeId.toLowerCase();
    const hasSourceBindings = Boolean(
      normalized.source1VfPath ||
        normalized.source1VostfrPath ||
        normalized.source2VfPath ||
        normalized.source2VostfrPath ||
        normalized.source3VfPath ||
        normalized.source3VostfrPath ||
        normalized.manualSeasons?.some(
          (ms) =>
            ms.source1VfPath ||
            ms.source1VostfrPath ||
            ms.source2VfPath ||
            ms.source2VostfrPath ||
            ms.source3VfPath ||
            ms.source3VostfrPath
        )
    );
    const hasAnyManualLinks =
      normalized.vfEpisodes.length > 0 ||
      normalized.vostfrEpisodes.length > 0 ||
      hasSourceBindings ||
      Boolean(normalized.manualSeasons && normalized.manualSeasons.length > 0);
    const seasonNumbers = new Set<number>([1]);
    for (const ms of normalized.manualSeasons || []) seasonNumbers.add(ms.seasonNumber);
    for (const ep of normalized.vfEpisodes) seasonNumbers.add(ep.seasonNumber || 1);
    for (const ep of normalized.vostfrEpisodes) seasonNumbers.add(ep.seasonNumber || 1);

    const nextAvailability = { ...this.state.availability };
    if (hasAnyManualLinks) {
      const titleSlug = slugifyAnimeId(normalized.title || '');
      const titleCompact = compactSearchKey(normalized.title || '');
      for (const [aKey, aRec] of Object.entries(nextAvailability)) {
        if (aRec.available && aKey.toLowerCase() !== key) continue;
        const cleanAKey = aKey.trim().toLowerCase();
        const aCompact = compactSearchKey(aRec.title || '');
        if (
          cleanAKey === key ||
          (titleSlug && cleanAKey === titleSlug) ||
          (titleCompact.length >= 4 && aCompact === titleCompact)
        ) {
          delete nextAvailability[aKey];
        }
      }
    }

    this.state = {
      ...this.state,
      availability: nextAvailability,
      adminOverrides: {
        ...this.state.adminOverrides,
        [key]: normalized,
      },
    };
    // Mark positive availability immediately if override has manual episode links or custom seasons
    if (
      normalized.vfEpisodes.length > 0 ||
      normalized.vostfrEpisodes.length > 0 ||
      (normalized.manualSeasons && normalized.manualSeasons.length > 0)
    ) {
      this.state = recordAnimeAvailability(this.state, {
        animeId: key,
        title: normalized.title,
        available: true,
        vfEpisodesCount: normalized.vfEpisodes.length,
        vostfrEpisodesCount: normalized.vostfrEpisodes.length,
        vfPath: normalized.source1VfPath,
        vostfrPath: normalized.source1VostfrPath,
        source2VfPath: normalized.source2VfPath,
        source2VostfrPath: normalized.source2VostfrPath,
        source3VfPath: normalized.source3VfPath,
        source3VostfrPath: normalized.source3VostfrPath,
        seasonsCount: seasonNumbers.size,
        checkedBy: 'user',
      });
    }
    this.state = reconcileMemoryAvailability(this.state);
    this.flushToDisk(true);
    return normalized;
  }

  deleteOverride(animeId: string): boolean {
    const key = animeId.trim().toLowerCase();
    if (!this.state.adminOverrides[key]) return false;
    const next = { ...this.state.adminOverrides };
    delete next[key];
    this.state = { ...this.state, adminOverrides: next };
    this.flushToDisk(true);
    return true;
  }

  // --- User Reports / Anime Requests ---
  getReports(): AnimeReportItem[] {
    return sortReportsByPriority(this.state.reports);
  }

  submitReport(input: UpsertReportInput): AnimeReportItem[] {
    this.state = {
      ...this.state,
      reports: upsertAnimeReport(this.state.reports, input),
    };
    this.flushToDisk();
    return this.getReports();
  }

  updateReportStatus(id: string, status: ReportStatus): AnimeReportItem | null {
    const idx = this.state.reports.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const updated: AnimeReportItem = {
      ...this.state.reports[idx],
      status,
      updatedAt: new Date().toISOString(),
    };
    const next = [...this.state.reports];
    next[idx] = updated;
    this.state = {
      ...this.state,
      reports: sortReportsByPriority(next),
    };
    this.flushToDisk(true);
    return updated;
  }

  deleteReport(id: string): boolean {
    const prevLen = this.state.reports.length;
    const next = this.state.reports.filter((r) => r.id !== id);
    if (next.length === prevLen) return false;
    this.state = { ...this.state, reports: next };
    this.flushToDisk(true);
    return true;
  }

  // --- Announcements ---
  getAnnouncements(onlyActive = false): SiteAnnouncement[] {
    const list = [...this.state.announcements].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    return onlyActive ? list.filter((a) => a.active) : list;
  }

  saveAnnouncement(raw: unknown): SiteAnnouncement | null {
    const normalized = normalizeAnnouncement(raw);
    if (!normalized) return null;
    const existingIdx = this.state.announcements.findIndex((a) => a.id === normalized.id);
    const next =
      existingIdx >= 0
        ? this.state.announcements.map((a, i) => (i === existingIdx ? normalized : a))
        : [normalized, ...this.state.announcements].slice(0, 30);
    this.state = {
      ...this.state,
      announcements: next,
    };
    this.flushToDisk(true);
    return normalized;
  }

  deleteAnnouncement(id: string): boolean {
    const prevLen = this.state.announcements.length;
    const next = this.state.announcements.filter((a) => a.id !== id);
    if (next.length === prevLen) return false;
    this.state = { ...this.state, announcements: next };
    this.flushToDisk(true);
    return true;
  }

  // --- Staff Picks / Suggestions de la semaine ---
  getStaffPicks(): { title: string; items: StaffPickItem[] } {
    return {
      title: this.state.staffPicksTitle || 'Suggestions de la semaine',
      items: this.state.staffPicks,
    };
  }

  saveStaffPicks(title: string, rawItems: unknown): { title: string; items: StaffPickItem[] } {
    const cleanTitle = title.trim().slice(0, 80) || 'Suggestions de la semaine';
    const items = normalizeStaffPicks(rawItems);
    this.state = {
      ...this.state,
      staffPicksTitle: cleanTitle,
      staffPicksUpdatedAt: new Date().toISOString(),
      staffPicks: items,
    };
    this.flushToDisk(true);
    return { title: cleanTitle, items };
  }

  // --- Ad Config ---
  getStoredAdConfig(): AdSlotConfig | undefined {
    return this.state.adConfig;
  }

  saveStoredAdConfig(cfg: AdSlotConfig): void {
    this.state = {
      ...this.state,
      adConfig: {
        ...cfg,
        updatedAt: cfg.updatedAt || new Date().toISOString(),
      },
    };
    this.flushToDisk(true);
  }

  // --- Source Routing, Equality & Anti-Bot Cookie Config ---
  getSourceConfig(): SourceRoutingConfig {
    return this.state.sourceConfig
      ? normalizeSourceRoutingConfig(this.state.sourceConfig)
      : createDefaultSourceRoutingConfig();
  }

  saveSourceConfig(raw: unknown): SourceRoutingConfig {
    const normalized = normalizeSourceRoutingConfig(raw);
    normalized.updatedAt = new Date().toISOString();
    this.state = {
      ...this.state,
      sourceConfig: normalized,
    };
    this.flushToDisk(true);
    return normalized;
  }

  getIncompleteAnimeIds(catalog: AnimeSeries[]): string[] {
    return getIncompleteAnalyzedAnimeIds(this.state, catalog);
  }

  requeueIncompleteAnimes(catalog: AnimeSeries[]): string[] {
    const ids = getIncompleteAnalyzedAnimeIds(this.state, catalog);
    if (ids.length === 0) return [];
    const next = markIncompleteAnimesForRescan(this.state, ids);
    if (next !== this.state) {
      this.state = next;
      this.flushToDisk(true);
    }
    return ids;
  }

  getAnimesMissingStoredIframesIds(catalog: AnimeSeries[]): string[] {
    return getAnimesMissingStoredIframesIds(this.state, catalog);
  }

  requeueAnimesMissingIframes(catalog: AnimeSeries[]): string[] {
    const ids = getAnimesMissingStoredIframesIds(this.state, catalog);
    if (ids.length === 0) return [];
    const next = markAnimesMissingIframesForRescan(this.state, ids);
    if (next !== this.state) {
      this.state = next;
      this.flushToDisk(true);
    }
    return ids;
  }

  getSummary(): MemorySummary {
    const counts = summarizeMemoryState(this.state);
    return {
      ...counts,
      storageWritable: this.storageWritable,
      storagePathLabel: this.storageLabel,
    };
  }

  getSnapshot(): {
    summary: MemorySummary;
    recentPlayers: Array<{
      animeId: string;
      lang: LanguageMode;
      playerLabel: string;
      format: string;
      worksCount: number;
      lastWorkedAt: string;
    }>;
    unavailableAnimes: AnimeAvailabilityRecord[];
    worker: WorkerMemoryState;
  } {
    const recentPlayers = Object.values(this.state.playersBySeries)
      .sort((a, b) => b.lastWorkedAt.localeCompare(a.lastWorkedAt))
      .slice(0, 20);
    const unavailableAnimes = Object.values(this.state.availability)
      .filter((item) => !item.available)
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))
      .slice(0, 30);

    return {
      summary: this.getSummary(),
      recentPlayers,
      unavailableAnimes,
      worker: this.state.worker,
    };
  }

  // --- Cloud Databases (Render PostgreSQL + Supabase) ---
  getSupabaseStatus(): SupabaseStatusInfo {
    const sb = supabaseService.getStatus();
    const pg = postgresService.getStatus();
    const activeBackend: SupabaseStatusInfo['activeBackend'] =
      pg.configured && sb.configured
        ? 'both'
        : pg.configured
        ? 'render_postgres'
        : sb.configured
        ? 'supabase'
        : 'local';

    return {
      ...sb,
      syncedStreamsCount:
        sb.syncedStreamsCount || pg.syncedStreamsCount || Object.keys(this.state.playersByEpisode).length,
      syncedSeriesCount:
        sb.syncedSeriesCount || pg.syncedSeriesCount || Object.keys(this.state.availability).length,
      postgresConfigured: pg.configured,
      postgresConnected: pg.connected,
      postgresLastSyncAt: pg.lastSyncAt,
      postgresLastError: pg.lastError,
      postgresSyncStatus: pg.syncStatus,
      activeBackend,
    };
  }

  updateSupabaseConfig(url: string, key: string, autoSync = true): boolean {
    const configured = supabaseService.configure(url, key);
    if (configured && autoSync) {
      this.initCloudSync().catch(() => {});
    }
    return configured;
  }

  async testSupabaseConnection() {
    return supabaseService.testConnection();
  }

  async testPostgresConnection() {
    return postgresService.testConnection();
  }

  async syncWithSupabase(): Promise<{
    ok: boolean;
    message: string;
    status: SupabaseStatusInfo;
  }> {
    if (!this.isAnyCloudConfigured()) {
      return {
        ok: false,
        message: 'Aucune base cloud configurée (ajoutez DATABASE_URL sur Render ou URL/clé Supabase).',
        status: this.getSupabaseStatus(),
      };
    }

    const messages: string[] = [];
    let anyOk = false;

    if (postgresService.isConfigured()) {
      const pgPull = await postgresService.pullState();
      if (pgPull.ok && pgPull.state) {
        this.mergeState(pgPull.state);
        this.writeStateToDiskOnly();
      }
      if (pgPull.ok) {
        const pgPush = await postgresService.pushState(this.state);
        if (pgPush.ok) {
          anyOk = true;
          messages.push('PostgreSQL Render synchronisé');
        } else {
          messages.push(`PostgreSQL : ${pgPush.error || 'erreur push'}`);
        }
      } else {
        messages.push(`PostgreSQL : ${pgPull.error || 'erreur connexion'}`);
      }
    }

    if (supabaseService.isConfigured()) {
      const test = await supabaseService.testConnection();
      if (test.ok) {
        const remotePull = await supabaseService.pullState();
        if (remotePull.ok && remotePull.state) {
          this.mergeState(remotePull.state);
          this.writeStateToDiskOnly();
        }
        if (remotePull.ok) {
          const push = await supabaseService.pushState(this.state);
          if (push.ok) {
            anyOk = true;
            messages.push('Supabase synchronisé');
          } else {
            messages.push(`Supabase : ${push.error || 'erreur push'}`);
          }
        } else {
          messages.push(`Supabase : ${remotePull.error || 'erreur pull'}`);
        }
      } else {
        messages.push(test.message);
      }
    }

    return {
      ok: anyOk,
      message: messages.join(' · ') || 'Synchronisation terminée.',
      status: this.getSupabaseStatus(),
    };
  }

  async saveWatchProgress(record: WatchProgressRecord): Promise<boolean> {
    let saved = false;
    if (postgresService.isConfigured()) {
      const ok = await postgresService.saveWatchProgress(record);
      if (ok) saved = true;
    }
    if (supabaseService.isConfigured()) {
      const ok = await supabaseService.saveWatchProgress(record);
      if (ok) saved = true;
    }
    return saved;
  }

  async getWatchProgress(userId: string): Promise<Record<string, WatchProgressRecord>> {
    const merged: Record<string, WatchProgressRecord> = {};
    if (supabaseService.isConfigured()) {
      Object.assign(merged, await supabaseService.getWatchProgress(userId));
    }
    if (postgresService.isConfigured()) {
      Object.assign(merged, await postgresService.getWatchProgress(userId));
    }
    return merged;
  }

  exportSnapshot(): string {
    return JSON.stringify(this.state, null, 2);
  }

  importSnapshot(rawJson: string): boolean {
    try {
      const parsed = JSON.parse(rawJson);
      this.mergeState(normalizeMemoryState(parsed));
      this.state = reconcileMemoryAvailability(this.state);
      this.flushToDisk(true);
      return true;
    } catch {
      return false;
    }
  }
}

export const memoryStore = new ServerMemoryStore();
