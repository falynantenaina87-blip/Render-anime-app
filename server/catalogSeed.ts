import type {
  AnimeDetail,
  AnimeSeries,
  EpisodeItem,
  LanguageMode,
} from '../src/types/stream.ts';
import { formatEpisodeLabel } from '../src/utils/source1Parser.ts';

/**
 * Returns an empty seed list so the catalog is populated dynamically
 * from TMDB / live metadata & configured streaming sources without demo items.
 */
export function buildSeedCatalog(): AnimeSeries[] {
  return [];
}

export function generateEpisodeList(
  slug: string,
  lang: LanguageMode,
  count: number
): EpisodeItem[] {
  if (count <= 0) return [];
  const suffix = lang === 'VF' ? 'vf' : 'vostfr';
  const basePath = lang === 'VF' ? `/anime/${slug}-vf` : `/anime/${slug}`;
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const padded = String(num).padStart(3, '0');
    const epSlug = `${slug}-${padded}-${suffix}`;
    return {
      number: num,
      title: `${formatEpisodeLabel(num)} · ${lang}`,
      slug: epSlug,
      sourcePath: `${basePath}/${epSlug}/`,
      durationMinutes: 23 + (num % 2),
    };
  });
}

export function buildSeedDetail(series: AnimeSeries): AnimeDetail {
  const seasons = series.seasons?.map((s) => ({
    ...s,
    episodesByLang: {
      VF: generateEpisodeList(s.slug || series.slug, 'VF', s.vfEpisodesCount),
      VOSTFR: generateEpisodeList(s.slug || series.slug, 'VOSTFR', s.vostfrEpisodesCount),
    },
  }));

  return {
    ...series,
    episodesByLang: {
      VF:
        seasons?.[0]?.episodesByLang.VF ??
        generateEpisodeList(series.slug, 'VF', series.vfEpisodesCount),
      VOSTFR:
        seasons?.[0]?.episodesByLang.VOSTFR ??
        generateEpisodeList(series.slug, 'VOSTFR', series.vostfrEpisodesCount),
    },
    seasons,
  };
}
