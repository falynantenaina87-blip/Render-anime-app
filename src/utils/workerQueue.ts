import type { AnimeSeries } from '../types/stream.ts';
import {
  AVAILABLE_CACHE_TTL_MS,
  hasStoredIframeUrls,
  UNAVAILABLE_CACHE_TTL_MS,
  type PlaybackMemoryState,
} from './playbackMemory.ts';
import { normalizeSearchText } from './source1Parser.ts';

const TIER1_POPULAR_ANCHORS: Array<{ terms: string[]; bonus: number }> = [
  { terms: ['naruto'], bonus: 1000 },
  { terms: ['one piece'], bonus: 990 },
  { terms: ['dragon ball'], bonus: 980 },
  { terms: ['bleach'], bonus: 970 },
  { terms: ['demon slayer', 'kimetsu no yaiba'], bonus: 960 },
  { terms: ["l'attaque des titans", 'attaque des titans', 'attack on titan', 'shingeki no kyojin'], bonus: 950 },
];

const TIER2_POPULAR_ANCHORS: string[] = [
  'jujutsu kaisen',
  'solo leveling',
  'spy x family',
  'hunter x hunter',
  'death note',
  'fullmetal alchemist',
  'my hero academia',
  'boku no hero',
  'chainsaw man',
  'frieren',
  'sousou no frieren',
  'black clover',
  'fairy tail',
  'tokyo ghoul',
  'vinland saga',
  'haikyu',
  'sword art online',
  'one punch man',
  'dan da dan',
  'dandadan',
  'kaiju no 8',
  'blue lock',
];

/**
 * Computes popularity priority so top classics & blockbusters
 * (Naruto, One Piece, Dragon Ball, Bleach, Demon Slayer, L'Attaque des Titans)
 * are always scanned and warmed up first by the worker swarm.
 */
export function getAnimePopularityPriority(series: AnimeSeries): number {
  const haystacks = [
    normalizeSearchText(series.title),
    normalizeSearchText(series.originalTitle || ''),
    normalizeSearchText(series.slug.replace(/-/g, ' ')),
    normalizeSearchText(series.id.replace(/-/g, ' ')),
  ].filter(Boolean);

  for (const tier1 of TIER1_POPULAR_ANCHORS) {
    for (const term of tier1.terms) {
      const cleanTerm = normalizeSearchText(term);
      if (haystacks.some((h) => h === cleanTerm || h.startsWith(`${cleanTerm} `) || h.includes(cleanTerm))) {
        return tier1.bonus + (series.rating || 0);
      }
    }
  }

  for (let i = 0; i < TIER2_POPULAR_ANCHORS.length; i++) {
    const cleanTerm = normalizeSearchText(TIER2_POPULAR_ANCHORS[i]);
    if (haystacks.some((h) => h === cleanTerm || h.startsWith(`${cleanTerm} `) || h.includes(cleanTerm))) {
      return 600 - i * 4 + (series.rating || 0);
    }
  }

  return (series.rating || 0) * 10 + (series.year >= 2020 ? 5 : 0);
}

/**
 * Pure priority scheduler for the background worker swarm:
 * 1. Never-checked series first (Tier 1 & 2 popular first, then rating/year).
 * 2. Actively scanning popular series (`scannedEpisodesCount !== undefined && !scanComplete`).
 * 3. Expired `unavailable` entries (> 45 min) or entries checked under an older source config.
 * 4. Any incomplete episode-by-episode scans (`available && !scanComplete`).
 * 5. Stale `available` entries (> 12 h) to refresh episode counts & detect new episodes.
 * 6. Optional relentless refresh pass (`allowRelentlessRefresh`) so the swarm never stops working.
 */
export function pickNextAnimeForWorker(
  catalog: AnimeSeries[],
  memoryState: PlaybackMemoryState,
  sourcesFingerprint: string,
  nowMs = Date.now(),
  recentlyAttemptedIds: Set<string> = new Set(),
  inFlightIds: Set<string> = new Set(),
  allowRelentlessRefresh = false,
  requireStoredIframes = false
): AnimeSeries | null {
  if (catalog.length === 0) return null;

  // Pre-index analyzed, watch-only, and missing-iframe episode counts per anime so even a stale
  // `scanComplete: true` record with pending, watch-only, or unstored-iframe episodes is re-queued.
  const epStatsByAnime = new Map<
    string,
    { analyzedCount: number; watchOnlyCount: number; missingIframesCount: number }
  >();
  for (const [epKey, epRec] of Object.entries(memoryState.playersByEpisode || {})) {
    const rawId = (epRec?.animeId || epKey.split(':')[0] || '').trim().toLowerCase();
    if (!rawId) continue;
    const bucket = epStatsByAnime.get(rawId) || {
      analyzedCount: 0,
      watchOnlyCount: 0,
      missingIframesCount: 0,
    };
    bucket.analyzedCount += 1;
    if (epRec?.format === 'EMBED') {
      bucket.watchOnlyCount += 1;
    }
    if (!hasStoredIframeUrls(epRec)) {
      bucket.missingIframesCount += 1;
    }
    epStatsByAnime.set(rawId, bucket);
  }

  let bestNeverChecked: { series: AnimeSeries; priority: number } | null = null;
  let bestActivePopularScan: { series: AnimeSeries; priority: number; checkedMs: number } | null = null;
  let bestExpiredUnavailable: { series: AnimeSeries; priority: number; checkedMs: number } | null = null;
  let bestIncompleteScan: { series: AnimeSeries; priority: number; checkedMs: number } | null = null;
  let bestStaleAvailable: { series: AnimeSeries; priority: number; checkedMs: number } | null = null;
  let bestRelentlessRefresh: { series: AnimeSeries; priority: number; checkedMs: number } | null = null;

  for (const series of catalog) {
    const key = series.id.trim().toLowerCase();
    if (!key || inFlightIds.has(key) || recentlyAttemptedIds.has(key)) continue;

    const priority = getAnimePopularityPriority(series);
    const record = memoryState.availability[key];

    const ov = memoryState.adminOverrides?.[key];
    const hasManualEpisodeLinks = Boolean(
      ov && (ov.vfEpisodes.length > 0 || ov.vostfrEpisodes.length > 0)
    );

    if (!record) {
      if (
        !bestNeverChecked ||
        priority > bestNeverChecked.priority ||
        (priority === bestNeverChecked.priority && series.year > bestNeverChecked.series.year)
      ) {
        bestNeverChecked = { series, priority };
      }
      continue;
    }

    const checkedMs = Date.parse(record.checkedAt);
    const validTs = Number.isFinite(checkedMs) ? checkedMs : 0;

    if (!record.available) {
      if (hasManualEpisodeLinks) continue;
      const fingerprintChanged =
        Boolean(sourcesFingerprint) &&
        Boolean(record.sourcesFingerprint) &&
        record.sourcesFingerprint !== sourcesFingerprint;
      if (fingerprintChanged || nowMs - validTs > UNAVAILABLE_CACHE_TTL_MS) {
        if (
          !bestExpiredUnavailable ||
          priority > bestExpiredUnavailable.priority ||
          (priority === bestExpiredUnavailable.priority && validTs < bestExpiredUnavailable.checkedMs)
        ) {
          bestExpiredUnavailable = { series, priority, checkedMs: validTs };
        }
      }
      continue;
    }

    const epStats = epStatsByAnime.get(key);
    const analyzedCount = epStats?.analyzedCount || 0;
    const watchOnlyCount = epStats?.watchOnlyCount || 0;
    const expectedTotal = Math.max(
      (record.vfEpisodesCount || 0) + (record.vostfrEpisodesCount || 0),
      (series.vfEpisodesCount || 0) + (series.vostfrEpisodesCount || 0),
      analyzedCount
    );
    const hasMissingEpisodes = expectedTotal > 0 && analyzedCount < expectedTotal;
    const hasWatchOnlyEpisodes = watchOnlyCount > 0;
    const hasMissingStoredIframes =
      requireStoredIframes && (epStats?.missingIframesCount || 0) > 0;
    const watchOnlyCooldownElapsed =
      nowMs - validTs > 5 * 60 * 1000 || allowRelentlessRefresh;

    const hasStartedEpScan = typeof record.scannedEpisodesCount === 'number' || analyzedCount > 0;
    const isIncompleteScan =
      record.scanComplete !== true ||
      (hasStartedEpScan &&
        (hasMissingEpisodes ||
          hasMissingStoredIframes ||
          (hasWatchOnlyEpisodes && watchOnlyCooldownElapsed)));

    if (hasStartedEpScan && isIncompleteScan && priority >= 500) {
      if (
        !bestActivePopularScan ||
        priority > bestActivePopularScan.priority ||
        (priority === bestActivePopularScan.priority && validTs < bestActivePopularScan.checkedMs)
      ) {
        bestActivePopularScan = { series, priority, checkedMs: validTs };
      }
      continue;
    }

    if (isIncompleteScan) {
      if (
        !bestIncompleteScan ||
        priority > bestIncompleteScan.priority ||
        (priority === bestIncompleteScan.priority && validTs < bestIncompleteScan.checkedMs)
      ) {
        bestIncompleteScan = { series, priority, checkedMs: validTs };
      }
      continue;
    }

    if (nowMs - validTs > AVAILABLE_CACHE_TTL_MS) {
      if (
        !bestStaleAvailable ||
        priority > bestStaleAvailable.priority ||
        (priority === bestStaleAvailable.priority && validTs < bestStaleAvailable.checkedMs)
      ) {
        bestStaleAvailable = { series, priority, checkedMs: validTs };
      }
      continue;
    }

    if (allowRelentlessRefresh) {
      if (
        !bestRelentlessRefresh ||
        validTs < bestRelentlessRefresh.checkedMs ||
        (validTs === bestRelentlessRefresh.checkedMs && priority > bestRelentlessRefresh.priority)
      ) {
        bestRelentlessRefresh = { series, priority, checkedMs: validTs };
      }
    }
  }

  return (
    bestNeverChecked?.series ||
    bestActivePopularScan?.series ||
    bestExpiredUnavailable?.series ||
    bestIncompleteScan?.series ||
    bestStaleAvailable?.series ||
    bestRelentlessRefresh?.series ||
    null
  );
}
