import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  buildDownloadQualityChoices,
  buildSearchQueryVariants,
  buildSlugCandidates,
  clampAdSeconds,
  compactSearchKey,
  detectAntiBotChallenge,
  expandSpacingAndPunctuationVariants,
  extractAjaxSearchProIds,
  extractAllIframeSrcs,
  extractDirectMediaUrlsFromHtml,
  extractDirectMp4FromEmbedHtml,
  extractEmbedMediaStreams,
  extractEmbedQualityOptions,
  extractEmbedRedirectUrl,
  extractEpisodeNumberFromTextAndUrl,
  extractKnownEmbedUrlsFromHtml,
  extractMadaraHostOptionMetas,
  extractMyTvQualityOptions,
  extractPrimaryIframeSrc,
  findBestCatalogMatch,
  formatEpisodeLabel,
  hasJapaneseChars,
  heightToQualityLabel,
  isDeadEmbedPageHtml,
  isHlsStreamUrl,
  isHtmlPayloadSample,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  mapAniListMediaToSeries,
  mapTmdbTvResultToSeries,
  mergeVfVostfrSeries,
  normalizeSearchText,
  normalizeSourceSlug,
  parseAjaxSearchProResponse,
  parseHlsMasterPlaylist,
  parseMadaraEpisodesHtml,
  parseMadaraHostsHtml,
  parseMadaraSearchHtml,
  pickMainMyTvVideoUrl,
  qualityLabelToHeight,
  rewriteHlsPlaylistUrls,
  selectBestParallelCandidate,
  selectBestSourceResolution,
  slugifyAnimeTitle,
} from './source1Parser';
import { Source2Parser } from './source2Parser';
import { SUPABASE_SQL_SETUP } from '../../server/supabaseClient';
import {
  probeVideoMetadata,
  resolveFfprobeBinary,
} from '../../server/mediaConverter';
import {
  inferVideoContentTypeAndExtension,
  probeRemoteVideoStream,
} from '../../server/streamProxy';
import {
  UNAVAILABLE_CACHE_TTL_MS,
  createEmptyMemoryState,
  getAnimeAvailability,
  getRememberedPlayer,
  matchHostFromMemory,
  recordAnimeAvailability,
  recordWorkerTaskLog,
  recordWorkingPlayer,
  summarizeMemoryState,
} from './playbackMemory';
import { getAnimePopularityPriority, pickNextAnimeForWorker } from './workerQueue';
import type { AnimeSeries } from '../types/stream';

test('normalizeSourceSlug detects VF vs VOSTFR slugs accurately', () => {
  assert.deepEqual(normalizeSourceSlug('bleach-vf'), {
    baseSlug: 'bleach',
    lang: 'VF',
  });
  assert.deepEqual(normalizeSourceSlug('naruto'), {
    baseSlug: 'naruto',
    lang: 'VOSTFR',
  });
  assert.deepEqual(normalizeSourceSlug('solo-leveling-vostfr'), {
    baseSlug: 'solo-leveling',
    lang: 'VOSTFR',
  });
});

test('mergeVfVostfrSeries merges VF and VOSTFR entries under one card with VF default', () => {
  const merged = mergeVfVostfrSeries([
    { slug: 'naruto', title: 'Naruto', path: '/anime/naruto/' },
    { slug: 'naruto-vf', title: 'Naruto (VF)', path: '/anime/naruto-vf/' },
    { slug: 'frieren', title: 'Frieren', path: '/anime/frieren/' },
  ]);

  assert.equal(merged.length, 2);
  assert.equal(merged[0].title, 'Naruto');
  assert.equal(merged[0].hasVf, true);
  assert.equal(merged[0].hasVostfr, true);
  assert.equal(merged[0].defaultLang, 'VF');
  assert.equal(merged[0].vfPath, '/anime/naruto-vf/');
  assert.equal(merged[0].vostfrPath, '/anime/naruto/');

  assert.equal(merged[1].title, 'Frieren');
  assert.equal(merged[1].hasVf, false);
  assert.equal(merged[1].hasVostfr, true);
  assert.equal(merged[1].defaultLang, 'VOSTFR');
});

test('parseMadaraEpisodesHtml extracts from selectpicker_chapter and wp-manga-chapter fallback', () => {
  const html = `
    <select class="c-selectpicker selectpicker_chapter">
      <option value="3" data-redirect="bleach-003-vf">3</option>
      <option value="1" data-redirect="bleach-001-vf">1</option>
      <option value="2" data-redirect="bleach-002-vf">2</option>
    </select>
  `;
  const eps = parseMadaraEpisodesHtml(html);
  assert.deepEqual(
    eps.map((e) => e.number),
    [1, 2, 3]
  );
  assert.equal(eps[0].slug, 'bleach-001-vf');

  const wpHtml = `
    <ul>
      <li class="wp-manga-chapter"><a href="https://source.example.com/anime/naruto/episode-02/">Épisode 02</a></li>
      <li class="wp-manga-chapter"><a href="https://source.example.com/anime/naruto/episode-01/">Épisode 01</a></li>
    </ul>
  `;
  const wpEps = parseMadaraEpisodesHtml(wpHtml);
  assert.deepEqual(
    wpEps.map((e) => e.number),
    [1, 2]
  );
  assert.equal(wpEps[0].href, 'https://source.example.com/anime/naruto/episode-01/');

  // Crucial test for numbered titles (e.g. Shingeki no Kyojin 3 VF):
  // Must NOT match the title number "3" on every option, and must detect all 24 episodes!
  const snkOptions = Array.from({ length: 24 }, (_, i) => {
    const epNum = i + 1;
    const epPadded = epNum < 10 ? `0${epNum}` : `${epNum}`;
    return `<option value="https://source.example.com/anime/shingeki-no-kyojin-3-vf/episode-${epPadded}/" data-redirect="https://source.example.com/anime/shingeki-no-kyojin-3-vf/episode-${epPadded}/">Shingeki no Kyojin 3 VF - Épisode ${epPadded}</option>`;
  }).join('\n');
  const snkHtml = `<select class="selectpicker_chapter">${snkOptions}</select>`;

  const snkEps = parseMadaraEpisodesHtml(snkHtml);
  assert.equal(snkEps.length, 24);
  assert.equal(snkEps[0].number, 1);
  assert.equal(snkEps[23].number, 24);
  assert.equal(snkEps[23].slug, `episode-24`);
});

test('extractEpisodeNumberFromTextAndUrl handles title numbers, seasons, and various formats', () => {
  assert.equal(
    extractEpisodeNumberFromTextAndUrl('Shingeki no Kyojin 3 VF - Épisode 01', '/anime/shingeki-no-kyojin-3-vf/episode-01/'),
    1
  );
  assert.equal(
    extractEpisodeNumberFromTextAndUrl('Shingeki no Kyojin 3 VF - Épisode 24', '/anime/shingeki-no-kyojin-3-vf/episode-24/'),
    24
  );
  assert.equal(extractEpisodeNumberFromTextAndUrl('Spy x Family 2 - 05', '/anime/spy-x-family-2/05/'), 5);
  assert.equal(extractEpisodeNumberFromTextAndUrl('Mob Psycho 100 - Ep 1', '/anime/mob-psycho-100/ep-1/'), 1);
  assert.equal(extractEpisodeNumberFromTextAndUrl('Tokyo Ghoul:re 2 - Episode 12', '/anime/tokyo-ghoul-re-2/episode-12'), 12);
  assert.equal(extractEpisodeNumberFromTextAndUrl('Saison 3 - Épisode 14'), 14);
  assert.equal(extractEpisodeNumberFromTextAndUrl('S3 E10'), 10);
  assert.equal(extractEpisodeNumberFromTextAndUrl('3', 'bleach-003-vf'), 3);
  assert.equal(extractEpisodeNumberFromTextAndUrl('01'), 1);
  assert.equal(extractEpisodeNumberFromTextAndUrl('One Piece 1080'), 1080);
});

test('parseMadaraHostsHtml and extractMadaraHostOptionMetas exclude VOE and Moon and parse valid hosts', () => {
  const html = `
    <select class="selectpicker host-select">
      <option value="https://voe.sx/e/abc123">LECTEUR VOE</option>
      <option value="1">LECTEUR Stape</option>
      <option data-src="//filemoon.sx/e/xyz">LECTEUR MOON</option>
      <option value="0">LECTEUR myTV</option>
    </select>
  `;
  const ranked = parseMadaraHostsHtml(html);
  assert.deepEqual(
    ranked.map((r) => r.normalizedType),
    ['mytv', 'stape']
  );

  const metas = extractMadaraHostOptionMetas(html);
  assert.equal(metas.some((m) => m.label.toLowerCase().includes('voe')), false);
  assert.equal(metas.some((m) => m.label.toLowerCase().includes('moon')), false);
});

test('isDeadEmbedPageHtml, extractKnownEmbedUrlsFromHtml (excluding VOE/Moon), and extractDirectMp4FromEmbedHtml work properly', () => {
  assert.equal(isDeadEmbedPageHtml(200, '<div><h1>Sorry</h1><p>This video not found!</p></div>'), true);
  assert.equal(isDeadEmbedPageHtml(200, '<video src="https://cdn.example.com/ok.mp4"></video>'), false);

  const embeds = extractKnownEmbedUrlsFromHtml(
    `<iframe src="https://my.mail.ru/video/embed/111"></iframe><script>var mirrors=["https:\\/\\/voe.sx\\/e\\/999", "https:\\/\\/filemoon.sx\\/e\\/888", "https:\\/\\/vidmoly.to\\/embed-222.html"];</script>`
  );
  assert.deepEqual(embeds, ['https://my.mail.ru/video/embed/111', 'https://vidmoly.to/embed-222.html']);

  assert.equal(isIgnoredVideoHost('https://voe.sx/e/abc'), true);
  assert.equal(isIgnoredVideoHost('LECTEUR VOE'), true);
  assert.equal(isIgnoredVideoHost('https://cdn.voecdn.net/video.mp4'), true);
  assert.equal(isIgnoredVideoHost('LECTEUR MOON'), true);
  assert.equal(isIgnoredVideoHost('https://filemoon.sx/e/xyz'), true);
  assert.equal(isIgnoredVideoHost('https://moonplayer.org/e/123'), true);
  assert.equal(isIgnoredVideoHost('LECTEUR myTV'), false);

  assert.equal(
    extractDirectMp4FromEmbedHtml('https://video.sibnet.ru/shell.php?videoid=1', 'player.src([{src: "/v/abc/test.mp4"}])'),
    'https://video.sibnet.ru/v/abc/test.mp4'
  );
  assert.equal(
    extractDirectMp4FromEmbedHtml('https://sendvid.com/embed/123', 'var video_source = "//cdn.sendvid.com/ep1.mp4";'),
    'https://cdn.sendvid.com/ep1.mp4'
  );
});

test('pickMainMyTvVideoUrl skips pre-roll ads and truncated ~13-min splits in favor of full 24-min MP4', () => {
  const picked = pickMainMyTvVideoUrl([
    { key: '720p', url: 'https://cdn.example.com/preroll-ad.mp4', durationSec: 24 },
    { key: '1080p', url: 'https://cdn.example.com/half-part-1080.mp4', durationSec: 780 },
    { key: '480p', url: 'https://cdn.example.com/ep-480.mp4', durationSec: 1420 },
    { key: '720p', url: 'https://cdn.example.com/ep-720.mp4', durationSec: 1420 },
  ]);
  assert.deepEqual(picked, {
    url: 'https://cdn.example.com/ep-720.mp4',
    quality: '720P',
    durationSec: 1420,
  });
});

test('extractAllIframeSrcs handles lazy data-src, protocol-relative URLs, and skips ad frames', () => {
  const html = `
    <iframe src="https://doubleclick.net/ad/frame"></iframe>
    <iframe src="about:blank" data-src="//my.mail.ru/video/embed/123456"></iframe>
  `;
  const srcs = extractAllIframeSrcs(html);
  assert.deepEqual(srcs, ['https://my.mail.ru/video/embed/123456']);
  assert.equal(
    extractPrimaryIframeSrc('<iframe src="javascript:alert(1)"></iframe>'),
    null
  );
});

test('extractDirectMediaUrlsFromHtml and detectAntiBotChallenge work accurately', () => {
  const media = extractDirectMediaUrlsFromHtml('<script>var file="https://cdn.example.com/video/ep1.mp4?token=abc";</script>');
  assert.equal(media.length, 1);
  assert.equal(media[0].format, 'MP4');

  assert.equal(detectAntiBotChallenge(403, '<title>Just a moment...</title><script>window._cf_chl_opt={}</script>'), true);
  assert.equal(detectAntiBotChallenge(200, '<html><body><h1>Naruto</h1></body></html>'), false);
});

test('isSafePublicHttpUrl rejects loopback, metadata, private IPs, and non-http schemes', () => {
  assert.equal(isSafePublicHttpUrl('https://api.themoviedb.org/3/tv/popular'), true);
  assert.equal(isSafePublicHttpUrl('http://127.0.0.1:3000/api'), false);
  assert.equal(isSafePublicHttpUrl('http://localhost/admin'), false);
  assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafePublicHttpUrl('http://192.168.1.10/video.mp4'), false);
  assert.equal(isSafePublicHttpUrl('http://10.0.0.5/video.mp4'), false);
  assert.equal(isSafePublicHttpUrl('javascript:alert(1)'), false);
});

test('clampAdSeconds and formatEpisodeLabel allow 0s, enforce 15-30s bounds otherwise, and zero-pad numbers', () => {
  assert.equal(clampAdSeconds(0), 0);
  assert.equal(clampAdSeconds(-5), 0);
  assert.equal(clampAdSeconds(5), 15);
  assert.equal(clampAdSeconds(22), 22);
  assert.equal(clampAdSeconds(90), 30);
  assert.equal(formatEpisodeLabel(7), 'Épisode 07');
});

test('extractAjaxSearchProIds, parseAjaxSearchProResponse, parseMadaraSearchHtml and normalizeSearchText work properly', () => {
  assert.deepEqual(
    extractAjaxSearchProIds('<div id="ajaxsearchpro1_1"></div><div id="ajaxsearchpro4_1"></div>'),
    ['1', '4']
  );

  const aspHtml = `
    <div class="item">
      <img data-src="https://cdn.example.com/posters/hxh.jpg" />
      <a href="https://source.example.com/anime/hunter-x-hunter-vf/" class="asp_res_url">Hunter x Hunter (VF)</a>
    </div>
  `;
  const parsedAsp = parseAjaxSearchProResponse(aspHtml, 'https://source.example.com');
  assert.equal(parsedAsp.length, 1);
  assert.equal(parsedAsp[0].slug, 'hunter-x-hunter-vf');
  assert.equal(parsedAsp[0].posterUrl, 'https://cdn.example.com/posters/hxh.jpg');

  const jsonAsp = '!!ASPSTART_DATA!!{"results":[{"link":"https://source.example.com/anime/chainsaw-man/","title":"Chainsaw Man"}]}!!ASPEND_DATA!!';
  assert.equal(parseAjaxSearchProResponse(jsonAsp)[0].slug, 'chainsaw-man');

  const madaraJson = JSON.stringify({
    success: true,
    data: [{ url: 'https://source.example.com/anime/dragon-ball-z-vf/', title: 'Dragon Ball Z' }],
  });
  assert.equal(parseMadaraSearchHtml(madaraJson)[0].slug, 'dragon-ball-z-vf');
  assert.equal(normalizeSearchText("L'Attaque des Étoiles"), "l'attaque des etoiles");
});

test('extractMyTvQualityOptions sorts quality tiers and excludes pre-roll ads', () => {
  const opts = extractMyTvQualityOptions([
    { key: '720p', url: 'https://cdn.example.com/ad.mp4', durationSec: 18 },
    { key: '360p', url: 'https://cdn.example.com/ep-360.mp4', durationSec: 1400 },
    { key: '1080p', url: 'https://cdn.example.com/ep-1080.mp4', durationSec: 1400 },
    { key: '720p', url: 'https://cdn.example.com/ep-720.mp4', durationSec: 1400 },
  ]);
  assert.deepEqual(
    opts.map((o) => o.quality),
    ['1080P', '720P', '360P']
  );
  assert.equal(opts[0].url, 'https://cdn.example.com/ep-1080.mp4');
});

test('slugifyAnimeTitle and mapTmdbTvResultToSeries convert TMDB Discover records cleanly', () => {
  assert.equal(slugifyAnimeTitle("L'Attaque des Titans × Final"), 'l-attaque-des-titans-x-final');

  const mapped = mapTmdbTvResultToSeries({
    id: 37854,
    name: 'One Piece',
    original_name: 'ONE PIECE',
    poster_path: '/poster.jpg',
    backdrop_path: '/backdrop.jpg',
    first_air_date: '1999-10-20',
    vote_average: 8.72,
    overview: 'Luffy part en mer pour trouver le trésor One Piece.',
    genre_ids: [10759, 35, 16],
  });

  assert.ok(mapped);
  assert.equal(mapped.slug, 'one-piece');
  assert.equal(mapped.year, 1999);
  assert.equal(mapped.rating, 8.7);
  assert.equal(mapped.posterUrl, 'https://image.tmdb.org/t/p/w500/poster.jpg');
  assert.ok(mapped.genres.includes('Action'));
  assert.ok(mapped.genres.includes('Animation'));

  const actionOnly = mapTmdbTvResultToSeries({
    id: 1429,
    name: 'L’Attaque des Titans',
    poster_path: '/aot.jpg',
    genre_ids: [10759, 16],
  });
  assert.ok(actionOnly?.genres.includes('Shōnen'));

  const isekaiSeries = mapTmdbTvResultToSeries({
    id: 99901,
    name: 'Réincarné dans un autre monde',
    poster_path: '/isekai.jpg',
    genre_ids: [10765, 16],
    overview: 'Téléporté dans un autre monde rempli de monstres.',
  });
  assert.ok(isekaiSeries?.genres.includes('Fantastique'));
  assert.ok(isekaiSeries?.genres.includes('Science-Fiction'));
  assert.ok(isekaiSeries?.genres.includes('Isekai'));

  const sportAndRomance = mapTmdbTvResultToSeries({
    id: 99902,
    name: 'Tournoi au lycée',
    poster_path: '/sport.jpg',
    genre_ids: [35, 99, 10749],
    overview: 'Une équipe de volley vise le championnat national.',
  });
  assert.ok(sportAndRomance?.genres.includes('Sport'));
  assert.ok(sportAndRomance?.genres.includes('Romance'));
  assert.ok(sportAndRomance?.genres.includes('Comédie'));

  const thrillerSeinen = mapTmdbTvResultToSeries({
    id: 99903,
    name: 'Dossier obscur',
    poster_path: '/thriller.jpg',
    genre_ids: [80, 10768, 27],
    overview: 'Un détective enquête sur une malédiction sanglante.',
  });
  assert.ok(thrillerSeinen?.genres.includes('Thriller'));
  assert.ok(thrillerSeinen?.genres.includes('Seinen'));
  assert.ok(thrillerSeinen?.genres.includes('Horreur'));
});

test('extractEmbedQualityOptions parses multiple MP4 quality options from JWPlayer and <source> tags', () => {
  const jwHtml = `
    <script>
      jwplayer("v").setup({
        sources: [
          {file: "https://cdn.example.com/ep1-480.mp4", label: "480p"},
          {file: "https://cdn.example.com/ep1-1080.mp4", label: "1080p"},
          {file: "https://cdn.example.com/ep1-720.mp4", label: "720p"}
        ]
      });
    </script>
  `;
  const opts = extractEmbedQualityOptions('https://vidmoly.to/embed-123.html', jwHtml);
  assert.deepEqual(
    opts.map((o) => o.quality),
    ['1080P', '720P', '480P']
  );

  const sourceHtml = `
    <video>
      <source src="//cdn.example.com/video-360.mp4" size="360" />
      <source src="//cdn.example.com/video-720.mp4" size="720" />
    </video>
  `;
  const tagOpts = extractEmbedQualityOptions('https://sendvid.com/embed/1', sourceHtml);
  assert.deepEqual(
    tagOpts.map((o) => o.quality),
    ['720P', '360P']
  );
});

test('playbackMemory records working player, ignores VOE/Moon, uses 45m negative TTL and source fingerprint invalidation', () => {
  let state = createEmptyMemoryState();
  // Attempt to save VOE or MOON must be ignored
  state = recordWorkingPlayer(state, {
    animeId: 'naruto',
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR VOE',
    format: 'HLS',
    quality: '720P',
  });
  state = recordWorkingPlayer(state, {
    animeId: 'naruto',
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR MOON',
    format: 'HLS',
    quality: '720P',
  });
  assert.equal(getRememberedPlayer(state, 'naruto', 'VF', 1), null);

  state = recordWorkingPlayer(state, {
    animeId: 'naruto',
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 1,
    playerLabel: 'LECTEUR SIBNET',
    format: 'MP4',
    quality: '720P',
    source: 'source1',
    nowIso: '2026-11-28T10:00:00.000Z',
  });

  const ep1Hit = getRememberedPlayer(state, 'naruto', 'VF', 1);
  assert.ok(ep1Hit);
  assert.equal(ep1Hit.scope, 'episode');
  assert.equal(ep1Hit.playerLabel, 'LECTEUR SIBNET');
  assert.equal(ep1Hit.hostIndex, 1);

  const ep2Hit = getRememberedPlayer(state, 'naruto', 'VF', 2);
  assert.ok(ep2Hit);
  assert.equal(ep2Hit.scope, 'series');

  const matchedIdx = matchHostFromMemory(
    [
      { index: 0, label: 'LECTEUR myTV' },
      { index: 2, label: 'LECTEUR SIBNET' },
    ],
    ep2Hit
  );
  assert.equal(matchedIdx, 2);

  state = recordAnimeAvailability(state, {
    animeId: 'obscure-ova',
    title: 'Obscure OVA',
    available: false,
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 0,
    sourcesFingerprint: 'fp-old',
    reason: 'Aucun épisode disponible.',
    checkedAt: '2026-11-28T10:00:00.000Z',
  });

  // Still valid 20 minutes later under matching fingerprint
  const availValid = getAnimeAvailability(
    state,
    'obscure-ova',
    undefined,
    Date.parse('2026-11-28T10:20:00.000Z'),
    'fp-old'
  );
  assert.ok(availValid);
  assert.equal(availValid.available, false);

  // Invalidated immediately if source config fingerprint changes
  assert.equal(
    getAnimeAvailability(
      state,
      'obscure-ova',
      undefined,
      Date.parse('2026-11-28T10:20:00.000Z'),
      'fp-new'
    ),
    null
  );

  // Expired after 45 minutes (UNAVAILABLE_CACHE_TTL_MS)
  assert.equal(
    getAnimeAvailability(
      state,
      'obscure-ova',
      undefined,
      Date.parse('2026-11-28T10:00:00.000Z') + UNAVAILABLE_CACHE_TTL_MS + 1000,
      'fp-old'
    ),
    null
  );

  state = recordWorkerTaskLog(state, {
    animeId: 'naruto',
    title: 'Naruto',
    status: 'available',
    vfEpisodesCount: 220,
    vostfrEpisodesCount: 220,
    bestPlayerLabel: 'LECTEUR myTV',
    bestSource: 'source1',
    durationSec: 1420,
    checkedAt: '2026-11-28T10:25:00.000Z',
  });

  const summary = summarizeMemoryState(state);
  assert.equal(summary.rememberedEpisodesCount, 1);
  assert.equal(summary.rememberedSeriesCount, 1);
  assert.equal(summary.unavailableAnimeCount, 1);
  assert.equal(summary.workerTasksCompleted, 1);
  assert.equal(summary.workerLastAnimeTitle, 'Naruto');
});

test('extractEmbedMediaStreams handles HLS m3u8, base64 URLs, WebM/MKV videos, and JS redirects', () => {
  const b64Hls = Buffer.from('https://cdn.mirror.example/stream/ep1/master.m3u8?t=1').toString('base64');
  const redirectHtml = `<script>var s = "${b64Hls}"; window.location.href = "https://vidmoly.to/e/next123";</script>`;
  assert.equal(extractEmbedRedirectUrl('https://vidmoly.to/e/old', redirectHtml), 'https://vidmoly.to/e/next123');

  const hlsExtracted = extractEmbedMediaStreams('https://vidmoly.to/e/next123', redirectHtml);
  assert.ok(hlsExtracted);
  assert.equal(hlsExtracted.format, 'HLS');
  assert.equal(hlsExtracted.options[0].url, 'https://cdn.mirror.example/stream/ep1/master.m3u8?t=1');

  const webmHtml = `<video><source src="https://cdn.example.com/ep-720.webm" size="720" /></video>`;
  const webmExtracted = extractEmbedMediaStreams('https://player.example.com/e/1', webmHtml);
  assert.ok(webmExtracted);
  assert.equal(webmExtracted.format, 'VIDEO');
  assert.equal(webmExtracted.options[0].quality, '720P');
  assert.equal(webmExtracted.options[0].url, 'https://cdn.example.com/ep-720.webm');

  const directMedia = extractDirectMediaUrlsFromHtml(
    `<script>var x="https://cdn.example.com/ep.mkv"; var y="https://cdn.example.com/index.m3u8";</script>`
  );
  assert.deepEqual(
    directMedia.map((m) => m.format),
    ['VIDEO', 'HLS']
  );
});

test('parseHlsMasterPlaylist and inferVideoContentTypeAndExtension parse variants and MIME types cleanly', () => {
  const m3u8 = `
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720
720/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
1080/index.m3u8
  `;
  const variants = parseHlsMasterPlaylist(m3u8, 'https://cdn.example.com/hls/master.m3u8');
  assert.deepEqual(
    variants.map((v) => v.quality),
    ['1080P', '720P', '360P']
  );
  assert.equal(variants[0].url, 'https://cdn.example.com/hls/1080/index.m3u8');

  assert.deepEqual(inferVideoContentTypeAndExtension('https://cdn.example.com/ep.webm'), {
    contentType: 'video/webm',
    ext: '.webm',
  });
  assert.deepEqual(inferVideoContentTypeAndExtension('https://cdn.example.com/ep.mkv'), {
    contentType: 'video/x-matroska',
    ext: '.mkv',
  });
});

test('heightToQualityLabel, buildDownloadQualityChoices, and selectBestParallelCandidate prefer full episodes and honest resolutions', () => {
  assert.equal(heightToQualityLabel(1920, 804), '1080P');
  assert.equal(heightToQualityLabel(1280, 720), '720P');
  assert.equal(heightToQualityLabel(854, 480), '480P');
  assert.equal(qualityLabelToHeight('480P'), 480);

  // Without live server-side transcoding, only native detected resolutions are listed
  const honestFrom720 = buildDownloadQualityChoices(
    [{ quality: '1080P' }, { quality: '720P' }],
    720
  );
  assert.deepEqual(
    honestFrom720.map((q) => q.quality),
    ['720P']
  );
  assert.equal(honestFrom720[0].isAutoConverted, false);

  const honestFrom480 = buildDownloadQualityChoices([], 480);
  assert.deepEqual(
    honestFrom480.map((q) => q.quality),
    ['480P']
  );

  // Parallel candidate winner prefers direct MP4 over EMBED/HLS
  const winner = selectBestParallelCandidate([
    { originalIndex: 0, format: 'EMBED', isPreferred: false, qualitiesCount: 0, maxQualityTag: 'HD' },
    { originalIndex: 1, format: 'HLS', isPreferred: false, qualitiesCount: 2, maxQualityTag: '720P' },
    { originalIndex: 2, format: 'MP4', isPreferred: false, qualitiesCount: 2, maxQualityTag: '720P' },
  ]);
  assert.equal(winner?.originalIndex, 2);

  // Penalize truncated ~13-min (780s) mirror when a full ~24-min (1440s) mirror is available
  const durationWinner = selectBestParallelCandidate([
    { originalIndex: 0, format: 'MP4', isPreferred: true, maxQualityTag: '1080P', durationSec: 780 },
    { originalIndex: 1, format: 'MP4', isPreferred: false, maxQualityTag: '720P', durationSec: 1440 },
  ]);
  assert.equal(durationWinner?.originalIndex, 1);
});

test('probeVideoMetadata detects demo-episode.mp4 height, label, and duration', async () => {
  const demoPath = path.resolve(process.cwd(), 'server/assets/demo-episode.mp4');
  const ffprobeBin = resolveFfprobeBinary();
  assert.ok(ffprobeBin, 'ffprobe should be available');

  const probed = await probeVideoMetadata(demoPath);
  assert.ok(probed);
  assert.equal(probed.height, 720);
  assert.equal(probed.label, '720P');
  assert.ok(typeof probed.durationSec === 'number' && probed.durationSec > 0);
});

test('rewriteHlsPlaylistUrls, isHlsStreamUrl, and isHtmlPayloadSample work accurately', () => {
  assert.equal(isHlsStreamUrl('https://cdn.example.com/hls/ep1.m3u8?t=1'), true);
  assert.equal(isHlsStreamUrl('https://cdn.example.com/stream', undefined, 'application/vnd.apple.mpegurl'), true);
  assert.equal(isHlsStreamUrl('https://cdn.example.com/video.mp4', 'MP4', 'video/mp4'), false);

  const rawPlaylist = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
    '#EXTINF:6.0,',
    'seg-001.ts',
    '#EXTINF:6.0,',
    'https://edge.example.com/hls/seg-002.ts?sig=abc',
  ].join('\n');

  const rewritten = rewriteHlsPlaylistUrls(
    rawPlaylist,
    'https://cdn.example.com/hls/720/index.m3u8',
    '/api/hls-proxy/tok123'
  );
  assert.ok(
    rewritten.includes('URI="/api/hls-proxy/tok123?u=https%3A%2F%2Fcdn.example.com%2Fhls%2F720%2Fkeys%2Fenc.key"')
  );
  assert.ok(
    rewritten.includes('/api/hls-proxy/tok123?u=https%3A%2F%2Fcdn.example.com%2Fhls%2F720%2Fseg-001.ts')
  );
  assert.ok(
    rewritten.includes('/api/hls-proxy/tok123?u=https%3A%2F%2Fedge.example.com%2Fhls%2Fseg-002.ts%3Fsig%3Dabc')
  );

  assert.equal(isHtmlPayloadSample('text/html; charset=utf-8', 'hello'), true);
  assert.equal(isHtmlPayloadSample('application/octet-stream', '<!DOCTYPE html><html>...'), true);
  assert.equal(isHtmlPayloadSample('video/mp4', '\x00\x00\x00 ftypisom'), false);
  assert.equal(isHtmlPayloadSample('application/vnd.apple.mpegurl', '#EXTM3U\n#EXTINF:6.0,'), false);
});

test('Source2Parser isolates #selectEpisodes from #selectLecteurs, excludes VOE, parses season links, and maps VidGrab _n/_l HLS variants', () => {
  const html = `
    <select id="selectEpisodes">
      <option value="?l=101">Épisode 1</option>
      <option value="?l=102">Épisode 2</option>
    </select>
    <select id="selectLecteurs">
      <option value="https://vidmoly.to/embed-1.html">Lecteur 1</option>
      <option value="https://voe.sx/e/skipme">LECTEUR VOE</option>
      <option value="https://sendvid.com/embed/2">Lecteur 2</option>
    </select>
  `;

  const eps = Source2Parser.parseEpisodes(html, 'https://source2.example/catalogue/bleach/saison1/vf/');
  assert.equal(eps.length, 2);
  assert.equal(eps[0].linkId, '101');
  assert.equal(eps[1].number, 2);

  // Test Source2Parser with numbered titles (e.g. Shingeki no Kyojin 3 VF)
  const snk2Options = Array.from({ length: 24 }, (_, i) => {
    const epNum = i + 1;
    const epPadded = epNum < 10 ? `0${epNum}` : `${epNum}`;
    return `<option value="?ep=${epPadded}&l=1">Shingeki no Kyojin 3 VF - Épisode ${epPadded}</option>`;
  }).join('\n');
  const snk2Html = `<select id="selectEpisodes">${snk2Options}</select>`;
  const snk2Eps = Source2Parser.parseEpisodes(snk2Html, 'https://source2.example/catalogue/shingeki-no-kyojin/saison3/vf/');
  assert.equal(snk2Eps.length, 24);
  assert.equal(snk2Eps[0].number, 1);
  assert.equal(snk2Eps[23].number, 24);

  const players = Source2Parser.parsePlayers(html, 'https://source2.example/catalogue/bleach/saison1/vf/');
  assert.equal(players.length, 2);
  assert.equal(players[0].label, 'Lecteur 1');
  assert.equal(players[1].label, 'Lecteur 2');

  const jsHtml = `
    <script>
      var eps1 = ['https://sibnet.ru/shell.php?videoid=10', 'https://sibnet.ru/shell.php?videoid=20'];
      var eps2 = ['https://voe.sx/e/abc', 'https://sendvid.com/embed/def'];
    </script>
  `;
  const embedsEp2 = Source2Parser.extractEpisodeEmbeds(jsHtml, 2);
  assert.deepEqual(embedsEp2, [
    'https://sibnet.ru/shell.php?videoid=20',
    'https://sendvid.com/embed/def',
  ]);

  const seasonRootHtml = `
    <a href="/catalogue/frieren/saison1/vostfr/">Saison 1 VOSTFR</a>
    <a href="/catalogue/frieren/saison1/vf/">Saison 1 VF</a>
  `;
  assert.deepEqual(
    Source2Parser.parseSeasonLinks(seasonRootHtml, 'https://source2.example/catalogue/frieren/', 'VF'),
    ['https://source2.example/catalogue/frieren/saison1/vf/']
  );

  const vidGrabQualities = Source2Parser.extractQualitiesFromHls(
    'https://cdn.vidgrab.example/hls_n/master.m3u8'
  );
  assert.deepEqual(vidGrabQualities, [
    { quality: '1080P', url: 'https://cdn.vidgrab.example/hls_n/master.m3u8' },
    { quality: '480P', url: 'https://cdn.vidgrab.example/hls_l/master.m3u8' },
  ]);
  assert.deepEqual(Source2Parser.extractQualitiesFromHls('http://127.0.0.1/hls_n/master.m3u8'), []);
});

test('selectBestSourceResolution treats Source 1 and Source 2 equally and penalizes truncated ~13m streams', () => {
  // Source 2 MP4 beats Source 1 EMBED
  const s2Wins = selectBestSourceResolution([
    { source: 'source1', sourceStatus: 'live_embed', format: 'EMBED', quality: 'HD' },
    { source: 'source2', sourceStatus: 'live_mp4', format: 'MP4', nativeHeight: 720, durationSec: 1440 },
  ]);
  assert.equal(s2Wins?.source, 'source2');

  // Source 1 full 24-min (1440s) beats Source 2 truncated 13-min (780s)
  const fullLengthWins = selectBestSourceResolution([
    { source: 'source2', sourceStatus: 'live_mp4', format: 'MP4', nativeHeight: 1080, durationSec: 780 },
    { source: 'source1', sourceStatus: 'live_mp4', format: 'MP4', nativeHeight: 720, durationSec: 1440 },
  ]);
  assert.equal(fullLengthWins?.source, 'source1');
});

test('buildSlugCandidates, findBestCatalogMatch, and pickNextAnimeForWorker prioritize accurately', () => {
  const candidates = buildSlugCandidates({
    slug: 'frieren',
    title: 'Frieren : Beyond Journey\'s End',
    originalTitle: 'Sousou no Frieren',
  });
  assert.ok(candidates.includes('frieren'));
  assert.ok(candidates.includes('sousou-no-frieren'));

  const bestMatch = findBestCatalogMatch(
    [
      { slug: 'frieren-extra', title: 'Frieren Specials', path: '/anime/frieren-extra/' },
      { slug: 'sousou-no-frieren', title: 'Sousou no Frieren', path: '/anime/sousou-no-frieren/' },
    ],
    { slug: 'frieren', title: 'Frieren', originalTitle: 'Sousou no Frieren' }
  );
  assert.equal(bestMatch?.slug, 'sousou-no-frieren');

  const makeSeries = (id: string, rating: number): AnimeSeries => ({
    id,
    slug: id,
    title: id,
    synopsis: '',
    year: 2024,
    rating,
    genres: ['Action'],
    posterUrl: '',
    backdropUrl: '',
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    defaultLang: 'VF',
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    isLatest: false,
    latestEpisodeLabel: '',
    sourceSynced: true,
  });

  const catalog = [makeSeries('alpha', 8.0), makeSeries('beta', 9.2), makeSeries('gamma', 8.5)];
  let mem = createEmptyMemoryState();
  const now = Date.parse('2026-11-28T12:00:00.000Z');
  mem = recordAnimeAvailability(mem, {
    animeId: 'beta',
    title: 'beta',
    available: false,
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 0,
    sourcesFingerprint: 'fp1',
    checkedAt: '2026-11-28T10:00:00.000Z',
  });

  // Never-checked highest-rated ('gamma' 8.5 > 'alpha' 8.0) comes before expired 'beta'
  assert.equal(pickNextAnimeForWorker(catalog, mem, 'fp1', now)?.id, 'gamma');

  // When all checked, expired unavailable ('beta') is picked next
  mem = recordAnimeAvailability(mem, {
    animeId: 'alpha',
    title: 'alpha',
    available: true,
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    sourcesFingerprint: 'fp1',
    checkedAt: '2026-11-28T11:50:00.000Z',
  });
  mem = recordAnimeAvailability(mem, {
    animeId: 'gamma',
    title: 'gamma',
    available: true,
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    sourcesFingerprint: 'fp1',
    checkedAt: '2026-11-28T11:55:00.000Z',
  });
  assert.equal(pickNextAnimeForWorker(catalog, mem, 'fp1', now)?.id, 'beta');

  // Popularity priority puts Tier 1 classics (Naruto, One Piece, Dragon Ball, Bleach, Demon Slayer, L'Attaque des Titans) ahead of generic anime
  const popularCatalog = [
    makeSeries('generic-isekai', 9.0),
    makeSeries('spy-x-family', 8.6),
    makeSeries('naruto', 8.3),
    makeSeries('one-piece', 8.8),
    makeSeries('demon-slayer', 8.5),
  ];
  assert.ok(
    getAnimePopularityPriority(popularCatalog[2]) > getAnimePopularityPriority(popularCatalog[1])
  );
  assert.ok(
    getAnimePopularityPriority(popularCatalog[1]) > getAnimePopularityPriority(popularCatalog[0])
  );

  // Concurrent bots using inFlightIds pick distinct popular titles in priority order
  const freshMem = createEmptyMemoryState();
  const bot1Pick = pickNextAnimeForWorker(popularCatalog, freshMem, 'fp1', now, new Set(), new Set());
  assert.equal(bot1Pick?.id, 'naruto');
  const bot2Pick = pickNextAnimeForWorker(
    popularCatalog,
    freshMem,
    'fp1',
    now,
    new Set(),
    new Set(['naruto'])
  );
  assert.equal(bot2Pick?.id, 'one-piece');

  // allowRelentlessRefresh keeps bots working continuously even after all anime were checked recently
  let allCheckedMem = createEmptyMemoryState();
  allCheckedMem = recordAnimeAvailability(allCheckedMem, {
    animeId: 'alpha',
    title: 'alpha',
    available: true,
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    scanComplete: true,
    sourcesFingerprint: 'fp1',
    checkedAt: '2026-11-28T11:58:00.000Z',
  });
  allCheckedMem = recordAnimeAvailability(allCheckedMem, {
    animeId: 'beta',
    title: 'beta',
    available: true,
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    scanComplete: true,
    sourcesFingerprint: 'fp1',
    checkedAt: '2026-11-28T11:50:00.000Z',
  });
  allCheckedMem = recordAnimeAvailability(allCheckedMem, {
    animeId: 'gamma',
    title: 'gamma',
    available: true,
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    scanComplete: true,
    sourcesFingerprint: 'fp1',
    checkedAt: '2026-11-28T11:59:00.000Z',
  });
  assert.equal(pickNextAnimeForWorker(catalog, allCheckedMem, 'fp1', now, new Set(), new Set(), false), null);
  assert.equal(pickNextAnimeForWorker(catalog, allCheckedMem, 'fp1', now, new Set(), new Set(), true)?.id, 'beta');
});

test('Source2Parser.parseSeasonLinksWithNumbers extracts numbered seasons while skipping HS/OAV', () => {
  const html = `
    <a href="/catalogue/spy-x-family/saison1/vf/">Saison 1</a>
    <a href="/catalogue/spy-x-family/saison2/vf/">Saison 2</a>
    <a href="/catalogue/spy-x-family/oav/vf/">OAV</a>
    <a href="/catalogue/spy-x-family/saison1/vostfr/">Saison 1 VOSTFR</a>
  `;
  const vfSeasons = Source2Parser.parseSeasonLinksWithNumbers(
    html,
    'https://source2.example/catalogue/spy-x-family/',
    'VF'
  );
  assert.deepEqual(
    vfSeasons.map((s) => ({ n: s.seasonNumber, url: s.url })),
    [
      { n: 1, url: 'https://source2.example/catalogue/spy-x-family/saison1/vf/' },
      { n: 2, url: 'https://source2.example/catalogue/spy-x-family/saison2/vf/' },
    ]
  );
});

test('probeRemoteVideoStream rejects JSON, HTML, HLS, and unsafe URLs and accepts MP4 bytes', async () => {
  const blocked = await probeRemoteVideoStream('http://127.0.0.1:3000/video.mp4');
  assert.equal(blocked.ok, false);

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'expired' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const jsonRes = await probeRemoteVideoStream('https://cdn.example.com/ep1.mp4');
    assert.equal(jsonRes.ok, false);

    globalThis.fetch = (async () =>
      new Response('<!DOCTYPE html><html><body>403</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch;
    const htmlRes = await probeRemoteVideoStream('https://cdn.example.com/ep1.mp4');
    assert.equal(htmlRes.ok, false);

    globalThis.fetch = (async () =>
      new Response('#EXTM3U\n#EXT-X-VERSION:3\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      })) as typeof fetch;
    const hlsRes = await probeRemoteVideoStream('https://cdn.example.com/master.m3u8');
    assert.equal(hlsRes.ok, false);

    const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    globalThis.fetch = (async () =>
      new Response(mp4Bytes, {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': 'bytes 0-11/1024',
        },
      })) as typeof fetch;
    const mp4Res = await probeRemoteVideoStream('https://cdn.example.com/ep1.mp4');
    assert.equal(mp4Res.ok, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('buildSearchQueryVariants, alias slug candidates, strict findBestCatalogMatch, and mapAniListMediaToSeries improve source detection', () => {
  // Keeps Latin/Romaji variants first and preserves native Japanese originalTitle as trailing fallback
  const variants = buildSearchQueryVariants({
    slug: 'l-attaque-des-titans',
    title: "L'Attaque des Titans : Saison 4",
    originalTitle: '進撃の巨人',
    aliases: ['Shingeki no Kyojin', 'Attack on Titan'],
  });
  assert.ok(variants.some((v) => v.includes('進撃の巨人')));
  assert.ok(variants.includes('Shingeki no Kyojin'));
  assert.ok(variants.includes('Attack on Titan'));
  assert.ok(variants.indexOf('Shingeki no Kyojin') < variants.indexOf('進撃の巨人'));
  assert.ok(variants.some((v) => v.toLowerCase().includes('attaque des titans')));

  const slugs = buildSlugCandidates({
    slug: 'l-attaque-des-titans',
    title: "L'Attaque des Titans",
    originalTitle: '進撃の巨人',
    aliases: ['Shingeki no Kyojin'],
  });
  assert.ok(slugs.includes('l-attaque-des-titans'));
  assert.ok(slugs.includes('lattaque-des-titans'));
  assert.ok(slugs.includes('attaque-des-titans'));
  assert.ok(slugs.includes('shingeki-no-kyojin'));

  // Strict minScore gating avoids false matches on unrelated search results
  const noMatch = findBestCatalogMatch(
    [{ slug: 'naruto-shippuden', title: 'Naruto Shippuden', path: '/anime/naruto-shippuden/' }],
    { slug: 'frieren', title: 'Frieren', originalTitle: 'Sousou no Frieren' },
    { minScore: 25 }
  );
  assert.equal(noMatch, null);

  const aliasMatch = findBestCatalogMatch(
    [
      { slug: 'shingeki-no-kyojin-vf', title: 'Shingeki no Kyojin (VF)', path: '/anime/shingeki-no-kyojin-vf/' },
      { slug: 'one-piece', title: 'One Piece', path: '/anime/one-piece/' },
    ],
    {
      slug: 'l-attaque-des-titans',
      title: "L'Attaque des Titans",
      originalTitle: '進撃の巨人',
      aliases: ['Shingeki no Kyojin'],
    },
    { minScore: 25 }
  );
  assert.equal(aliasMatch?.slug, 'shingeki-no-kyojin-vf');

  // AniList metadata mapping produces clean series with real cover poster and French genres
  const aniSeries = mapAniListMediaToSeries({
    id: 16498,
    title: {
      romaji: 'Shingeki no Kyojin',
      english: 'Attack on Titan',
      native: '進撃の巨人',
    },
    genres: ['Action', 'Drama', 'Fantasy'],
    averageScore: 85,
    startDate: { year: 2013 },
    description: '<p>Humanity fights Titans behind giant walls.</p>',
    coverImage: {
      extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx16498.jpg',
    },
    bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/16498.jpg',
  });
  assert.ok(aniSeries);
  assert.equal(aniSeries.title, 'Attack on Titan');
  assert.equal(aniSeries.originalTitle, 'Shingeki no Kyojin');
  assert.equal(aniSeries.rating, 8.5);
  assert.equal(aniSeries.year, 2013);
  assert.ok(aniSeries.genres.includes('Drame'));
  assert.ok(aniSeries.genres.includes('Fantastique'));
  assert.equal(
    aniSeries.posterUrl,
    'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx16498.jpg'
  );

  // Rejects unsafe/missing poster URLs
  assert.equal(
    mapAniListMediaToSeries({
      id: 1,
      title: { romaji: 'Bad' },
      coverImage: { large: 'http://127.0.0.1/bad.jpg' },
    }),
    null
  );
});

test('compactSearchKey, spacing/punctuation variants, Romaji relaxation, and native Japanese matching detect spaced & JP titles', () => {
  assert.equal(hasJapaneseChars('薬屋のひとりごと'), true);
  assert.equal(hasJapaneseChars('Dan Da Dan'), false);

  assert.equal(compactSearchKey('Dan Da Dan'), 'dandadan');
  assert.equal(compactSearchKey('Spy × Family'), 'spyxfamily');
  assert.equal(compactSearchKey('Dr. Stone'), 'drstone');
  assert.equal(compactSearchKey('Kaiju n°8'), 'kaijuno8');

  const dddVariants = expandSpacingAndPunctuationVariants('Dan Da Dan');
  assert.ok(dddVariants.includes('DanDaDan'));
  const camelVariants = expandSpacingAndPunctuationVariants('DanDaDan');
  assert.ok(camelVariants.some((v) => v.toLowerCase() === 'dan da dan'));

  const spacedSlugs = buildSlugCandidates({
    slug: 'dan-da-dan',
    title: 'Dan Da Dan',
    originalTitle: 'ダンダダン',
  });
  assert.ok(spacedSlugs.includes('dandadan'));

  const haikyuSlugs = buildSlugCandidates({
    slug: 'haikyuu',
    title: 'Haikyu!!',
  });
  assert.ok(haikyuSlugs.includes('haikyuu'));
  assert.ok(haikyuSlugs.includes('haikyu'));

  // Spacing mismatch match ("Dan Da Dan" -> "Dandadan")
  const dddMatch = findBestCatalogMatch(
    [{ slug: 'dandadan-vf', title: 'Dandadan (VF)', path: '/anime/dandadan-vf/' }],
    { slug: 'dan-da-dan', title: 'Dan Da Dan', originalTitle: 'ダンダダン' },
    { minScore: 25 }
  );
  assert.equal(dddMatch?.slug, 'dandadan-vf');

  // Punctuation / Romaji mismatch ("Kaiju n°8" -> "Kaiju No. 8")
  const kaijuMatch = findBestCatalogMatch(
    [{ slug: 'kaiju-no-8', title: 'Kaiju No. 8', path: '/anime/kaiju-no-8/' }],
    { slug: 'kaiju-n-8', title: 'Kaiju n°8' },
    { minScore: 25 }
  );
  assert.equal(kaijuMatch?.slug, 'kaiju-no-8');

  // Native Japanese title matching when Latin title differs
  const jpMatch = findBestCatalogMatch(
    [
      { slug: 'other-anime', title: 'Other Anime', path: '/anime/other/' },
      { slug: 'kusuriya', title: '薬屋のひとりごと', path: '/anime/kusuriya/' },
    ],
    {
      slug: 'les-carnets-de-l-apothicaire',
      title: "Les Carnets de l'Apothicaire",
      originalTitle: '薬屋のひとりごと',
    },
    { minScore: 25 }
  );
  assert.equal(jpMatch?.slug, 'kusuriya');
});

test('parseMadaraEpisodesHtml handles nested divs inside wp-manga-chapter and excludes sidebar recommendations', () => {
  const html = `
    <aside class="widget_recent">
      <a href="/anime/solo-leveling/episode-38/">Solo Leveling Episode 38</a>
      <a href="/anime/one-piece/episode-1100/">One Piece Episode 1100</a>
    </aside>
    <div class="listing-chapters_wrap">
      <div class="wrap-header"><span>Épisodes</span></div>
      <ul class="main version-chap">
        <li class="wp-manga-chapter">
          <div class="chapter-thumbnail"><img src="/thumb1.jpg" /></div>
          <a href="https://s1.example/anime/death-note-vf/episode-01/">Épisode 01</a>
        </li>
        <li class="wp-manga-chapter">
          <div class="chapter-thumbnail"><img src="/thumb2.jpg" /></div>
          <a href="https://s1.example/anime/death-note-vf/episode-02/">Épisode 02</a>
        </li>
        <li class="wp-manga-chapter">
          <div class="chapter-thumbnail"><img src="/thumb3.jpg" /></div>
          <a href="https://s1.example/anime/death-note-vf/episode-03/">Épisode 03</a>
        </li>
      </ul>
    </div>
  `;
  const eps = parseMadaraEpisodesHtml(html, 'https://s1.example/anime/death-note-vf/');
  assert.deepEqual(
    eps.map((e) => e.number),
    [1, 2, 3]
  );

  // Fallback generic links also filter out unrelated anime slugs when series URL is known
  const fallbackHtml = `
    <main>
      <a href="https://s1.example/anime/death-note-vf/episode-07/">Death Note Ep 7</a>
      <a href="https://s1.example/anime/death-note-vf/episode-08/">Death Note Ep 8</a>
      <a href="https://s1.example/anime/other-show/episode-44/">Other Show Ep 44</a>
    </main>
  `;
  const fallbackEps = parseMadaraEpisodesHtml(fallbackHtml, 'https://s1.example/anime/death-note-vf/');
  assert.deepEqual(
    fallbackEps.map((e) => e.number),
    [7, 8]
  );
});

test('Source2Parser.parseEpisodes ignores unrelated selects and preserves exact episode indices across multiple var eps arrays', () => {
  const htmlWithSortSelect = `
    <select id="selectSaisons">
      <option value="2024">Année 2024</option>
      <option value="7">Saison 7</option>
    </select>
    <select id="selectLecteurs">
      <option value="Lecteur 1">Lecteur 1</option>
    </select>
    <script>
      var eps1 = ['', 'https://voe.sx/e/only-ep2', '', 'https://sendvid.com/embed/ep4'];
      var eps2 = ['https://sibnet.ru/shell.php?videoid=1', 'https://sibnet.ru/shell.php?videoid=2', 'https://sibnet.ru/shell.php?videoid=3', 'https://sibnet.ru/shell.php?videoid=4'];
    </script>
  `;
  const eps = Source2Parser.parseEpisodes(
    htmlWithSortSelect,
    'https://source2.example/catalogue/death-note/saison1/vf/'
  );
  assert.deepEqual(
    eps.map((e) => e.number),
    [1, 2, 3, 4]
  );
  // Ep 2 should pick non-VOE URL from eps2 over VOE URL from eps1
  assert.equal(eps[1].url, 'https://sibnet.ru/shell.php?videoid=2');
});

test('detectAntiBotChallenge catches HTTP 403/429 WAF blocks and Turnstile challenges', () => {
  assert.equal(detectAntiBotChallenge(403, '<html><body><h1>403 Forbidden</h1></body></html>'), true);
  assert.equal(detectAntiBotChallenge(429, 'Too many requests'), true);
  assert.equal(detectAntiBotChallenge(200, '<div class="cf-turnstile"></div>'), true);
  assert.equal(detectAntiBotChallenge(404, 'Page not found'), false);
});

test('SUPABASE_SQL_SETUP grants schema, table, and RLS permissions to anon, authenticated, and service_role', () => {
  assert.match(SUPABASE_SQL_SETUP, /GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;/);
  assert.match(
    SUPABASE_SQL_SETUP,
    /GRANT ALL PRIVILEGES ON TABLE public\.streamapp_state TO anon, authenticated, service_role;/
  );
  assert.match(SUPABASE_SQL_SETUP, /FOR ALL TO anon, authenticated, service_role/);
});
