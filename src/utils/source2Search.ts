import {
  detectAntiBotChallenge,
  isSafePublicHttpUrl,
  type RawMadaraEntry,
} from './source1Parser.ts';
import { Source2Parser } from './source2Parser.ts';

export async function fetchLiveSource2Search(
  query: string,
  source2BaseUrl: string,
  extraHeaders: Record<string, string> = {}
): Promise<{ entries: RawMadaraEntry[]; antiBotBlocked: boolean; transientError: boolean }> {
  const entries: RawMadaraEntry[] = [];
  const trimmed = query.trim();
  if (!trimmed || !isSafePublicHttpUrl(source2BaseUrl)) {
    return { entries, antiBotBlocked: false, transientError: false };
  }

  const base = source2BaseUrl.replace(/\/+$/, '');
  const baseHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    Referer: `${base}/`,
    ...extraHeaders,
  };

  const searchUrls = [
    `${base}/catalogue/?s=${encodeURIComponent(trimmed)}`,
    `${base}/catalogue/?search=${encodeURIComponent(trimmed)}`,
    `${base}/recherche/?q=${encodeURIComponent(trimmed)}`,
    `${base}/?s=${encodeURIComponent(trimmed)}`,
  ];

  let antiBotBlocked = false;
  let transientError = false;
  const seenSlugs = new Set<string>();

  const collectFromHtml = (html: string) => {
    const parsed = Source2Parser.parseSearchHtml(html, base);
    for (const item of parsed) {
      if (!seenSlugs.has(item.slug)) {
        seenSlugs.add(item.slug);
        entries.push(item);
      }
    }
  };

  for (const url of searchUrls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6500);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: baseHeaders,
      });
      clearTimeout(timer);

      const html = await res.text();
      if (detectAntiBotChallenge(res.status, html)) {
        antiBotBlocked = true;
        break;
      }
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403 || res.status === 406 || res.status === 408) {
          transientError = true;
        }
        continue;
      }

      collectFromHtml(html);
      if (entries.length > 0) break;
    } catch {
      transientError = true;
    }
  }

  // Anime-Sama live search AJAX fallback (/template-php/defaut/fetch.php)
  if (entries.length === 0 && !antiBotBlocked) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const body = new URLSearchParams({ query: trimmed });
      const res = await fetch(`${base}/template-php/defaut/fetch.php`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: body.toString(),
      });
      clearTimeout(timer);
      const html = await res.text();
      if (detectAntiBotChallenge(res.status, html)) {
        antiBotBlocked = true;
      } else if (res.ok) {
        collectFromHtml(html);
      } else if (res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403 || res.status === 406 || res.status === 408) {
        transientError = true;
      }
    } catch {
      transientError = true;
    }
  }

  return { entries, antiBotBlocked, transientError };
}
