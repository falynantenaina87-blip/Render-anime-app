import type { LanguageMode } from '../types/stream.ts';
import {
  decodeHtmlEntities,
  extractBalancedBlocksByOpenRegex,
  extractDirectMediaUrlsFromHtml,
  extractEpisodeNumberFromTextAndUrl,
  extractKnownEmbedUrlsFromHtml,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  normalizeCandidateUrl,
  normalizeSearchText,
  slugifyAnimeTitle,
  stripNonContentHtmlSections,
  type RawMadaraEntry,
} from './source1Parser.ts';

/**
 * Interface d'une entrée brute issue du catalogue multi-genre de la Source 3.
 * Comme la Source 3 propose des films, séries réelles et animes, ces métadonnées
 * permettent de filtrer et de ne retenir STRICTEMENT que les animes.
 */
export interface Source3CatalogEntry {
  title: string;
  url: string;
  type?: 'anime' | 'movie' | 'series' | 'unknown';
  categories?: string[];
  genres?: string[];
  tags?: string[];
  synopsis?: string;
  posterUrl?: string;
  year?: number;
}

export interface Source3EpisodeOption {
  number: number;
  label: string;
  url: string;
  linkId?: string;
  seasonNumber?: number;
  tmdbId?: string;
  tid?: string;
}

export interface Source3PlayerOption {
  index: number;
  label: string;
  url: string;
  value?: string;
  resolveKey?: string;
  playerIndex?: number;
}

export interface Source3StreamCandidate {
  label: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  url: string;
  quality?: string;
  nativeHeight?: number;
  isDirectDownload: boolean;
}

export interface CoflixResolveParams {
  tmdb?: string;
  tid?: string;
  type?: string;
  season?: number;
  episode?: number;
  anime?: string;
  resolveUrl?: string;
  resolveKey?: string;
}

/**
 * Mots-clés désignant sans ambiguïté une œuvre d'animation / anime japonais.
 */
export const ANIME_POSITIVE_KEYWORDS = new Set([
  'anime',
  'animé',
  'animes',
  'animés',
  'animation',
  'manga',
  'japonais',
  'japanese',
  'japan',
  'shonen',
  'shōnen',
  'seinen',
  'shojo',
  'shōjo',
  'isekai',
  'mecha',
]);

/**
 * Mots-clés de genres exclusifs au cinéma réel / séries non-animation.
 */
export const LIVE_ACTION_ONLY_KEYWORDS = new Set([
  'téléréalité',
  'reality-tv',
  'documentaire',
  'talk-show',
]);

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function extractSeasonAndEpisodeFromCoflix(
  text: string,
  url: string
): { seasonNumber?: number; episodeNumber?: number } {
  const combined = `${text} ${url}`;
  const sxE = combined.match(/\b(\d{1,2})x(\d{1,4})\b/i);
  if (sxE) {
    return {
      seasonNumber: Math.max(1, Number.parseInt(sxE[1], 10)),
      episodeNumber: Math.max(1, Number.parseInt(sxE[2], 10)),
    };
  }
  const sEp = combined.match(/\bs(?:aison)?\s*0*(\d{1,2})\s*[-_.\s·/]*[ée]p(?:isode)?\.?\s*0*(\d{1,4})\b/i);
  if (sEp) {
    return {
      seasonNumber: Math.max(1, Number.parseInt(sEp[1], 10)),
      episodeNumber: Math.max(1, Number.parseInt(sEp[2], 10)),
    };
  }
  const fallbackEp = extractEpisodeNumberFromTextAndUrl(text, url);
  return {
    seasonNumber: 1,
    episodeNumber: fallbackEp || undefined,
  };
}

export class Source3Parser {
  /**
   * Vérifie si une entrée de la Source 3 (site multi-genre) est bien un animé.
   */
  static isAnime(entry: Source3CatalogEntry): boolean {
    if (!entry || !entry.title) return false;

    const descriptors = [
      ...(entry.categories || []),
      ...(entry.genres || []),
      ...(entry.tags || []),
    ].map((d) => d.trim().toLowerCase());

    for (const desc of descriptors) {
      if (LIVE_ACTION_ONLY_KEYWORDS.has(desc)) return false;
    }

    // 1. Détection explicite par champ type
    if (entry.type === 'anime') return true;
    if (entry.type === 'movie') return false;

    // 2. Détection par URL (/anime/ ou /animes/ mais pas /film/ ou /serie/)
    const lowUrl = (entry.url || '').toLowerCase();
    if (
      lowUrl.includes('/anime/') ||
      lowUrl.includes('/animes/') ||
      lowUrl.includes('/animation/') ||
      lowUrl.includes('/manga/')
    ) {
      return true;
    }
    if (lowUrl.includes('/film/') || lowUrl.includes('/films/') || lowUrl.includes('/movie/')) {
      return false;
    }

    // 3. Détection par catégories / genres / tags
    for (const desc of descriptors) {
      for (const kw of ANIME_POSITIVE_KEYWORDS) {
        if (desc === kw || desc.includes(kw)) {
          return true;
        }
      }
    }

    // 4. Détection par texte titre / synopsis si mention explicite
    const lowTitle = entry.title.toLowerCase();
    if (
      lowTitle.includes('(anime)') ||
      lowTitle.includes('[anime]') ||
      lowTitle.includes(' saison ') ||
      lowTitle.includes(' vf ') ||
      lowTitle.includes(' vostfr ')
    ) {
      for (const kw of ['animation', 'anime', 'manga']) {
        if ((entry.synopsis || '').toLowerCase().includes(kw)) return true;
      }
    }

    return false;
  }

  /**
   * Filtre une liste brute multi-genre de la Source 3 pour ne conserver QUE les animés.
   */
  static filterAnimeOnly(items: Source3CatalogEntry[]): Source3CatalogEntry[] {
    return items.filter((item) => Source3Parser.isAnime(item));
  }

  /**
   * Extrait le nonce AJAX de `mdtheme_live_search` depuis le HTML de la Source 3 (Coflix/mdtheme).
   */
  static extractMdthemeNonce(html: string): string | undefined {
    const patterns = [
      /action=mdtheme_live_search(?:&amp;|&)nonce=([a-z0-9_-]{6,32})/i,
      /mdtheme_live_search["']?\s*[,;:\s][^;{}]{0,140}?["']?nonce["']?\s*[:=]\s*["']([a-z0-9_-]{6,32})["']/i,
      /["']?nonce["']?\s*[:=]\s*["']([a-z0-9_-]{6,32})["'][^;{}]{0,140}?mdtheme_live_search/i,
      /var\s+mdtheme(?:Vars|Ajax|Search|_ajax)\s*=\s*\{[^}]*["']?nonce["']?\s*:\s*["']([a-z0-9_-]{6,32})["']/i,
    ];
    for (const pat of patterns) {
      const m = html.match(pat);
      if (m?.[1]) return m[1].trim();
    }
    return undefined;
  }

  /**
   * Parse les résultats de recherche Coflix (`mdtheme_live_search` JSON ou `/recherche/?s=` HTML)
   * en excluant les films/séries non-animés et en conservant uniquement les animés (`/anime/...`).
   */
  static parseSearchResults(rawBody: string, baseUrl: string): RawMadaraEntry[] {
    const trimmed = rawBody.trim();
    if (!trimmed) return [];

    const results: RawMadaraEntry[] = [];
    const seenSlugs = new Set<string>();

    const pushEntry = (entry: Source3CatalogEntry) => {
      if (!Source3Parser.isAnime(entry)) return;
      const fullUrl = normalizeCandidateUrl(entry.url, baseUrl);
      if (!fullUrl || !isSafePublicHttpUrl(fullUrl)) return;
      let path = '';
      try {
        path = new URL(fullUrl).pathname;
      } catch {
        return;
      }
      // Ignorer liens généraux vers /animes/ ou /episode/... (on veut la fiche anime)
      const cleanPath = path.replace(/\/+$/, '');
      if (!cleanPath || cleanPath === '/animes' || cleanPath === '/anime') return;
      if (cleanPath.includes('/episode/')) return;
      const slug =
        cleanPath.split('/').filter(Boolean).pop()?.toLowerCase() || slugifyAnimeTitle(entry.title);
      if (!slug || seenSlugs.has(slug)) return;
      seenSlugs.add(slug);

      const lowTitle = entry.title.toLowerCase();
      const lang: LanguageMode = lowTitle.includes('vostfr')
        ? 'VOSTFR'
        : 'VF';

      results.push({
        slug,
        title: entry.title.replace(/\s+(?:vf|vostfr)$/i, '').trim() || entry.title,
        path: `${cleanPath}/`,
        posterUrl: entry.posterUrl,
        lang,
      });
    };

    // 1. Cas JSON (`wp-admin/admin-ajax.php?action=mdtheme_live_search`)
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const extractList = (node: unknown): unknown[] => {
          if (Array.isArray(node)) return node;
          if (node && typeof node === 'object') {
            const obj = node as Record<string, unknown>;
            if (Array.isArray(obj.data)) return obj.data;
            if (Array.isArray(obj.results)) return obj.results;
            if (Array.isArray(obj.items)) return obj.items;
            if (typeof obj.data === 'string') return [obj.data];
            if (obj.data && typeof obj.data === 'object') {
              return extractList(obj.data);
            }
          }
          return [];
        };

        const items = extractList(parsed);
        let embeddedHtml = '';
        for (const item of items) {
          if (typeof item === 'string') {
            embeddedHtml += `\n${item}`;
            continue;
          }
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const url = String(obj.url || obj.link || obj.permalink || obj.href || '').trim();
          const title = stripTags(String(obj.title || obj.name || obj.label || ''));
          if (!url || !title) continue;
          const rawType = String(obj.type || obj.post_type || obj.kind || '').toLowerCase();
          const genresRaw = Array.isArray(obj.genres)
            ? obj.genres.map((g) => String(g))
            : Array.isArray(obj.categories)
            ? obj.categories.map((c) => String(c))
            : [];
          const poster = typeof obj.poster === 'string'
            ? obj.poster
            : typeof obj.image === 'string'
            ? obj.image
            : typeof obj.thumbnail === 'string'
            ? obj.thumbnail
            : undefined;
          pushEntry({
            title,
            url,
            type:
              rawType === 'anime' || rawType === 'animes' || url.toLowerCase().includes('/anime/')
                ? 'anime'
                : rawType === 'movie' || rawType === 'film'
                ? 'movie'
                : 'unknown',
            genres: genresRaw,
            posterUrl: poster ? normalizeCandidateUrl(poster, baseUrl) || undefined : undefined,
          });
        }
        if (embeddedHtml) {
          for (const extra of Source3Parser.parseSearchResults(embeddedHtml, baseUrl)) {
            if (!seenSlugs.has(extra.slug)) {
              seenSlugs.add(extra.slug);
              results.push(extra);
            }
          }
        }
        if (results.length > 0) return results;
      } catch {
        // Fallback to HTML scan below
      }
    }

    // 2. Cas HTML (`/recherche/?s=...` ou `/animes/`)
    // Capture des cartes/liens `/anime/<slug>/` avec texte ou img alt/title
    const anchorRegex = /<a\s+[^>]*href=["']([^"']*\/anime\/[^"'?#]+[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = anchorRegex.exec(trimmed)) !== null) {
      const rawHref = m[1];
      const innerHtml = m[2];
      let text = stripTags(innerHtml);
      if (!text) {
        const altMatch = innerHtml.match(/\b(?:alt|title)=["']([^"']+)["']/i);
        if (altMatch) text = decodeHtmlEntities(altMatch[1].trim());
      }
      if (!text) {
        const pathSlug = rawHref.split('/').filter(Boolean).pop() || '';
        text = pathSlug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      }
      const imgMatch = innerHtml.match(/\b(?:src|data-src|data-lazy-src)=["']([^"']+)["']/i);
      const posterUrl = imgMatch?.[1]
        ? normalizeCandidateUrl(imgMatch[1], baseUrl) || undefined
        : undefined;

      pushEntry({
        title: text,
        url: rawHref,
        type: 'anime',
        posterUrl,
      });
    }

    return results;
  }

  /**
   * Parse les épisodes d'une fiche Coflix (`div.cf-episode-item`, liens `/episode/...-1x36/`,
   * ou `<select>`/`<a>` génériques).
   */
  static parseEpisodes(html: string, baseUrl?: string): Source3EpisodeOption[] {
    const episodes: Source3EpisodeOption[] = [];
    const seenKeys = new Set<string>();

    const tmdbMatch =
      html.match(/data-tmdb=["'](\d+)["']/i) ||
      html.match(/[?&]tmdb=(\d+)/i) ||
      html.match(/["']tmdb["']\s*:\s*["']?(\d+)["']?/i);
    const tidMatch =
      html.match(/data-tid=["'](\d+)["']/i) ||
      html.match(/[?&]tid=(\d+)/i) ||
      html.match(/["']tid["']\s*:\s*["']?(\d+)["']?/i);
    const globalTmdb = tmdbMatch?.[1];
    const globalTid = tidMatch?.[1];

    const addEp = (ep: Source3EpisodeOption) => {
      const sNum = ep.seasonNumber || 1;
      const key = `${sNum}:${ep.number}`;
      if (ep.number >= 1 && !seenKeys.has(key)) {
        seenKeys.add(key);
        episodes.push({
          ...ep,
          seasonNumber: sNum,
          tmdbId: ep.tmdbId || globalTmdb,
          tid: ep.tid || globalTid,
        });
      }
    };

    const mainHtml = stripNonContentHtmlSections(html);
    const baseAnimeSlug = (() => {
      const m = (baseUrl || '').match(/\/animes?\/([^/?#]+)/i);
      if (!m?.[1]) return '';
      return m[1]
        .toLowerCase()
        .replace(/-(?:vf|vostfr)$/i, '')
        .replace(/[^a-z0-9]/g, '');
    })();
    const extractEpisodeLinkAnimeSlug = (href: string): string => {
      const m = href.match(/\/episode\/([^/?#]+?)(?:-\d{1,2}x\d{1,4}|-saison-\d+|-ep(?:isode)?-\d+)(?:[/?#-]|$)/i);
      if (!m?.[1]) return '';
      return m[1]
        .toLowerCase()
        .replace(/-(?:vf|vostfr)$/i, '')
        .replace(/[^a-z0-9]/g, '');
    };

    // 1. Structure Coflix spécifique: `div.cf-episode-item` (gestion balises <div> imbriquées + <a> parent)
    const cfBlocks = extractBalancedBlocksByOpenRegex(
      mainHtml,
      /<div\b([^>]*class=["'][^"']*\bcf-episode-item\b[^"']*["'][^>]*)>/gi
    );
    const anchorBeforeIdxMap = new Map<number, string>();
    const wrappedCfRegex =
      /<a\s+[^>]*href=["']([^"']+)["'][^>]*>\s*<div\b[^>]*class=["'][^"']*\bcf-episode-item\b[^"']*["']/gi;
    let wm: RegExpExecArray | null;
    while ((wm = wrappedCfRegex.exec(mainHtml)) !== null) {
      const divPos = wm.index + wm[0].lastIndexOf('<div');
      anchorBeforeIdxMap.set(divPos, wm[1]);
    }
    const cfOpenRegex = /<div\b([^>]*class=["'][^"']*\bcf-episode-item\b[^"']*["'][^>]*)>/gi;
    let cfIdx = 0;
    let om: RegExpExecArray | null;
    while ((om = cfOpenRegex.exec(mainHtml)) !== null && cfIdx < cfBlocks.length) {
      const block = cfBlocks[cfIdx++];
      const outerHref = anchorBeforeIdxMap.get(om.index) || '';
      const attrs = block.attrs;
      const inner = block.inner;
      const innerHref =
        inner.match(/<a\s+[^>]*href=["']([^"']+)["']/i)?.[1] ||
        attrs.match(/\bdata-(?:url|href|link)=["']([^"']+)["']/i)?.[1] ||
        '';
      const rawUrl = outerHref || innerHref;
      const cleanLabel = stripTags(inner);
      const { seasonNumber, episodeNumber } = extractSeasonAndEpisodeFromCoflix(cleanLabel, rawUrl);
      const normUrl = rawUrl ? normalizeCandidateUrl(rawUrl, baseUrl) || rawUrl : '';
      if (episodeNumber && normUrl && isSafePublicHttpUrl(normUrl)) {
        addEp({
          number: episodeNumber,
          seasonNumber: seasonNumber || 1,
          label: cleanLabel || `Épisode ${episodeNumber}`,
          url: normUrl,
          linkId: `${seasonNumber || 1}x${episodeNumber}`,
        });
      }
    }

    // 2. Liens `/episode/<slug>-1x36/` dans la zone principale, filtrés pour ne pas absorber la sidebar d'autres animés
    const coflixEpLinkRegex =
      /<a\s+[^>]*href=["']([^"']*\/episode\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    const rawEpLinks: Array<{
      rawHref: string;
      rawText: string;
      seasonNumber?: number;
      episodeNumber?: number;
      fullUrl: string;
      epSeriesSlug: string;
    }> = [];
    let epLinkMatch: RegExpExecArray | null;
    while ((epLinkMatch = coflixEpLinkRegex.exec(mainHtml)) !== null) {
      const rawHref = epLinkMatch[1];
      const rawText = stripTags(epLinkMatch[2]);
      const { seasonNumber, episodeNumber } = extractSeasonAndEpisodeFromCoflix(rawText, rawHref);
      const fullUrl = normalizeCandidateUrl(rawHref, baseUrl);
      if (episodeNumber && fullUrl && isSafePublicHttpUrl(fullUrl)) {
        rawEpLinks.push({
          rawHref,
          rawText,
          seasonNumber,
          episodeNumber,
          fullUrl,
          epSeriesSlug: extractEpisodeLinkAnimeSlug(rawHref),
        });
      }
    }

    const cfAnchorSlugs = new Set(
      episodes.map((e) => extractEpisodeLinkAnimeSlug(e.url)).filter(Boolean)
    );
    const allowedSeriesSlugs = new Set<string>();
    if (baseAnimeSlug && rawEpLinks.some((r) => r.epSeriesSlug && r.epSeriesSlug.includes(baseAnimeSlug))) {
      allowedSeriesSlugs.add(baseAnimeSlug);
    } else if (cfAnchorSlugs.size > 0) {
      for (const s of cfAnchorSlugs) allowedSeriesSlugs.add(s);
    } else {
      const slugCounts = new Map<string, number>();
      for (const r of rawEpLinks) {
        if (r.epSeriesSlug) {
          slugCounts.set(r.epSeriesSlug, (slugCounts.get(r.epSeriesSlug) || 0) + 1);
        }
      }
      if (slugCounts.size > 1) {
        const sortedSlugs = Array.from(slugCounts.entries()).sort((a, b) => b[1] - a[1]);
        allowedSeriesSlugs.add(sortedSlugs[0][0]);
      }
    }

    for (const item of rawEpLinks) {
      if (
        allowedSeriesSlugs.size > 0 &&
        item.epSeriesSlug &&
        !Array.from(allowedSeriesSlugs).some(
          (allowed) => item.epSeriesSlug.includes(allowed) || allowed.includes(item.epSeriesSlug)
        )
      ) {
        continue;
      }
      addEp({
        number: item.episodeNumber!,
        seasonNumber: item.seasonNumber || 1,
        label: item.rawText || `Épisode ${item.episodeNumber}`,
        url: item.fullUrl,
        linkId: `${item.seasonNumber || 1}x${item.episodeNumber}`,
      });
    }

    if (episodes.length > 0) {
      return episodes.sort(
        (a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || a.number - b.number
      );
    }

    // 3. Fallback générique: <select id="...episode...">
    const selectMatch = html.match(
      /<select[^>]*(?:id|class|name)=["'][^"']*(?:episode|ep)[^"']*["'][^>]*>([\s\S]*?)<\/select>/i
    );
    if (selectMatch) {
      const optRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
      let m: RegExpExecArray | null;
      let fallbackNum = 1;
      while ((m = optRegex.exec(selectMatch[1])) !== null) {
        const attrs = m[1];
        const rawLabel = stripTags(m[2]);
        const val = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] || '';
        const { seasonNumber, episodeNumber } = extractSeasonAndEpisodeFromCoflix(rawLabel, val);
        const num = episodeNumber && episodeNumber > 0 ? episodeNumber : fallbackNum++;
        const targetUrl = normalizeCandidateUrl(val || rawLabel, baseUrl);
        if (targetUrl) {
          addEp({
            number: num,
            seasonNumber: seasonNumber || 1,
            label: rawLabel || `Épisode ${num}`,
            url: targetUrl,
            linkId: val || String(num),
          });
        }
      }
      if (episodes.length > 0) {
        return episodes.sort(
          (a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || a.number - b.number
        );
      }
    }

    // 4. Liens réguliers <a href="...">Épisode X</a> dans le contenu principal
    const linkRegex =
      /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?Épisode\s*\d+[\s\S]*?|[\s\S]*?EP\s*\d+[\s\S]*?)<\/a>/gi;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = linkRegex.exec(mainHtml)) !== null) {
      const rawHref = linkMatch[1];
      const rawText = stripTags(linkMatch[2]);
      const { seasonNumber, episodeNumber } = extractSeasonAndEpisodeFromCoflix(rawText, rawHref);
      if (episodeNumber && episodeNumber > 0) {
        const epSlug = extractEpisodeLinkAnimeSlug(rawHref);
        if (baseAnimeSlug && epSlug && !epSlug.includes(baseAnimeSlug) && !baseAnimeSlug.includes(epSlug)) {
          continue;
        }
        const fullUrl = normalizeCandidateUrl(rawHref, baseUrl);
        if (fullUrl && isSafePublicHttpUrl(fullUrl)) {
          addEp({
            number: episodeNumber,
            seasonNumber: seasonNumber || 1,
            label: rawText || `Épisode ${episodeNumber}`,
            url: fullUrl,
            linkId: String(episodeNumber),
          });
        }
      }
    }

    return episodes.sort(
      (a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || a.number - b.number
    );
  }

  /**
   * Extrait les paramètres pour l'API `/wp-json/coflix/v1/resolve` et `/wp-json/coflix/v1/play`
   * à partir du HTML de la page épisode (ex: `/episode/jujutsu-kaisen-1x36/`).
   */
  static extractCoflixResolveParams(
    html: string,
    pageUrl: string,
    fallbackSeason = 1,
    fallbackEpisode = 1,
    fallbackTmdbId?: number
  ): CoflixResolveParams {
    const unescaped = html.replace(/\\\//g, '/');

    // Direct /wp-json/coflix/v1/resolve URL in script or HTML
    const directResolveMatch = unescaped.match(
      /(https?:\/\/[^"'`\s<>]+\/wp-json\/coflix\/v1\/resolve\?[^"'`\s<>]+|\/wp-json\/coflix\/v1\/resolve\?[^"'`\s<>]+)/i
    );
    const resolveUrl = directResolveMatch?.[1]
      ? normalizeCandidateUrl(decodeHtmlEntities(directResolveMatch[1]), pageUrl) || undefined
      : undefined;

    const extractParam = (name: string): string | undefined => {
      const fromUrl = resolveUrl?.match(new RegExp(`[?&]${name}=([^&#]+)`, 'i'))?.[1];
      if (fromUrl) return decodeURIComponent(fromUrl);
      const fromDataAttr = unescaped.match(
        new RegExp(`data-${name}=["']([^"']+)["']`, 'i')
      )?.[1];
      if (fromDataAttr) return fromDataAttr.trim();
      const fromJson = unescaped.match(
        new RegExp(`["']${name}["']\\s*[:=]\\s*["']?([^"',}\\s<>]+)["']?`, 'i')
      )?.[1];
      return fromJson?.trim();
    };

    const tmdb = extractParam('tmdb') || (fallbackTmdbId ? String(fallbackTmdbId) : undefined);
    const tid = extractParam('tid') || extractParam('post_id') || extractParam('postId');
    const type = extractParam('type') || 'tv';
    const seasonRaw = extractParam('season');
    const episodeRaw = extractParam('episode');
    const season = seasonRaw ? Math.max(1, Number.parseInt(seasonRaw, 10) || fallbackSeason) : fallbackSeason;
    const episode = episodeRaw
      ? Math.max(1, Number.parseInt(episodeRaw, 10) || fallbackEpisode)
      : fallbackEpisode;
    const anime = extractParam('anime') || '1';

    const keyMatch = unescaped.match(/res\d+:tmdb\d+:[a-z]+:\d+:\d+:t\d+/i);
    const resolveKey = keyMatch?.[0] || (tmdb && tid ? `res4:tmdb${tmdb}:${type}:${season}:${episode}:t${tid}` : undefined);

    return {
      tmdb,
      tid,
      type,
      season,
      episode,
      anime,
      resolveUrl,
      resolveKey,
    };
  }

  /**
   * Parse la réponse JSON de `/wp-json/coflix/v1/resolve` pour obtenir la clé `k`,
   * les indices des lecteurs disponibles, et/ou les URLs d'embeds directes.
   */
  static parseCoflixResolveJson(
    rawJson: string,
    baseUrl?: string
  ): {
    resolveKey?: string;
    players: Source3PlayerOption[];
    directUrls: string[];
  } {
    const players: Source3PlayerOption[] = [];
    const directUrls: string[] = [];
    let resolveKey: string | undefined;

    try {
      const data = JSON.parse(rawJson) as unknown;
      const keyMatch = rawJson.match(/res\d+:tmdb\d+:[a-z]+:\d+:\d+:t\d+/i);
      if (keyMatch) resolveKey = keyMatch[0];

      const walk = (node: unknown, labelHint = '') => {
        if (!node) return;
        if (typeof node === 'string') {
          const clean = node.trim();
          if (clean.startsWith('http') && isSafePublicHttpUrl(clean) && !isIgnoredVideoHost(clean)) {
            directUrls.push(clean);
          }
          return;
        }
        if (Array.isArray(node)) {
          node.forEach((item, idx) => {
            if (item && typeof item === 'object') {
              const obj = item as Record<string, unknown>;
              const lbl = stripTags(
                String(obj.label || obj.name || obj.server || obj.host || labelHint || `Lecteur ${idx + 1}`)
              );
              const urlVal = String(obj.url || obj.embed || obj.src || obj.link || '').trim();
              const kVal = typeof obj.k === 'string' ? obj.k : resolveKey;
              const idxVal =
                typeof obj.i === 'number'
                  ? obj.i
                  : typeof obj.index === 'number'
                  ? obj.index
                  : idx;
              if (kVal && !resolveKey) resolveKey = kVal;
              if (!isIgnoredVideoHost(lbl) && !isIgnoredVideoHost(urlVal)) {
                const normUrl = urlVal ? normalizeCandidateUrl(urlVal, baseUrl) || urlVal : '';
                players.push({
                  index: players.length,
                  label: lbl || `Lecteur ${players.length + 1}`,
                  url: normUrl,
                  resolveKey: kVal,
                  playerIndex: idxVal,
                });
              }
            }
            walk(item, labelHint);
          });
          return;
        }
        if (typeof node === 'object') {
          const obj = node as Record<string, unknown>;
          if (typeof obj.k === 'string' && !resolveKey) resolveKey = obj.k;
          if (typeof obj.key === 'string' && obj.key.includes('tmdb') && !resolveKey) {
            resolveKey = obj.key;
          }
          for (const [k, v] of Object.entries(obj)) {
            if (k === 'servers' || k === 'players' || k === 'embeds' || k === 'items' || k === 'sources') {
              walk(v, k);
            } else if (typeof v === 'object' && v !== null) {
              walk(v, k);
            } else if (typeof v === 'string' && (v.startsWith('http') || v.startsWith('//'))) {
              const norm = normalizeCandidateUrl(v, baseUrl);
              if (norm && isSafePublicHttpUrl(norm) && !isIgnoredVideoHost(norm)) {
                directUrls.push(norm);
              }
            }
          }
        }
      };

      walk(data);
    } catch {
      // Non-JSON payload; scan for direct URLs/embeds
      for (const emb of extractKnownEmbedUrlsFromHtml(rawJson, baseUrl)) {
        if (!isIgnoredVideoHost(emb)) directUrls.push(emb);
      }
    }

    return {
      resolveKey,
      players,
      directUrls: Array.from(new Set(directUrls)),
    };
  }

  /**
   * Parse la réponse JSON (ou HTML) de `/wp-json/coflix/v1/play?k=...&i=...`.
   */
  static parseCoflixPlayJson(rawBody: string, baseUrl?: string): string[] {
    const urls: string[] = [];
    const seen = new Set<string>();
    const add = (raw?: string) => {
      if (!raw) return;
      const norm = normalizeCandidateUrl(decodeHtmlEntities(raw.replace(/\\\//g, '/')), baseUrl);
      if (norm && isSafePublicHttpUrl(norm) && !isIgnoredVideoHost(norm) && !seen.has(norm)) {
        seen.add(norm);
        urls.push(norm);
      }
    };

    try {
      const data = JSON.parse(rawBody) as unknown;
      const visit = (node: unknown) => {
        if (!node) return;
        if (typeof node === 'string') {
          if (node.includes('<iframe')) {
            for (const emb of extractKnownEmbedUrlsFromHtml(node, baseUrl)) add(emb);
          } else if (node.startsWith('http') || node.startsWith('//')) {
            add(node);
          }
          return;
        }
        if (Array.isArray(node)) {
          node.forEach(visit);
          return;
        }
        if (typeof node === 'object') {
          for (const v of Object.values(node as Record<string, unknown>)) {
            visit(v);
          }
        }
      };
      visit(data);
    } catch {
      for (const m of extractDirectMediaUrlsFromHtml(rawBody)) add(m.url);
      for (const emb of extractKnownEmbedUrlsFromHtml(rawBody, baseUrl)) add(emb);
    }

    return urls;
  }

  /**
   * Parse les lecteurs vidéo disponibles pour un épisode donné de la Source 3
   * (inclut boutons Coflix `button.cfp-item`, `button.cfp-menu-btn`, `<select>`, onglets).
   */
  static parsePlayers(html: string, baseUrl?: string): Source3PlayerOption[] {
    const players: Source3PlayerOption[] = [];
    const seen = new Set<string>();

    // 1. Boutons Coflix `button.cfp-item` / `button.cfp-menu-btn`
    const cfpRegex =
      /<button[^>]*class=["'][^"']*\b(?:cfp-item|cfp-menu-btn)\b[^"']*["']([^>]*)>([\s\S]*?)<\/button>/gi;
    let cfpMatch: RegExpExecArray | null;
    while ((cfpMatch = cfpRegex.exec(html)) !== null) {
      const attrs = cfpMatch[1] || '';
      const text = stripTags(cfpMatch[2] || '');
      const kAttr = attrs.match(/\bdata-k=["']([^"']+)["']/i)?.[1];
      const iAttr = attrs.match(/\bdata-i(?:ndex)?=["'](\d+)["']/i)?.[1];
      const urlAttr = attrs.match(/\bdata-(?:url|embed|src)=["']([^"']+)["']/i)?.[1] || '';
      const cleanLabel = text || `Lecteur ${players.length + 1}`;
      if (!isIgnoredVideoHost(cleanLabel) && !seen.has(cleanLabel.toLowerCase())) {
        seen.add(cleanLabel.toLowerCase());
        players.push({
          index: players.length,
          label: cleanLabel,
          value: urlAttr || kAttr,
          url: urlAttr ? normalizeCandidateUrl(urlAttr, baseUrl) || urlAttr : '',
          resolveKey: kAttr,
          playerIndex: iAttr ? Number.parseInt(iAttr, 10) : players.length,
        });
      }
    }
    if (players.length > 0) return players;

    // 2. <select id="...player|server|lecteur...">
    const selectMatch = html.match(
      /<select[^>]*(?:id|class|name)=["'][^"']*(?:player|server|lecteur|host)[^"']*["'][^>]*>([\s\S]*?)<\/select>/i
    );
    if (selectMatch) {
      const optRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
      let m: RegExpExecArray | null;
      let idx = 0;
      while ((m = optRegex.exec(selectMatch[1])) !== null) {
        const attrs = m[1];
        const rawLabel = stripTags(m[2]);
        const val = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] || '';
        const normUrl = normalizeCandidateUrl(val, baseUrl);
        if (rawLabel && !isIgnoredVideoHost(rawLabel)) {
          players.push({
            index: idx++,
            label: rawLabel,
            value: val,
            url: normUrl || val,
          });
        }
      }
      if (players.length > 0) return players;
    }

    // 3. Boutons d'onglets lecteurs (tab-btn, server-item, etc.)
    const btnRegex =
      /<(?:button|a|li)[^>]*(?:class|data-player|data-embed|data-url)=["']([^"']*)["'][^>]*>([\s\S]*?)<\/(?:button|a|li)>/gi;
    let bMatch: RegExpExecArray | null;
    let pIdx = 0;
    while ((bMatch = btnRegex.exec(html)) !== null) {
      const attr = bMatch[1];
      const text = stripTags(bMatch[2]);
      const lower = text.toLowerCase();
      if (
        (lower.includes('lecteur') ||
          lower.includes('player') ||
          lower.includes('serveur') ||
          lower.includes('server') ||
          lower.includes('hd') ||
          lower.includes('sibnet') ||
          lower.includes('vid') ||
          lower.includes('stream')) &&
        !isIgnoredVideoHost(text) &&
        !seen.has(text)
      ) {
        seen.add(text);
        players.push({
          index: pIdx++,
          label: text,
          value: attr,
          url: normalizeCandidateUrl(attr, baseUrl) || attr,
        });
      }
    }

    return players;
  }

  /**
   * Extrait tous les flux directs (MP4, HLS m3u8) et embeds connus depuis le HTML de l'épisode Source 3.
   */
  static extractStreams(html: string, pageUrl?: string): Source3StreamCandidate[] {
    const candidates: Source3StreamCandidate[] = [];
    const seenUrls = new Set<string>();

    // 1. Recherche de médias directs MP4 / HLS
    const directMedia = extractDirectMediaUrlsFromHtml(html);
    for (const d of directMedia) {
      if (!seenUrls.has(d.url) && !isIgnoredVideoHost(d.url)) {
        seenUrls.add(d.url);
        candidates.push({
          label: d.format === 'HLS' ? 'Lecteur HLS' : 'Téléchargement Direct MP4',
          format: d.format === 'HLS' ? 'HLS' : d.format === 'MP4' ? 'MP4' : 'VIDEO',
          url: d.url,
          quality: '1080P',
          isDirectDownload: d.format === 'MP4',
        });
      }
    }

    // 2. Recherche d'iframes et embeds connus
    const embeds = extractKnownEmbedUrlsFromHtml(html, pageUrl);
    for (const emb of embeds) {
      if (!seenUrls.has(emb) && !isIgnoredVideoHost(emb)) {
        seenUrls.add(emb);
        candidates.push({
          label: 'Lecteur Intégré',
          format: 'EMBED',
          url: emb,
          quality: 'HD',
          isDirectDownload: false,
        });
      }
    }

    return candidates;
  }
}

export function matchCoflixAnimeSlug(series: { title: string; slug: string; originalTitle?: string }): string {
  const candidates = [series.slug, series.title, series.originalTitle]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map((v) => slugifyAnimeTitle(v).replace(/-(?:vf|vostfr)$/, ''));
  return candidates[0] || normalizeSearchText(series.title).replace(/\s+/g, '-');
}
