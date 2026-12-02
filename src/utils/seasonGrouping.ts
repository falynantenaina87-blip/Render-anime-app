import type { AnimeSeasonEntry, AnimeSeries } from '../types/stream.ts';
import { cleanAnimeTitle, normalizeSearchText, slugifyAnimeTitle } from './source1Parser.ts';

export interface ParsedSeasonInfo {
  baseTitle: string;
  baseSlug: string;
  seasonNumber: number;
  seasonLabel: string;
  hasExplicitSeasonMarker: boolean;
}

const ROMAN_MAP: Record<string, number> = {
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
};

const PRESERVED_TRAILING_NUMBER_SLUGS = new Set([
  'mob-psycho-100',
  'steins-gate-0',
  '86',
  '91-days',
  'persona-5',
  'persona-4',
  'initial-d',
]);

function stripTrailingSeparators(text: string): string {
  return text.replace(/[\s:\-–—]+$/g, '').trim();
}

export function parseSeasonFromTitleAndSlug(
  rawTitle: string,
  rawSlug = ''
): ParsedSeasonInfo {
  const cleanedTitle = cleanAnimeTitle(rawTitle || '').replace(/\s+/g, ' ').trim();
  const cleanSlug = rawSlug
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/-(?:vf|vostfr)$/i, '');

  let baseTitle = cleanedTitle;
  let seasonNumber = 1;
  let hasExplicitSeasonMarker = false;

  const explicitPatterns: Array<{
    regex: RegExp;
    extractSeason: (m: RegExpMatchArray) => number;
  }> = [
    {
      regex: /(?:[\s:\-–—]+)(?:the\s+)?final\s+season(?:\s*(?:part|partie|cour)\s*(\d{1,2}))?$/i,
      extractSeason: (m) => (m[1] ? Math.max(4, Number.parseInt(m[1], 10)) : 4),
    },
    {
      regex: /(?:[\s:\-–—]+)(?:saison|season)\s*finale?(?:\s*(?:part|partie|cour)\s*(\d{1,2}))?$/i,
      extractSeason: (m) => (m[1] ? Math.max(4, Number.parseInt(m[1], 10)) : 4),
    },
    {
      regex: /(?:[\s:\-–—]+)(\d{1,2})(?:st|nd|rd|th|e|er|eme|ème)\s+(?:season|saison)(?:\s*(?:part|partie|cour)\s*(\d{1,2}))?$/i,
      extractSeason: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /(?:[\s:\-–—]+)(?:saison|season)\s*(\d{1,2})(?:\s*(?:part|partie|cour)\s*(\d{1,2}))?$/i,
      extractSeason: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /(?:[\s:\-–—]+)s0?(\d{1,2})$/i,
      extractSeason: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /(?:[\s:\-–—]+)(?:part|partie|cour)\s*(\d{1,2})$/i,
      extractSeason: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /\s+r(\d{1,2})$/i,
      extractSeason: (m) => Number.parseInt(m[1], 10) || 2,
    },
    {
      regex: /\s+(II|III|IV|V|VI)$/i,
      extractSeason: (m) => ROMAN_MAP[m[1].toLowerCase()] || 2,
    },
  ];

  for (const pat of explicitPatterns) {
    const match = baseTitle.match(pat.regex);
    if (match && typeof match.index === 'number') {
      const candidateBase = stripTrailingSeparators(baseTitle.slice(0, match.index));
      if (candidateBase.length >= 2) {
        baseTitle = candidateBase;
        seasonNumber = Math.max(1, pat.extractSeason(match));
        hasExplicitSeasonMarker = true;
        break;
      }
    }
  }

  // Trailing bare integer `2..12` (e.g. "Spy x Family 2", "Jujutsu Kaisen 2")
  if (!hasExplicitSeasonMarker) {
    const bareMatch = baseTitle.match(/^(.+?)\s+(\d{1,2})$/);
    if (bareMatch) {
      const candidateBase = stripTrailingSeparators(bareMatch[1]);
      const num = Number.parseInt(bareMatch[2], 10);
      const slugBase = slugifyAnimeTitle(candidateBase);
      const fullSlug = slugifyAnimeTitle(baseTitle);
      if (
        num >= 2 &&
        num <= 12 &&
        /[a-zA-ZÀ-ÿ]{2,}/.test(candidateBase) &&
        !PRESERVED_TRAILING_NUMBER_SLUGS.has(fullSlug) &&
        !PRESERVED_TRAILING_NUMBER_SLUGS.has(cleanSlug) &&
        slugBase.length >= 2
      ) {
        baseTitle = candidateBase;
        seasonNumber = num;
        hasExplicitSeasonMarker = true;
      }
    }
  }

  // Also inspect slug if title lacked explicit marker (e.g. slug = "spy-x-family-saison-2")
  let baseSlug = cleanSlug || slugifyAnimeTitle(baseTitle);
  const slugPatterns: Array<{ regex: RegExp; extract: (m: RegExpMatchArray) => number }> = [
    {
      regex: /-(?:the-)?final-season(?:-part-?(\d{1,2}))?$/i,
      extract: (m) => (m[1] ? Math.max(4, Number.parseInt(m[1], 10)) : 4),
    },
    {
      regex: /-(?:saison|season)-?(\d{1,2})(?:-part-?\d{1,2})?$/i,
      extract: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /-s0?(\d{1,2})$/i,
      extract: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /-(?:part|partie|cour)-?(\d{1,2})$/i,
      extract: (m) => Number.parseInt(m[1], 10) || 1,
    },
    {
      regex: /-(ii|iii|iv|v|vi)$/i,
      extract: (m) => ROMAN_MAP[m[1].toLowerCase()] || 2,
    },
    {
      regex: /-(\d{1,2})$/,
      extract: (m) => Number.parseInt(m[1], 10) || 1,
    },
  ];

  for (const pat of slugPatterns) {
    if (PRESERVED_TRAILING_NUMBER_SLUGS.has(baseSlug)) break;
    const match = baseSlug.match(pat.regex);
    if (match && typeof match.index === 'number') {
      const candidateSlug = baseSlug.slice(0, match.index);
      const n = pat.extract(match);
      if (pat.regex.source === '-(\\d{1,2})$' && (n < 2 || n > 12)) continue;
      if (candidateSlug.length >= 3) {
        baseSlug = candidateSlug;
        if (!hasExplicitSeasonMarker) {
          seasonNumber = Math.max(1, n);
          hasExplicitSeasonMarker = true;
        }
        break;
      }
    }
  }

  if (!baseSlug) {
    baseSlug = slugifyAnimeTitle(baseTitle) || cleanSlug;
  }

  return {
    baseTitle: baseTitle || rawTitle,
    baseSlug,
    seasonNumber,
    seasonLabel: `Saison ${seasonNumber}`,
    hasExplicitSeasonMarker,
  };
}

function buildGroupKeys(series: AnimeSeries): {
  titleKey: string;
  slugKey: string;
  parsed: ParsedSeasonInfo;
} {
  const parsed = parseSeasonFromTitleAndSlug(series.title, series.slug);
  const titleKey = normalizeSearchText(parsed.baseTitle);
  return {
    titleKey,
    slugKey: parsed.baseSlug,
    parsed,
  };
}

function toSeasonEntries(series: AnimeSeries, parsed: ParsedSeasonInfo): AnimeSeasonEntry[] {
  if (series.seasons && series.seasons.length > 0) {
    return series.seasons;
  }
  return [
    {
      seasonNumber: parsed.seasonNumber,
      label: parsed.seasonLabel,
      slug: series.slug,
      hasVf: series.hasVf,
      hasVostfr: series.hasVostfr,
      vfPath: series.vfPath,
      vostfrPath: series.vostfrPath,
      source2VfPath: series.source2VfPath,
      source2VostfrPath: series.source2VostfrPath,
      source3VfPath: series.source3VfPath,
      source3VostfrPath: series.source3VostfrPath,
      vfEpisodesCount: series.vfEpisodesCount,
      vostfrEpisodesCount: series.vostfrEpisodesCount,
      tmdbId: series.tmdbId,
      year: series.year,
    },
  ];
}

function mergeSeasonList(existing: AnimeSeasonEntry[], incoming: AnimeSeasonEntry[]): AnimeSeasonEntry[] {
  const byNum = new Map<number, AnimeSeasonEntry>();
  for (const s of [...existing, ...incoming]) {
    const prev = byNum.get(s.seasonNumber);
    if (!prev) {
      byNum.set(s.seasonNumber, { ...s });
      continue;
    }
    byNum.set(s.seasonNumber, {
      seasonNumber: prev.seasonNumber,
      label: prev.label || s.label,
      slug: prev.slug || s.slug,
      hasVf: prev.hasVf || s.hasVf,
      hasVostfr: prev.hasVostfr || s.hasVostfr,
      vfPath: prev.vfPath || s.vfPath,
      vostfrPath: prev.vostfrPath || s.vostfrPath,
      source2VfPath: prev.source2VfPath || s.source2VfPath,
      source2VostfrPath: prev.source2VostfrPath || s.source2VostfrPath,
      source3VfPath: prev.source3VfPath || s.source3VfPath,
      source3VostfrPath: prev.source3VostfrPath || s.source3VostfrPath,
      vfEpisodesCount: Math.max(prev.vfEpisodesCount, s.vfEpisodesCount),
      vostfrEpisodesCount: Math.max(prev.vostfrEpisodesCount, s.vostfrEpisodesCount),
      tmdbId: prev.tmdbId || s.tmdbId,
      year: prev.year && s.year ? Math.min(prev.year, s.year) : prev.year || s.year,
    });
  }
  return Array.from(byNum.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
}

/**
 * Groups multi-season entries of the same anime (e.g., "Spy x Family" + "Spy x Family 2" + "Spy x Family Saison 3")
 * into one single AnimeSeries with a `seasons` array so users see one card per anime.
 */
export function groupAnimeSeasons(items: AnimeSeries[]): AnimeSeries[] {
  if (items.length <= 1) return items;

  interface Bucket {
    canonical: AnimeSeries;
    parsed: ParsedSeasonInfo;
    seasons: AnimeSeasonEntry[];
  }

  const buckets: Bucket[] = [];
  const indexByKey = new Map<string, number>();

  for (const item of items) {
    const { titleKey, slugKey, parsed } = buildGroupKeys(item);
    const idKey = item.id.trim().toLowerCase();
    const origParsed = item.originalTitle
      ? parseSeasonFromTitleAndSlug(item.originalTitle, item.slug)
      : null;
    const origTitleKey = origParsed ? normalizeSearchText(origParsed.baseTitle) : '';

    const candidateKeys = [
      titleKey ? `t:${titleKey}` : '',
      slugKey ? `s:${slugKey}` : '',
      idKey && !parsed.hasExplicitSeasonMarker ? `s:${idKey}` : '',
      origTitleKey ? `t:${origTitleKey}` : '',
    ].filter(Boolean);

    let bucketIdx: number | undefined;
    for (const k of candidateKeys) {
      const hit = indexByKey.get(k);
      if (hit !== undefined) {
        bucketIdx = hit;
        break;
      }
    }

    const incomingSeasons = toSeasonEntries(item, parsed);

    if (bucketIdx === undefined) {
      const idx = buckets.length;
      const canonicalCopy: AnimeSeries = {
        ...item,
        title: parsed.hasExplicitSeasonMarker ? parsed.baseTitle : item.title,
      };
      buckets.push({
        canonical: canonicalCopy,
        parsed,
        seasons: mergeSeasonList([], incomingSeasons),
      });
      for (const k of candidateKeys) {
        indexByKey.set(k, idx);
      }
      continue;
    }

    const bucket = buckets[bucketIdx];
    bucket.seasons = mergeSeasonList(bucket.seasons, incomingSeasons);

    // Register any new aliases (e.g., originalTitle) onto the same bucket
    for (const k of candidateKeys) {
      if (!indexByKey.has(k)) indexByKey.set(k, bucketIdx);
    }

    // Prefer Season 1 / Seed / TMDB-backed entry as canonical metadata host
    const incomingIsBetterCanonical =
      (parsed.seasonNumber < bucket.parsed.seasonNumber && !bucket.canonical.isSeed) ||
      (item.isSeed && !bucket.canonical.isSeed) ||
      (!parsed.hasExplicitSeasonMarker &&
        bucket.parsed.hasExplicitSeasonMarker &&
        !bucket.canonical.isSeed);

    const prevCanonical = bucket.canonical;
    const mergedIsAvailable =
      item.isAvailable === true || prevCanonical.isAvailable === true
        ? true
        : item.isAvailable === false && prevCanonical.isAvailable === false
        ? false
        : prevCanonical.isAvailable ?? item.isAvailable;
    const mergedAvailMsg =
      mergedIsAvailable === true
        ? undefined
        : prevCanonical.availabilityMessage || item.availabilityMessage;

    if (incomingIsBetterCanonical) {
      bucket.canonical = {
        ...item,
        title: parsed.hasExplicitSeasonMarker ? parsed.baseTitle : item.title,
        posterUrl: item.posterUrl || prevCanonical.posterUrl,
        backdropUrl: item.backdropUrl || prevCanonical.backdropUrl,
        synopsis:
          item.synopsis && !item.synopsis.startsWith('Série indexée')
            ? item.synopsis
            : prevCanonical.synopsis,
        rating: Math.max(item.rating, prevCanonical.rating),
        year: Math.min(item.year, prevCanonical.year),
        hasVf: item.hasVf || prevCanonical.hasVf,
        hasVostfr: item.hasVostfr || prevCanonical.hasVostfr,
        defaultLang: item.hasVf || prevCanonical.hasVf ? 'VF' : 'VOSTFR',
        vfPath: item.vfPath || prevCanonical.vfPath,
        vostfrPath: item.vostfrPath || prevCanonical.vostfrPath,
        source2VfPath: item.source2VfPath || prevCanonical.source2VfPath,
        source2VostfrPath: item.source2VostfrPath || prevCanonical.source2VostfrPath,
        source3VfPath: item.source3VfPath || prevCanonical.source3VfPath,
        source3VostfrPath: item.source3VostfrPath || prevCanonical.source3VostfrPath,
        isAvailable: mergedIsAvailable,
        availabilityMessage: mergedAvailMsg,
        isCustomAdmin: Boolean(item.isCustomAdmin || prevCanonical.isCustomAdmin),
      };
      bucket.parsed = parsed;
    } else {
      bucket.canonical = {
        ...prevCanonical,
        posterUrl: prevCanonical.posterUrl || item.posterUrl,
        backdropUrl: prevCanonical.backdropUrl || item.backdropUrl,
        rating: Math.max(prevCanonical.rating, item.rating),
        year: Math.min(prevCanonical.year, item.year),
        hasVf: prevCanonical.hasVf || item.hasVf,
        hasVostfr: prevCanonical.hasVostfr || item.hasVostfr,
        defaultLang: prevCanonical.hasVf || item.hasVf ? 'VF' : 'VOSTFR',
        vfPath: prevCanonical.vfPath || item.vfPath,
        vostfrPath: prevCanonical.vostfrPath || item.vostfrPath,
        source2VfPath: prevCanonical.source2VfPath || item.source2VfPath,
        source2VostfrPath: prevCanonical.source2VostfrPath || item.source2VostfrPath,
        source3VfPath: prevCanonical.source3VfPath || item.source3VfPath,
        source3VostfrPath: prevCanonical.source3VostfrPath || item.source3VostfrPath,
        isLatest: prevCanonical.isLatest || item.isLatest,
        isAvailable: mergedIsAvailable,
        availabilityMessage: mergedAvailMsg,
        isCustomAdmin: Boolean(prevCanonical.isCustomAdmin || item.isCustomAdmin),
      };
    }
  }

  return buckets.map(({ canonical, seasons }) => {
    const sortedSeasons = [...seasons].sort((a, b) => a.seasonNumber - b.seasonNumber);
    if (sortedSeasons.length <= 1) {
      return {
        ...canonical,
        seasons: sortedSeasons,
        seasonsCount: 1,
      };
    }

    const totalVf = sortedSeasons.reduce((acc, s) => acc + (s.hasVf ? s.vfEpisodesCount : 0), 0);
    const totalVostfr = sortedSeasons.reduce(
      (acc, s) => acc + (s.hasVostfr ? s.vostfrEpisodesCount : 0),
      0
    );

    return {
      ...canonical,
      hasVf: sortedSeasons.some((s) => s.hasVf) || canonical.hasVf,
      hasVostfr: sortedSeasons.some((s) => s.hasVostfr) || canonical.hasVostfr,
      defaultLang:
        sortedSeasons.some((s) => s.hasVf) || canonical.hasVf ? 'VF' : 'VOSTFR',
      vfEpisodesCount: Math.max(canonical.vfEpisodesCount, totalVf),
      vostfrEpisodesCount: Math.max(canonical.vostfrEpisodesCount, totalVostfr),
      latestEpisodeLabel: `${sortedSeasons.length} saisons`,
      seasons: sortedSeasons,
      seasonsCount: sortedSeasons.length,
    };
  });
}

/**
 * Returns a season-scoped AnimeSeries view for source path & episode resolution
 * without mutating the canonical grouped object.
 */
export function scopeSeriesToSeason(
  series: AnimeSeries,
  seasonNumber = 1
): AnimeSeries {
  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber >= 1 ? Math.floor(seasonNumber) : 1;
  const seasonEntry = series.seasons?.find((s) => s.seasonNumber === safeSeason);
  if (!seasonEntry) {
    return series;
  }

  return {
    ...series,
    slug: seasonEntry.slug || series.slug,
    hasVf: seasonEntry.hasVf,
    hasVostfr: seasonEntry.hasVostfr,
    defaultLang: seasonEntry.hasVf ? 'VF' : 'VOSTFR',
    vfPath: seasonEntry.vfPath,
    vostfrPath: seasonEntry.vostfrPath,
    source2VfPath: seasonEntry.source2VfPath,
    source2VostfrPath: seasonEntry.source2VostfrPath,
    source3VfPath: seasonEntry.source3VfPath,
    source3VostfrPath: seasonEntry.source3VostfrPath,
    vfEpisodesCount: seasonEntry.vfEpisodesCount,
    vostfrEpisodesCount: seasonEntry.vostfrEpisodesCount,
    isAvailable: series.isAvailable,
    seasons: [seasonEntry],
    seasonsCount: 1,
  };
}
