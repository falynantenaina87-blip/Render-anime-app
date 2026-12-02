import type {
  AdminEpisodeLink,
  AdminOverrideRecord,
  AdminSeasonOverride,
  AnimeReportItem,
  AnimeSeasonEntry,
  AnimeSeries,
  EpisodeItem,
  LanguageMode,
  ReportKind,
  SiteAnnouncement,
  StaffPickItem,
} from '../types/stream.ts';
import { compactSearchKey, isSafePublicHttpUrl, normalizeSearchText } from './source1Parser.ts';

export function slugifyAnimeId(input: string): string {
  return normalizeSearchText(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function clampSeasonNumber(raw: unknown): number {
  const parsed =
    typeof raw === 'number'
      ? Math.floor(raw)
      : Number.parseInt(String(raw ?? '1'), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(20, parsed);
}

export function sanitizeEpisodeLinks(raw: unknown): AdminEpisodeLink[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, AdminEpisodeLink>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const seasonNumber = clampSeasonNumber(obj.seasonNumber);
    const epNum =
      typeof obj.episodeNumber === 'number'
        ? Math.floor(obj.episodeNumber)
        : Number.parseInt(String(obj.episodeNumber ?? ''), 10);
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    const label = typeof obj.label === 'string' ? obj.label.trim().slice(0, 48) : undefined;

    if (!Number.isFinite(epNum) || epNum < 1 || epNum > 5000) continue;
    if (!isSafePublicHttpUrl(url)) continue;

    byKey.set(`${seasonNumber}:${epNum}`, {
      seasonNumber,
      episodeNumber: epNum,
      url,
      label: label || undefined,
    });
  }

  return Array.from(byKey.values()).sort(
    (a, b) =>
      (a.seasonNumber || 1) - (b.seasonNumber || 1) ||
      a.episodeNumber - b.episodeNumber
  );
}

export function parseBulkEpisodeLines(
  rawText: string,
  defaultSeasonNumber = 1
): AdminEpisodeLink[] {
  const fallbackSeason = clampSeasonNumber(defaultSeasonNumber);
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed: AdminEpisodeLink[] = [];
  const autoEpBySeason = new Map<number, number>();
  const getNextEp = (sNum: number) => autoEpBySeason.get(sNum) ?? 1;
  const bumpNextEp = (sNum: number, usedEp: number) => {
    autoEpBySeason.set(sNum, Math.max(getNextEp(sNum), usedEp + 1));
  };

  for (const line of lines) {
    // Format 1: "S2E3 | https://..." or "S2 E3: https://..."
    const seMatch = line.match(
      /^s(?:aison)?\s*(\d{1,2})\s*[-_.\s]*e(?:p(?:isode)?)?\s*(\d{1,4})\s*[|;:=]\s*(https?:\/\/\S+)$/i
    );
    if (seMatch) {
      const sNum = clampSeasonNumber(seMatch[1]);
      const epNum = Number.parseInt(seMatch[2], 10);
      const url = seMatch[3].trim();
      if (isSafePublicHttpUrl(url)) {
        parsed.push({ seasonNumber: sNum, episodeNumber: epNum, url });
        bumpNextEp(sNum, epNum);
      }
      continue;
    }

    // Format 2: "S2 | 3 | https://..." or "Saison 2 | 3 | https://..."
    const sEpMatch = line.match(
      /^s(?:aison)?\s*(\d{1,2})\s*[|;:/]\s*(\d{1,4})\s*[|;:=]\s*(https?:\/\/\S+)$/i
    );
    if (sEpMatch) {
      const sNum = clampSeasonNumber(sEpMatch[1]);
      const epNum = Number.parseInt(sEpMatch[2], 10);
      const url = sEpMatch[3].trim();
      if (isSafePublicHttpUrl(url)) {
        parsed.push({ seasonNumber: sNum, episodeNumber: epNum, url });
        bumpNextEp(sNum, epNum);
      }
      continue;
    }

    // Format 3: "S2 | https://..."
    const sOnlyMatch = line.match(/^s(?:aison)?\s*(\d{1,2})\s*[|;:=]\s*(https?:\/\/\S+)$/i);
    if (sOnlyMatch) {
      const sNum = clampSeasonNumber(sOnlyMatch[1]);
      const url = sOnlyMatch[2].trim();
      if (isSafePublicHttpUrl(url)) {
        const epNum = getNextEp(sNum);
        parsed.push({ seasonNumber: sNum, episodeNumber: epNum, url });
        bumpNextEp(sNum, epNum);
      }
      continue;
    }

    // Format 4: "1 | https://..." or "1: https://..."
    const sepMatch = line.match(/^(\d{1,4})\s*[|;:=]\s*(https?:\/\/\S+)$/i);
    if (sepMatch) {
      const epNum = Number.parseInt(sepMatch[1], 10);
      const url = sepMatch[2].trim();
      if (isSafePublicHttpUrl(url)) {
        parsed.push({ seasonNumber: fallbackSeason, episodeNumber: epNum, url });
        bumpNextEp(fallbackSeason, epNum);
      }
      continue;
    }

    // Format 5: "https://..."
    if (isSafePublicHttpUrl(line)) {
      const epNum = getNextEp(fallbackSeason);
      parsed.push({ seasonNumber: fallbackSeason, episodeNumber: epNum, url: line });
      bumpNextEp(fallbackSeason, epNum);
    }
  }

  return sanitizeEpisodeLinks(parsed);
}

export function sanitizeAdminSourcePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 360) return undefined;
  if (/[\s<>"'`\\]/.test(trimmed) || trimmed.includes('..')) return undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    if (!isSafePublicHttpUrl(trimmed)) return undefined;
    try {
      const parsed = new URL(trimmed);
      const pathAndQuery = `${parsed.pathname}${parsed.search}`.replace(/\/{2,}/g, '/');
      if (!pathAndQuery || pathAndQuery === '/') return undefined;
      return pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
    } catch {
      return undefined;
    }
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return undefined;
  }

  const normalized = (trimmed.startsWith('/') ? trimmed : `/${trimmed}`).replace(/\/{2,}/g, '/');
  if (normalized === '/' || normalized.length > 260) return undefined;
  return normalized;
}

export function sanitizeManualSeasons(raw: unknown): AdminSeasonOverride[] {
  if (!Array.isArray(raw)) return [];
  const byNum = new Map<number, AdminSeasonOverride>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const rawNum =
      typeof obj.seasonNumber === 'number'
        ? Math.floor(obj.seasonNumber)
        : Number.parseInt(String(obj.seasonNumber ?? ''), 10);
    if (!Number.isFinite(rawNum) || rawNum < 1 || rawNum > 20) continue;

    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 48)
        : `Saison ${rawNum}`;

    byNum.set(rawNum, {
      seasonNumber: rawNum,
      label,
      source1VfPath: sanitizeAdminSourcePath(obj.source1VfPath),
      source1VostfrPath: sanitizeAdminSourcePath(obj.source1VostfrPath),
      source2VfPath: sanitizeAdminSourcePath(obj.source2VfPath),
      source2VostfrPath: sanitizeAdminSourcePath(obj.source2VostfrPath),
      source3VfPath: sanitizeAdminSourcePath(obj.source3VfPath),
      source3VostfrPath: sanitizeAdminSourcePath(obj.source3VostfrPath),
    });
  }

  return Array.from(byNum.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export function normalizeAdminOverride(raw: unknown): AdminOverrideRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 140) : '';
  const rawId = typeof obj.animeId === 'string' ? obj.animeId.trim().toLowerCase() : '';
  const animeId = rawId || slugifyAnimeId(title);
  if (!animeId || !title) return null;

  const vfEpisodes = sanitizeEpisodeLinks(obj.vfEpisodes);
  const vostfrEpisodes = sanitizeEpisodeLinks(obj.vostfrEpisodes);
  const manualSeasons = sanitizeManualSeasons(obj.manualSeasons);

  const source1VfPath = sanitizeAdminSourcePath(obj.source1VfPath);
  const source1VostfrPath = sanitizeAdminSourcePath(obj.source1VostfrPath);
  const source2VfPath = sanitizeAdminSourcePath(obj.source2VfPath);
  const source2VostfrPath = sanitizeAdminSourcePath(obj.source2VostfrPath);
  const source3VfPath = sanitizeAdminSourcePath(obj.source3VfPath);
  const source3VostfrPath = sanitizeAdminSourcePath(obj.source3VostfrPath);

  const posterUrl =
    typeof obj.posterUrl === 'string' &&
    (isSafePublicHttpUrl(obj.posterUrl.trim()) || obj.posterUrl.trim().startsWith('/'))
      ? obj.posterUrl.trim()
      : undefined;

  const backdropUrl =
    typeof obj.backdropUrl === 'string' &&
    (isSafePublicHttpUrl(obj.backdropUrl.trim()) || obj.backdropUrl.trim().startsWith('/'))
      ? obj.backdropUrl.trim()
      : undefined;

  const genres = Array.isArray(obj.genres)
    ? obj.genres
        .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
        .map((g) => g.trim().slice(0, 32))
        .slice(0, 6)
    : undefined;

  const year =
    typeof obj.year === 'number' && Number.isFinite(obj.year) && obj.year >= 1960 && obj.year <= 2100
      ? Math.floor(obj.year)
      : undefined;

  return {
    animeId,
    title,
    synopsis:
      typeof obj.synopsis === 'string' && obj.synopsis.trim()
        ? obj.synopsis.trim().slice(0, 1000)
        : undefined,
    posterUrl,
    backdropUrl,
    year,
    genres: genres && genres.length > 0 ? genres : undefined,
    isCustomSeries: Boolean(obj.isCustomSeries),
    source1VfPath,
    source1VostfrPath,
    source2VfPath,
    source2VostfrPath,
    source3VfPath,
    source3VostfrPath,
    manualSeasons: manualSeasons.length > 0 ? manualSeasons : undefined,
    vfEpisodes,
    vostfrEpisodes,
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : new Date().toISOString(),
  };
}

export function hasAnyOverrideCoverage(ov?: AdminOverrideRecord): boolean {
  if (!ov) return false;
  if (ov.vfEpisodes.length > 0 || ov.vostfrEpisodes.length > 0) return true;
  if (ov.manualSeasons && ov.manualSeasons.length > 0) return true;
  return Boolean(
    ov.source1VfPath ||
      ov.source1VostfrPath ||
      ov.source2VfPath ||
      ov.source2VostfrPath ||
      ov.source3VfPath ||
      ov.source3VostfrPath
  );
}

export function findMatchingOverrideForSeries(
  series: Pick<AnimeSeries, 'id' | 'slug' | 'title' | 'originalTitle' | 'seasons'>,
  overrides: Record<string, AdminOverrideRecord>
): AdminOverrideRecord | undefined {
  const candidateKeys = new Set<string>();
  const addKey = (raw?: string) => {
    const clean = (raw || '').trim().toLowerCase();
    if (clean) candidateKeys.add(clean);
    const slugified = raw ? slugifyAnimeId(raw) : '';
    if (slugified) candidateKeys.add(slugified);
  };

  addKey(series.id);
  addKey(series.slug);
  addKey(series.title);
  addKey(series.originalTitle);
  for (const s of series.seasons || []) {
    addKey(s.slug);
  }

  for (const k of candidateKeys) {
    if (overrides[k]) return overrides[k];
  }

  const seriesCompacts = [series.title, series.originalTitle, series.slug, series.id]
    .map((s) => compactSearchKey(s || ''))
    .filter((k) => k.length >= 4);

  for (const ov of Object.values(overrides)) {
    const ovId = ov.animeId.trim().toLowerCase();
    if (candidateKeys.has(ovId)) return ov;
    const ovCompact = compactSearchKey(ov.title || ov.animeId);
    if (ovCompact.length >= 4 && seriesCompacts.includes(ovCompact)) {
      return ov;
    }
  }
  return undefined;
}

function buildSeasonEntriesWithOverride(
  baseSlug: string,
  baseSeasons: AnimeSeasonEntry[] | undefined,
  ov: AdminOverrideRecord,
  fallbackHasVf: boolean,
  fallbackHasVostfr: boolean,
  fallbackVfCount: number,
  fallbackVostfrCount: number
): AnimeSeasonEntry[] {
  const bySeason = new Map<number, AnimeSeasonEntry>();

  if (baseSeasons && baseSeasons.length > 0) {
    for (const s of baseSeasons) {
      bySeason.set(s.seasonNumber, { ...s });
    }
  } else {
    bySeason.set(1, {
      seasonNumber: 1,
      label: 'Saison 1',
      slug: baseSlug,
      hasVf: fallbackHasVf,
      hasVostfr: fallbackHasVostfr,
      vfPath: ov.source1VfPath,
      vostfrPath: ov.source1VostfrPath,
      source2VfPath: ov.source2VfPath,
      source2VostfrPath: ov.source2VostfrPath,
      source3VfPath: ov.source3VfPath,
      source3VostfrPath: ov.source3VostfrPath,
      vfEpisodesCount: fallbackVfCount,
      vostfrEpisodesCount: fallbackVostfrCount,
    });
  }

  for (const ms of ov.manualSeasons || []) {
    const prev = bySeason.get(ms.seasonNumber);
    const s1Vf = ms.source1VfPath || (ms.seasonNumber === 1 ? ov.source1VfPath : undefined);
    const s1Vost = ms.source1VostfrPath || (ms.seasonNumber === 1 ? ov.source1VostfrPath : undefined);
    const s2Vf = ms.source2VfPath || (ms.seasonNumber === 1 ? ov.source2VfPath : undefined);
    const s2Vost = ms.source2VostfrPath || (ms.seasonNumber === 1 ? ov.source2VostfrPath : undefined);
    const s3Vf = ms.source3VfPath || (ms.seasonNumber === 1 ? ov.source3VfPath : undefined);
    const s3Vost = ms.source3VostfrPath || (ms.seasonNumber === 1 ? ov.source3VostfrPath : undefined);
    bySeason.set(ms.seasonNumber, {
      seasonNumber: ms.seasonNumber,
      label: ms.label || prev?.label || `Saison ${ms.seasonNumber}`,
      slug: prev?.slug || baseSlug,
      hasVf: Boolean(prev?.hasVf || s1Vf || s2Vf || s3Vf),
      hasVostfr: Boolean(prev?.hasVostfr || s1Vost || s2Vost || s3Vost),
      vfPath: s1Vf || prev?.vfPath,
      vostfrPath: s1Vost || prev?.vostfrPath,
      source2VfPath: s2Vf || prev?.source2VfPath,
      source2VostfrPath: s2Vost || prev?.source2VostfrPath,
      source3VfPath: s3Vf || prev?.source3VfPath,
      source3VostfrPath: s3Vost || prev?.source3VostfrPath,
      vfEpisodesCount: prev?.vfEpisodesCount || 0,
      vostfrEpisodesCount: prev?.vostfrEpisodesCount || 0,
      tmdbId: prev?.tmdbId,
      year: prev?.year,
    });
  }

  // Merge top-level Season 1 paths if Season 1 exists
  const s1 = bySeason.get(1);
  if (s1) {
    s1.vfPath = ov.source1VfPath || s1.vfPath;
    s1.vostfrPath = ov.source1VostfrPath || s1.vostfrPath;
    s1.source2VfPath = ov.source2VfPath || s1.source2VfPath;
    s1.source2VostfrPath = ov.source2VostfrPath || s1.source2VostfrPath;
    s1.source3VfPath = ov.source3VfPath || s1.source3VfPath;
    s1.source3VostfrPath = ov.source3VostfrPath || s1.source3VostfrPath;
    if (ov.source1VfPath || ov.source2VfPath || ov.source3VfPath) s1.hasVf = true;
    if (ov.source1VostfrPath || ov.source2VostfrPath || ov.source3VostfrPath) s1.hasVostfr = true;
  }

  // Count manual links per season & ensure missing seasons are synthesized
  const manualVfBySeason = new Map<number, number>();
  const manualVostBySeason = new Map<number, number>();
  for (const ep of ov.vfEpisodes) {
    const sNum = clampSeasonNumber(ep.seasonNumber);
    manualVfBySeason.set(sNum, (manualVfBySeason.get(sNum) || 0) + 1);
  }
  for (const ep of ov.vostfrEpisodes) {
    const sNum = clampSeasonNumber(ep.seasonNumber);
    manualVostBySeason.set(sNum, (manualVostBySeason.get(sNum) || 0) + 1);
  }

  const allSeasonNums = new Set<number>([
    ...bySeason.keys(),
    ...manualVfBySeason.keys(),
    ...manualVostBySeason.keys(),
  ]);

  for (const sNum of allSeasonNums) {
    const vfCnt = manualVfBySeason.get(sNum) || 0;
    const vostCnt = manualVostBySeason.get(sNum) || 0;
    const prev = bySeason.get(sNum);
    if (!prev) {
      bySeason.set(sNum, {
        seasonNumber: sNum,
        label: `Saison ${sNum}`,
        slug: baseSlug,
        hasVf: vfCnt > 0,
        hasVostfr: vostCnt > 0,
        vfEpisodesCount: vfCnt,
        vostfrEpisodesCount: vostCnt,
      });
    } else {
      prev.hasVf = prev.hasVf || vfCnt > 0;
      prev.hasVostfr = prev.hasVostfr || vostCnt > 0;
      prev.vfEpisodesCount = Math.max(prev.vfEpisodesCount, vfCnt);
      prev.vostfrEpisodesCount = Math.max(prev.vostfrEpisodesCount, vostCnt);
    }
  }

  return Array.from(bySeason.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export function mergeOverridesIntoCatalog(
  catalog: AnimeSeries[],
  overrides: Record<string, AdminOverrideRecord>
): AnimeSeries[] {
  const matchedOverrideIds = new Set<string>();
  const result = catalog.map((series) => {
    const ov = findMatchingOverrideForSeries(series, overrides);
    if (!ov) return series;
    matchedOverrideIds.add(ov.animeId.toLowerCase());
    const hasManualSeasonsBinding = Boolean(
      ov.manualSeasons?.some(
        (ms) =>
          ms.source1VfPath ||
          ms.source1VostfrPath ||
          ms.source2VfPath ||
          ms.source2VostfrPath ||
          ms.source3VfPath ||
          ms.source3VostfrPath
      )
    );
    const hasManualSeasonVf = Boolean(
      ov.manualSeasons?.some((ms) => ms.source1VfPath || ms.source2VfPath || ms.source3VfPath)
    );
    const hasManualSeasonVostfr = Boolean(
      ov.manualSeasons?.some(
        (ms) => ms.source1VostfrPath || ms.source2VostfrPath || ms.source3VostfrPath
      )
    );
    const hasSourceVf = Boolean(
      ov.source1VfPath || ov.source2VfPath || ov.source3VfPath || hasManualSeasonVf
    );
    const hasSourceVostfr = Boolean(
      ov.source1VostfrPath || ov.source2VostfrPath || ov.source3VostfrPath || hasManualSeasonVostfr
    );
    const hasSourceBinding = hasSourceVf || hasSourceVostfr || hasManualSeasonsBinding;
    const hasOverrideLinks = ov.vfEpisodes.length > 0 || ov.vostfrEpisodes.length > 0;
    const hasCustomSeasons = Boolean(ov.manualSeasons && ov.manualSeasons.length > 0);

    const seasons = buildSeasonEntriesWithOverride(
      series.slug,
      series.seasons,
      ov,
      series.hasVf,
      series.hasVostfr,
      series.vfEpisodesCount,
      series.vostfrEpisodesCount
    );
    const summedVf = seasons.reduce((acc, s) => acc + s.vfEpisodesCount, 0);
    const summedVostfr = seasons.reduce((acc, s) => acc + s.vostfrEpisodesCount, 0);
    const vfCount = Math.max(series.vfEpisodesCount, summedVf, ov.vfEpisodes.length);
    const vostfrCount = Math.max(series.vostfrEpisodesCount, summedVostfr, ov.vostfrEpisodes.length);

    return {
      ...series,
      title: ov.title || series.title,
      synopsis: ov.synopsis || series.synopsis,
      posterUrl: ov.posterUrl || series.posterUrl,
      backdropUrl: ov.backdropUrl || series.backdropUrl,
      year: ov.year || series.year,
      genres: ov.genres && ov.genres.length > 0 ? ov.genres : series.genres,
      vfPath: ov.source1VfPath || series.vfPath,
      vostfrPath: ov.source1VostfrPath || series.vostfrPath,
      source2VfPath: ov.source2VfPath || series.source2VfPath,
      source2VostfrPath: ov.source2VostfrPath || series.source2VostfrPath,
      source3VfPath: ov.source3VfPath || series.source3VfPath,
      source3VostfrPath: ov.source3VostfrPath || series.source3VostfrPath,
      hasVf: series.hasVf || ov.vfEpisodes.length > 0 || hasSourceVf,
      hasVostfr: series.hasVostfr || ov.vostfrEpisodes.length > 0 || hasSourceVostfr,
      vfEpisodesCount: vfCount,
      vostfrEpisodesCount: vostfrCount,
      seasons,
      seasonsCount: seasons.length,
      sourceSynced: hasSourceBinding ? true : series.sourceSynced,
      isAvailable: hasOverrideLinks || hasSourceBinding || hasCustomSeasons ? true : series.isAvailable,
      availabilityMessage:
        hasOverrideLinks || hasSourceBinding || hasCustomSeasons ? undefined : series.availabilityMessage,
      latestEpisodeLabel:
        seasons.length > 1
          ? `${seasons.length} saisons`
          : hasOverrideLinks
          ? `Ajout Admin · ${Math.max(vfCount, vostfrCount)} ép.`
          : hasSourceBinding
          ? 'Disponible'
          : series.latestEpisodeLabel,
    };
  });

  const existingIds = new Set(result.map((s) => s.id.toLowerCase()));
  for (const ov of Object.values(overrides)) {
    const key = ov.animeId.toLowerCase();
    if (existingIds.has(key) || matchedOverrideIds.has(key)) continue;
    const hasManualSeasonVf = Boolean(
      ov.manualSeasons?.some((ms) => ms.source1VfPath || ms.source2VfPath || ms.source3VfPath)
    );
    const hasManualSeasonVostfr = Boolean(
      ov.manualSeasons?.some(
        (ms) => ms.source1VostfrPath || ms.source2VostfrPath || ms.source3VostfrPath
      )
    );
    const hasSourceVf = Boolean(
      ov.source1VfPath || ov.source2VfPath || ov.source3VfPath || hasManualSeasonVf
    );
    const hasSourceVostfr = Boolean(
      ov.source1VostfrPath || ov.source2VostfrPath || ov.source3VostfrPath || hasManualSeasonVostfr
    );
    const hasSourceBinding = hasSourceVf || hasSourceVostfr;
    const hasVf = ov.vfEpisodes.length > 0 || hasSourceVf;
    const hasVostfr = ov.vostfrEpisodes.length > 0 || hasSourceVostfr;
    const total = Math.max(ov.vfEpisodes.length, ov.vostfrEpisodes.length);
    const seasons = buildSeasonEntriesWithOverride(
      key,
      undefined,
      ov,
      hasVf,
      hasVostfr,
      ov.vfEpisodes.length,
      ov.vostfrEpisodes.length
    );
    const hasCustomSeasons = Boolean(ov.manualSeasons && ov.manualSeasons.length > 0);
    result.unshift({
      id: key,
      slug: key,
      title: ov.title,
      synopsis: ov.synopsis || 'Série ajoutée au catalogue StreamApp.',
      year: ov.year || new Date().getFullYear(),
      rating: 8.6,
      genres: ov.genres && ov.genres.length > 0 ? ov.genres : ['Animation', 'Sélection'],
      posterUrl: ov.posterUrl || '',
      backdropUrl: ov.backdropUrl || '',
      accentHue: '#F97316',
      hasVf,
      hasVostfr,
      defaultLang: hasVf ? 'VF' : 'VOSTFR',
      vfPath: ov.source1VfPath,
      vostfrPath: ov.source1VostfrPath,
      source2VfPath: ov.source2VfPath,
      source2VostfrPath: ov.source2VostfrPath,
      source3VfPath: ov.source3VfPath,
      source3VostfrPath: ov.source3VostfrPath,
      vfEpisodesCount: ov.vfEpisodes.length,
      vostfrEpisodesCount: ov.vostfrEpisodes.length,
      seasons,
      seasonsCount: seasons.length,
      isLatest: true,
      latestEpisodeLabel:
        seasons.length > 1
          ? `${seasons.length} saisons`
          : total > 0
          ? `Ajout Admin · ${total} ép.`
          : hasSourceBinding
          ? 'Disponible'
          : 'Ajout récent',
      sourceSynced: true,
      isCustomAdmin: true,
      isAvailable: total > 0 || hasSourceBinding || hasCustomSeasons,
    });
  }

  return result;
}

export function mergeManualEpisodes(
  baseEpisodes: EpisodeItem[],
  manualLinks: AdminEpisodeLink[],
  lang: LanguageMode,
  seasonNumber = 1
): EpisodeItem[] {
  const targetSeason = clampSeasonNumber(seasonNumber);
  const seasonLinks = manualLinks.filter(
    (link) => clampSeasonNumber(link.seasonNumber) === targetSeason
  );
  if (seasonLinks.length === 0) return baseEpisodes;
  const byNumber = new Map<number, EpisodeItem>();

  for (const ep of baseEpisodes) {
    byNumber.set(ep.number, ep);
  }

  for (const link of seasonLinks) {
    byNumber.set(link.episodeNumber, {
      number: link.episodeNumber,
      title:
        link.label ||
        `Épisode ${String(link.episodeNumber).padStart(2, '0')} · ${lang}`,
      slug: `admin-s${targetSeason}-ep-${link.episodeNumber}`,
      sourcePath: link.url,
      durationMinutes: 24,
      isManualOverride: true,
    });
  }

  return Array.from(byNumber.values()).sort((a, b) => a.number - b.number);
}

export interface UpsertReportInput {
  id: string;
  kind: ReportKind;
  animeId?: string;
  title: string;
  lang?: LanguageMode;
  episodeNumber?: number;
  note?: string;
  nowIso?: string;
}

export function upsertAnimeReport(
  reports: AnimeReportItem[],
  input: UpsertReportInput
): AnimeReportItem[] {
  const cleanTitle = input.title.trim().slice(0, 140);
  if (!cleanTitle) return reports;
  const nowIso = input.nowIso || new Date().toISOString();
  const normTitle = normalizeSearchText(cleanTitle);
  const cleanAnimeId = input.animeId?.trim().toLowerCase() || undefined;

  const existingIndex = reports.findIndex((r) => {
    if (r.status !== 'pending') return false;
    if (cleanAnimeId && r.animeId && r.animeId === cleanAnimeId) {
      if (input.kind === 'broken_episode') {
        return (
          r.kind === 'broken_episode' &&
          r.episodeNumber === input.episodeNumber &&
          r.lang === input.lang
        );
      }
      return r.kind !== 'broken_episode';
    }
    return normalizeSearchText(r.title) === normTitle && r.kind === input.kind;
  });

  if (existingIndex >= 0) {
    const existing = reports[existingIndex];
    const updated: AnimeReportItem = {
      ...existing,
      count: existing.count + 1,
      note: input.note?.trim() ? input.note.trim().slice(0, 400) : existing.note,
      updatedAt: nowIso,
    };
    const next = [...reports];
    next[existingIndex] = updated;
    return sortReportsByPriority(next);
  }

  const created: AnimeReportItem = {
    id: input.id,
    kind: input.kind,
    animeId: cleanAnimeId,
    title: cleanTitle,
    lang: input.lang,
    episodeNumber:
      typeof input.episodeNumber === 'number' && input.episodeNumber >= 1
        ? Math.floor(input.episodeNumber)
        : undefined,
    note: input.note?.trim() ? input.note.trim().slice(0, 400) : undefined,
    count: 1,
    status: 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return sortReportsByPriority([created, ...reports]).slice(0, 250);
}

export function sortReportsByPriority(reports: AnimeReportItem[]): AnimeReportItem[] {
  const statusRank = { pending: 0, resolved: 1, dismissed: 2 } as const;
  return [...reports].sort((a, b) => {
    const sr = statusRank[a.status] - statusRank[b.status];
    if (sr !== 0) return sr;
    if (b.count !== a.count) return b.count - a.count;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function normalizeAnnouncement(raw: unknown): SiteAnnouncement | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const message = typeof obj.message === 'string' ? obj.message.trim().slice(0, 5000) : '';
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id || !message) return null;
  const variant =
    obj.variant === 'warning' || obj.variant === 'info' ? obj.variant : 'release';

  return {
    id,
    message,
    variant,
    animeId: typeof obj.animeId === 'string' && obj.animeId.trim() ? obj.animeId.trim().toLowerCase() : undefined,
    animeTitle: typeof obj.animeTitle === 'string' && obj.animeTitle.trim() ? obj.animeTitle.trim().slice(0, 120) : undefined,
    active: obj.active !== false,
    createdAt:
      typeof obj.createdAt === 'string' && obj.createdAt.trim()
        ? obj.createdAt.trim()
        : new Date().toISOString(),
  };
}

const INTERNAL_VISITOR_TERMS_REGEX =
  /\b(source\s*[12]?|sources|robot|robots|bot|bots|anti-?bot|cloudflare|tmdb|supabase|postgresql|postgres|base de donn[ée]es|render|hébergeur|serveur externe|scraping|scraper|crawler)\b/i;

export function sanitizeVisitorMessage(
  raw: string | undefined,
  fallback = "Cet animé n'est pas disponible dans StreamApp pour le moment."
): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (INTERNAL_VISITOR_TERMS_REGEX.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function normalizeStaffPicks(raw: unknown): StaffPickItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const clean: StaffPickItem[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const animeId = typeof obj.animeId === 'string' ? obj.animeId.trim().toLowerCase() : '';
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) : '';
    if (!animeId || !title || seen.has(animeId)) continue;
    seen.add(animeId);
    clean.push({
      animeId,
      title,
      note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 140) : undefined,
      order: typeof obj.order === 'number' && Number.isFinite(obj.order) ? obj.order : clean.length,
      addedAt:
        typeof obj.addedAt === 'string' && obj.addedAt.trim()
          ? obj.addedAt.trim()
          : new Date().toISOString(),
    });
  }

  return clean
    .sort((a, b) => a.order - b.order)
    .slice(0, 12)
    .map((item, idx) => ({ ...item, order: idx }));
}

export function formatAdminCatalogOptionLabel(opt: {
  title: string;
  year?: number;
  seasonsCount?: number;
  vfEpisodesCount?: number;
  vostfrEpisodesCount?: number;
  isAvailable?: boolean;
}): string {
  const parts: string[] = [`${opt.title} (${opt.year || '202X'})`];
  if ((opt.seasonsCount || 1) > 1) {
    parts.push(`${opt.seasonsCount} saisons`);
  }
  const epTotal = Math.max(opt.vfEpisodesCount || 0, opt.vostfrEpisodesCount || 0);
  if (epTotal > 0) {
    parts.push(`${epTotal} ép.`);
  }
  if (opt.isAvailable === false) {
    parts.push('Indisponible');
  }
  return parts.join(' · ');
}

export function formatEpisodeProbeSummary(probe: {
  detected: boolean;
  kind: 'mp4' | 'hls' | 'embed' | 'page_episodes' | 'antibot' | 'unreachable';
  format?: string;
  quality?: string;
  durationSec?: number;
  downloadable: boolean;
  episodesCount: number;
  httpStatus?: number;
  reason?: string;
}): string {
  if (probe.kind === 'antibot') {
    return 'Protection anti-bot détectée — impossible de vérifier automatiquement';
  }
  if (!probe.detected) {
    return probe.reason
      ? `Non détecté : ${probe.reason}`
      : `Non détecté (HTTP ${probe.httpStatus ?? '?'})`;
  }
  if (probe.kind === 'page_episodes') {
    const count = Math.max(1, probe.episodesCount || 0);
    return `Page détectée · ${count} épisode${count > 1 ? 's' : ''} dedans`;
  }
  const metaParts: string[] = [];
  if (probe.format) metaParts.push(probe.format);
  if (probe.quality) metaParts.push(probe.quality);
  if (probe.durationSec && probe.durationSec > 0) {
    metaParts.push(`${Math.round(probe.durationSec / 60)} min`);
  }
  metaParts.push(probe.downloadable ? 'Téléchargeable' : 'Lecture embed');
  return `Détecté · ${metaParts.join(' · ')}`;
}

