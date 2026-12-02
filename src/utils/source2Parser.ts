import {
  extractEpisodeNumberFromTextAndUrl,
  extractKnownEmbedUrlsFromHtml,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  normalizeCandidateUrl,
  normalizeSearchText,
  type RawMadaraEntry,
} from './source1Parser.ts';
import type { LanguageMode } from '../types/stream.ts';

/**
 * Adaptateur de robot / parser pour la Source 2 (Style Anime-Sama / VidGrab).
 */
export interface Source2EpisodeOption {
  number: number;
  label: string;
  linkId: string;
  url?: string;
}

export interface Source2PlayerOption {
  index: number;
  label: string;
  value?: string;
  url?: string;
}

export interface Source2StreamQuality {
  quality: string;
  url: string;
}

export class Source2Parser {
  /**
   * Extrait les options d'épisodes depuis `select#selectEpisodes` (sans mélanger `#selectLecteurs`)
   * ou depuis les tableaux JavaScript type Anime-Sama (`var eps1 = [...]`).
   */
  static parseEpisodes(html: string, baseUrl?: string): Source2EpisodeOption[] {
    const episodes: Source2EpisodeOption[] = [];
    const seenNumbers = new Set<number>();

    const selectMatch = html.match(
      /<select[^>]*id=["']selectEpisodes["'][^>]*>([\s\S]*?)<\/select>/i
    );
    let targetBlock = selectMatch ? selectMatch[1] : '';

    if (!targetBlock) {
      const cleanedHtml = html.replace(
        /<select[^>]*id=["']selectLecteurs["'][^>]*>[\s\S]*?<\/select>/gi,
        ''
      );
      const candidateSelects = Array.from(
        cleanedHtml.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)
      );
      for (const s of candidateSelects) {
        const attrs = s[1] || '';
        const inner = s[2] || '';
        const isEpisodeSelect =
          /\b(?:episode|episodes|selectepisodes)\b/i.test(attrs) ||
          /<option[^>]*(?:[?&]l=|[?&]ep=|episode|épisode)/i.test(inner);
        if (isEpisodeSelect) {
          targetBlock = inner;
          break;
        }
      }
    }

    if (targetBlock) {
      const optionRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
      let match: RegExpExecArray | null;
      let num = 1;

      while ((match = optionRegex.exec(targetBlock)) !== null) {
        const attrs = match[1];
        const val = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] || '';
        const label = match[2].replace(/<[^>]+>/g, '').trim();
        const lowerLabel = label.toLowerCase();
        if (!val && (!label || lowerLabel.includes('choisir') || lowerLabel.includes('épisode'))) {
          if (lowerLabel.startsWith('choisir') || lowerLabel.startsWith('sélection')) continue;
        }

        const extractedNum = extractEpisodeNumberFromTextAndUrl(label, val);
        const episodeNumber =
          extractedNum !== null && Number.isFinite(extractedNum) && extractedNum > 0
            ? extractedNum
            : num;
        num = Math.max(num + 1, episodeNumber + 1);

        const linkIdMatch = val.match(/[?&]l=([^&#]+)/i) || val.match(/(\d+)/);
        const linkId = linkIdMatch ? linkIdMatch[1] : val || String(episodeNumber);
        const resolvedUrl = val ? normalizeCandidateUrl(val, baseUrl) || undefined : undefined;

        if (!seenNumbers.has(episodeNumber)) {
          seenNumbers.add(episodeNumber);
          episodes.push({
            number: episodeNumber,
            label: label || `Épisode ${episodeNumber}`,
            linkId,
            url: resolvedUrl,
          });
        }
      }
    }

    if (episodes.length > 0) {
      return episodes.sort((a, b) => a.number - b.number);
    }

    // Fallback: Anime-Sama `episodes.js` format (`var eps1 = [...]`, `var eps2 = [...]`, etc.)
    // Preserve exact 1-based slot index across ALL player arrays so sparse eps1 never shifts or drops episodes.
    const slotBestUrl = new Map<number, { url: string; preferred: boolean }>();
    const epsArrayRegex = /\bvar\s+eps\d+\s*=\s*\[([\s\S]*?)\]/gi;
    let epsArrMatch: RegExpExecArray | null;

    while ((epsArrMatch = epsArrayRegex.exec(html)) !== null) {
      const body = epsArrMatch[1];
      const rawItems = Array.from(body.matchAll(/["']([^"']*)["']/g)).map((x) => x[1].trim());
      for (let i = 0; i < rawItems.length; i++) {
        const raw = rawItems[i];
        if (!raw) continue;
        const candidateUrl = normalizeCandidateUrl(raw, baseUrl);
        if (!candidateUrl) continue;
        const epNum = i + 1;
        const isPreferred = !isIgnoredVideoHost(candidateUrl);
        const existing = slotBestUrl.get(epNum);
        if (!existing || (!existing.preferred && isPreferred)) {
          slotBestUrl.set(epNum, { url: candidateUrl, preferred: isPreferred });
        }
      }
    }

    for (const [epNum, info] of Array.from(slotBestUrl.entries()).sort((a, b) => a[0] - b[0])) {
      episodes.push({
        number: epNum,
        label: `Épisode ${epNum}`,
        linkId: String(epNum),
        url: info.url,
      });
    }

    return episodes;
  }

  /**
   * Extrait les lecteurs disponibles depuis `select#selectLecteurs` (ou `var eps1..eps4`).
   */
  static parsePlayers(html: string, baseUrl?: string): Source2PlayerOption[] {
    const players: Source2PlayerOption[] = [];
    const selectMatch = html.match(
      /<select[^>]*id=["']selectLecteurs["'][^>]*>([\s\S]*?)<\/select>/i
    );
    if (selectMatch) {
      const optionRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
      let match: RegExpExecArray | null;
      let idx = 0;

      while ((match = optionRegex.exec(selectMatch[1])) !== null) {
        const attrs = match[1];
        const value = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1];
        const dataSrc = attrs.match(/\bdata-(?:src|url|embed)=["']([^"']*)["']/i)?.[1];
        const label = match[2].replace(/<[^>]+>/g, '').trim();
        const rawUrl = dataSrc || (value && value.includes('http') ? value : undefined);
        if (!label || isIgnoredVideoHost(label) || (rawUrl && isIgnoredVideoHost(rawUrl))) {
          continue;
        }
        players.push({
          index: idx++,
          label,
          value,
          url: rawUrl ? normalizeCandidateUrl(rawUrl, baseUrl) || undefined : undefined,
        });
      }
      return players;
    }

    // Fallback: Anime-Sama `var eps1 = [...]`, `var eps2 = [...]`
    const epsNamesRegex = /\bvar\s+(eps(\d+))\s*=\s*\[/gi;
    let m: RegExpExecArray | null;
    while ((m = epsNamesRegex.exec(html)) !== null) {
      players.push({
        index: players.length,
        label: `Lecteur ${m[2]}`,
        value: m[1],
      });
    }
    return players;
  }

  /**
   * Extrait les URLs d'embed pour un épisode donné depuis `episodes.js` ou les scripts/iframes HTML,
   * en ignorant totalement VOE.
   */
  static extractEpisodeEmbeds(
    html: string,
    episodeNumber: number,
    baseUrl?: string
  ): string[] {
    const urls: string[] = [];
    const seen = new Set<string>();
    const pushUrl = (raw?: string) => {
      if (!raw) return;
      const normalized = normalizeCandidateUrl(raw, baseUrl);
      if (normalized && !seen.has(normalized) && !isIgnoredVideoHost(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    };

    // 1. Anime-Sama JS arrays: `var eps1 = [...]`, `var eps2 = [...]`, etc.
    const arrayRegex = /\bvar\s+eps\d+\s*=\s*\[([\s\S]*?)\]/gi;
    let m: RegExpExecArray | null;
    let foundEpsArrays = false;
    while ((m = arrayRegex.exec(html)) !== null) {
      foundEpsArrays = true;
      const items = Array.from(m[1].matchAll(/["']([^"']+)["']/g)).map((x) => x[1]);
      const epUrl = items[episodeNumber - 1];
      if (epUrl) pushUrl(epUrl);
    }

    // 2. VidGrab / inline HTML embeds & player options
    for (const p of Source2Parser.parsePlayers(html, baseUrl)) {
      if (p.url) pushUrl(p.url);
    }
    if (!foundEpsArrays) {
      for (const found of extractKnownEmbedUrlsFromHtml(html, baseUrl)) {
        pushUrl(found);
      }
    }

    return urls;
  }

  /**
   * Extrait les liens de saisons numérotés depuis une fiche `/catalogue/<slug>/` Source 2.
   */
  static parseSeasonLinksWithNumbers(
    html: string,
    baseUrl: string,
    lang: LanguageMode
  ): Array<{ seasonNumber: number; label: string; url: string }> {
    const suffix = lang === 'VF' ? 'vf' : 'vostfr';
    const found: Array<{ seasonNumber: number; label: string; url: string }> = [];
    const seen = new Set<string>();

    const extractSeasonNumber = (rawUrl: string, rawLabel = ''): number | null => {
      const target = `${rawUrl} ${rawLabel}`.toLowerCase();
      // Skip specials/films/hors-série from numbered main season slots unless no digit
      if (/\b(?:hs|hors[-_\s]?serie|oav|ova|film|movie|special)\b/i.test(target) && !/saison[-_\s]?(\d+)\b/i.test(rawUrl)) {
        return null;
      }
      const m =
        rawUrl.match(/(?:saison|season)[-_]?(\d{1,2})\b/i) ||
        rawLabel.match(/(?:saison|season)\s*(\d{1,2})\b/i);
      if (m?.[1]) {
        const n = Number.parseInt(m[1], 10);
        if (n >= 1 && n <= 20) return n;
      }
      if (/\/saison[-_]?(\d{1,2})hs/i.test(rawUrl)) return null;
      return 1;
    };

    const pushCandidate = (rawPath: string, rawLabel = '') => {
      const lower = rawPath.toLowerCase();
      if (
        !lower.includes(`/${suffix}`) &&
        !lower.endsWith(`-${suffix}`) &&
        !lower.endsWith(`-${suffix}/`)
      ) {
        return;
      }
      const normalized = normalizeCandidateUrl(rawPath, baseUrl);
      if (!normalized) return;
      const finalUrl = normalized.endsWith('/') ? normalized : `${normalized}/`;
      if (seen.has(finalUrl)) return;
      const seasonNumber = extractSeasonNumber(finalUrl, rawLabel);
      if (seasonNumber === null) return;
      seen.add(finalUrl);
      found.push({
        seasonNumber,
        label: rawLabel.trim() || `Saison ${seasonNumber}`,
        url: finalUrl,
      });
    };

    // Match Anime-Sama panneauAnime("Saison 2", "saison2/vf")
    const panneauRegex = /panneauAnime\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*\)/gi;
    let pm: RegExpExecArray | null;
    while ((pm = panneauRegex.exec(html)) !== null) {
      pushCandidate(pm[2].trim(), pm[1].trim());
    }

    // Match standard <a href="...">Label</a>
    const anchorRegex = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am: RegExpExecArray | null;
    while ((am = anchorRegex.exec(html)) !== null) {
      const rawUrl = am[1].trim();
      const rawLabel = am[2].replace(/<[^>]+>/g, '').trim();
      pushCandidate(rawUrl, rawLabel);
    }

    // Match bare href/panneau single-arg fallback
    const hrefRegex = /(?:href|panneauAnime)\s*(?:=|\()\s*["']([^"']+)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = hrefRegex.exec(html)) !== null) {
      pushCandidate(m[1].trim(), '');
    }

    return found.sort((a, b) => a.seasonNumber - b.seasonNumber);
  }

  /**
   * Extrait les liens de saisons/langues depuis une fiche `/catalogue/<slug>/` Source 2.
   */
  static parseSeasonLinks(html: string, baseUrl: string, lang: LanguageMode): string[] {
    return Source2Parser.parseSeasonLinksWithNumbers(html, baseUrl, lang).map((s) => s.url);
  }

  /**
   * Extrait et catégorise les flux HLS VidGrab (`_n/` = natif HD, `_l/` = 480P)
   * sans dupliquer inutilement ni inventer une URL invalide.
   */
  static extractQualitiesFromHls(masterUrl: string): Source2StreamQuality[] {
    const qualities: Source2StreamQuality[] = [];
    if (!masterUrl) return qualities;

    const clean = masterUrl.trim();
    if (!isSafePublicHttpUrl(clean)) return qualities;

    if (clean.includes('_n/')) {
      qualities.push({ quality: '1080P', url: clean });
      const lowUrl = clean.replace('_n/', '_l/');
      if (isSafePublicHttpUrl(lowUrl)) {
        qualities.push({ quality: '480P', url: lowUrl });
      }
    } else if (clean.includes('_l/')) {
      const highUrl = clean.replace('_l/', '_n/');
      if (isSafePublicHttpUrl(highUrl)) {
        qualities.push({ quality: '1080P', url: highUrl });
      }
      qualities.push({ quality: '480P', url: clean });
    } else {
      qualities.push({ quality: 'AUTO', url: clean });
    }

    return qualities;
  }

  /**
   * Extrait les fiches d'animés depuis une page recherche Source 2 (cards `/catalogue/...`).
   */
  static parseSearchHtml(html: string, baseUrl?: string): RawMadaraEntry[] {
    const results: RawMadaraEntry[] = [];
    const seen = new Set<string>();
    const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;

    while ((m = anchorRegex.exec(html)) !== null) {
      const attrs = m[1];
      const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
      if (!hrefMatch) continue;
      const href = hrefMatch[1];
      const slugMatch = href.match(/\/(?:catalogue|anime)\/([^/?#]+)/i);
      if (!slugMatch) continue;
      const slug = slugMatch[1].toLowerCase();
      if (seen.has(slug)) continue;

      const textTitle = m[2].replace(/<[^>]+>/g, '').trim();
      const titleAttr = attrs.match(/\btitle=["']([^"']+)["']/i)?.[1] || '';
      const title = (textTitle || titleAttr).trim();
      if (!title || normalizeSearchText(title).length < 2) continue;

      const snippet = html.slice(Math.max(0, m.index - 300), m.index + m[0].length + 250);
      const img =
        snippet.match(/<img[^>]*\b(?:data-src|src)=["']([^"']+)["']/i)?.[1] || undefined;

      seen.add(slug);
      results.push({
        slug,
        title,
        path: `/catalogue/${slug}/`,
        posterUrl: img ? normalizeCandidateUrl(img, baseUrl) || undefined : undefined,
      });
    }

    return results;
  }
}
