import type {
  AnimeDetail,
  AnimeSeasonEntry,
  AnimeSeries,
  EpisodeItem,
  LanguageMode,
} from '../src/types/stream.ts';
import { formatEpisodeLabel } from '../src/utils/source1Parser.ts';

interface SeedSeasonConfig {
  seasonNumber: number;
  label: string;
  slug?: string;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  year?: number;
}

interface SeedConfig {
  id: string;
  slug: string;
  title: string;
  originalTitle: string;
  synopsis: string;
  year: number;
  rating: number;
  genres: string[];
  posterUrl: string;
  backdropUrl: string;
  accentHue: string;
  hasVf: boolean;
  hasVostfr: boolean;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  isLatest: boolean;
  latestEpisodeLabel: string;
  tmdbId: number;
  seasons?: SeedSeasonConfig[];
}

const HERO_ART = '/src/assets/images/hero_soul_horizon_1795864609400.jpg';
const POSTER_SHINOBI = '/src/assets/images/poster_shinobi_scroll_1795864610734.jpg';
const POSTER_BLEACH = '/src/assets/images/poster_moon_katana_1795864610616.jpg';
const POSTER_SOLO = '/src/assets/images/poster_shadow_monarch_1795864610743.jpg';
const POSTER_VOYAGE = '/src/assets/images/poster_grand_voyage_1795864611734.jpg';
const POSTER_CITADEL = '/src/assets/images/poster_iron_citadel_1795864612934.jpg';

const SEED_ITEMS: SeedConfig[] = [
  {
    id: 'bleach',
    slug: 'bleach',
    title: 'Bleach',
    originalTitle: 'BLEACH',
    synopsis:
      'Ichigo Kurosaki, lycéen capable de voir les esprits, hérite des pouvoirs d’une Shinigami et doit protéger le monde des vivants face aux Hollows.',
    year: 2004,
    rating: 8.6,
    genres: ['Action', 'Shōnen', 'Surnaturel'],
    posterUrl: POSTER_BLEACH,
    backdropUrl: HERO_ART,
    accentHue: '#EA580C',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 366,
    vostfrEpisodesCount: 366,
    isLatest: false,
    latestEpisodeLabel: 'Intégrale · 366 ép.',
    tmdbId: 30984,
  },
  {
    id: 'naruto',
    slug: 'naruto',
    title: 'Naruto',
    originalTitle: 'ナルト',
    synopsis:
      'Dans le village caché de Konoha, Naruto Uzumaki rêve de devenir Hokage malgré le sceau du démon renard qui pèse sur son enfance.',
    year: 2002,
    rating: 8.4,
    genres: ['Action', 'Aventure', 'Shōnen'],
    posterUrl: POSTER_SHINOBI,
    backdropUrl: HERO_ART,
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 220,
    vostfrEpisodesCount: 220,
    isLatest: false,
    latestEpisodeLabel: 'Intégrale · 220 ép.',
    tmdbId: 46260,
  },
  {
    id: 'solo-leveling',
    slug: 'solo-leveling',
    title: 'Solo Leveling',
    originalTitle: '俺だけレベルアップな件',
    synopsis:
      'Sung Jin-Woo, chasseur de rang E réputé le plus faible, survit à un double donjon mortel et débloque un système qui lui permet seul de monter en puissance.',
    year: 2024,
    rating: 8.8,
    genres: ['Action', 'Dark Fantasy', 'Aventure', 'Fantastique'],
    posterUrl: POSTER_SOLO,
    backdropUrl: HERO_ART,
    accentHue: '#D97706',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 25,
    vostfrEpisodesCount: 25,
    isLatest: true,
    latestEpisodeLabel: '2 saisons · Ép. 25',
    tmdbId: 127532,
    seasons: [
      { seasonNumber: 1, label: 'Saison 1', slug: 'solo-leveling', vfEpisodesCount: 12, vostfrEpisodesCount: 12, year: 2024 },
      { seasonNumber: 2, label: 'Saison 2', slug: 'solo-leveling-2', vfEpisodesCount: 13, vostfrEpisodesCount: 13, year: 2025 },
    ],
  },
  {
    id: 'one-piece',
    slug: 'one-piece',
    title: 'One Piece',
    originalTitle: 'ワンピース',
    synopsis:
      'Monkey D. Luffy prend la mer avec son équipage du Chapeau de Paille pour explorer Grand Line et trouver le trésor légendaire du Roi des Pirates.',
    year: 1999,
    rating: 8.9,
    genres: ['Aventure', 'Comédie', 'Shōnen'],
    posterUrl: POSTER_VOYAGE,
    backdropUrl: HERO_ART,
    accentHue: '#E11D48',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 1085,
    vostfrEpisodesCount: 1122,
    isLatest: true,
    latestEpisodeLabel: 'Ép. 1122 · VOSTFR',
    tmdbId: 37854,
  },
  {
    id: 'attack-on-titan',
    slug: 'shingeki-no-kyojin',
    title: "L'Attaque des Titans",
    originalTitle: '進撃の巨人',
    synopsis:
      'Retranchée derrière trois murailles colossales, l’humanité lutte pour sa survie après l’apparition d’un Titan géant qui brise la paix centenaire.',
    year: 2013,
    rating: 9.0,
    genres: ['Action', 'Drame', 'Dark Fantasy', 'Mystère'],
    posterUrl: POSTER_CITADEL,
    backdropUrl: HERO_ART,
    accentHue: '#B45309',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 89,
    vostfrEpisodesCount: 89,
    isLatest: false,
    latestEpisodeLabel: '4 saisons · 89 ép.',
    tmdbId: 1429,
    seasons: [
      { seasonNumber: 1, label: 'Saison 1', slug: 'shingeki-no-kyojin', vfEpisodesCount: 25, vostfrEpisodesCount: 25, year: 2013 },
      { seasonNumber: 2, label: 'Saison 2', slug: 'shingeki-no-kyojin-2', vfEpisodesCount: 12, vostfrEpisodesCount: 12, year: 2017 },
      { seasonNumber: 3, label: 'Saison 3', slug: 'shingeki-no-kyojin-3', vfEpisodesCount: 22, vostfrEpisodesCount: 22, year: 2018 },
      { seasonNumber: 4, label: 'Saison 4', slug: 'shingeki-no-kyojin-4', vfEpisodesCount: 30, vostfrEpisodesCount: 30, year: 2020 },
    ],
  },
  {
    id: 'frieren',
    slug: 'sousou-no-frieren',
    title: 'Frieren',
    originalTitle: '葬送のフリーレン',
    synopsis:
      'Après avoir vaincu le Roi Démon aux côtés de ses compagnons humains, l’elfe Frieren entame un nouveau voyage pour comprendre la valeur du temps et des souvenirs.',
    year: 2023,
    rating: 8.9,
    genres: ['Aventure', 'Drame', 'Fantastique', 'Slice of Life'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#0D9488',
    hasVf: false,
    hasVostfr: true,
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 28,
    isLatest: true,
    latestEpisodeLabel: 'Ép. 28 · VOSTFR',
    tmdbId: 209867,
  },
  {
    id: 'jujutsu-kaisen',
    slug: 'jujutsu-kaisen',
    title: 'Jujutsu Kaisen',
    originalTitle: '呪術廻戦',
    synopsis:
      'Yuji Itadori avale une relique maudite pour sauver ses amis et rejoint l’école d’exorcisme de Tokyo sous la tutelle de Satoru Gojo.',
    year: 2020,
    rating: 8.6,
    genres: ['Action', 'Surnaturel', 'Shōnen', 'Horreur'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#DC2626',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 47,
    vostfrEpisodesCount: 47,
    isLatest: true,
    latestEpisodeLabel: '2 saisons · Ép. 47',
    tmdbId: 95479,
    seasons: [
      { seasonNumber: 1, label: 'Saison 1', slug: 'jujutsu-kaisen', vfEpisodesCount: 24, vostfrEpisodesCount: 24, year: 2020 },
      { seasonNumber: 2, label: 'Saison 2', slug: 'jujutsu-kaisen-2', vfEpisodesCount: 23, vostfrEpisodesCount: 23, year: 2023 },
    ],
  },
  {
    id: 'demon-slayer',
    slug: 'kimetsu-no-yaiba',
    title: 'Demon Slayer',
    originalTitle: '鬼滅の刃',
    synopsis:
      'Tanjiro Kamado devient pourfendeur de démons afin de venger sa famille et de rendre forme humaine à sa petite sœur Nezuko.',
    year: 2019,
    rating: 8.7,
    genres: ['Action', 'Fantastique', 'Shōnen', 'Dark Fantasy'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#0284C7',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 63,
    vostfrEpisodesCount: 63,
    isLatest: true,
    latestEpisodeLabel: '4 saisons · 63 ép.',
    tmdbId: 85937,
    seasons: [
      { seasonNumber: 1, label: 'Saison 1', slug: 'kimetsu-no-yaiba', vfEpisodesCount: 26, vostfrEpisodesCount: 26, year: 2019 },
      { seasonNumber: 2, label: 'Saison 2', slug: 'kimetsu-no-yaiba-2', vfEpisodesCount: 18, vostfrEpisodesCount: 18, year: 2021 },
      { seasonNumber: 3, label: 'Saison 3', slug: 'kimetsu-no-yaiba-3', vfEpisodesCount: 11, vostfrEpisodesCount: 11, year: 2023 },
      { seasonNumber: 4, label: 'Saison 4', slug: 'kimetsu-no-yaiba-4', vfEpisodesCount: 8, vostfrEpisodesCount: 8, year: 2024 },
    ],
  },
  {
    id: 'death-note',
    slug: 'death-note',
    title: 'Death Note',
    originalTitle: 'デスノート',
    synopsis:
      'Light Yagami découvre un cahier surnaturel capable de tuer quiconque dont le nom y est inscrit, déclenchant un duel psychologique avec le détective L.',
    year: 2006,
    rating: 8.9,
    genres: ['Thriller', 'Mystère', 'Surnaturel', 'Seinen'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#4F46E5',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 37,
    vostfrEpisodesCount: 37,
    isLatest: false,
    latestEpisodeLabel: 'Intégrale · 37 ép.',
    tmdbId: 13916,
  },
  {
    id: 'haikyuu',
    slug: 'haikyuu',
    title: 'Haikyu!!',
    originalTitle: 'ハイキュー!!',
    synopsis:
      'Inspiré par le « Petit Géant », Shoyo Hinata rejoint le club de volley-ball du lycée Karasuno et forme un duo explosif avec le passeur Tobio Kageyama.',
    year: 2014,
    rating: 8.7,
    genres: ['Sport', 'Shōnen', 'Comédie', 'Drame'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#EA580C',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 85,
    vostfrEpisodesCount: 85,
    isLatest: false,
    latestEpisodeLabel: 'Intégrale · 85 ép.',
    tmdbId: 60863,
  },
  {
    id: 'steins-gate',
    slug: 'steins-gate',
    title: 'Steins;Gate',
    originalTitle: 'シュタインズ・ゲート',
    synopsis:
      'À Akihabara, un groupe d’amis met accidentellement au point un appareil capable d’envoyer des messages dans le passé, attirant l’attention d’une organisation secrète.',
    year: 2011,
    rating: 8.8,
    genres: ['Science-Fiction', 'Thriller', 'Mystère', 'Drame'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#059669',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 24,
    vostfrEpisodesCount: 24,
    isLatest: false,
    latestEpisodeLabel: 'Intégrale · 24 ép.',
    tmdbId: 42509,
  },
  {
    id: 'sword-art-online',
    slug: 'sword-art-online',
    title: 'Sword Art Online',
    originalTitle: 'ソードアート・オンライン',
    synopsis:
      'Dix mille joueurs se retrouvent piégés dans un MMORPG en réalité virtuelle où mourir dans le jeu entraîne la mort dans le monde réel.',
    year: 2012,
    rating: 8.1,
    genres: ['Isekai', 'Action', 'Science-Fiction', 'Romance'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#2563EB',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 96,
    vostfrEpisodesCount: 96,
    isLatest: false,
    latestEpisodeLabel: '96 ép. · VF & VOSTFR',
    tmdbId: 45782,
  },
  {
    id: 'vinland-saga',
    slug: 'vinland-saga',
    title: 'Vinland Saga',
    originalTitle: 'ヴィンランド・サガ',
    synopsis:
      'Élevé parmi les guerriers vikings, le jeune Thorfinn cherche à venger son père tout en découvrant le prix véritable de la guerre et de la liberté.',
    year: 2019,
    rating: 8.8,
    genres: ['Seinen', 'Action', 'Aventure', 'Drame'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#7C2D12',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 48,
    vostfrEpisodesCount: 48,
    isLatest: true,
    latestEpisodeLabel: '2 saisons · Ép. 48',
    tmdbId: 88803,
    seasons: [
      { seasonNumber: 1, label: 'Saison 1', slug: 'vinland-saga', vfEpisodesCount: 24, vostfrEpisodesCount: 24, year: 2019 },
      { seasonNumber: 2, label: 'Saison 2', slug: 'vinland-saga-2', vfEpisodesCount: 24, vostfrEpisodesCount: 24, year: 2023 },
    ],
  },
  {
    id: 'spy-x-family',
    slug: 'spy-x-family',
    title: 'Spy x Family',
    originalTitle: 'SPY×FAMILY',
    synopsis:
      'Pour mener à bien sa mission secrète, l’espion Twilight fonde une fausse famille avec une tueuse à gages et une enfant télépathe sans connaître leurs secrets.',
    year: 2022,
    rating: 8.6,
    genres: ['Comédie', 'Slice of Life', 'Action'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#BE123C',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 37,
    vostfrEpisodesCount: 37,
    isLatest: true,
    latestEpisodeLabel: '2 saisons · Ép. 37',
    tmdbId: 120089,
    seasons: [
      { seasonNumber: 1, label: 'Saison 1', slug: 'spy-x-family', vfEpisodesCount: 25, vostfrEpisodesCount: 25, year: 2022 },
      { seasonNumber: 2, label: 'Saison 2', slug: 'spy-x-family-2', vfEpisodesCount: 12, vostfrEpisodesCount: 12, year: 2023 },
    ],
  },
  {
    id: 'kaguya-sama',
    slug: 'kaguya-sama-love-is-war',
    title: 'Kaguya-sama: Love Is War',
    originalTitle: 'かぐや様は告らせたい',
    synopsis:
      'Au sein du prestigieux bureau des élèves, deux génies amoureux l’un de l’autre multiplient les stratagèmes pour forcer l’autre à avouer ses sentiments en premier.',
    year: 2019,
    rating: 8.6,
    genres: ['Romance', 'Comédie', 'Slice of Life'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#DB2777',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 37,
    vostfrEpisodesCount: 37,
    isLatest: false,
    latestEpisodeLabel: '37 ép. · VF & VOSTFR',
    tmdbId: 83121,
  },
  {
    id: 'tokyo-ghoul',
    slug: 'tokyo-ghoul',
    title: 'Tokyo Ghoul',
    originalTitle: '東京喰種',
    synopsis:
      'Rescapé d’une attaque de goule grâce à une greffe d’organes, Ken Kaneki devient mi-humain mi-goule et doit survivre dans les bas-fonds de Tokyo.',
    year: 2014,
    rating: 8.2,
    genres: ['Horreur', 'Dark Fantasy', 'Seinen', 'Surnaturel'],
    posterUrl: '',
    backdropUrl: HERO_ART,
    accentHue: '#991B1B',
    hasVf: true,
    hasVostfr: true,
    vfEpisodesCount: 48,
    vostfrEpisodesCount: 48,
    isLatest: false,
    latestEpisodeLabel: 'Intégrale · 48 ép.',
    tmdbId: 61374,
  },
];

export function buildSeedCatalog(): AnimeSeries[] {
  return SEED_ITEMS.map((item) => {
    const seasons: AnimeSeasonEntry[] | undefined = item.seasons?.map((s) => ({
      seasonNumber: s.seasonNumber,
      label: s.label,
      slug: s.slug || item.slug,
      hasVf: item.hasVf && s.vfEpisodesCount > 0,
      hasVostfr: item.hasVostfr && s.vostfrEpisodesCount > 0,
      vfPath:
        s.seasonNumber === 1 && item.hasVf ? `/anime/${item.slug}-vf/` : undefined,
      vostfrPath:
        s.seasonNumber === 1 && item.hasVostfr ? `/anime/${item.slug}/` : undefined,
      vfEpisodesCount: s.vfEpisodesCount,
      vostfrEpisodesCount: s.vostfrEpisodesCount,
      tmdbId: item.tmdbId,
      year: s.year || item.year,
    }));

    return {
      id: item.id,
      slug: item.slug,
      title: item.title,
      originalTitle: item.originalTitle,
      synopsis: item.synopsis,
      year: item.year,
      rating: item.rating,
      genres: item.genres,
      posterUrl: item.posterUrl,
      backdropUrl: item.backdropUrl,
      accentHue: item.accentHue,
      hasVf: item.hasVf,
      hasVostfr: item.hasVostfr,
      defaultLang: item.hasVf ? 'VF' : 'VOSTFR',
      vfPath: item.hasVf ? `/anime/${item.slug}-vf/` : undefined,
      vostfrPath: item.hasVostfr ? `/anime/${item.slug}/` : undefined,
      vfEpisodesCount: item.vfEpisodesCount,
      vostfrEpisodesCount: item.vostfrEpisodesCount,
      isLatest: item.isLatest,
      latestEpisodeLabel: item.latestEpisodeLabel,
      sourceSynced: true,
      tmdbId: item.tmdbId,
      isSeed: true,
      isAvailable: true,
      seasons,
      seasonsCount: seasons?.length || 1,
    };
  });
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
