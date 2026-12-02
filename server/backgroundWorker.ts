import type { ActiveBotTask, AnimeSeries, BotWorkerStatus } from '../src/types/stream.ts';
import { pickNextAnimeForWorker } from '../src/utils/workerQueue.ts';
import { memoryStore } from './memoryStore.ts';

export interface WorkerVerifyOutcome {
  status: 'available' | 'unavailable' | 'bot_blocked' | 'error';
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  scannedEpisodesCount?: number;
  downloadableEpisodesCount?: number;
  bestPlayerLabel?: string;
  bestSource?: 'source1' | 'source2' | 'source3';
  durationSec?: number;
}

export type WorkerProgressReporter = (
  phase: string,
  seasonNumber?: number,
  episodeNumber?: number
) => void;

export interface BackgroundWorkerDeps {
  getSourcesFingerprint: () => string;
  isConfigured: () => boolean;
  shouldRequireStoredIframes?: () => boolean;
  getCatalog: () => Promise<AnimeSeries[]>;
  verifySeries: (
    series: AnimeSeries,
    botId: number,
    reportProgress: WorkerProgressReporter
  ) => Promise<WorkerVerifyOutcome>;
  intervalMs?: number;
  maxBots?: number;
}

function clampBotCount(raw: unknown): number {
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 6;
  return Math.max(2, Math.min(10, Math.floor(parsed)));
}

export function buildBotSwarmSnapshot(
  maxBots: number,
  activeTasks: Map<number, ActiveBotTask>,
  botPauseUntil: Map<number, number>,
  lastBlockedAnimeByBot: Map<number, string>,
  lastFinishedAtByBot: Map<number, string>,
  nowMs = Date.now()
): {
  activeBotsCount: number;
  maxBotsCount: number;
  activeBotTasks: ActiveBotTask[];
  botStatuses: BotWorkerStatus[];
  serverNowMs: number;
} {
  const botStatuses: BotWorkerStatus[] = [];

  for (let botId = 1; botId <= maxBots; botId++) {
    const active = activeTasks.get(botId);
    const pauseUntil = botPauseUntil.get(botId) || 0;
    const isPaused = pauseUntil > nowMs;

    if (active) {
      botStatuses.push({
        botId,
        state: 'running',
        animeId: active.animeId,
        title: active.title,
        phase: active.phase,
        seasonNumber: active.seasonNumber,
        episodeNumber: active.episodeNumber,
        startedAt: active.startedAt,
        antiBotPauseUntil: isPaused ? pauseUntil : undefined,
        lastBlockedAnime: lastBlockedAnimeByBot.get(botId),
        lastFinishedAt: lastFinishedAtByBot.get(botId),
      });
    } else if (isPaused) {
      botStatuses.push({
        botId,
        state: 'antibot_pause',
        antiBotPauseUntil: pauseUntil,
        lastBlockedAnime: lastBlockedAnimeByBot.get(botId),
        lastFinishedAt: lastFinishedAtByBot.get(botId),
      });
    } else {
      botStatuses.push({
        botId,
        state: 'idle',
        lastBlockedAnime: lastBlockedAnimeByBot.get(botId),
        lastFinishedAt: lastFinishedAtByBot.get(botId),
      });
    }
  }

  // Also include any custom background manual bots (botId > maxBots or botId <= 0) in activeBotTasks
  const sortedActiveTasks = Array.from(activeTasks.values()).sort((a, b) => a.botId - b.botId);

  return {
    activeBotsCount: activeTasks.size,
    maxBotsCount: maxBots,
    activeBotTasks: sortedActiveTasks,
    botStatuses,
    serverNowMs: nowMs,
  };
}

export class BackgroundCatalogWorker {
  private deps: BackgroundWorkerDeps;
  private intervalMs: number;
  private maxBots: number;
  private running = false;
  private botPauseUntil = new Map<number, number>();
  private lastBlockedAnimeByBot = new Map<number, string>();
  private lastFinishedAtByBot = new Map<number, string>();
  private recentlyAttempted = new Set<string>();
  private inFlightIds = new Set<string>();
  private activeTasks = new Map<number, ActiveBotTask>();
  private botTimers = new Map<number, NodeJS.Timeout>();
  private botBusy = new Set<number>();

  constructor(deps: BackgroundWorkerDeps) {
    this.deps = deps;
    this.intervalMs = Math.max(4000, deps.intervalMs ?? 8000);
    this.maxBots = clampBotCount(deps.maxBots ?? process.env.BACKGROUND_BOT_COUNT);
  }

  start(): void {
    if (this.running) return;
    if (!this.deps.isConfigured()) return;
    this.running = true;
    for (let botId = 1; botId <= this.maxBots; botId++) {
      // Stagger bot startups politely so initial traffic stays snappy & natural
      const bootDelay = 3000 + (botId - 1) * 2200;
      this.scheduleBotNext(botId, bootDelay);
    }
  }

  stop(): void {
    this.running = false;
    for (const timer of this.botTimers.values()) {
      clearTimeout(timer);
    }
    this.botTimers.clear();
  }

  getSwarmStatus(): {
    activeBotsCount: number;
    maxBotsCount: number;
    activeBotTasks: ActiveBotTask[];
    botStatuses: BotWorkerStatus[];
    serverNowMs: number;
  } {
    return buildBotSwarmSnapshot(
      this.maxBots,
      this.activeTasks,
      this.botPauseUntil,
      this.lastBlockedAnimeByBot,
      this.lastFinishedAtByBot,
      Date.now()
    );
  }

  registerCustomTask(task: ActiveBotTask): void {
    this.activeTasks.set(task.botId, task);
  }

  updateCustomTask(
    botId: number,
    phase: string,
    seasonNumber?: number,
    episodeNumber?: number
  ): void {
    const cur = this.activeTasks.get(botId);
    if (!cur) return;
    this.activeTasks.set(botId, {
      ...cur,
      phase,
      seasonNumber,
      episodeNumber,
    });
  }

  clearCustomTask(botId: number): void {
    this.activeTasks.delete(botId);
  }

  resetAntiBotPauses(): number {
    const now = Date.now();
    let cleared = 0;
    for (let botId = 1; botId <= this.maxBots; botId++) {
      const pauseUntil = this.botPauseUntil.get(botId) || 0;
      if (pauseUntil > now) {
        cleared++;
      }
      this.botPauseUntil.delete(botId);
      if (this.running && !this.botBusy.has(botId)) {
        this.scheduleBotNext(botId, 1000 + botId * 400);
      }
    }
    return cleared;
  }

  clearRecentlyAttempted(): void {
    this.recentlyAttempted.clear();
  }

  async triggerNow(): Promise<boolean> {
    if (!this.deps.isConfigured()) return false;
    this.resetAntiBotPauses();
    for (let botId = 1; botId <= this.maxBots; botId++) {
      if (!this.botBusy.has(botId)) {
        void this.runBotTick(botId);
        return true;
      }
    }
    return false;
  }

  async triggerIncompleteNow(): Promise<number> {
    if (!this.deps.isConfigured()) return 0;
    this.clearRecentlyAttempted();
    this.resetAntiBotPauses();
    let started = 0;
    for (let botId = 1; botId <= this.maxBots; botId++) {
      if (!this.botBusy.has(botId)) {
        void this.runBotTick(botId);
        started += 1;
      }
    }
    return started;
  }

  private scheduleBotNext(botId: number, delayMs: number): void {
    if (!this.running) return;
    const prev = this.botTimers.get(botId);
    if (prev) clearTimeout(prev);
    // Add human-like random jitter (±25%) so request intervals look natural
    const jitterFactor = 0.75 + Math.random() * 0.5;
    const randomizedDelay = Math.max(1000, Math.round(delayMs * jitterFactor));
    const timer = setTimeout(() => {
      void this.runBotTick(botId);
    }, randomizedDelay);
    timer.unref?.();
    this.botTimers.set(botId, timer);
  }

  private async runBotTick(botId: number): Promise<void> {
    if (this.botBusy.has(botId) || !this.deps.isConfigured()) return;

    const now = Date.now();
    const botPauseUntil = this.botPauseUntil.get(botId) || 0;
    if (now < botPauseUntil) {
      this.scheduleBotNext(botId, Math.max(2000, botPauseUntil - now));
      return;
    }

    this.botPauseUntil.delete(botId);
    this.botBusy.add(botId);
    let claimedId: string | null = null;
    try {
      // Simulate natural human browsing/reading pause before picking next anime (1.2s to 3.4s)
      const humanPauseMs = 1200 + Math.floor(Math.random() * 2200);
      await new Promise((r) => setTimeout(r, humanPauseMs));

      if (!this.running && this.activeTasks.size > 0) return;

      const catalog = await this.deps.getCatalog();
      if (this.recentlyAttempted.size > Math.max(20, Math.floor(catalog.length * 0.8))) {
        this.recentlyAttempted.clear();
      }

      const memState = memoryStore.getState();
      const fingerprint = this.deps.getSourcesFingerprint();
      const pickNow = Date.now();

      const requireStoredIframes = Boolean(this.deps.shouldRequireStoredIframes?.());

      // Synchronously pick & claim target so concurrent bots never duplicate work
      let target = pickNextAnimeForWorker(
        catalog,
        memState,
        fingerprint,
        pickNow,
        this.recentlyAttempted,
        this.inFlightIds,
        false,
        requireStoredIframes
      );

      if (!target) {
        this.recentlyAttempted.clear();
        target = pickNextAnimeForWorker(
          catalog,
          memState,
          fingerprint,
          pickNow,
          this.recentlyAttempted,
          this.inFlightIds,
          true,
          requireStoredIframes
        );
      }

      if (!target) {
        this.scheduleBotNext(botId, 10_000 + Math.floor(Math.random() * 6_000));
        return;
      }

      claimedId = target.id.trim().toLowerCase();
      this.inFlightIds.add(claimedId);
      this.recentlyAttempted.add(claimedId);

      const startedAt = new Date().toISOString();
      this.activeTasks.set(botId, {
        botId,
        animeId: target.id,
        title: target.title,
        phase: 'Chargement des saisons & épisodes',
        startedAt,
      });

      const reportProgress: WorkerProgressReporter = (phase, seasonNumber, episodeNumber) => {
        const cur = this.activeTasks.get(botId);
        if (!cur) return;
        this.activeTasks.set(botId, {
          ...cur,
          phase,
          seasonNumber,
          episodeNumber,
        });
      };

      const outcome = await this.deps.verifySeries(target, botId, reportProgress);
      const finishedAt = new Date().toISOString();
      this.lastFinishedAtByBot.set(botId, finishedAt);

      memoryStore.recordWorkerTask({
        animeId: target.id,
        title: target.title,
        status: outcome.status,
        vfEpisodesCount: outcome.vfEpisodesCount,
        vostfrEpisodesCount: outcome.vostfrEpisodesCount,
        scannedEpisodesCount: outcome.scannedEpisodesCount,
        downloadableEpisodesCount: outcome.downloadableEpisodesCount,
        bestPlayerLabel: outcome.bestPlayerLabel,
        bestSource: outcome.bestSource,
        durationSec: outcome.durationSec,
        botId,
        checkedAt: finishedAt,
      });

      if (outcome.status === 'bot_blocked') {
        // Individual per-bot anti-bot cooldown (5 to 12 min staggered per robot)
        const coolDownMs = (5 + Math.floor(Math.random() * 7) + (botId % 3)) * 60 * 1000;
        const pauseUntil = Date.now() + coolDownMs;
        this.botPauseUntil.set(botId, pauseUntil);
        this.lastBlockedAnimeByBot.set(botId, target.title);
        this.scheduleBotNext(botId, coolDownMs);
        return;
      }
    } catch {
      // Non-fatal; retry on next polite interval
    } finally {
      if (claimedId) {
        this.inFlightIds.delete(claimedId);
      }
      this.activeTasks.delete(botId);
      this.botBusy.delete(botId);
    }

    this.scheduleBotNext(botId, this.intervalMs);
  }
}
