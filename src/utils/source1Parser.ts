import type { LanguageMode, PlayerCandidate } from '../types/stream.ts';

export interface RawMadaraEntry {
  slug: string;
  title: string;
  path: string;
  posterUrl?: string;
  latestEpisode?: string;
  lang?: LanguageMode;
}

export interface UnifiedSourceEntry {
  baseSlug: string;
  title: string;
  hasVf: boolean;
  hasVostfr: boolean;
  defaultLang: LanguageMode;
  vfPath?: string;
  vostfrPath?: string;
  posterUrl?: string;
  latestEpisode?: string;
}

export interface ParsedEpisodeOption {
  number: number;
  label: string;
  slug: string;
  href?: string;
}

export interface MyTvMetaVideo {
  url?: string;
  key?: string;
  durationSec?: number;
}

/**
 * Normalizes a WordPress Madara anime slug from Source 1 by stripping trailing -vf / -vostfr
 * so VF and VOSTFR entries merge into a single anime record.
 */
export function normalizeSourceSlug(rawSlug: string): {
  baseSlug: string;
  lang: LanguageMode;
} {
  const clean = rawSlug.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  if (clean.endsWith('-vf')) {
    return {
      baseSlug: clean.slice(0, -3),
      lang: 'VF',
    };
  }
  if (clean.endsWith('-vostfr')) {
    return {
      baseSlug: clean.slice(0, -7),
      lang: 'VOSTFR',
    };
  }
  return {
    baseSlug: clean,
    lang: 'VOSTFR',
  };
}

/**
 * Strips trailing (VF) / (VOSTFR) / VF / VOSTFR suffixes from display titles.
 */
export function cleanAnimeTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\s*\((VF|VOSTFR)\)\s*$/i, '')
    .replace(/\s+(VF|VOSTFR)\s*$/i, '')
    .trim();
}

/**
 * Merges separate Madara entries (e.g. /anime/naruto/ and /anime/naruto-vf/)
 * into unified entries with VF prioritized as default when available.
 */
export function mergeVfVostfrSeries(entries: RawMadaraEntry[]): UnifiedSourceEntry[] {
  const bySlug = new Map<string, UnifiedSourceEntry>();

  for (const entry of entries) {
    const { baseSlug, lang } = normalizeSourceSlug(entry.slug);
    if (!baseSlug) continue;

    const existing = bySlug.get(baseSlug);
    const cleanedTitle = cleanAnimeTitle(entry.title) || baseSlug;

    if (!existing) {
      bySlug.set(baseSlug, {
        baseSlug,
        title: cleanedTitle,
        hasVf: lang === 'VF',
        hasVostfr: lang === 'VOSTFR',
        defaultLang: lang,
        vfPath: lang === 'VF' ? entry.path : undefined,
        vostfrPath: lang === 'VOSTFR' ? entry.path : undefined,
        posterUrl: entry.posterUrl,
        latestEpisode: entry.latestEpisode,
      });
      continue;
    }

    if (lang === 'VF') {
      existing.hasVf = true;
      existing.vfPath = entry.path;
      existing.defaultLang = 'VF';
    } else {
      existing.hasVostfr = true;
      existing.vostfrPath = entry.path;
    }

    if (!existing.posterUrl && entry.posterUrl) {
      existing.posterUrl = entry.posterUrl;
    }
    if (!existing.latestEpisode && entry.latestEpisode) {
      existing.latestEpisode = entry.latestEpisode;
    }
  }

  return Array.from(bySlug.values());
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/**
 * Robustly extracts an episode number from an option/link text label and its URL/redirect target.
 * Prevents false matches on anime title or season numbers (e.g. "Shingeki no Kyojin 3 VF - Épisode 01",
 * "Spy x Family 2 - 05", "Mob Psycho 100 - Ep 1").
 */
export function extractEpisodeNumberFromTextAndUrl(label: string, urlOrTarget?: string): number | null {
  const cleanLabel = (label || '').replace(/<[^>]+>/g, '').trim();
  const cleanUrl = (urlOrTarget || '').trim();

  // 1. Explicit SxxExx or Saison X Ep Y in label or URL
  const seMatch =
    cleanLabel.match(/\bs(?:aison)?\s*\d{1,2}\s*[-_.\s/]*e(?:p(?:isode)?)?\s*(\d{1,4})\b/i) ||
    cleanUrl.match(/\bs(?:aison)?\s*\d{1,2}\s*[-_.\s/]*e(?:p(?:isode)?)?\s*(\d{1,4})\b/i);
  if (seMatch) {
    const n = Number.parseInt(seMatch[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // 2. Explicit episode keywords in label: "Épisode 24", "Episode 01", "Ep 5", "Ep. 12", "Chapitre 4", "Chap 8"
  const epLabelMatch = cleanLabel.match(
    /(?:^|[^\w])(?:épisode|episode|ep|chapitre|chap)[\s._-]*#?\s*(\d{1,4})\b/i
  );
  if (epLabelMatch) {
    const n = Number.parseInt(epLabelMatch[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // 3. Explicit episode keywords in urlOrTarget: "/episode-24/", "/ep-01/", "?ep=12", "bleach-003-vf"
  if (cleanUrl) {
    const epUrlKeywordMatch = cleanUrl.match(
      /(?:épisode|episode|ep|chapitre|chap)[\s._-]*#?\s*(\d{1,4})(?=[/?#&_-]|$)/i
    );
    if (epUrlKeywordMatch) {
      const n = Number.parseInt(epUrlKeywordMatch[1], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }

  // 4. Last path segment of urlOrTarget if it represents an episode slug
  // e.g. ".../episode-01/", ".../01/", ".../ep-24", ".../24"
  if (cleanUrl) {
    const stripped = cleanUrl.replace(/[?#].*$/, '').replace(/\/+$/, '');
    const lastSegment = stripped.split('/').pop() || '';
    if (/^\d{1,4}$/.test(lastSegment)) {
      const n = Number.parseInt(lastSegment, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const segMatch = lastSegment.match(/(?:^|[_-])(?:ep|episode)?[-_]?(\d{1,4})(?:-[a-z0-9]+)?$/i);
    if (segMatch) {
      const n = Number.parseInt(segMatch[1], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }

  // 5. Label ends with a number preceded by a separator like '-', ':', '|', '#', '/', or whitespace
  // e.g. "Spy x Family 2 - 05", "Shingeki no Kyojin 3 VF - 24", "One Piece # 1080"
  const trailingSeparatedMatch = cleanLabel.match(/(?:[-–—:#|/]\s*|^[#№]\s*)(\d{1,4})\s*$/);
  if (trailingSeparatedMatch) {
    const n = Number.parseInt(trailingSeparatedMatch[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // 6. Label starts with number followed by separator: "12 - Le combat final", "01. Prologue"
  const leadingSeparatedMatch = cleanLabel.match(/^\s*(\d{1,4})\s*[-–—:.]\s*\S/);
  if (leadingSeparatedMatch) {
    const n = Number.parseInt(leadingSeparatedMatch[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // 7. Label is purely a number: "1", "01", "24"
  if (/^\s*(\d{1,4})\s*$/.test(cleanLabel)) {
    const n = Number.parseInt(cleanLabel, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // 8. If multiple numbers exist in cleanLabel, take the LAST number (series/season numbers come first)
  // e.g. "Shingeki no Kyojin 3 VF 24" -> [3, 24] -> 24
  // e.g. "Mob Psycho 100 12" -> [100, 12] -> 12
  // e.g. "One Piece 1080" -> [1080] -> 1080
  const allNumbers = Array.from(cleanLabel.matchAll(/\b(\d{1,4})\b/g)).map((m) =>
    Number.parseInt(m[1], 10)
  );
  if (allNumbers.length > 0) {
    const candidate = allNumbers[allNumbers.length - 1];
    if (Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }

  // 9. Last fallback: look for any number in urlOrTarget
  if (cleanUrl) {
    const urlNumbers = Array.from(cleanUrl.matchAll(/\b(\d{1,4})\b/g)).map((m) =>
      Number.parseInt(m[1], 10)
    );
    if (urlNumbers.length > 0) {
      const candidate = urlNumbers[urlNumbers.length - 1];
      if (Number.isFinite(candidate) && candidate > 0) {
        return candidate;
      }
    }
  }

  return null;
}

export function stripNonContentHtmlSections(html: string): string {
  return html
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, ' ');
}

export function extractBalancedBlocksByOpenRegex(
  html: string,
  openTagRegex: RegExp
): Array<{ tagName: string; attrs: string; inner: string }> {
  const blocks: Array<{ tagName: string; attrs: string; inner: string }> = [];
  const flags = openTagRegex.flags.includes('g') ? openTagRegex.flags : `${openTagRegex.flags}g`;
  const matcher = new RegExp(openTagRegex.source, flags);
  let m: RegExpExecArray | null;

  while ((m = matcher.exec(html)) !== null) {
    const fullOpen = m[0];
    const tagMatch = fullOpen.match(/^<([a-z0-9]+)/i);
    if (!tagMatch) continue;
    const tagName = tagMatch[1].toLowerCase();
    const openEnd = m.index + fullOpen.length;
    const tagScan = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi');
    tagScan.lastIndex = openEnd;

    let depth = 1;
    let innerEnd = -1;
    let tm: RegExpExecArray | null;
    while ((tm = tagScan.exec(html)) !== null) {
      if (tm[1]) {
        depth--;
        if (depth === 0) {
          innerEnd = tm.index;
          break;
        }
      } else if (!tm[0].endsWith('/>')) {
        depth++;
      }
    }

    if (innerEnd !== -1) {
      blocks.push({
        tagName,
        attrs: m[1] || '',
        inner: html.slice(openEnd, innerEnd),
      });
    }
  }

  return blocks;
}

/**
 * Extracts episode options from Madara's `select.selectpicker_chapter`,
 * `<li class="wp-manga-chapter">` links, or AJAX chapter list fragments.
 */
export function parseMadaraEpisodesHtml(html: string, baseUrl?: string): ParsedEpisodeOption[] {
  if (!html || typeof html !== 'string') return [];

  const canonicalSeriesSlug = (() => {
    const urlTarget =
      baseUrl ||
      html.match(/<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i)?.[1] ||
      '';
    const m = urlTarget.match(/\/animes?\/([^/?#]+)/i);
    if (!m?.[1]) return '';
    return m[1]
      .toLowerCase()
      .replace(/-(?:vf|vostfr)$/i, '')
      .replace(/[^a-z0-9]/g, '');
  })();

  // Helper to parse options from a <select> block
  const parseFromSelectBlock = (optionsBlock: string): ParsedEpisodeOption[] => {
    const seen = new Set<number>();
    const res: ParsedEpisodeOption[] = [];
    const optionRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let m: RegExpExecArray | null;
    while ((m = optionRegex.exec(optionsBlock)) !== null) {
      const attrs = m[1];
      const rawText = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
      const dataRedirect = attrs.match(/data-redirect=["']([^"']+)["']/i)?.[1];
      const valueAttr = attrs.match(/value=["']([^"']+)["']/i)?.[1];
      const target = decodeHtmlEntities(dataRedirect || valueAttr || '');

      const num = extractEpisodeNumberFromTextAndUrl(rawText, target);
      if (!num || num <= 0 || seen.has(num)) continue;
      seen.add(num);

      const rawTarget = target || `ep-${num}`;
      const isUrlOrPath = /^https?:\/\//i.test(rawTarget) || rawTarget.startsWith('/');
      res.push({
        number: num,
        label: rawText || `Épisode ${num}`,
        slug: isUrlOrPath
          ? rawTarget.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').split('/').pop() || `ep-${num}`
          : rawTarget,
        href: isUrlOrPath ? rawTarget : undefined,
      });
    }
    return res;
  };

  // Helper to parse from balanced list elements (wp-manga-chapter, chapter-item, etc.)
  const parseFromListItems = (content: string): ParsedEpisodeOption[] => {
    const seen = new Set<number>();
    const res: ParsedEpisodeOption[] = [];
    const itemBlocks = extractBalancedBlocksByOpenRegex(
      content,
      /<(?:li|div)\b([^>]*class=["'][^"']*(?:wp-manga-chapter|chapter-item|single-chapter)[^"']*["'][^>]*)>/gi
    );
    for (const item of itemBlocks) {
      const block = item.inner;
      const aMatch = block.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!aMatch) continue;
      const href = decodeHtmlEntities(aMatch[1]);
      const rawText = decodeHtmlEntities(aMatch[2].replace(/<[^>]+>/g, '')).trim();
      const num = extractEpisodeNumberFromTextAndUrl(rawText, href);
      if (!num || num <= 0 || seen.has(num)) continue;
      seen.add(num);
      const slug = href.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').split('/').pop() || `ep-${num}`;
      res.push({
        number: num,
        label: rawText || `Épisode ${num}`,
        slug,
        href,
      });
    }
    return res;
  };

  // 1. Try parsing all select elements with chapter/selectpicker keywords
  const selectMatches = Array.from(html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi));
  let bestSelectEps: ParsedEpisodeOption[] = [];
  for (const select of selectMatches) {
    const selectAttrs = select[1];
    const optionsBlock = select[2];
    const isChapterSelect =
      /selectpicker_chapter|chapter|episode|chapitre|single-chapter/i.test(selectAttrs) ||
      /<option[^>]*(?:chapter|episode|ep-|data-redirect)/i.test(optionsBlock);
    if (!isChapterSelect && selectMatches.length > 1) continue;

    const eps = parseFromSelectBlock(optionsBlock);
    if (eps.length > bestSelectEps.length) {
      bestSelectEps = eps;
    }
  }

  // 2. Parse from balanced list items (<li class="wp-manga-chapter">, etc.)
  const mainContent = stripNonContentHtmlSections(html);
  const wrapBlocks = extractBalancedBlocksByOpenRegex(
    mainContent,
    /<(?:div|ul)\b([^>]*class=["'][^"']*(?:listing-chapters_wrap|version-chap|manga-chapters-holder)[^"']*["'][^>]*)>/gi
  );
  const listEpsWrap =
    wrapBlocks.length > 0 ? parseFromListItems(wrapBlocks.map((b) => b.inner).join('\n')) : [];
  const listEpsAll = parseFromListItems(mainContent);
  const listEps = listEpsWrap.length >= listEpsAll.length ? listEpsWrap : listEpsAll;

  // Pick the richer collection between select and list
  let candidateEps = listEps.length > bestSelectEps.length ? listEps : bestSelectEps;

  // 3. Fallback: balanced <div class="listing-chapters_wrap"> or version-chap or manga-chapters-holder anchors
  if (candidateEps.length === 0 && wrapBlocks.length > 0) {
    const wrapContent = wrapBlocks.map((b) => b.inner).join('\n');
    const seen = new Set<number>();
    const aRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am: RegExpExecArray | null;
    while ((am = aRegex.exec(wrapContent)) !== null) {
      const href = decodeHtmlEntities(am[1]);
      const rawText = decodeHtmlEntities(am[2].replace(/<[^>]+>/g, '')).trim();
      const num = extractEpisodeNumberFromTextAndUrl(rawText, href);
      if (!num || num <= 0 || seen.has(num)) continue;
      seen.add(num);
      const slug = href.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').split('/').pop() || `ep-${num}`;
      candidateEps.push({
        number: num,
        label: rawText || `Épisode ${num}`,
        slug,
        href,
      });
    }
  }

  // 4. Fallback: general links in main content matching episode/ep-, scoped by series slug when possible
  if (candidateEps.length === 0) {
    const genericLinkRegex = /<a\b[^>]*href=["']([^"']*(?:episode|ep-|\/ep\/)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    const rawLinks: Array<{ href: string; rawText: string; num: number; pathSeriesSlug: string }> = [];
    let glm: RegExpExecArray | null;
    while ((glm = genericLinkRegex.exec(mainContent)) !== null) {
      const href = decodeHtmlEntities(glm[1]);
      const rawText = decodeHtmlEntities(glm[2].replace(/<[^>]+>/g, '')).trim();
      const num = extractEpisodeNumberFromTextAndUrl(rawText, href);
      if (!num || num <= 0) continue;
      const slugMatch = href.match(/\/animes?\/([^/?#]+)\//i);
      const pathSeriesSlug = slugMatch?.[1]
        ? slugMatch[1]
            .toLowerCase()
            .replace(/-(?:vf|vostfr)$/i, '')
            .replace(/[^a-z0-9]/g, '')
        : '';
      rawLinks.push({ href, rawText, num, pathSeriesSlug });
    }

    const hasCanonicalMatches =
      Boolean(canonicalSeriesSlug) &&
      rawLinks.some((r) => r.pathSeriesSlug && r.pathSeriesSlug.includes(canonicalSeriesSlug));
    const filteredLinks = hasCanonicalMatches
      ? rawLinks.filter((r) => !r.pathSeriesSlug || r.pathSeriesSlug.includes(canonicalSeriesSlug))
      : rawLinks;

    const seen = new Set<number>();
    for (const item of filteredLinks) {
      if (seen.has(item.num)) continue;
      seen.add(item.num);
      const slug =
        item.href.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '').split('/').pop() ||
        `ep-${item.num}`;
      candidateEps.push({
        number: item.num,
        label: item.rawText || `Épisode ${item.num}`,
        slug,
        href: item.href,
      });
    }
  }

  return candidateEps.sort((a, b) => a.number - b.number);
}

export function isIgnoredVideoHost(urlOrLabel: string): boolean {
  const trimmed = (urlOrLabel || '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    /\bvoe\b/i.test(lower) ||
    /\bmoon\b/i.test(lower) ||
    lower.includes('filemoon') ||
    lower.includes('moonplayer') ||
    lower.includes('byse')
  ) {
    return true;
  }
  if (/^https?:\/\//i.test(lower) || lower.startsWith('//')) {
    try {
      const normalized = lower.startsWith('//') ? `https:${lower}` : lower;
      const host = new URL(normalized).hostname.toLowerCase();
      if (
        /(?:^|\.)voe\.[a-z0-9-]+$/i.test(host) ||
        /(?:^|\.)(?:file)?moon\.[a-z0-9-]+$/i.test(host) ||
        host.includes('voe-') ||
        host.includes('voecdn') ||
        host.includes('voe-network') ||
        host.includes('filemoon') ||
        host.includes('moonplayer') ||
        host.includes('byse')
      ) {
        return true;
      }
    } catch {
      // Fall through to substring check
    }
  }
  return /\/\/(?:[a-z0-9-]+\.)*(?:voe|filemoon|moon)\.[a-z0-9-]+/i.test(lower);
}

export function classifyPlayerLabel(label: string): PlayerCandidate['normalizedType'] {
  const lower = label.toLowerCase();
  if (lower.includes('mytv') || lower.includes('mail')) return 'mytv';
  if (lower.includes('moon') || lower.includes('filemoon')) return 'moon';
  if (lower.includes('sb') || lower.includes('streamsb')) return 'sb';
  if (lower.includes('stape') || lower.includes('streamtape')) return 'stape';
  if (lower.includes('voe')) return 'voe';
  return 'other';
}

/**
 * Extracts player options from Madara's `select.host-select` and ranks them
 * so lightweight direct-MP4 hosts (myTV) come first, completely ignoring VOE.
 */
export function parseMadaraHostsHtml(html: string): PlayerCandidate[] {
    const selectMatch = html.match(
      /<select[^>]*class="[^"]*host-select[^"]*"[^>]*>([\s\S]*?)<\/select>/i
    );
    if (!selectMatch) return [];

    const optionsBlock = selectMatch[1];
    const optionRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    const raw: PlayerCandidate[] = [];
    let idx = 0;
    let m: RegExpExecArray | null;
    while ((m = optionRegex.exec(optionsBlock)) !== null) {
      const attrs = m[1];
      const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ''));
      const rawUrlHint =
        attrs.match(/\bdata-(?:embed|src|url|redirect)=["']([^"']+)["']/i)?.[1] ||
        attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] ||
        '';
      if (!label || isIgnoredVideoHost(label) || isIgnoredVideoHost(rawUrlHint)) {
        idx++;
        continue;
      }
      const normalizedType = classifyPlayerLabel(label);
      if (normalizedType === 'voe' || normalizedType === 'moon') {
        idx++;
        continue;
      }
      const priorityMap: Record<PlayerCandidate['normalizedType'], number> = {
        mytv: 1,
        stape: 2,
        sb: 3,
        other: 4,
        moon: 99,
        voe: 99,
      };
      raw.push({
        label,
        index: idx,
        normalizedType,
        priority: priorityMap[normalizedType],
      });
      idx++;
    }

    return rankPlayerCandidates(raw);
}

export interface MadaraHostOptionMeta {
  index: number;
  label: string;
  value?: string;
  candidateUrl?: string;
}

/**
 * Extracts raw <option> metadata (value, data-src, data-embed, data-url, data-redirect)
 * from Madara's `select.host-select` so alternate players can be queried.
 */
export function extractMadaraHostOptionMetas(html: string, baseUrl?: string): MadaraHostOptionMeta[] {
  const selectMatch = html.match(
    /<select[^>]*class="[^"]*host-select[^"]*"[^>]*>([\s\S]*?)<\/select>/i
  );
  if (!selectMatch) return [];

  const optionsBlock = selectMatch[1];
  const optionRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  const results: MadaraHostOptionMeta[] = [];
  let idx = 0;
  let m: RegExpExecArray | null;

  while ((m = optionRegex.exec(optionsBlock)) !== null) {
    const attrs = m[1];
    const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ''));
    const value = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1];
    const dataAttrs = [
      attrs.match(/\bdata-embed=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bdata-src=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bdata-url=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bdata-redirect=["']([^"']+)["']/i)?.[1],
      value,
    ];

    let candidateUrl: string | undefined;
    for (const raw of dataAttrs) {
      if (!raw) continue;
      if (/^(?:https?:)?\/\//i.test(raw)) {
        const normalized = normalizeCandidateUrl(raw, baseUrl);
        if (normalized) {
          candidateUrl = normalized;
          break;
        }
      }
    }

    if (label && !isIgnoredVideoHost(label) && !(candidateUrl && isIgnoredVideoHost(candidateUrl))) {
      results.push({ index: idx, label, value, candidateUrl });
    }
    idx++;
  }

  return results;
}

export function rankPlayerCandidates(candidates: PlayerCandidate[]): PlayerCandidate[] {
  return [...candidates].sort((a, b) => a.priority - b.priority || a.index - b.index);
}

const IGNORED_IFRAME_HOST_HINTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'googletagmanager.com',
  'facebook.com/plugins',
  'challenges.cloudflare.com',
  'disqus.com',
];

export function normalizeCandidateUrl(raw: string, baseUrl?: string): string | null {
  const trimmed = decodeHtmlEntities(raw);
  if (!trimmed || trimmed === 'about:blank' || trimmed.startsWith('javascript:') || trimmed.startsWith('data:')) {
    return null;
  }
  let normalized = trimmed;
  if (normalized.startsWith('//')) {
    normalized = `https:${normalized}`;
  } else if (normalized.startsWith('/') && baseUrl) {
    try {
      normalized = new URL(normalized, baseUrl).toString();
    } catch {
      return null;
    }
  }
  return isSafePublicHttpUrl(normalized) ? normalized : null;
}

/**
 * Extracts all plausible video iframe embed URLs from an episode page HTML,
 * supporting src, data-src, data-lazy-src and protocol-relative URLs while skipping ads.
 */
export function extractAllIframeSrcs(html: string, baseUrl?: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const iframeRegex = /<iframe\b([^>]*)>/gi;
  let m: RegExpExecArray | null;

  while ((m = iframeRegex.exec(html)) !== null) {
    const attrs = m[1];
    const attrMatches = [
      attrs.match(/\bdata-src=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bdata-lazy-src=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1],
    ];

    for (const raw of attrMatches) {
      if (!raw) continue;
      const url = normalizeCandidateUrl(raw, baseUrl);
      if (!url || seen.has(url)) continue;
      const lower = url.toLowerCase();
      if (
        IGNORED_IFRAME_HOST_HINTS.some((hint) => lower.includes(hint)) ||
        isIgnoredVideoHost(url)
      ) {
        continue;
      }
      seen.add(url);
      results.push(url);
    }
  }

  return results;
}

/**
 * Extracts the primary iframe embed src from an episode page HTML (excluding VOE and ads).
 */
export function extractPrimaryIframeSrc(html: string, baseUrl?: string): string | null {
  const all = extractAllIframeSrcs(html, baseUrl);
  if (all.length === 0) return null;
  const preferred = all.find(
    (u) =>
      u.includes('/video/embed/') ||
      u.toLowerCase().includes('mytv') ||
      u.toLowerCase().includes('streamtape') ||
      u.toLowerCase().includes('sendvid')
  );
  return preferred || all[0];
}

/**
 * Extracts direct MP4, HLS (.m3u8), or other video URLs embedded in page HTML or inline scripts.
 */
export function extractDirectMediaUrlsFromHtml(
  html: string
): Array<{ url: string; format: 'MP4' | 'HLS' | 'VIDEO' }> {
  const found: Array<{ url: string; format: 'MP4' | 'HLS' | 'VIDEO' }> = [];
  const seen = new Set<string>();
  const normalizedHtml = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const regex =
    /https?:\/\/[^\s"'<>\\]+?\.(?:mp4|m3u8|webm|mkv|ts|mov)(?:\?[^\s"'<>\\]*)?/gi;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(normalizedHtml)) !== null) {
    const clean = decodeHtmlEntities(m[0]);
    if (!isSafePublicHttpUrl(clean) || seen.has(clean)) continue;
    const lower = clean.toLowerCase();
    if (lower.includes('preroll') || lower.includes('vast') || lower.includes('doubleclick')) {
      continue;
    }
    seen.add(clean);
    const format: 'MP4' | 'HLS' | 'VIDEO' = lower.includes('.m3u8')
      ? 'HLS'
      : lower.includes('.mp4')
      ? 'MP4'
      : 'VIDEO';
    found.push({ url: clean, format });
  }

  return found;
}

/**
 * Detects Cloudflare / DDoS-Guard / WAF / anti-bot HTML challenge responses.
 */
export function detectAntiBotChallenge(status: number, bodySample: string): boolean {
  const sample = (bodySample || '').slice(0, 8000).toLowerCase();
  const hasChallengeMarkers =
    sample.includes('just a moment') ||
    sample.includes('just a second') ||
    sample.includes('attention required! | cloudflare') ||
    sample.includes('_cf_chl_opt') ||
    sample.includes('cf-browser-verification') ||
    sample.includes('cf-turnstile') ||
    sample.includes('challenge-platform') ||
    sample.includes('challenges.cloudflare.com') ||
    sample.includes('checking your browser') ||
    sample.includes('ddos-guard') ||
    sample.includes('enable javascript and cookies to continue') ||
    sample.includes('you have been blocked') ||
    sample.includes('access denied') ||
    sample.includes('sucuri website firewall') ||
    sample.includes('wordfence') ||
    sample.includes('imunify360') ||
    sample.includes('bot protection');

  if (hasChallengeMarkers) return true;
  if (
    status === 403 ||
    status === 429 ||
    (status === 503 && (sample.includes('cloudflare') || sample.includes('ddos') || sample.includes('ray id')))
  ) {
    return true;
  }
  return false;
}

/**
 * Detects dead or DMCA-removed video pages on external embed hosts (e.g. myTV "This video not found!").
 */
export function isDeadEmbedPageHtml(status: number, body: string): boolean {
  if (status === 404 || status === 410) return true;
  const sample = body.slice(0, 8000).toLowerCase();
  return (
    sample.includes('this video not found') ||
    sample.includes('video not found') ||
    sample.includes('video has been removed') ||
    sample.includes('file was deleted') ||
    sample.includes('file is no longer available') ||
    sample.includes('video does not exist') ||
    sample.includes('ce média n’est plus disponible')
  );
}

const KNOWN_EMBED_HOST_REGEX =
  /(?:https?:)?\/\/(?:www\.)?(?:[a-z0-9-]+\.)?(?:streamtape\.[a-z]+|stape\.[a-z]+|sendvid\.com|sibnet\.ru|vidmoly\.[a-z]+|uqload\.[a-z]+|dood\.[a-z]+|my\.mail\.ru|mytv\.[^\s"'<>]+|ok\.ru\/videoembed)[^\s"'<>\\]*/gi;

/**
 * Scans raw episode HTML & inline scripts for alternate embed player URLs beyond the initial <iframe>,
 * filtering out VOE and ad URLs.
 */
export function extractKnownEmbedUrlsFromHtml(html: string, baseUrl?: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const src of extractAllIframeSrcs(html, baseUrl)) {
    if (!seen.has(src) && !isIgnoredVideoHost(src)) {
      seen.add(src);
      urls.push(src);
    }
  }

  for (const opt of extractMadaraHostOptionMetas(html, baseUrl)) {
    if (opt.candidateUrl && !seen.has(opt.candidateUrl) && !isIgnoredVideoHost(opt.candidateUrl)) {
      seen.add(opt.candidateUrl);
      urls.push(opt.candidateUrl);
    }
  }

  const unescaped = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  let m: RegExpExecArray | null;
  while ((m = KNOWN_EMBED_HOST_REGEX.exec(unescaped)) !== null) {
    const normalized = normalizeCandidateUrl(m[0], baseUrl);
    if (normalized && !seen.has(normalized) && !isIgnoredVideoHost(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }

  return urls;
}

/**
 * Attempts direct MP4 extraction from common anime embed hosts (Sibnet, Sendvid, Streamtape, generic MP4).
 */
export function extractDirectMp4FromEmbedHtml(embedUrl: string, html: string): string | null {
  const generic = extractDirectMediaUrlsFromHtml(html).find((m) => m.format === 'MP4');
  if (generic) return generic.url;

  const lowerUrl = embedUrl.toLowerCase();

  // Sibnet relative path: player.src([{src: "/v/abc/123.mp4", ...}])
  if (lowerUrl.includes('sibnet.ru')) {
    const sibMatch = html.match(/src\s*:\s*["'](\/v\/[^"']+\.mp4[^"']*)["']/i);
    if (sibMatch) {
      const resolved = `https://video.sibnet.ru${sibMatch[1]}`;
      if (isSafePublicHttpUrl(resolved)) return resolved;
    }
  }

  // Sendvid: var video_source = "//cdn.sendvid.com/...mp4";
  if (lowerUrl.includes('sendvid')) {
    const svMatch = html.match(/video_source\s*=\s*["']([^"']+)["']/i);
    if (svMatch) {
      const normalized = normalizeCandidateUrl(svMatch[1], embedUrl);
      if (normalized) return normalized;
    }
  }

  // Streamtape: document.getElementById('robotlink').innerHTML = '//streamtape.com/get_video?id=...' + ('xyz...');
  if (lowerUrl.includes('streamtape') || lowerUrl.includes('stape')) {
    const robotMatch = html.match(/getElementById\(['"](?:robot|bot)link['"]\)\.innerHTML\s*=\s*(['"][^;]+);/i);
    if (robotMatch) {
      const parts = Array.from(robotMatch[1].matchAll(/['"]([^'"]*)['"]/g)).map((p) => p[1]);
      const combined = parts.join('');
      const idx = combined.indexOf('get_video');
      if (idx !== -1) {
        const candidate = `https://streamtape.com/${combined.slice(idx)}`;
        if (isSafePublicHttpUrl(candidate)) return candidate;
      }
    }
  }

  return null;
}

function normalizeQualityTag(raw?: string): string {
  const lower = (raw || '').toLowerCase();
  if (lower.includes('2160') || lower.includes('4k')) return '2160P';
  if (lower.includes('1080') || lower.includes('fullhd') || lower.includes('fhd')) return '1080P';
  if (lower.includes('720')) return '720P';
  if (lower.includes('480')) return '480P';
  if (lower.includes('360')) return '360P';
  if (lower.includes('240')) return '240P';
  return 'AUTO';
}

function rankQualityTag(q: string): number {
  if (q === '2160P') return 6;
  if (q === '1080P') return 5;
  if (q === '720P') return 4;
  if (q === '480P') return 3;
  if (q === '360P') return 2;
  if (q === '240P') return 1;
  return 0;
}

/**
 * Converts real pixel dimensions (from ffprobe) into an honest standard quality label.
 */
export function heightToQualityLabel(width: number, height: number): string {
  if (height >= 2160 || width >= 3800) return '2160P';
  if (height >= 1080 || width >= 1900) return '1080P';
  if (height >= 720 || width >= 1260) return '720P';
  if (height >= 480 || width >= 840) return '480P';
  if (height >= 360 || width >= 620) return '360P';
  if (height > 0) return `${Math.round(height)}P`;
  return 'Source';
}

export function qualityLabelToHeight(label: string): number {
  const m = label.match(/(\d{3,4})/);
  if (m?.[1]) return Number.parseInt(m[1], 10);
  if (label.toUpperCase() === '4K') return 2160;
  return 0;
}

/**
 * Extracts multiple MP4 quality variants (1080P, 720P, 480P, 360P) when an embed page
 * exposes labeled sources (e.g. JWPlayer `sources: [{file: "...", label: "480p"}]` or `<source>` tags).
 */
export function extractEmbedQualityOptions(
  embedUrl: string,
  html: string
): Array<{ quality: string; url: string }> {
  const byQuality = new Map<string, string>();
  const addCandidate = (rawUrl: string, qualityHint?: string) => {
    const normalized = normalizeCandidateUrl(rawUrl, embedUrl);
    if (!normalized) return;
    const lower = normalized.toLowerCase();
    if (!lower.includes('.mp4') && !lower.includes('get_video')) return;
    if (lower.includes('preroll') || lower.includes('vast') || lower.includes('doubleclick')) return;
    const q = normalizeQualityTag(qualityHint || normalized);
    if (!byQuality.has(q)) {
      byQuality.set(q, normalized);
    }
  };

  // Match JWPlayer/VideoJS JSON source objects like {file:"https://.../480.mp4",label:"480p"}
  const jwRegex = /\{[^{}]*?(?:file|src)\s*:\s*["']([^"']+\.mp4[^"']*)["'][^{}]*?(?:label|res|quality)\s*:\s*["']([^"']+)["'][^{}]*?\}/gi;
  let m: RegExpExecArray | null;
  while ((m = jwRegex.exec(html)) !== null) {
    addCandidate(m[1], m[2]);
  }
  const jwRevRegex = /\{[^{}]*?(?:label|res|quality)\s*:\s*["']([^"']+)["'][^{}]*?(?:file|src)\s*:\s*["']([^"']+\.mp4[^"']*)["'][^{}]*?\}/gi;
  while ((m = jwRevRegex.exec(html)) !== null) {
    addCandidate(m[2], m[1]);
  }

  // Match <source src="..." size="720" label="720p">
  const sourceTagRegex = /<source\b([^>]*)>/gi;
  while ((m = sourceTagRegex.exec(html)) !== null) {
    const attrs = m[1];
    const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    const hint =
      attrs.match(/\b(?:label|size|res|title)=["']([^"']+)["']/i)?.[1] || src;
    if (src) addCandidate(src, hint);
  }

  // Fallback to single direct MP4 extraction or raw URLs with quality hints in filenames
  for (const media of extractDirectMediaUrlsFromHtml(html)) {
    if (media.format === 'MP4') {
      const hintMatch = media.url.match(/(1080p|720p|480p|360p)/i);
      addCandidate(media.url, hintMatch?.[1]);
    }
  }

  if (byQuality.size === 0) {
    const single = extractDirectMp4FromEmbedHtml(embedUrl, html);
    if (single) {
      byQuality.set(normalizeQualityTag(single), single);
    }
  }

  return Array.from(byQuality.entries())
    .sort((a, b) => rankQualityTag(b[0]) - rankQualityTag(a[0]))
    .map(([quality, url]) => ({ quality, url }));
}

function decodeBase64Ascii(raw: string): string | null {
  try {
    const clean = raw.replace(/\s+/g, '');
    if (clean.length < 16 || clean.length > 2048) return null;
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(clean, 'base64').toString('utf8');
    }
    return atob(clean);
  } catch {
    return null;
  }
}

/**
 * Extracts 1-hop JS redirect URLs used by mirrors (`window.location.href = '...'`), ignoring VOE.
 */
export function extractEmbedRedirectUrl(embedUrl: string, html: string): string | null {
  const match = html.match(
    /window\.location(?:\.href)?\s*=\s*["']([^"']+)["']/i
  );
  if (!match?.[1]) return null;
  const candidate = normalizeCandidateUrl(match[1], embedUrl);
  if (!candidate || candidate === embedUrl || isIgnoredVideoHost(candidate)) return null;
  return candidate;
}

/**
 * Parses an HLS master playlist (`#EXT-X-STREAM-INF`) into sorted quality options.
 */
export function parseHlsMasterPlaylist(
  playlistText: string,
  masterUrl: string
): Array<{ quality: string; url: string }> {
  const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
  const byQuality = new Map<string, string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    let uriLine = '';
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j]) continue;
      if (lines[j].startsWith('#')) continue;
      uriLine = lines[j];
      break;
    }
    if (!uriLine) continue;

    let resolved: string | null = normalizeCandidateUrl(uriLine, masterUrl);
    if (!resolved) {
      try {
        const abs = new URL(uriLine, masterUrl).toString();
        if (isSafePublicHttpUrl(abs)) resolved = abs;
      } catch {
        resolved = null;
      }
    }
    if (!resolved) continue;

    const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
    const nameMatch = line.match(/NAME=["']?([^"',]+)["']?/i);
    let q = 'HD';
    if (resMatch?.[1]) {
      const h = Number.parseInt(resMatch[1], 10);
      if (h >= 2160) q = '2160P';
      else if (h >= 1080) q = '1080P';
      else if (h >= 720) q = '720P';
      else if (h >= 480) q = '480P';
      else q = '360P';
    } else if (nameMatch?.[1]) {
      q = normalizeQualityTag(nameMatch[1]);
    } else {
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      const bw = bwMatch?.[1] ? Number.parseInt(bwMatch[1], 10) : 0;
      if (bw >= 3_500_000) q = '1080P';
      else if (bw >= 1_500_000) q = '720P';
      else if (bw >= 700_000) q = '480P';
      else if (bw > 0) q = '360P';
    }

    if (!byQuality.has(q)) {
      byQuality.set(q, resolved);
    }
  }

  return Array.from(byQuality.entries())
    .sort((a, b) => rankQualityTag(b[0]) - rankQualityTag(a[0]))
    .map(([quality, url]) => ({ quality, url }));
}

/**
 * Extracts playable/downloadable media streams (MP4, HLS .m3u8, or WebM/MKV/TS/MOV)
 * from embed HTML, including base64-encoded VOE/Filemoon URLs, JWPlayer configs, and `<source>` tags.
 */
export function extractEmbedMediaStreams(
  embedUrl: string,
  html: string
): { format: 'MP4' | 'HLS' | 'VIDEO'; options: Array<{ quality: string; url: string }> } | null {
  const directMp4s = extractEmbedQualityOptions(embedUrl, html);
  if (directMp4s.length > 0) {
    return { format: 'MP4', options: directMp4s };
  }

  const normalizedHtml = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const hlsByQuality = new Map<string, string>();
  const videoByQuality = new Map<string, string>();
  const decodedMp4s = new Map<string, string>();

  const registerUrl = (rawUrl: string, hint?: string) => {
    const normalized = normalizeCandidateUrl(rawUrl, embedUrl);
    if (!normalized) return;
    const lower = normalized.toLowerCase();
    if (lower.includes('preroll') || lower.includes('vast') || lower.includes('doubleclick')) {
      return;
    }
    const q = hint ? normalizeQualityTag(hint) : normalizeQualityTag(normalized);

    if (lower.includes('.mp4') || lower.includes('get_video')) {
      if (!decodedMp4s.has(q)) decodedMp4s.set(q, normalized);
    } else if (lower.includes('.m3u8')) {
      if (!hlsByQuality.has(q)) hlsByQuality.set(q, normalized);
    } else if (/\.(?:webm|mkv|ts|mov|flv)(?:$|\?)/i.test(lower)) {
      if (!videoByQuality.has(q)) videoByQuality.set(q, normalized);
    }
  };

  // 1. Plain & escaped direct media URLs (.m3u8 / .webm / .mkv / .ts / .mov)
  for (const media of extractDirectMediaUrlsFromHtml(normalizedHtml)) {
    registerUrl(media.url);
  }

  // 2. VOE / Vidmoly / JWPlayer JS fields ('hls': '...', "file": "https://...m3u8", <source>)
  const fieldRegex =
    /(?:["']?(?:hls|file|src|source|video_url|stream)["']?\s*[:=]\s*["'])((?:https?:)?\/\/[^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = fieldRegex.exec(normalizedHtml)) !== null) {
    registerUrl(m[1]);
  }

  const sourceTagRegex = /<source\b([^>]*)>/gi;
  while ((m = sourceTagRegex.exec(normalizedHtml)) !== null) {
    const attrs = m[1];
    const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    const hint = attrs.match(/\b(?:label|size|res|title)=["']([^"']+)["']/i)?.[1];
    if (src) registerUrl(src, hint);
  }

  // 3. Base64-encoded http(s):// strings (aHR0cHM6... / aHR0cDov...) common on VOE & mirrors
  const b64Regex = /\b(aHR0c(?:HM6|Dov)[A-Za-z0-9+/=]{12,})/g;
  while ((m = b64Regex.exec(html)) !== null) {
    const decoded = decodeBase64Ascii(m[1]);
    if (decoded && /^https?:\/\//i.test(decoded)) {
      registerUrl(decoded.trim());
    }
  }

  // 4. Ok.ru data-options JSON ("ondemandHls":"...", "videos":[...])
  const okMatch = html.match(/data-options=["']([^"']+)["']/i);
  if (okMatch?.[1]) {
    const unescapedOk = decodeHtmlEntities(okMatch[1]).replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
    for (const media of extractDirectMediaUrlsFromHtml(unescapedOk)) {
      registerUrl(media.url);
    }
  }

  if (decodedMp4s.size > 0) {
    return {
      format: 'MP4',
      options: Array.from(decodedMp4s.entries())
        .sort((a, b) => rankQualityTag(b[0]) - rankQualityTag(a[0]))
        .map(([quality, url]) => ({ quality, url })),
    };
  }

  if (hlsByQuality.size > 0) {
    return {
      format: 'HLS',
      options: Array.from(hlsByQuality.entries())
        .sort((a, b) => rankQualityTag(b[0]) - rankQualityTag(a[0]))
        .map(([quality, url]) => ({ quality, url })),
    };
  }

  if (videoByQuality.size > 0) {
    return {
      format: 'VIDEO',
      options: Array.from(videoByQuality.entries())
        .sort((a, b) => rankQualityTag(b[0]) - rankQualityTag(a[0]))
        .map(([quality, url]) => ({ quality, url })),
    };
  }

  return null;
}

/**
 * Returns true if the stream URL or format requires server-side ffmpeg remux/conversion to MP4.
 */
export function needsMp4Conversion(url: string, format?: string): boolean {
  if (format === 'HLS' || format === 'VIDEO') return true;
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return /\.(?:m3u8|webm|mkv|ts|flv|mov|avi|mpd)$/.test(pathname);
  } catch {
    return /\.(?:m3u8|webm|mkv|ts|flv|mov|avi|mpd)(?:$|\?)/i.test(url);
  }
}

export function isHlsStreamUrl(url: string, format?: string, contentType?: string | null): boolean {
  if (format === 'HLS') return true;
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('application/x-mpegurl')) return true;
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.endsWith('.m3u8');
  } catch {
    return /\.m3u8(?:$|\?)/i.test(url);
  }
}

/**
 * Rewrites all URIs inside an HLS .m3u8 playlist (segments, sub-playlists, #EXT-X-KEY, #EXT-X-MAP)
 * so they route securely through the backend proxy with the stored Referer.
 */
export function rewriteHlsPlaylistUrls(
  playlistText: string,
  playlistUrl: string,
  proxyBasePath: string
): string {
  const resolveAndWrap = (rawUri: string): string => {
    const trimmed = rawUri.trim();
    if (!trimmed) return rawUri;
    try {
      const abs = new URL(trimmed, playlistUrl).toString();
      if (!isSafePublicHttpUrl(abs)) return rawUri;
      const sep = proxyBasePath.includes('?') ? '&' : '?';
      return `${proxyBasePath}${sep}u=${encodeURIComponent(abs)}`;
    } catch {
      return rawUri;
    }
  };

  return playlistText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." attributes inside tags like #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA
        return line.replace(/URI=(["'])([^"']+)\1/gi, (_m, quote: string, uri: string) => {
          return `URI=${quote}${resolveAndWrap(uri)}${quote}`;
        });
      }
      return resolveAndWrap(trimmed);
    })
    .join('\n');
}

export function isHtmlPayloadSample(
  contentType?: string | null,
  firstBytesSample?: string
): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const sample = (firstBytesSample || '').trimStart().slice(0, 256).toLowerCase();
  return (
    sample.startsWith('<!doctype') ||
    sample.startsWith('<html') ||
    sample.startsWith('<head') ||
    sample.startsWith('<body') ||
    sample.startsWith('<?xml') && sample.includes('<html')
  );
}

/**
 * Builds an honest list of native quality options based on real detected resolution
 * (no synthetic server-side live conversion tiers).
 */
export function buildDownloadQualityChoices(
  directQualities: Array<{ quality: string }>,
  nativeHeight?: number | null
): Array<{ quality: string; label: string; isAutoConverted: boolean }> {
  const byQuality = new Map<string, { quality: string; label: string; isAutoConverted: boolean }>();

  for (const item of directQualities) {
    const q = item.quality.toUpperCase();
    if (q === 'AUTO' || q === 'HD') continue;
    const qHeight = qualityLabelToHeight(q);
    if (nativeHeight && nativeHeight > 0 && qHeight > nativeHeight + 40) {
      // Never advertise a resolution higher than the actual probed stream height
      continue;
    }
    if (!byQuality.has(q)) {
      byQuality.set(q, { quality: q, label: q, isAutoConverted: false });
    }
  }

  if (byQuality.size === 0 && nativeHeight && nativeHeight > 0) {
    const nativeTag = heightToQualityLabel(0, nativeHeight);
    byQuality.set(nativeTag, { quality: nativeTag, label: nativeTag, isAutoConverted: false });
  }

  if (byQuality.size === 0) {
    byQuality.set('Source', { quality: 'Source', label: 'Source', isAutoConverted: false });
  }

  return Array.from(byQuality.values()).sort(
    (a, b) => rankQualityTag(b.quality) - rankQualityTag(a.quality)
  );
}

export interface ParallelCandidateInput {
  originalIndex: number;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  qualitiesCount?: number;
  maxQualityTag?: string;
  isPreferred?: boolean;
  durationSec?: number;
}

/**
 * Selects the best working player candidate tested in parallel.
 * Prefers full-length episodes (~16+ min) over truncated (~13 min) parts,
 * and ranks direct MP4 > HLS > VIDEO > EMBED with memorized/quality tie-breakers.
 */
export function selectBestParallelCandidate<T extends ParallelCandidateInput>(
  candidates: T[]
): T | null {
  if (candidates.length === 0) return null;

  const hasFullLength = candidates.some((c) => (c.durationSec || 0) >= 950);

  const score = (c: T): number => {
    const formatScore =
      c.format === 'MP4'
        ? 1000
        : c.format === 'HLS'
        ? 800
        : c.format === 'VIDEO'
        ? 700
        : 200;
    const prefBonus = c.isPreferred ? 80 : 0;
    const multiBonus = Math.min(30, (c.qualitiesCount || 1) * 10);
    const resBonus = rankQualityTag(c.maxQualityTag || '') * 5;
    let durationBonus = 0;
    if (typeof c.durationSec === 'number' && c.durationSec > 0) {
      if (c.durationSec >= 950) {
        durationBonus = 40;
      } else if (hasFullLength && c.durationSec >= 60 && c.durationSec < 950) {
        // Penalize half-length / truncated ~13-min parts when a full episode stream exists
        durationBonus = -500;
      }
    }
    return formatScore + prefBonus + multiBonus + resBonus + durationBonus - c.originalIndex;
  };

  return [...candidates].sort((a, b) => score(b) - score(a))[0];
}

export function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Extracts Ajax Search Pro instance IDs (e.g. 1 for VF, 2 for VOSTFR) from a Madara homepage.
 */
export function extractAjaxSearchProIds(html: string): string[] {
  const ids = new Set<string>();
  const regex = /\bajaxsearchpro(\d+)_\d+/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    if (m[1]) ids.add(m[1]);
  }
  const dataIdRegex = /class=["'][^"']*asp_main_container[^"']*["'][^>]*\bdata-id=["'](\d+)["']/gi;
  while ((m = dataIdRegex.exec(html)) !== null) {
    if (m[1]) ids.add(m[1]);
  }
  if (ids.size === 0) {
    return ['1', '2'];
  }
  return Array.from(ids).slice(0, 4);
}

/**
 * Parses `wp-admin/admin-ajax.php` (`action=ajaxsearchpro_search`) responses,
 * supporting both HTML blocks (any attribute order) and `!!ASPSTART_DATA!!` JSON payloads.
 */
export function parseAjaxSearchProResponse(raw: string, baseUrl?: string): RawMadaraEntry[] {
  const results: RawMadaraEntry[] = [];
  const seen = new Set<string>();

  const pushEntry = (href: string, title: string, posterRaw?: string) => {
    const cleanTitle = decodeHtmlEntities(title.replace(/<[^>]+>/g, ''));
    const slugMatch = href.match(/\/anime\/([^/?#]+)\/?/i);
    if (!slugMatch || !cleanTitle) return;
    const slug = slugMatch[1].toLowerCase();
    if (seen.has(slug)) return;
    seen.add(slug);
    const posterUrl = posterRaw ? normalizeCandidateUrl(posterRaw, baseUrl) || undefined : undefined;
    results.push({
      slug,
      title: cleanTitle,
      path: `/anime/${slug}/`,
      posterUrl,
    });
  };

  // 1. Check JSON wrapper `!!ASPSTART_DATA!!...!!ASPEND_DATA!!`
  const dataBlock = raw.match(/!!ASPSTART_DATA!!([\s\S]*?)!!ASPEND_DATA!!/);
  if (dataBlock) {
    try {
      const parsed = JSON.parse(dataBlock[1]) as {
        results?: Array<{ link?: string; title?: string; image?: string }>;
      };
      for (const item of parsed.results || []) {
        if (item.link && item.title) {
          pushEntry(item.link, item.title, item.image);
        }
      }
    } catch {
      // Fallback to HTML parsing below
    }
  }

  // 2. Scan result cards `<div class="item">` / `<div class="asp_r_...">` so we can pair <img> + <a href>
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRegex.exec(raw)) !== null) {
    const attrs = m[1];
    const inner = m[2];
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const href = decodeHtmlEntities(hrefMatch[1]);
    if (!/\/anime\/[^/?#]+/i.test(href)) continue;

    // Prefer anchors marked as asp_res_url, or anchors containing visible title text
    const isAspLink = /\basp_res_url\b/i.test(attrs);
    const textOnly = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''));
    if (!isAspLink && !textOnly) continue;

    // Look slightly backward in HTML snippet for nearby thumbnail <img>
    const windowStart = Math.max(0, m.index - 450);
    const snippet = raw.slice(windowStart, m.index + m[0].length);
    const imgMatch =
      snippet.match(/<img[^>]*\bdata-src=["']([^"']+)["']/i)?.[1] ||
      snippet.match(/<img[^>]*\bsrc=["']([^"']+)["']/i)?.[1] ||
      snippet.match(/background-image\s*:\s*url\(['"]?([^'")]+)['"]?\)/i)?.[1];

    pushEntry(href, textOnly || inner, imgMatch);
  }

  return results;
}

/**
 * Fallback parser for WordPress Madara `/?s=...&post_type=wp-manga` or `wp-manga-search-manga` JSON/HTML.
 */
export function parseMadaraSearchHtml(raw: string, baseUrl?: string): RawMadaraEntry[] {
  const results: RawMadaraEntry[] = [];
  const seen = new Set<string>();

  // Handle JSON responses from `wp-manga-search-manga`
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const json = JSON.parse(trimmed) as {
        success?: boolean;
        data?: Array<{ url?: string; title?: string }>;
      };
      for (const item of json.data || []) {
        if (!item.url || !item.title) continue;
        const slugMatch = item.url.match(/\/anime\/([^/?#]+)\/?/i);
        if (!slugMatch) continue;
        const slug = slugMatch[1].toLowerCase();
        if (seen.has(slug)) continue;
        seen.add(slug);
        results.push({ slug, title: decodeHtmlEntities(item.title), path: `/anime/${slug}/` });
      }
      if (results.length > 0) return results;
    } catch {
      // Continue with HTML parsing
    }
  }

  return parseAjaxSearchProResponse(raw, baseUrl);
}

function filterFullEpisodeClips<T extends MyTvMetaVideo & { url: string }>(valid: T[]): T[] {
  const knownDurations = valid
    .map((v) => v.durationSec)
    .filter((d): d is number => typeof d === 'number' && d > 0);
  const maxDuration = knownDurations.length > 0 ? Math.max(...knownDurations) : 0;

  if (maxDuration >= 900) {
    const minKeep = Math.max(120, Math.round(maxDuration * 0.7));
    const full = valid.filter((v) => (v.durationSec ?? maxDuration) >= minKeep);
    if (full.length > 0) return full;
  }

  const nonPreRoll = valid.filter((v) => (v.durationSec ?? 600) >= 60);
  return nonPreRoll.length > 0 ? nonPreRoll : valid;
}

/**
 * Selects the best MP4 video stream from a myTV/Mail.ru `/+/video/meta/<id>` payload,
 * ignoring short pre-roll ad clips and partial ~13-min splits when a full episode stream exists.
 */
export function pickMainMyTvVideoUrl(videos: MyTvMetaVideo[]): {
  url: string;
  quality: string;
  durationSec?: number;
} | null {
  const valid = videos.filter(
    (v): v is Required<Pick<MyTvMetaVideo, 'url'>> & MyTvMetaVideo =>
      typeof v.url === 'string' && isSafePublicHttpUrl(v.url)
  );
  if (valid.length === 0) return null;

  const pool = filterFullEpisodeClips(valid);

  const qualityRank = (key?: string): number => {
    const k = (key || '').toLowerCase();
    if (k.includes('1080')) return 4;
    if (k.includes('720')) return 3;
    if (k.includes('480')) return 2;
    if (k.includes('360')) return 1;
    return 2;
  };

  const sorted = [...pool].sort(
    (a, b) =>
      qualityRank(b.key) - qualityRank(a.key) ||
      (b.durationSec ?? 0) - (a.durationSec ?? 0)
  );
  const top = sorted[0];
  return {
    url: top.url,
    quality: top.key ? top.key.toUpperCase() : '720P',
    durationSec: top.durationSec,
  };
}

/**
 * Extracts all unique quality variants (1080P, 720P, 480P, 360P) from myTV meta videos,
 * sorted from highest to lowest quality while ignoring short pre-roll ads and truncated splits.
 */
export function extractMyTvQualityOptions(
  videos: MyTvMetaVideo[]
): Array<{ quality: string; url: string }> {
  const valid = videos.filter(
    (v): v is Required<Pick<MyTvMetaVideo, 'url'>> & MyTvMetaVideo =>
      typeof v.url === 'string' && isSafePublicHttpUrl(v.url)
  );
  if (valid.length === 0) return [];

  const pool = filterFullEpisodeClips(valid);

  const normalizeQuality = (key?: string): string => {
    const k = (key || '').toLowerCase();
    if (k.includes('1080')) return '1080P';
    if (k.includes('720')) return '720P';
    if (k.includes('480')) return '480P';
    if (k.includes('360')) return '360P';
    return key ? key.toUpperCase() : '720P';
  };

  const rank = (q: string): number => {
    if (q === '1080P') return 4;
    if (q === '720P') return 3;
    if (q === '480P') return 2;
    if (q === '360P') return 1;
    return 0;
  };

  const byQuality = new Map<string, string>();
  for (const item of pool) {
    const q = normalizeQuality(item.key);
    if (!byQuality.has(q)) {
      byQuality.set(q, item.url);
    }
  }

  return Array.from(byQuality.entries())
    .sort((a, b) => rank(b[0]) - rank(a[0]))
    .map(([quality, url]) => ({ quality, url }));
}

export function slugifyAnimeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/×/g, 'x')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const TMDB_GENRE_FR: Record<number, string> = {
  16: 'Animation',
  10759: 'Action',
  10765: 'Fantastique',
  18: 'Drame',
  35: 'Comédie',
  9648: 'Mystère',
  10751: 'Aventure',
  80: 'Thriller',
  99: 'Sport',
  10768: 'Seinen',
  37: 'Aventure',
  10749: 'Romance',
  27: 'Horreur',
  878: 'Science-Fiction',
  53: 'Thriller',
  14: 'Fantastique',
};

export interface MappedTmdbAnimeSeed {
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
  tmdbId: number;
}

export function mapTmdbTvResultToSeries(record: Record<string, unknown>): MappedTmdbAnimeSeed | null {
  const idNum = typeof record.id === 'number' ? record.id : 0;
  const rawName = typeof record.name === 'string' ? record.name.trim() : '';
  const origName = typeof record.original_name === 'string' ? record.original_name.trim() : '';
  const posterPath = typeof record.poster_path === 'string' ? record.poster_path : '';
  if (!idNum || !rawName || !posterPath) return null;

  const slug = slugifyAnimeTitle(rawName) || slugifyAnimeTitle(origName) || `anime-${idNum}`;
  const backdropPath = typeof record.backdrop_path === 'string' ? record.backdrop_path : '';
  const firstAir = typeof record.first_air_date === 'string' ? record.first_air_date : '';
  const parsedYear = Number.parseInt(firstAir.slice(0, 4), 10);
  const year = Number.isFinite(parsedYear) && parsedYear > 1950 ? parsedYear : new Date().getFullYear();
  const voteRaw = typeof record.vote_average === 'number' ? record.vote_average : 7.8;
  const rating = voteRaw > 0 ? Number(voteRaw.toFixed(1)) : 7.8;
  const overview =
    typeof record.overview === 'string' && record.overview.trim().length > 10
      ? record.overview.trim()
      : 'Série animée disponible dans le catalogue.';

  const genreIds = Array.isArray(record.genre_ids)
    ? (record.genre_ids as unknown[]).filter((g): g is number => typeof g === 'number')
    : [];
  const genres = genreIds
    .map((gid) => TMDB_GENRE_FR[gid])
    .filter((label): label is string => Boolean(label));

  if (genreIds.includes(10765) && !genres.includes('Science-Fiction')) {
    genres.push('Science-Fiction');
  }
  if (genreIds.includes(10759) && !genres.includes('Aventure')) {
    genres.push('Aventure');
  }
  if (!genres.includes('Shōnen') && genres.includes('Action')) {
    genres.push('Shōnen');
  }

  const textHint = normalizeSearchText(`${rawName} ${origName} ${overview}`);
  if (/(isekai|reincarne|autre monde|monde parallele|teleporte)/.test(textHint)) {
    genres.push('Isekai');
  }
  if (/(amour|lycee|romance|sentiments|coeur)/.test(textHint) && genres.includes('Comédie')) {
    genres.push('Romance');
  }
  if (/(quotidien|slice of life|ecole|famille|cafe)/.test(textHint)) {
    genres.push('Slice of Life');
  }
  if (/(demon|monstre|horreur|vampire|zombie|malediction|sang)/.test(textHint)) {
    genres.push('Surnaturel');
  }
  if (/(basket|volley|football|tennis|boxe|tournoi|equipe|sport)/.test(textHint)) {
    genres.push('Sport');
  }
  if (genres.length === 0) genres.push('Animation');

  return {
    id: slug,
    slug,
    title: rawName,
    originalTitle: origName || undefined,
    synopsis: overview,
    year,
    rating,
    genres: Array.from(new Set(genres)).slice(0, 4),
    posterUrl: `https://image.tmdb.org/t/p/w500${posterPath}`,
    backdropUrl: backdropPath
      ? `https://image.tmdb.org/t/p/w1280${backdropPath}`
      : `https://image.tmdb.org/t/p/w780${posterPath}`,
    tmdbId: idNum,
  };
}

/**
 * Validates external http/https URLs and blocks loopback, link-local metadata,
 * and private RFC1918 IPv4/IPv6 ranges (SSRF protection).
 */
export function isSafePublicHttpUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;

  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }

  // IPv4 private/reserved blocks
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map((n) => Number.parseInt(n, 10));
    if (octets.some((o) => o < 0 || o > 255)) return false;
    const [a, b] = octets;
    if (a === 10) return false;
    if (a === 127) return false;
    if (a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }

  // IPv6 unique local / link-local
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return false;
  }

  return true;
}

export function clampAdSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return 15;
  if (seconds <= 0) return 0;
  return Math.min(30, Math.max(15, Math.round(seconds)));
}

export function formatEpisodeLabel(num: number): string {
  return `Épisode ${String(num).padStart(2, '0')}`;
}

const ANILIST_GENRE_FR: Record<string, string> = {
  Action: 'Action',
  Adventure: 'Aventure',
  Comedy: 'Comédie',
  Drama: 'Drame',
  Ecchi: 'Ecchi',
  Fantasy: 'Fantastique',
  Horror: 'Horreur',
  MahouShoujo: 'Magie',
  Mecha: 'Science-Fiction',
  Music: 'Musique',
  Mystery: 'Mystère',
  Psychological: 'Thriller',
  Romance: 'Romance',
  'Sci-Fi': 'Science-Fiction',
  'Slice of Life': 'Slice of Life',
  Sports: 'Sport',
  Supernatural: 'Surnaturel',
  Thriller: 'Thriller',
};

export function hasLatinLetters(value?: string): boolean {
  return Boolean(value && /[A-Za-zÀ-ÖØ-öø-ÿ0-9]{2,}/.test(value));
}

export function mapAniListMediaToSeries(
  media: Record<string, unknown>
): MappedTmdbAnimeSeed | null {
  const idNum = typeof media.id === 'number' ? media.id : 0;
  const titleObj =
    media.title && typeof media.title === 'object'
      ? (media.title as Record<string, unknown>)
      : {};
  const romaji = typeof titleObj.romaji === 'string' ? titleObj.romaji.trim() : '';
  const english = typeof titleObj.english === 'string' ? titleObj.english.trim() : '';
  const nativeTitle = typeof titleObj.native === 'string' ? titleObj.native.trim() : '';

  const displayTitle = english || romaji || nativeTitle;
  const coverObj =
    media.coverImage && typeof media.coverImage === 'object'
      ? (media.coverImage as Record<string, unknown>)
      : {};
  const posterUrl =
    (typeof coverObj.extraLarge === 'string' && coverObj.extraLarge.trim()) ||
    (typeof coverObj.large === 'string' && coverObj.large.trim()) ||
    '';
  if (!idNum || !displayTitle || !posterUrl || !isSafePublicHttpUrl(posterUrl)) return null;

  const bannerRaw = typeof media.bannerImage === 'string' ? media.bannerImage.trim() : '';
  const backdropUrl =
    bannerRaw && isSafePublicHttpUrl(bannerRaw) ? bannerRaw : posterUrl;

  const slug =
    slugifyAnimeTitle(romaji) || slugifyAnimeTitle(displayTitle) || `anime-${idNum}`;
  const startDate =
    media.startDate && typeof media.startDate === 'object'
      ? (media.startDate as Record<string, unknown>)
      : {};
  const yearRaw = typeof startDate.year === 'number' ? startDate.year : 0;
  const year = yearRaw > 1950 ? yearRaw : new Date().getFullYear();

  const avgScore = typeof media.averageScore === 'number' ? media.averageScore : 0;
  const rating = avgScore > 0 ? Number((avgScore / 10).toFixed(1)) : 8.0;

  const rawDesc = typeof media.description === 'string' ? media.description : '';
  const cleanDesc = rawDesc
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const synopsis =
    cleanDesc.length > 15 ? cleanDesc : 'Série animée japonaise synchronisée.';

  const rawGenres = Array.isArray(media.genres)
    ? (media.genres as unknown[]).filter((g): g is string => typeof g === 'string')
    : [];
  const genres = rawGenres
    .map((g) => ANILIST_GENRE_FR[g] || g)
    .filter(Boolean);
  if (genres.length === 0) genres.push('Animation');

  const originalTitle =
    romaji && romaji.toLowerCase() !== displayTitle.toLowerCase()
      ? romaji
      : nativeTitle || undefined;

  return {
    id: slug,
    slug,
    title: displayTitle,
    originalTitle,
    synopsis,
    year,
    rating,
    genres: Array.from(new Set(genres)).slice(0, 4),
    posterUrl,
    backdropUrl,
    tmdbId: idNum,
  };
}

export function hasJapaneseChars(value?: string): boolean {
  return Boolean(value && /[\u3040-\u30ff\u4e00-\u9faf\uFF66-\uFF9F]/.test(value));
}

/**
 * Strips Japanese brackets, trailing language/quality tags, and normalizes punctuation
 * (`×` -> `x`, `n°`/`No.` -> `no`) for resilient cross-source title comparison.
 */
function stripTitleDecorations(raw: string): string {
  return raw
    .replace(/[’`]/g, "'")
    .replace(/[【】「」『』\[\]]/g, ' ')
    .replace(/\((?:tv|ona|oav|special|saison\s*\d+|season\s*\d+|20\d{2}|19\d{2}|vf|vostfr)\)/gi, ' ')
    .replace(/\[(?:vf|vostfr|hd|4k)\]/gi, ' ')
    .replace(/×/g, 'x')
    .replace(/\bn°\s*/gi, 'no ')
    .replace(/\bno\.\s*/gi, 'no ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Produces a zero-space alphanumeric key (`[a-z0-9]` only) so spacing differences
 * like "DanDaDan" vs "Dan Da Dan", "Dr. Stone" vs "Dr Stone", "Re:Zero" vs "Re Zero",
 * and "Kaiju No. 8" vs "Kaiju No 8" collapse to an identical comparison key.
 */
export function compactSearchKey(input: string): string {
  const clean = stripTitleDecorations(input)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return clean.replace(/[^a-z0-9]/g, '');
}

function foldRomajiVowels(compactKey: string): string {
  return compactKey
    .replace(/uu+/g, 'u')
    .replace(/ou+/g, 'o')
    .replace(/oo+/g, 'o');
}

function normalizeJapaneseForMatch(input: string): string {
  return input
    .replace(/[【】「」『』（）()［］\[\]\s　・･：:！!？?～〜\-—–]/g, '')
    .toLowerCase();
}

/**
 * Expands spacing, CamelCase, punctuation, and Romaji variations of a Latin anime title
 * so sources indexing "Dandadan" match TMDB "Dan Da Dan" (and vice versa).
 */
export function expandSpacingAndPunctuationVariants(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (val: string) => {
    const clean = val.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };

  const base = raw
    .replace(/[’`]/g, "'")
    .replace(/[【】「」『』]/g, ' ')
    .replace(/\[(?:vf|vostfr|hd|4k)\]/gi, ' ')
    .replace(/\((?:tv|ona|oav|special|saison\s*\d+|season\s*\d+|20\d{2}|19\d{2}|vf|vostfr)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return out;

  add(base);

  // CamelCase split: "DanDaDan" -> "Dan Da Dan", "KonoSuba" -> "Kono Suba"
  const camelSplit = base.replace(/([a-z\u00e0-\u00ff])([A-Z\u00c0-\u00dd])/g, '$1 $2');
  add(camelSplit);

  // Symbol normalization: "Spy × Family" -> "Spy x Family" AND "Spy Family"; "Kaiju n°8" -> "Kaiju No 8" AND "Kaiju 8"
  const xAsX = base.replace(/×/g, ' x ').replace(/\bn°\s*/gi, 'No ').replace(/\bno\.\s*/gi, 'No ');
  const xAsSpace = base
    .replace(/×/g, ' ')
    .replace(/\bn°\s*/gi, ' ')
    .replace(/\bno\.\s*/gi, ' ')
    .replace(/\bno\s+(\d+)\b/gi, '$1');
  add(xAsX);
  add(xAsSpace);

  // Punctuation -> spaces ("Dr. Stone" -> "Dr Stone", "Re:Zero" -> "Re Zero", "One-Punch Man" -> "One Punch Man")
  const punctToSpace = xAsX.replace(/[-.:;!?/\\'"~]+/g, ' ');
  add(punctToSpace);

  // Hyphen/colon/dot collapsed without spaces ("Re:Zero" -> "ReZero", "Dr. Stone" -> "DrStone", "One-Punch" -> "OnePunch")
  const punctCollapsed = xAsX.replace(/\b([A-Za-z0-9]{1,5})[-.:']([A-Za-z0-9]{2,})/g, '$1$2');
  add(punctCollapsed);
  add(base.replace(/([A-Za-z0-9]+)\.\s+([A-Za-z0-9]+)/g, '$1$2'));

  // Space-collapsed form for short titles (2..4 words like "Dan Da Dan" -> "Dandadan", "Kono Suba" -> "Konosuba")
  const asciiWords = punctToSpace
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/\s+/)
    .filter((w) => w.length >= 1);
  if (asciiWords.length >= 2 && asciiWords.length <= 4) {
    const hasShortSyllable = asciiWords.some((w) => w.length <= 3);
    const totalLen = asciiWords.join('').length;
    if (hasShortSyllable && totalLen >= 5 && totalLen <= 22) {
      add(asciiWords.join(''));
    }
    // Pairwise adjacent merge for 2-3 word titles (e.g. "Re Zero Kara" -> "ReZero Kara")
    if (asciiWords.length >= 3 && asciiWords[0].length <= 3) {
      add(`${asciiWords[0]}${asciiWords[1]} ${asciiWords.slice(2).join(' ')}`);
    }
  }

  // Doubled-vowel Romaji relaxation ("Haikyuu" -> "Haikyu", "Sousou no Frieren" -> "Soso no Frieren")
  if (/(?:uu|ou|oo)/i.test(punctToSpace)) {
    add(
      punctToSpace
        .replace(/uu/gi, 'u')
        .replace(/ou/gi, 'o')
        .replace(/oo/gi, 'o')
    );
  }

  return out;
}

/**
 * Generates deduplicated slug candidates from slug, display title, original/romaji title, and aliases.
 */
export function buildSlugCandidates(series: {
  slug: string;
  title: string;
  originalTitle?: string;
  aliases?: string[];
}): string[] {
  const seen = new Set<string>();
  const addSlug = (rawSlug: string) => {
    const clean = rawSlug.replace(/-(?:vf|vostfr)$/, '').replace(/^-+|-+$/g, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
    }
    const noArticle = clean.replace(/^(?:l|le|la|les|the)-/, '');
    if (noArticle && noArticle.length >= 3 && !seen.has(noArticle)) {
      seen.add(noArticle);
    }
  };

  const add = (raw?: string) => {
    if (!raw || !hasLatinLetters(raw)) return;
    const expanded = expandSpacingAndPunctuationVariants(raw);
    for (const form of expanded) {
      for (const candidateRaw of [form, form.replace(/'/g, '-'), form.replace(/'/g, '')]) {
        const clean = slugifyAnimeTitle(candidateRaw);
        if (clean) addSlug(clean);
        if (/(?:uu|ou|oo)/.test(clean)) {
          addSlug(clean.replace(/uu+/g, 'u').replace(/ou+/g, 'o').replace(/oo+/g, 'o'));
        }
      }
    }
    const compact = compactSearchKey(raw);
    if (compact.length >= 4 && compact.length <= 28) {
      addSlug(compact);
    }
  };

  add(series.slug);
  add(series.title);
  add(series.originalTitle);
  for (const alias of series.aliases || []) {
    add(alias);
  }

  for (const text of [series.title, series.originalTitle, ...(series.aliases || [])]) {
    if (!text || !hasLatinLetters(text)) continue;
    const colonParts = text.split(/\s*[:–—]\s*|\s+-\s+/);
    if (colonParts.length > 1) {
      for (const part of colonParts) {
        if (part.trim().length >= 3) add(part.trim());
      }
    }
    const noSeason = text
      .replace(/\b(?:saison|season|part|partie|cour)\s*\d+\b/gi, '')
      .trim();
    if (noSeason && noSeason.length >= 3) add(noSeason);
  }

  return Array.from(seen);
}

/**
 * Builds ordered search queries for streaming sources, covering Latin/Romaji spacing & punctuation
 * permutations as well as trailing native Japanese titles (`originalTitle` / Kanji/Kana aliases).
 */
export function buildSearchQueryVariants(series: {
  slug?: string;
  title: string;
  originalTitle?: string;
  aliases?: string[];
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const japaneseFallbacks: string[] = [];
  const seenJapanese = new Set<string>();

  const pushLatin = (raw?: string) => {
    if (!raw) return;
    const cleaned = raw
      .replace(/[’`]/g, "'")
      .replace(/[【】「」『』]/g, ' ')
      .replace(/\[(?:vf|vostfr|hd|4k)\]/gi, ' ')
      .replace(/\((?:tv|ona|oav|special|saison\s*\d+|season\s*\d+|20\d{2}|19\d{2}|vf|vostfr)\)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 2 || !hasLatinLetters(cleaned)) return;
    const key = normalizeSearchText(cleaned);
    if (!key || key.length < 2 || seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };

  const pushJapanese = (raw?: string) => {
    if (!raw || !hasJapaneseChars(raw)) return;
    const cleaned = raw
      .replace(/[【】「」『』\[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 2) return;
    const norm = normalizeJapaneseForMatch(cleaned);
    if (!norm || seenJapanese.has(norm)) return;
    seenJapanese.add(norm);
    japaneseFallbacks.push(cleaned);
  };

  // 1. Primary Latin title & Romaji/English aliases (plus spacing & punctuation variants)
  const rawInputs = [series.title, series.originalTitle, ...(series.aliases || [])];
  for (const raw of rawInputs) {
    if (!raw) continue;
    if (hasJapaneseChars(raw)) pushJapanese(raw);
    if (hasLatinLetters(raw)) pushLatin(raw);
  }

  for (const raw of rawInputs) {
    if (!raw || !hasLatinLetters(raw)) continue;
    for (const variant of expandSpacingAndPunctuationVariants(raw)) {
      pushLatin(variant);
    }
  }

  // 2. Subtitle splits (both before ":" and meaningful after ":"), season/article removal
  for (const text of rawInputs) {
    if (!text) continue;
    if (hasJapaneseChars(text)) {
      const jpParts = text.split(/\s*[:：–—]\s*|\s+-\s+/);
      if (jpParts.length > 1) {
        for (const p of jpParts) pushJapanese(p);
      }
    }
    if (!hasLatinLetters(text)) continue;

    const parts = text.split(/\s*[:–—]\s*|\s+-\s+/);
    if (parts.length > 1) {
      for (const part of parts) {
        if (part.trim().length >= 3) {
          for (const variant of expandSpacingAndPunctuationVariants(part.trim())) {
            pushLatin(variant);
          }
        }
      }
    }
    const noSeason = text
      .replace(/\b(?:saison|season|part|partie|cour)\s*\d+\b/gi, ' ')
      .trim();
    if (noSeason.length >= 3) pushLatin(noSeason);

    const noArticle = noSeason.replace(/^(?:l'|le\s+|la\s+|les\s+|the\s+)/i, '').trim();
    if (noArticle.length >= 3) pushLatin(noArticle);

    const asciiClean = normalizeSearchText(noArticle)
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (asciiClean.length >= 3) pushLatin(asciiClean);
  }

  // 3. Compact core prefix (first 3 significant words) & slug fallback
  const baseWords = normalizeSearchText(series.title)
    .replace(/^(?:l'|le\s+|la\s+|les\s+|the\s+)/i, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
  if (baseWords.length >= 4) {
    pushLatin(baseWords.slice(0, 3).join(' '));
  }
  if (series.slug) {
    pushLatin(series.slug.replace(/-/g, ' '));
  }

  // 4. Native Japanese titles as fallbacks after Latin/Romaji variants
  for (const jp of japaneseFallbacks) {
    out.push(jp);
  }

  return out;
}

/**
 * Picks the best matching search result entry for a series by comparing slug, compact spacing-free
 * alphanumeric keys, Japanese Kanji/Kana titles, Romaji vowel relaxations, and word overlap.
 */
export function findBestCatalogMatch(
  entries: RawMadaraEntry[],
  series: { slug: string; title: string; originalTitle?: string; aliases?: string[] },
  options?: { minScore?: number }
): RawMadaraEntry | null {
  if (entries.length === 0) return null;
  const candidateSlugs = new Set(buildSlugCandidates(series));
  const rawAll = [series.title, series.originalTitle, ...(series.aliases || [])].filter(
    (v): v is string => Boolean(v && v.trim().length >= 2)
  );
  const rawTargets = rawAll.filter((v) => hasLatinLetters(v));
  const targetJapaneseTexts = Array.from(
    new Set(
      rawAll
        .filter((v) => hasJapaneseChars(v))
        .flatMap((v) => {
          const full = normalizeJapaneseForMatch(v);
          const parts = v.split(/\s*[:：–—]\s*|\s+-\s+/).map(normalizeJapaneseForMatch);
          return [full, ...parts].filter((s) => s.length >= 2);
        })
    )
  );

  const targetTitles = Array.from(
    new Set(
      rawTargets.flatMap((v) => {
        const variants = expandSpacingAndPunctuationVariants(v);
        const expanded: string[] = [];
        for (const form of variants) {
          const cleaned = normalizeSearchText(cleanAnimeTitle(form));
          const noArticle = cleaned.replace(/^(?:l'|l\s+|le\s+|la\s+|les\s+|the\s+)/, '').trim();
          const parts = form
            .split(/\s*[:–—]\s*|\s+-\s+/)
            .map((p) => normalizeSearchText(cleanAnimeTitle(p)));
          expanded.push(cleaned, noArticle, ...parts);
        }
        return expanded.filter((t) => t.length >= 2);
      })
    )
  );

  const targetCompactKeys = Array.from(
    new Set(
      [series.slug, ...rawTargets, ...targetTitles]
        .map((s) => compactSearchKey(s))
        .filter((k) => k.length >= 3)
    )
  );
  const targetVowelFoldedKeys = Array.from(
    new Set(targetCompactKeys.map(foldRomajiVowels))
  );

  const romanNumeralMap: Record<string, string> = {
    ii: '2',
    iii: '3',
    iv: '4',
    v: '5',
    vi: '6',
  };
  const tokenize = (s: string) =>
    normalizeSearchText(stripTitleDecorations(s))
      .split(/[^a-z0-9]+/)
      .map((w) => romanNumeralMap[w] || w)
      .filter((w) => w.length >= 1 && (w.length >= 2 || /^\d+$/.test(w)));

  let best: RawMadaraEntry | null = null;
  let bestScore = -1;

  for (const entry of entries) {
    const { baseSlug } = normalizeSourceSlug(entry.slug);
    const cleanedEntryRaw = cleanAnimeTitle(stripTitleDecorations(entry.title));
    const entryTitle = normalizeSearchText(cleanedEntryRaw);
    const entryNoArticle = entryTitle.replace(/^(?:l'|l\s+|le\s+|la\s+|les\s+|the\s+)/, '').trim();
    const entryCompact = compactSearchKey(cleanedEntryRaw || entry.slug);
    const entrySlugCompact = compactSearchKey(baseSlug);
    const entryVowelCompact = foldRomajiVowels(entryCompact);
    const entryJapanese = hasJapaneseChars(entry.title)
      ? normalizeJapaneseForMatch(entry.title)
      : '';

    let score = 0;

    if (candidateSlugs.has(baseSlug)) score += 100;
    if (
      (entrySlugCompact && targetCompactKeys.includes(entrySlugCompact)) ||
      (entryCompact && targetCompactKeys.includes(entryCompact))
    ) {
      score = Math.max(score, 95);
    } else if (entryVowelCompact && targetVowelFoldedKeys.includes(entryVowelCompact)) {
      score = Math.max(score, 85);
    } else if (
      entryCompact.length >= 5 &&
      targetCompactKeys.some(
        (tk) => tk.length >= 5 && (entryCompact.includes(tk) || tk.includes(entryCompact))
      )
    ) {
      score = Math.max(score, 55);
    }

    if (entryJapanese && targetJapaneseTexts.length > 0) {
      if (targetJapaneseTexts.includes(entryJapanese)) {
        score = Math.max(score, 95);
      } else if (
        targetJapaneseTexts.some(
          (jp) => jp.length >= 2 && (entryJapanese.includes(jp) || jp.includes(entryJapanese))
        )
      ) {
        score = Math.max(score, 70);
      }
    }

    if (targetTitles.some((t) => t === entryTitle || t === entryNoArticle)) score += 90;
    if (
      targetTitles.some(
        (t) =>
          t.length >= 4 &&
          (entryTitle.includes(t) ||
            t.includes(entryTitle) ||
            entryNoArticle.includes(t) ||
            t.includes(entryNoArticle))
      )
    ) {
      score += 45;
    }

    const entryWords = new Set(tokenize(cleanedEntryRaw));
    for (const target of targetTitles) {
      const targetWords = tokenize(target);
      if (targetWords.length === 0 || entryWords.size === 0) continue;
      let overlap = 0;
      for (const w of targetWords) {
        if (entryWords.has(w)) overlap++;
      }
      const ratio = overlap / Math.max(targetWords.length, entryWords.size);
      const recallRatio = overlap / targetWords.length;
      const wordScore = Math.max(Math.round(ratio * 70), Math.round(recallRatio * 55));
      if (wordScore > score) score = wordScore;
    }

    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  const threshold = options?.minScore ?? 25;
  if (bestScore >= threshold) return best;
  return options?.minScore !== undefined ? null : entries[0];
}

export interface EqualSourceCandidate {
  source: 'source1' | 'source2' | 'source3';
  sourceStatus: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  nativeHeight?: number;
  quality?: string;
  qualitiesCount?: number;
  durationSec?: number;
  hostsCount?: number;
}

/**
 * Compares Source 1, Source 2, and Source 3 live resolutions on strictly equal footing:
 * direct media (MP4 > HLS > VIDEO) > EMBED, full duration > truncated, higher resolution > lower.
 */
export function selectBestSourceResolution<T extends EqualSourceCandidate>(
  candidates: T[]
): T | null {
  const usable = candidates.filter(
    (c) => c.sourceStatus === 'live_mp4' || c.sourceStatus === 'live_embed'
  );
  if (usable.length === 0) return candidates[0] || null;

  const hasFullLength = usable.some((c) => (c.durationSec || 0) >= 950);

  const score = (c: T): number => {
    const statusScore = c.sourceStatus === 'live_mp4' ? 2000 : 500;
    const formatScore =
      c.format === 'MP4'
        ? 400
        : c.format === 'HLS'
        ? 300
        : c.format === 'VIDEO'
        ? 250
        : 50;
    const height = c.nativeHeight || qualityLabelToHeight(c.quality || '') || 0;
    const resScore = Math.min(300, Math.round(height / 10));
    const multiScore = Math.min(40, (c.qualitiesCount || 1) * 10);
    const hostsScore = Math.min(20, (c.hostsCount || 0) * 3);
    let durationScore = 0;
    if (typeof c.durationSec === 'number' && c.durationSec > 0) {
      if (c.durationSec >= 950) durationScore = 80;
      else if (hasFullLength && c.durationSec < 950) durationScore = -600;
    }
    return statusScore + formatScore + resScore + multiScore + hostsScore + durationScore;
  };

  return [...usable].sort((a, b) => score(b) - score(a))[0];
}
