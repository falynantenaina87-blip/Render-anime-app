import { isIgnoredVideoHost, qualityLabelToHeight } from './source1Parser.ts';

export interface DownloadHostCandidate {
  originalIndex: number;
  label: string;
  source: 'source1' | 'source2' | 'source3';
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  url?: string;
  quality?: string;
  nativeHeight?: number;
  qualitiesCount?: number;
  isPreferred?: boolean;
  dead?: boolean;
}

/**
 * Strictly selects ONLY hosts that provide a downloadable direct file stream (MP4 / VIDEO).
 * Hosts that only provide HLS (.m3u8) or an iframe EMBED are ignored during download probing
 * (while remaining valid for online watching).
 */
export function selectDownloadableCandidate<T extends DownloadHostCandidate>(
  candidates: T[]
): T | null {
  const downloadable = candidates.filter((c) => {
    if (c.dead) return false;
    if (isIgnoredVideoHost(c.label) || (c.url && isIgnoredVideoHost(c.url))) return false;
    if (c.format === 'EMBED') return false;
    return Boolean(c.url);
  });

  if (downloadable.length === 0) return null;

  downloadable.sort((a, b) => {
    const aPreferred = a.isPreferred ? 1 : 0;
    const bPreferred = b.isPreferred ? 1 : 0;
    if (aPreferred !== bPreferred) return bPreferred - aPreferred;

    // Prefer direct MP4, then VIDEO or HLS (fused to MP4)
    const aFormatRank = a.format === 'MP4' ? 3 : a.format === 'VIDEO' ? 2 : a.format === 'HLS' ? 2 : 0;
    const bFormatRank = b.format === 'MP4' ? 3 : b.format === 'VIDEO' ? 2 : b.format === 'HLS' ? 2 : 0;
    if (aFormatRank !== bFormatRank) return bFormatRank - aFormatRank;

    const aHeight = a.nativeHeight || qualityLabelToHeight(a.quality || '') || 0;
    const bHeight = b.nativeHeight || qualityLabelToHeight(b.quality || '') || 0;
    if (aHeight !== bHeight) return bHeight - aHeight;

    const aCount = a.qualitiesCount || 0;
    const bCount = b.qualitiesCount || 0;
    if (aCount !== bCount) return bCount - aCount;

    return a.originalIndex - b.originalIndex;
  });

  return downloadable[0];
}

const DOWNLOAD_FRIENDLY_HOST_HINTS = [
  'mytv',
  'my.mail.ru',
  'sendvid',
  'sibnet',
  'streamtape',
  'stape',
  'uqload',
  'ok.ru',
];

/**
 * Ranks candidate embed URLs so direct-MP4-capable mirrors are probed before
 * watch-only/HLS-only embeds (preventing `.slice(0, N)` from missing MP4 hosts).
 */
export function prioritizeDownloadEmbedUrls(urls: string[]): string[] {
  const scored = urls
    .filter((u) => !isIgnoredVideoHost(u))
    .map((url, idx) => {
      const lower = url.toLowerCase();
      const hintRank = DOWNLOAD_FRIENDLY_HOST_HINTS.findIndex((h) => lower.includes(h));
      const score = hintRank >= 0 ? hintRank : 100 + idx;
      return { url, score, idx };
    });

  scored.sort((a, b) => a.score - b.score || a.idx - b.idx);
  return scored.map((s) => s.url);
}

/**
 * Partitions an array of episode numbers across N polite worker lanes
 * so multiple episodes are probed concurrently without hammering a single episode.
 */
export function buildBotLanes(episodeNumbers: number[], maxLanes = 4): number[][] {
  const uniqueSorted = Array.from(
    new Set(
      episodeNumbers
        .map((n) => Math.floor(n))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5000)
    )
  ).sort((a, b) => a - b);

  if (uniqueSorted.length === 0) return [];
  const laneCount = Math.max(1, Math.min(maxLanes, uniqueSorted.length));
  const lanes: number[][] = Array.from({ length: laneCount }, () => []);

  uniqueSorted.forEach((ep, idx) => {
    lanes[idx % laneCount].push(ep);
  });

  return lanes;
}

const BOT_USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
];

export function pickStealthHeaders(seedIndex: number, referer?: string): Record<string, string> {
  const ua = BOT_USER_AGENTS[Math.abs(seedIndex) % BOT_USER_AGENTS.length];
  const headers: Record<string, string> = {
    'User-Agent': ua,
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    'Cache-Control': 'no-cache',
  };
  if (referer) {
    headers.Referer = referer;
  }
  return headers;
}

export function computePoliteJitterMs(laneIndex: number, stepIndex: number, minMs = 350, maxMs = 950): number {
  const span = Math.max(0, maxMs - minMs);
  const pseudo = ((laneIndex * 137 + stepIndex * 73 + 29) % 100) / 100;
  return Math.round(minMs + pseudo * span);
}
