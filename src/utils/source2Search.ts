import {
  isSafePublicHttpUrl,
  normalizeSearchText,
  type RawMadaraEntry,
} from './source1Parser.ts';
import { Source2Parser } from './source2Parser.ts';

export async function fetchLiveSource2Search(
  query: string,
  source2BaseUrl: string
): Promise<{ entries: RawMadaraEntry[]; antiBotBlocked: boolean }> {
  const entries: RawMadaraEntry[] = [];
  const trimmed = query.trim();
  if (!trimmed || !isSafePublicHttpUrl(source2BaseUrl)) {
    return { entries, antiBotBlocked: false };
  }

  const searchUrls = [
    `${source2BaseUrl}/catalogue/?s=${encodeURIComponent(trimmed)}`,
    `${source2BaseUrl}/recherche/?q=${encodeURIComponent(trimmed)}`,
    `${source2BaseUrl}/?s=${encodeURIComponent(trimmed)}`,
  ];

  let antiBotBlocked = false;
  const seenSlugs = new Set<string>();

  for (const url of searchUrls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
          Referer: `${source2BaseUrl}/`,
        },
      });
      clearTimeout(timer);

      if (!res.ok) continue;
      const html = await res.text();
      const sample = html.slice(0, 4000).toLowerCase();
      if (
        sample.includes('just a moment') ||
        sample.includes('cloudflare') ||
        sample.includes('ddos-guard')
      ) {
        antiBotBlocked = true;
        continue;
      }

      const parsed = Source2Parser.parseSearchHtml(html, source2BaseUrl);
      for (const item of parsed) {
        if (!seenSlugs.has(item.slug)) {
          seenSlugs.add(item.slug);
          entries.push(item);
        }
      }
      if (entries.length > 0) break;
    } catch {
      // Try next search URL endpoint
    }
  }

  return { entries, antiBotBlocked };
}
