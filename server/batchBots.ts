import type { BatchResolveEpisodeResult, LanguageMode } from '../src/types/stream.ts';
import {
  buildBotLanes,
  computePoliteJitterMs,
} from '../src/utils/batchBotPlanner.ts';

export interface BotPoolDeps {
  episodeNumbers: number[];
  lang: LanguageMode;
  maxLanes?: number;
  probeEpisode: (episodeNumber: number, botLane: number) => Promise<BatchResolveEpisodeResult>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs up to `maxLanes` (default 3) polite worker bots concurrently across the requested
 * episodes with jitter and a transient retry so upstream mirrors do not drop MP4 probes
 * under concurrency bursts.
 */
export async function runDownloadBotPool(deps: BotPoolDeps): Promise<{
  botsUsed: number;
  results: BatchResolveEpisodeResult[];
}> {
  const lanes = buildBotLanes(deps.episodeNumbers, deps.maxLanes ?? 3);
  if (lanes.length === 0) {
    return { botsUsed: 0, results: [] };
  }

  const collected: BatchResolveEpisodeResult[] = [];

  await Promise.all(
    lanes.map(async (laneEpisodes, laneIndex) => {
      if (laneIndex > 0) {
        await sleep(laneIndex * 220);
      }

      for (let step = 0; step < laneEpisodes.length; step++) {
        const epNum = laneEpisodes[step];
        if (step > 0) {
          const jitter = computePoliteJitterMs(laneIndex, step, 300, 800);
          await sleep(jitter);
        }

        try {
          let res = await deps.probeEpisode(epNum, laneIndex + 1);
          // Retry once politely with a rotated bot seed if a transient probe missed MP4
          if (
            !res.downloadable &&
            !String(res.reason || '').toLowerCase().includes('anti-bot')
          ) {
            await sleep(420 + (laneIndex * 110));
            const retryRes = await deps.probeEpisode(epNum, laneIndex + 6);
            if (retryRes.downloadable) {
              res = retryRes;
            }
          }
          collected.push({ ...res, botLane: laneIndex + 1 });
        } catch {
          collected.push({
            episodeNumber: epNum,
            lang: deps.lang,
            downloadable: false,
            reason: 'Erreur temporaire lors de la vérification du lecteur.',
            botLane: laneIndex + 1,
          });
        }
      }
    })
  );

  collected.sort((a, b) => a.episodeNumber - b.episodeNumber);
  return {
    botsUsed: lanes.length,
    results: collected,
  };
}
