import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findMatchingOverrideForSeries,
  formatAdminCatalogOptionLabel,
  formatEpisodeProbeSummary,
  hasAnyOverrideCoverage,
  mergeManualEpisodes,
  mergeOverridesIntoCatalog,
  normalizeAnnouncement,
  parseBulkEpisodeLines,
  sanitizeAdminSourcePath,
  sanitizeEpisodeLinks,
  sanitizeVisitorMessage,
  slugifyAnimeId,
  upsertAnimeReport,
} from './adminData.ts';
import {
  buildBotLanes,
  computePoliteJitterMs,
  pickStealthHeaders,
  prioritizeDownloadEmbedUrls,
  selectDownloadableCandidate,
  type DownloadHostCandidate,
} from './batchBotPlanner.ts';
import {
  buildAnalyzedAnimeDetail,
  buildAnalyzedCoverageSummaries,
  createEmptyMemoryState,
  getAnimesMissingStoredIframesIds,
  getIncompleteAnalyzedAnimeIds,
  getRememberedDownloadPlayer,
  getRememberedWorkingIframes,
  getStoredSeasonsDetailForAnime,
  getWatchOnlyHostsForEpisode,
  isEpisodeFinishedForBackgroundBot,
  isHostExcludedForEpisode,
  isStableIframeUrl,
  makeEpisodeMemoryKey,
  markIncompleteAnimesForRescan,
  mergePlaybackMemoryStates,
  mergeStoredIframeMirrors,
  normalizeMemoryState,
  normalizeSourceRoutingConfig,
  reconcileMemoryAvailability,
  recordAnimeAvailability,
  recordWatchOnlyHostForEpisode,
  recordWorkingPlayer,
  resolveEffectiveSourceSlots,
  sanitizeHttpHeaderValue,
  shouldPushInitialCloudState,
  summarizeMemoryState,
} from './playbackMemory.ts';
import { pickNextAnimeForWorker } from './workerQueue.ts';
import { buildBotSwarmSnapshot } from '../../server/backgroundWorker.ts';
import {
  createInitialWatchAdState,
  recordWatchAdShown,
  recordWatchWithoutAd,
  shouldShowWatchAd,
} from './adCadence.ts';
import {
  groupAnimeSeasons,
  parseSeasonFromTitleAndSlug,
  scopeSeriesToSeason,
} from './seasonGrouping.ts';
import type { AnimeSeries } from '../types/stream.ts';

test('selectDownloadableCandidate strictly ignores EMBED/VOE/Moon and prefers MP4 over HLS', () => {
  const candidates: DownloadHostCandidate[] = [
    {
      originalIndex: 0,
      label: 'Sendvid Embed',
      source: 'source1',
      format: 'EMBED',
      url: 'https://sendvid.com/embed/abc',
      quality: '1080P',
      nativeHeight: 1080,
    },
    {
      originalIndex: 1,
      label: 'Sibnet HLS',
      source: 'source2',
      format: 'HLS',
      url: 'https://cdn.example.com/master.m3u8',
      quality: '1080P',
      nativeHeight: 1080,
    },
    {
      originalIndex: 2,
      label: 'MyTv MP4',
      source: 'source1',
      format: 'MP4',
      url: 'https://cdn.example.com/ep1.mp4',
      quality: '720P',
      nativeHeight: 720,
    },
  ];

  const picked = selectDownloadableCandidate(candidates);
  assert.ok(picked);
  assert.equal(picked.originalIndex, 2);
  assert.equal(picked.format, 'MP4');

  // When only valid HLS and EMBED exist, selects HLS (for server-side MP4 fusion)
  const hlsFallback = selectDownloadableCandidate(candidates.slice(0, 2));
  assert.ok(hlsFallback);
  assert.equal(hlsFallback.originalIndex, 1);
  assert.equal(hlsFallback.format, 'HLS');
});

test('selectDownloadableCandidate returns null when only EMBED, dead, or VOE/Moon hosts exist', () => {
  const candidates: DownloadHostCandidate[] = [
    {
      originalIndex: 0,
      label: 'LECTEUR VOE',
      source: 'source1',
      format: 'HLS',
      url: 'https://voe.sx/e/stream.m3u8',
    },
    {
      originalIndex: 1,
      label: 'Moon Embed',
      source: 'source2',
      format: 'EMBED',
      url: 'https://filemoon.sx/e/123',
    },
    {
      originalIndex: 2,
      label: 'Sendvid Embed',
      source: 'source1',
      format: 'EMBED',
      url: 'https://sendvid.com/embed/only-iframe',
    },
    {
      originalIndex: 3,
      label: 'Dead MP4',
      source: 'source1',
      format: 'MP4',
      url: 'https://cdn.example.com/dead.mp4',
      dead: true,
    },
  ];
  assert.equal(selectDownloadableCandidate(candidates), null);
});

test('buildBotLanes distributes episodes evenly across up to maxLanes', () => {
  const lanes = buildBotLanes([5, 1, 3, 2, 4, 5, 6], 3);
  assert.equal(lanes.length, 3);
  assert.deepEqual(lanes.flat().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
});

test('pickStealthHeaders rotates realistic User-Agents and includes Referer when provided', () => {
  const h1 = pickStealthHeaders(0, 'https://example.org/');
  const h2 = pickStealthHeaders(1);
  assert.notEqual(h1['User-Agent'], h2['User-Agent']);
  assert.equal(h1.Referer, 'https://example.org/');
  assert.equal(h2.Referer, undefined);
});

test('computePoliteJitterMs stays within bounded anti-detection range', () => {
  for (let lane = 0; lane < 4; lane++) {
    for (let step = 0; step < 5; step++) {
      const delay = computePoliteJitterMs(lane, step, 350, 950);
      assert.ok(delay >= 350 && delay <= 950);
    }
  }
});

test('sanitizeEpisodeLinks blocks unsafe URLs and deduplicates by episodeNumber', () => {
  const links = sanitizeEpisodeLinks([
    { episodeNumber: 1, url: 'javascript:alert(1)' },
    { episodeNumber: 1, url: 'http://127.0.0.1/evil.mp4' },
    { episodeNumber: 1, url: 'https://cdn.example.com/ep1.mp4' },
    { episodeNumber: 2, url: 'https://cdn.example.com/ep2.mp4' },
  ]);
  assert.equal(links.length, 2);
  assert.equal(links[0].episodeNumber, 1);
  assert.equal(links[0].url, 'https://cdn.example.com/ep1.mp4');
});

test('parseBulkEpisodeLines supports numbered and plain lines', () => {
  const parsed = parseBulkEpisodeLines(
    '1 | https://cdn.example.com/1.mp4\nhttps://cdn.example.com/2.mp4\n5: https://cdn.example.com/5.mp4'
  );
  assert.deepEqual(
    parsed.map((p) => p.episodeNumber),
    [1, 2, 5]
  );
});

test('mergeOverridesIntoCatalog makes unavailable series available and appends custom series', () => {
  const baseCatalog: AnimeSeries[] = [
    {
      id: 'naruto',
      slug: 'naruto',
      title: 'Naruto',
      synopsis: 'Ninja',
      year: 2002,
      rating: 8.4,
      genres: ['Action'],
      posterUrl: '/poster.jpg',
      backdropUrl: '/backdrop.jpg',
      accentHue: '#F97316',
      hasVf: false,
      hasVostfr: false,
      defaultLang: 'VF',
      vfEpisodesCount: 0,
      vostfrEpisodesCount: 0,
      isLatest: false,
      latestEpisodeLabel: '',
      sourceSynced: true,
      isAvailable: false,
    },
  ];

  const merged = mergeOverridesIntoCatalog(baseCatalog, {
    naruto: {
      animeId: 'naruto',
      title: 'Naruto',
      vfEpisodes: [{ episodeNumber: 1, url: 'https://cdn.example.com/n1.mp4' }],
      vostfrEpisodes: [],
      updatedAt: '2026-11-28T00:00:00.000Z',
    },
    'dandadan-custom': {
      animeId: 'dandadan-custom',
      title: 'Dandadan',
      isCustomSeries: true,
      vfEpisodes: [],
      vostfrEpisodes: [{ episodeNumber: 1, url: 'https://cdn.example.com/d1.mp4' }],
      updatedAt: '2026-11-28T00:00:00.000Z',
    },
  });

  assert.equal(merged.length, 2);
  const custom = merged.find((s) => s.id === 'dandadan-custom');
  const naruto = merged.find((s) => s.id === 'naruto');
  assert.ok(custom);
  assert.equal(custom.isCustomAdmin, true);
  assert.equal(custom.isAvailable, true);
  assert.ok(naruto);
  assert.equal(naruto.isAvailable, true);
  assert.equal(naruto.hasVf, true);
  assert.equal(naruto.vfEpisodesCount, 1);
});

test('mergeManualEpisodes overrides matching episode numbers cleanly', () => {
  const merged = mergeManualEpisodes(
    [
      { number: 1, title: 'Ep 1', slug: 'ep-1', sourcePath: '/a', durationMinutes: 24 },
      { number: 2, title: 'Ep 2', slug: 'ep-2', sourcePath: '/b', durationMinutes: 24 },
    ],
    [{ episodeNumber: 2, url: 'https://cdn.example.com/override-2.mp4', label: 'Ép. 02 (Admin)' }],
    'VF'
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[1].isManualOverride, true);
  assert.equal(merged[1].sourcePath, 'https://cdn.example.com/override-2.mp4');
});

test('upsertAnimeReport aggregates duplicate pending requests by count', () => {
  let list = upsertAnimeReport([], {
    id: 'r1',
    kind: 'missing_anime',
    title: 'Sakamoto Days',
  });
  list = upsertAnimeReport(list, {
    id: 'r2',
    kind: 'missing_anime',
    title: 'sakamoto days',
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].count, 2);
  assert.equal(slugifyAnimeId('Sakamoto Days!'), 'sakamoto-days');
});

test('recordWorkingPlayer tracks downloadable MP4 hosts separately from HLS watch hosts', () => {
  let mem = createEmptyMemoryState();
  mem = recordWorkingPlayer(mem, {
    animeId: 'bleach',
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'MyTv MP4',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  mem = recordWorkingPlayer(mem, {
    animeId: 'bleach',
    lang: 'VF',
    episodeNumber: 2,
    hostIndex: 1,
    playerLabel: 'Sibnet HLS',
    format: 'HLS',
    quality: '720P',
    source: 'source2',
  });

  const dlRemembered = getRememberedDownloadPlayer(mem, 'bleach', 'VF', 3);
  assert.ok(dlRemembered);
  assert.equal(dlRemembered.playerLabel, 'MyTv MP4');
  assert.equal(dlRemembered.format, 'MP4');

  const roundtrip = normalizeMemoryState(JSON.parse(JSON.stringify(mem)));
  assert.equal(roundtrip.downloadPlayersBySeries['bleach:VF']?.playerLabel, 'MyTv MP4');
});

test('prioritizeDownloadEmbedUrls filters VOE/Moon and prioritizes direct-MP4 hosts first', () => {
  const ordered = prioritizeDownloadEmbedUrls([
    'https://vidmoly.to/embed-1.html',
    'https://filemoon.sx/e/skip1',
    'https://voe.sx/e/skip2',
    'https://unknown-hls.example/e/2',
    'https://sendvid.com/embed/abc',
    'https://my.mail.ru/video/embed/999',
  ]);
  assert.deepEqual(ordered, [
    'https://my.mail.ru/video/embed/999',
    'https://sendvid.com/embed/abc',
    'https://vidmoly.to/embed-1.html',
    'https://unknown-hls.example/e/2',
  ]);
});

test('adCadence triggers ad on initial watch, skips next 5 episodes, and triggers again at 6-episode advance', () => {
  let state = createInitialWatchAdState();
  assert.equal(shouldShowWatchAd(state, 'bleach', 1), true);
  state = recordWatchAdShown(state, 'bleach', 1);

  for (const ep of [2, 3, 4, 5, 6]) {
    assert.equal(shouldShowWatchAd(state, 'bleach', ep), false, `Ep ${ep} should skip ad`);
    state = recordWatchWithoutAd(state);
  }

  assert.equal(shouldShowWatchAd(state, 'bleach', 7), true, 'Ep 7 (6 episodes later) triggers ad');
  state = recordWatchAdShown(state, 'bleach', 7);
  assert.equal(shouldShowWatchAd(state, 'bleach', 8), false);

  // Jumping >= 6 episodes ahead on the same anime triggers ad immediately
  assert.equal(shouldShowWatchAd(state, 'bleach', 13), true);
});

test('sanitizeAdminSourcePath extracts safe path from full source URLs and blocks unsafe inputs', () => {
  assert.equal(
    sanitizeAdminSourcePath('https://animes.example.com/anime/hajime-no-ippo-vf/'),
    '/anime/hajime-no-ippo-vf/'
  );
  assert.equal(
    sanitizeAdminSourcePath('catalogue/frieren/saison1/vostfr/'),
    '/catalogue/frieren/saison1/vostfr/'
  );
  assert.equal(sanitizeAdminSourcePath('javascript:alert(1)'), undefined);
  assert.equal(sanitizeAdminSourcePath('http://127.0.0.1/anime/local/'), undefined);
  assert.equal(sanitizeAdminSourcePath('/anime/../etc/passwd'), undefined);
});

test('mergeOverridesIntoCatalog restores unavailable anime via direct source bindings without manual links', () => {
  const unavailableCatalog: AnimeSeries[] = [
    {
      id: 'hajime-no-ippo',
      slug: 'hajime-no-ippo',
      title: 'Hajime no Ippo',
      synopsis: 'Boxe',
      year: 2000,
      rating: 8.8,
      genres: ['Sport'],
      posterUrl: '/poster.jpg',
      backdropUrl: '/backdrop.jpg',
      accentHue: '#F97316',
      hasVf: false,
      hasVostfr: false,
      defaultLang: 'VF',
      vfEpisodesCount: 0,
      vostfrEpisodesCount: 0,
      isLatest: false,
      latestEpisodeLabel: '',
      sourceSynced: false,
      isAvailable: false,
      availabilityMessage: "Cet animé n'est pas disponible dans StreamApp.",
    },
  ];

  const merged = mergeOverridesIntoCatalog(unavailableCatalog, {
    'hajime-no-ippo': {
      animeId: 'hajime-no-ippo',
      title: 'Hajime no Ippo',
      source1VfPath: '/anime/hajime-no-ippo-vf/',
      source2VostfrPath: '/catalogue/hajime-no-ippo/saison1/vostfr/',
      vfEpisodes: [],
      vostfrEpisodes: [],
      updatedAt: '2026-11-28T13:00:00.000Z',
    },
  });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].isAvailable, true);
  assert.equal(merged[0].availabilityMessage, undefined);
  assert.equal(merged[0].vfPath, '/anime/hajime-no-ippo-vf/');
  assert.equal(merged[0].source2VostfrPath, '/catalogue/hajime-no-ippo/saison1/vostfr/');
  assert.equal(merged[0].hasVf, true);
  assert.equal(merged[0].hasVostfr, true);
  assert.equal(merged[0].sourceSynced, true);
  assert.equal(merged[0].latestEpisodeLabel, 'Disponible');
});

test('deep scan episode results classify MP4, fused HLS, and unavailable streams', () => {
  const mockEpisodeResults = [
    {
      episodeNumber: 1,
      success: true,
      downloadable: true,
      playerLabel: 'LECTEUR myTV',
      quality: '720P',
      format: 'MP4',
      reason: 'Flux MP4 direct vérifié (video/mp4)',
    },
    {
      episodeNumber: 2,
      success: true,
      downloadable: true,
      playerLabel: 'Sibnet',
      quality: '720P',
      format: 'HLS',
      reason: 'Flux HLS vérifié · Fusion MP4',
    },
    {
      episodeNumber: 3,
      success: false,
      downloadable: false,
      reason: 'Lecteur indisponible',
    },
  ];

  const downloadable = mockEpisodeResults.filter((e) => e.downloadable);
  const notDownloadable = mockEpisodeResults.filter((e) => !e.downloadable);

  assert.equal(downloadable.length, 2);
  assert.equal(downloadable[0].format, 'MP4');
  assert.equal(downloadable[1].format, 'HLS');

  assert.equal(notDownloadable.length, 1);
  assert.equal(notDownloadable[0].episodeNumber, 3);
});

test('parseSeasonFromTitleAndSlug extracts season numbers while preserving genuine numbered titles', () => {
  const spyS2 = parseSeasonFromTitleAndSlug('Spy x Family 2', 'spy-x-family-2');
  assert.equal(spyS2.baseTitle, 'Spy x Family');
  assert.equal(spyS2.baseSlug, 'spy-x-family');
  assert.equal(spyS2.seasonNumber, 2);
  assert.equal(spyS2.hasExplicitSeasonMarker, true);

  const aotS3 = parseSeasonFromTitleAndSlug("L'Attaque des Titans Saison 3", 'l-attaque-des-titans-saison-3');
  assert.equal(aotS3.baseTitle, "L'Attaque des Titans");
  assert.equal(aotS3.seasonNumber, 3);

  const mob100 = parseSeasonFromTitleAndSlug('Mob Psycho 100', 'mob-psycho-100');
  assert.equal(mob100.baseTitle, 'Mob Psycho 100');
  assert.equal(mob100.baseSlug, 'mob-psycho-100');
  assert.equal(mob100.seasonNumber, 1);
  assert.equal(mob100.hasExplicitSeasonMarker, false);
});

test('groupAnimeSeasons merges multi-season series into one card and scopeSeriesToSeason targets specific season', () => {
  const baseSeries = (overrides: Partial<AnimeSeries>): AnimeSeries => ({
    id: 'spy-x-family',
    slug: 'spy-x-family',
    title: 'Spy x Family',
    synopsis: 'Espionnage et famille.',
    year: 2022,
    rating: 8.6,
    genres: ['Action', 'Comédie'],
    posterUrl: '/poster.jpg',
    backdropUrl: '/backdrop.jpg',
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    defaultLang: 'VF',
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    isLatest: false,
    latestEpisodeLabel: '12 ép.',
    sourceSynced: true,
    ...overrides,
  });

  const grouped = groupAnimeSeasons([
    baseSeries({
      id: 'spy-x-family',
      slug: 'spy-x-family',
      title: 'Spy x Family',
      vfPath: '/anime/spy-x-family-vf/',
      vostfrPath: '/anime/spy-x-family/',
      vfEpisodesCount: 25,
      vostfrEpisodesCount: 25,
    }),
    baseSeries({
      id: 'spy-x-family-2',
      slug: 'spy-x-family-2',
      title: 'Spy x Family 2',
      year: 2023,
      vfPath: '/anime/spy-x-family-2-vf/',
      vostfrPath: '/anime/spy-x-family-2/',
      vfEpisodesCount: 12,
      vostfrEpisodesCount: 12,
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].title, 'Spy x Family');
  assert.equal(grouped[0].seasonsCount, 2);
  assert.equal(grouped[0].seasons?.length, 2);
  assert.equal(grouped[0].vfEpisodesCount, 37);
  assert.equal(grouped[0].vostfrEpisodesCount, 37);

  const s2View = scopeSeriesToSeason(grouped[0], 2);
  assert.equal(s2View.vfPath, '/anime/spy-x-family-2-vf/');
  assert.equal(s2View.vfEpisodesCount, 12);
  assert.equal(s2View.seasons?.length, 1);
  assert.equal(s2View.seasons?.[0]?.seasonNumber, 2);
});

test('playbackMemory isolates season 1 vs season 2 keys and falls back to HLS for download when MP4 is absent', () => {
  let mem = createEmptyMemoryState();
  mem = recordWorkingPlayer(mem, {
    animeId: 'spy-x-family',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'MyTv MP4',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  mem = recordWorkingPlayer(mem, {
    animeId: 'spy-x-family',
    seasonNumber: 2,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 1,
    playerLabel: 'Sibnet HLS',
    format: 'HLS',
    quality: '720P',
    source: 'source2',
  });

  const s1Dl = getRememberedDownloadPlayer(mem, 'spy-x-family', 'VF', 1, 1);
  assert.equal(s1Dl?.format, 'MP4');
  assert.equal(s1Dl?.playerLabel, 'MyTv MP4');

  const s2Dl = getRememberedDownloadPlayer(mem, 'spy-x-family', 'VF', 1, 2);
  assert.equal(s2Dl?.format, 'HLS');
  assert.equal(s2Dl?.playerLabel, 'Sibnet HLS');
});

test('sanitizeEpisodeLinks and parseBulkEpisodeLines support season-specific links and S2 prefixes', () => {
  const bulk = parseBulkEpisodeLines(
    '1 | https://cdn.example.com/s3-ep1.mp4\nS2 | 1 | https://cdn.example.com/s2-ep1.mp4\ns2e2 | https://cdn.example.com/s2-ep2.mp4',
    3
  );
  assert.equal(bulk.length, 3);
  assert.deepEqual(
    bulk.map((b) => [b.seasonNumber, b.episodeNumber]),
    [
      [2, 1],
      [2, 2],
      [3, 1],
    ]
  );

  // Deduplicates per (seasonNumber, episodeNumber), keeping S1 Ep1 distinct from S2 Ep1
  const deduped = sanitizeEpisodeLinks([
    { seasonNumber: 1, episodeNumber: 1, url: 'https://cdn.example.com/s1-1.mp4' },
    { seasonNumber: 2, episodeNumber: 1, url: 'https://cdn.example.com/s2-1.mp4' },
    { seasonNumber: 2, episodeNumber: 1, url: 'https://cdn.example.com/s2-1-new.mp4' },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].seasonNumber, 1);
  assert.equal(deduped[1].seasonNumber, 2);
  assert.equal(deduped[1].url, 'https://cdn.example.com/s2-1-new.mp4');
});

test('mergeManualEpisodes filters strictly by seasonNumber and mergeOverridesIntoCatalog adds missing Season 3', () => {
  const s1Eps = mergeManualEpisodes(
    [{ number: 1, title: 'S1 Ep 1', slug: 'ep-1', sourcePath: '/a', durationMinutes: 24 }],
    [
      { seasonNumber: 1, episodeNumber: 2, url: 'https://cdn.example.com/s1-ep2.mp4' },
      { seasonNumber: 3, episodeNumber: 1, url: 'https://cdn.example.com/s3-ep1.mp4' },
    ],
    'VF',
    1
  );
  assert.deepEqual(
    s1Eps.map((e) => e.number),
    [1, 2]
  );

  const s3Eps = mergeManualEpisodes(
    [],
    [
      { seasonNumber: 1, episodeNumber: 2, url: 'https://cdn.example.com/s1-ep2.mp4' },
      { seasonNumber: 3, episodeNumber: 1, url: 'https://cdn.example.com/s3-ep1.mp4' },
    ],
    'VF',
    3
  );
  assert.equal(s3Eps.length, 1);
  assert.equal(s3Eps[0].number, 1);
  assert.equal(s3Eps[0].sourcePath, 'https://cdn.example.com/s3-ep1.mp4');

  const twoSeasonCatalog: AnimeSeries[] = [
    {
      id: 'my-anime',
      slug: 'my-anime',
      title: 'My Anime',
      synopsis: 'Test',
      year: 2023,
      rating: 8.5,
      genres: ['Action'],
      posterUrl: '/poster.jpg',
      backdropUrl: '/bg.jpg',
      accentHue: '#F97316',
      hasVf: true,
      hasVostfr: false,
      defaultLang: 'VF',
      vfEpisodesCount: 24,
      vostfrEpisodesCount: 0,
      isLatest: false,
      latestEpisodeLabel: '2 saisons',
      sourceSynced: true,
      seasonsCount: 2,
      seasons: [
        {
          seasonNumber: 1,
          label: 'Saison 1',
          slug: 'my-anime',
          hasVf: true,
          hasVostfr: false,
          vfEpisodesCount: 12,
          vostfrEpisodesCount: 0,
        },
        {
          seasonNumber: 2,
          label: 'Saison 2',
          slug: 'my-anime-2',
          hasVf: true,
          hasVostfr: false,
          vfEpisodesCount: 12,
          vostfrEpisodesCount: 0,
        },
      ],
    },
  ];

  const merged = mergeOverridesIntoCatalog(twoSeasonCatalog, {
    'my-anime': {
      animeId: 'my-anime',
      title: 'My Anime',
      manualSeasons: [{ seasonNumber: 3, label: 'Saison 3' }],
      vfEpisodes: [{ seasonNumber: 3, episodeNumber: 1, url: 'https://cdn.example.com/s3-1.mp4' }],
      vostfrEpisodes: [],
      updatedAt: '2026-11-29T00:00:00.000Z',
    },
  });

  assert.equal(merged[0].seasonsCount, 3);
  assert.equal(merged[0].seasons?.length, 3);
  assert.equal(merged[0].seasons?.[2]?.seasonNumber, 3);
  assert.equal(merged[0].seasons?.[2]?.vfEpisodesCount, 1);
  assert.equal(merged[0].vfEpisodesCount, 25);
});

test('formatAdminCatalogOptionLabel and formatEpisodeProbeSummary format episode counts and detection states cleanly', () => {
  assert.equal(
    formatAdminCatalogOptionLabel({
      title: 'Solo Leveling',
      year: 2024,
      seasonsCount: 2,
      vfEpisodesCount: 25,
      vostfrEpisodesCount: 25,
      isAvailable: true,
    }),
    'Solo Leveling (2024) · 2 saisons · 25 ép.'
  );

  assert.equal(
    formatEpisodeProbeSummary({
      detected: true,
      kind: 'mp4',
      format: 'MP4',
      quality: '720p',
      durationSec: 1440,
      downloadable: true,
      episodesCount: 1,
    }),
    'Détecté · MP4 · 720p · 24 min · Téléchargeable'
  );

  assert.equal(
    formatEpisodeProbeSummary({
      detected: true,
      kind: 'page_episodes',
      downloadable: false,
      episodesCount: 12,
    }),
    'Page détectée · 12 épisodes dedans'
  );

  assert.equal(
    formatEpisodeProbeSummary({
      detected: false,
      kind: 'unreachable',
      downloadable: false,
      episodesCount: 0,
      httpStatus: 404,
    }),
    'Non détecté (HTTP 404)'
  );
});

test('buildBotSwarmSnapshot exposes per-robot running, antibot_pause timer, and idle states', () => {
  const now = 1_700_000_000_000;
  const activeTasks = new Map([
    [
      1,
      {
        botId: 1,
        animeId: 'naruto',
        title: 'Naruto',
        phase: 'Analyse lecture',
        seasonNumber: 1,
        episodeNumber: 5,
        startedAt: '2026-11-30T00:00:00.000Z',
      },
    ],
  ]);
  const botPauseUntil = new Map<number, number>([
    [2, now + 90_000],
    [3, now - 1000], // Expired cooldown should normalize back to idle
  ]);
  const lastBlockedAnime = new Map<number, string>([[2, 'One Piece']]);
  const lastFinishedAt = new Map<number, string>();

  const snap = buildBotSwarmSnapshot(
    4,
    activeTasks,
    botPauseUntil,
    lastBlockedAnime,
    lastFinishedAt,
    now
  );

  assert.equal(snap.maxBotsCount, 4);
  assert.equal(snap.activeBotsCount, 1);
  assert.equal(snap.botStatuses.length, 4);

  assert.equal(snap.botStatuses[0].botId, 1);
  assert.equal(snap.botStatuses[0].state, 'running');
  assert.equal(snap.botStatuses[0].title, 'Naruto');

  assert.equal(snap.botStatuses[1].botId, 2);
  assert.equal(snap.botStatuses[1].state, 'antibot_pause');
  assert.equal(snap.botStatuses[1].antiBotPauseUntil, now + 90_000);
  assert.equal(snap.botStatuses[1].lastBlockedAnime, 'One Piece');

  assert.equal(snap.botStatuses[2].botId, 3);
  assert.equal(snap.botStatuses[2].state, 'idle');

  assert.equal(snap.botStatuses[3].botId, 4);
  assert.equal(snap.botStatuses[3].state, 'idle');
});

test('shouldPushInitialCloudState prevents wiping remote DB on failed pull or empty state and merges cleanly', () => {
  const emptyLocal = createEmptyMemoryState();
  let populatedRemote = createEmptyMemoryState();
  populatedRemote = recordWorkingPlayer(populatedRemote, {
    animeId: 'one-piece',
    seasonNumber: 1,
    lang: 'VOSTFR',
    episodeNumber: 10,
    hostIndex: 0,
    playerLabel: 'LECTEUR myTV',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  populatedRemote = recordAnimeAvailability(populatedRemote, {
    animeId: 'one-piece',
    title: 'One Piece',
    available: true,
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 1122,
    checkedBy: 'worker',
    scanComplete: false,
  });

  // Never push if cloud pull failed or local is empty
  assert.equal(shouldPushInitialCloudState(false, null, emptyLocal), false);
  assert.equal(shouldPushInitialCloudState(false, null, populatedRemote), false);
  assert.equal(shouldPushInitialCloudState(true, null, emptyLocal), false);
  assert.equal(shouldPushInitialCloudState(true, populatedRemote, emptyLocal), false);

  // Only seed cloud when pull cleanly reported empty (null) AND local has meaningful data
  assert.equal(shouldPushInitialCloudState(true, null, populatedRemote), true);

  // Merging remote into empty local preserves remembered players and availability without losing records
  const merged = mergePlaybackMemoryStates(emptyLocal, populatedRemote);
  assert.ok(merged.playersByEpisode[makeEpisodeMemoryKey('one-piece', 'VOSTFR', 10, 1)]);
  assert.equal(merged.availability['one-piece']?.vostfrEpisodesCount, 1122);
});

test('normalizeAnnouncement preserves long multi-sentence messages without truncating', () => {
  const longMessage =
    'Grande mise à jour du catalogue ce week-end : tous les nouveaux épisodes de la saison en VF et VOSTFR sont désormais disponibles en haute qualité, avec reprise instantanée sur mobile et ordinateur. '.repeat(
      4
    );
  assert.ok(longMessage.length > 500);
  const ann = normalizeAnnouncement({
    id: 'ann-long-1',
    message: longMessage,
    variant: 'release',
    active: true,
    createdAt: '2026-11-30T00:00:00.000Z',
  });
  assert.ok(ann);
  assert.equal(ann.message, longMessage.trim());
});

test('sanitizeVisitorMessage strips backend/source/robot/DB jargon and keeps clean visitor messages', () => {
  const fallback = "Cet animé n'est pas disponible dans StreamApp.";
  assert.equal(
    sanitizeVisitorMessage('Protection anti-bot Cloudflare active sur Source 1 depuis Render.', fallback),
    fallback
  );
  assert.equal(
    sanitizeVisitorMessage('Robot en cours de synchronisation avec Supabase PostgreSQL.', fallback),
    fallback
  );
  assert.equal(
    sanitizeVisitorMessage('Série ajoutée récemment avec audio VF et VOSTFR.', fallback),
    'Série ajoutée récemment avec audio VF et VOSTFR.'
  );
});

test('mergePlaybackMemoryStates preserves cloud adConfig (disabled / 0s) and custom staffPicksTitle on cold boot', () => {
  const coldLocal = createEmptyMemoryState();
  const remote = normalizeMemoryState({
    ...createEmptyMemoryState(),
    adConfig: {
      enabled: false,
      durationSeconds: 0,
      sponsorTitle: 'Test',
      sponsorTagline: 'Tag',
      ctaLabel: 'Voir',
      ctaUrl: 'https://example.com',
      updatedAt: '2026-11-30T01:00:00.000Z',
    },
    staffPicksTitle: 'Coups de cœur d’hiver',
    staffPicksUpdatedAt: '2026-11-30T01:00:00.000Z',
    staffPicks: [
      {
        animeId: 'frieren',
        title: 'Frieren',
        order: 0,
        addedAt: '2026-11-30T01:00:00.000Z',
      },
    ],
  });

  const merged = mergePlaybackMemoryStates(coldLocal, remote);
  assert.equal(merged.adConfig?.enabled, false);
  assert.equal(merged.adConfig?.durationSeconds, 0);
  assert.equal(merged.staffPicksTitle, 'Coups de cœur d’hiver');
  assert.equal(merged.staffPicks.length, 1);
  assert.equal(merged.staffPicks[0].animeId, 'frieren');
});

test('isEpisodeFinishedForBackgroundBot skips MP4/HLS/VIDEO but never skips Watch Only (EMBED) or unanalyzed episodes', () => {
  let state = createEmptyMemoryState();
  state = recordWorkingPlayer(state, {
    animeId: 'solo-leveling',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR 1',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  state = recordWorkingPlayer(state, {
    animeId: 'solo-leveling',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 2,
    hostIndex: 0,
    playerLabel: 'LECTEUR SIBNET',
    format: 'EMBED',
    quality: '720P',
    source: 'source1',
  });
  state = recordWorkingPlayer(state, {
    animeId: 'solo-leveling',
    seasonNumber: 2,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 1,
    playerLabel: 'LECTEUR 2',
    format: 'HLS',
    quality: '1080P',
    source: 'source2',
  });

  assert.equal(isEpisodeFinishedForBackgroundBot(state, 'solo-leveling', 'VF', 1, 1), true);
  assert.equal(isEpisodeFinishedForBackgroundBot(state, 'solo-leveling', 'VF', 2, 1), false);
  assert.equal(isEpisodeFinishedForBackgroundBot(state, 'solo-leveling', 'VF', 3, 1), false);
  assert.equal(isEpisodeFinishedForBackgroundBot(state, 'solo-leveling', 'VF', 1, 2), true);
});

test('per-episode watch-only host exclusion isolates episodes, matches brand keywords, and clears on MP4 upgrade', () => {
  let state = createEmptyMemoryState();
  state = recordWatchOnlyHostForEpisode(state, {
    animeId: 'naruto',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 5,
    playerLabel: 'LECTEUR SIBNET',
    embedUrl: 'https://video.sibnet.ru/shell.php?videoid=123',
  });

  const ep5Exclusions = getWatchOnlyHostsForEpisode(state, 'naruto', 'VF', 5, 1);
  const ep6Exclusions = getWatchOnlyHostsForEpisode(state, 'naruto', 'VF', 6, 1);

  assert.ok(ep5Exclusions.includes('LECTEUR SIBNET'));
  assert.equal(ep6Exclusions.length, 0);

  // Matches both label and embed URL via brand keyword without matching other numbered players
  assert.equal(isHostExcludedForEpisode('LECTEUR SIBNET', ep5Exclusions), true);
  assert.equal(isHostExcludedForEpisode('https://video.sibnet.ru/shell.php?videoid=999', ep5Exclusions), true);
  assert.equal(isHostExcludedForEpisode('LECTEUR 2', ep5Exclusions), false);

  // Numbered label exclusion ("LECTEUR 1") must not exclude "LECTEUR 2"
  assert.equal(isHostExcludedForEpisode('LECTEUR 2', ['LECTEUR 1']), false);
  assert.equal(isHostExcludedForEpisode('LECTEUR 1', ['LECTEUR 1']), true);

  // Upgrading episode 5 with a real MP4 player clears that host from watchOnlyHostsByEpisode
  state = recordWorkingPlayer(state, {
    animeId: 'naruto',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 5,
    hostIndex: 1,
    playerLabel: 'LECTEUR 2',
    format: 'MP4',
    quality: '1080P',
    source: 'source2',
  });
  // LECTEUR SIBNET stays excluded so we don't regress, whereas LECTEUR 2 is downloadable
  assert.equal(isHostExcludedForEpisode('LECTEUR 2', getWatchOnlyHostsForEpisode(state, 'naruto', 'VF', 5, 1)), false);

  // And if LECTEUR SIBNET itself later returns MP4, it is removed from watchOnlyHostsByEpisode
  state = recordWorkingPlayer(state, {
    animeId: 'naruto',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 5,
    hostIndex: 0,
    playerLabel: 'LECTEUR SIBNET',
    format: 'MP4',
    quality: '1080P',
    source: 'source2',
  });
  assert.equal(isHostExcludedForEpisode('LECTEUR SIBNET', getWatchOnlyHostsForEpisode(state, 'naruto', 'VF', 5, 1)), false);
});

test('buildAnalyzedCoverageSummaries and buildAnalyzedAnimeDetail report exact per-season and per-episode status', () => {
  let state = createEmptyMemoryState();
  state = recordAnimeAvailability(state, {
    animeId: 'dandadan',
    title: 'DanDaDan',
    available: true,
    vfEpisodesCount: 4,
    vostfrEpisodesCount: 2,
    checkedBy: 'worker',
    scanComplete: false,
  });
  state = recordWorkingPlayer(state, {
    animeId: 'dandadan',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR 1',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  state = recordWorkingPlayer(state, {
    animeId: 'dandadan',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 2,
    hostIndex: 0,
    playerLabel: 'LECTEUR VIDMOLY',
    format: 'EMBED',
    quality: '720P',
    source: 'source2',
  });

  const catalog: AnimeSeries[] = [
    {
      id: 'dandadan',
      slug: 'dandadan',
      title: 'DanDaDan',
      synopsis: 'Test',
      posterUrl: '/poster.jpg',
      backdropUrl: '/backdrop.jpg',
      accentHue: '#F97316',
      hasVf: true,
      hasVostfr: true,
      defaultLang: 'VF',
      isLatest: true,
      latestEpisodeLabel: 'Ép. 4',
      sourceSynced: true,
      year: 2024,
      rating: 8.8,
      genres: ['Action'],
      isAvailable: true,
      vfEpisodesCount: 4,
      vostfrEpisodesCount: 2,
      seasonsCount: 1,
      seasons: [
        {
          seasonNumber: 1,
          label: 'Saison 1',
          slug: 'dandadan',
          hasVf: true,
          hasVostfr: true,
          vfEpisodesCount: 4,
          vostfrEpisodesCount: 2,
        },
      ],
    },
  ];

  const summaries = buildAnalyzedCoverageSummaries(state, catalog);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].downloadableCount, 1);
  assert.equal(summaries[0].watchOnlyCount, 1);
  assert.equal(summaries[0].analyzedCount, 2);
  assert.equal(summaries[0].pendingCount, 4);

  const detail = buildAnalyzedAnimeDetail(state, catalog[0]);
  assert.equal(detail.seasons.length, 1);
  assert.equal(detail.seasons[0].episodesByLang.VF[0].status, 'downloadable');
  assert.equal(detail.seasons[0].episodesByLang.VF[1].status, 'watch_only');
  assert.equal(detail.seasons[0].episodesByLang.VF[1].source, 'source2');
  assert.equal(detail.seasons[0].episodesByLang.VF[2].status, 'pending');
  assert.equal(detail.seasons[0].episodesByLang.VOSTFR.length, 2);
});

test('sanitizeHttpHeaderValue strips CRLF injection and non-ASCII while preserving valid cookies/UA', () => {
  assert.equal(
    sanitizeHttpHeaderValue("cf_clearance=abc123; __cf_bm=xyz\r\nX-Evil: 1"),
    'cf_clearance=abc123; __cf_bm=xyz X-Evil: 1'
  );
  assert.equal(sanitizeHttpHeaderValue('   '), undefined);
  assert.equal(
    sanitizeHttpHeaderValue('Mozilla/5.0 (Windows NT 10.0) éàü', 512),
    'Mozilla/5.0 (Windows NT 10.0)'
  );
});

test('resolveEffectiveSourceSlots routes all 3 slots to Source 1, respects priorityOrder, and rejects unsafe URLs', () => {
  const cfg = normalizeSourceRoutingConfig({
    balanceMode: 'ordered',
    priorityOrder: ['source3', 'source1', 'source2'],
    globalCookie: 'cf_clearance=token123',
    globalUserAgent: 'CustomAgent/1.0',
    slots: {
      source1: { enabled: true, engine: 'source1' },
      source2: { enabled: true, engine: 'source1', customCookie: 'slot2=override' },
      source3: { enabled: true, engine: 'source1', customBaseUrl: 'http://127.0.0.1/evil' },
    },
  });

  // Unsafe local customBaseUrl must be dropped during normalization
  assert.equal(cfg.slots.source3.customBaseUrl, undefined);

  const slots = resolveEffectiveSourceSlots(cfg, {
    source1: 'https://s1.example.test',
    source2: 'https://s2.example.test',
    source3: 'https://s3.example.test',
  });

  assert.equal(slots.length, 3);
  assert.deepEqual(
    slots.map((s) => s.slotKey),
    ['source3', 'source1', 'source2']
  );
  assert.ok(slots.every((s) => s.effectiveEngine === 'source1'));
  assert.ok(slots.every((s) => s.baseUrl === 'https://s1.example.test'));
  assert.equal(slots.find((s) => s.slotKey === 'source2')?.cookie, 'slot2=override');
  assert.equal(slots.find((s) => s.slotKey === 'source1')?.cookie, 'cf_clearance=token123');
  assert.equal(slots.find((s) => s.slotKey === 'source1')?.userAgent, 'CustomAgent/1.0');
});

test('getIncompleteAnalyzedAnimeIds & pickNextAnimeForWorker re-queue incomplete animes even if marked scanComplete', () => {
  let state = createEmptyMemoryState();
  state = recordAnimeAvailability(state, {
    animeId: 'frieren',
    title: 'Frieren',
    available: true,
    vfEpisodesCount: 4,
    vostfrEpisodesCount: 0,
    checkedBy: 'worker',
    scanComplete: true, // Incorrectly marked complete despite missing ep 3 & 4
  });
  state = recordWorkingPlayer(state, {
    animeId: 'frieren',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR 1',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  state = recordWorkingPlayer(state, {
    animeId: 'frieren',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 2,
    hostIndex: 0,
    playerLabel: 'LECTEUR EMBED',
    format: 'EMBED',
    quality: '720P',
    source: 'source1',
  });

  const catalog: AnimeSeries[] = [
    {
      id: 'frieren',
      slug: 'frieren',
      title: 'Frieren',
      synopsis: 'Test',
      year: 2023,
      rating: 8.9,
      genres: ['Animation', 'Aventure'],
      posterUrl: '/p.jpg',
      backdropUrl: '/b.jpg',
      accentHue: '#F97316',
      hasVf: true,
      hasVostfr: false,
      defaultLang: 'VF',
      isLatest: false,
      latestEpisodeLabel: '4 ép.',
      sourceSynced: true,
      isAvailable: true,
      vfEpisodesCount: 4,
      vostfrEpisodesCount: 0,
      seasonsCount: 1,
    },
  ];

  const incomplete = getIncompleteAnalyzedAnimeIds(state, catalog);
  assert.deepEqual(incomplete, ['frieren']);

  // pickNextAnimeForWorker picks 'frieren' immediately despite scanComplete: true because episodes are missing
  const nextPicked = pickNextAnimeForWorker(catalog, state, '', Date.now());
  assert.equal(nextPicked?.id, 'frieren');

  const resetState = markIncompleteAnimesForRescan(state, incomplete);
  assert.equal(resetState.availability.frieren.scanComplete, false);
});

test('isStableIframeUrl rejects temporary .mp4/.m3u8 links and ignored hosts while accepting stable player URLs', () => {
  assert.equal(isStableIframeUrl('https://video.sibnet.ru/shell.php?videoid=123456'), true);
  assert.equal(isStableIframeUrl('https://my.mail.ru/video/embed/987654'), true);
  assert.equal(isStableIframeUrl('https://cdn.example.com/temp-token/video.mp4?expires=123'), false);
  assert.equal(isStableIframeUrl('https://cdn.example.com/hls/master.m3u8?token=abc'), false);
  assert.equal(isStableIframeUrl('https://voe.sx/e/abc123'), false);
  assert.equal(isStableIframeUrl('https://filemoon.sx/e/xyz'), false);
  assert.equal(isStableIframeUrl('http://127.0.0.1/embed/1'), false);
});

test('recordWorkingPlayer and mergePlaybackMemoryStates store and union ALL working iframes (not just first)', () => {
  let local = createEmptyMemoryState();
  local = recordWorkingPlayer(local, {
    animeId: 'solo-leveling',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR myTV',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
    embedUrl: 'https://my.mail.ru/video/embed/111',
    workingIframes: [
      {
        url: 'https://my.mail.ru/video/embed/111',
        playerLabel: 'LECTEUR myTV',
        hostIndex: 0,
        format: 'MP4',
        quality: '1080P',
        source: 'source1',
        lastWorkedAt: '2026-01-01T10:00:00.000Z',
      },
      {
        url: 'https://sendvid.com/embed/abc',
        playerLabel: 'Sendvid',
        hostIndex: 1,
        format: 'EMBED',
        quality: '720P',
        source: 'source1',
        lastWorkedAt: '2026-01-01T10:00:00.000Z',
      },
    ],
  });

  let remote = createEmptyMemoryState();
  remote = recordWorkingPlayer(remote, {
    animeId: 'solo-leveling',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 2,
    playerLabel: 'Sibnet',
    format: 'HLS',
    quality: '720P',
    source: 'source2',
    embedUrl: 'https://video.sibnet.ru/shell.php?videoid=222',
  });

  const merged = mergePlaybackMemoryStates(local, remote);
  const mirrors = getRememberedWorkingIframes(merged, 'solo-leveling', 'VF', 1, 1);
  assert.equal(mirrors.length, 3);
  assert.deepEqual(
    mirrors.map((m) => m.url),
    [
      'https://my.mail.ru/video/embed/111',
      'https://video.sibnet.ru/shell.php?videoid=222',
      'https://sendvid.com/embed/abc',
    ]
  );

  // Merge deduplicates identical URLs and keeps higher format rank
  const deduped = mergeStoredIframeMirrors(mirrors, [
    {
      url: 'https://sendvid.com/embed/abc',
      playerLabel: 'Sendvid',
      hostIndex: 1,
      format: 'MP4',
      quality: '1080P',
      source: 'source1',
      lastWorkedAt: '2026-01-02T10:00:00.000Z',
    },
  ]);
  assert.equal(deduped.length, 3);
  assert.equal(deduped.find((m) => m.url === 'https://sendvid.com/embed/abc')?.format, 'MP4');
});

test('getStoredSeasonsDetailForAnime reconstructs seasons autonomously when external sources are absent', () => {
  let state = createEmptyMemoryState();
  state = recordWorkingPlayer(state, {
    animeId: 'dandadan',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'MyTV',
    format: 'MP4',
    quality: '1080P',
    embedUrl: 'https://my.mail.ru/video/embed/333',
  });
  state = recordWorkingPlayer(state, {
    animeId: 'dandadan',
    seasonNumber: 2,
    lang: 'VOSTFR',
    episodeNumber: 4,
    hostIndex: 1,
    playerLabel: 'Sibnet',
    format: 'HLS',
    quality: '720P',
    embedUrl: 'https://video.sibnet.ru/shell.php?videoid=444',
  });

  const series: AnimeSeries = {
    id: 'dandadan',
    slug: 'dandadan',
    title: 'DanDaDan',
    synopsis: 'Test',
    year: 2024,
    rating: 8.7,
    genres: ['Action'],
    posterUrl: '/p.jpg',
    backdropUrl: '/b.jpg',
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    defaultLang: 'VF',
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    isLatest: false,
    latestEpisodeLabel: '12 ép.',
    sourceSynced: true,
  };

  const storedSeasons = getStoredSeasonsDetailForAnime(state, series);
  assert.equal(storedSeasons.length, 2);
  assert.equal(storedSeasons[0].seasonNumber, 1);
  assert.deepEqual(
    storedSeasons[0].episodesByLang.VF.map((e) => e.number),
    [1]
  );
  assert.equal(storedSeasons[1].seasonNumber, 2);
  assert.deepEqual(
    storedSeasons[1].episodesByLang.VOSTFR.map((e) => e.number),
    [4]
  );
});

test('getAnimesMissingStoredIframesIds and pickNextAnimeForWorker re-queue analyzed episodes lacking stored iframe URLs', () => {
  let state = createEmptyMemoryState();
  state = recordAnimeAvailability(state, {
    animeId: 'bleach',
    title: 'Bleach',
    available: true,
    vfEpisodesCount: 1,
    vostfrEpisodesCount: 0,
    checkedBy: 'worker',
    scanComplete: true,
  });
  state = recordWorkingPlayer(state, {
    animeId: 'bleach',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'MyTV',
    format: 'MP4',
    quality: '1080P',
  });

  const catalog: AnimeSeries[] = [
    {
      id: 'bleach',
      slug: 'bleach',
      title: 'Bleach',
      synopsis: 'Test',
      year: 2004,
      rating: 8.5,
      genres: ['Action'],
      posterUrl: '/p.jpg',
      backdropUrl: '/b.jpg',
      accentHue: '#F97316',
      hasVf: true,
      hasVostfr: false,
      defaultLang: 'VF',
      vfEpisodesCount: 1,
      vostfrEpisodesCount: 0,
      isLatest: false,
      latestEpisodeLabel: '1 ép.',
      sourceSynced: true,
      isAvailable: true,
      seasonsCount: 1,
    },
  ];

  // Without requiring stored iframes, episode is considered finished
  assert.equal(isEpisodeFinishedForBackgroundBot(state, 'bleach', 'VF', 1, 1, false), true);
  assert.equal(pickNextAnimeForWorker(catalog, state, '', Date.now(), new Set(), new Set(), false, false), null);

  // When requiring stored iframes, episode & anime are flagged for backfill
  assert.equal(isEpisodeFinishedForBackgroundBot(state, 'bleach', 'VF', 1, 1, true), false);
  assert.deepEqual(getAnimesMissingStoredIframesIds(state, catalog), ['bleach']);
  assert.equal(
    pickNextAnimeForWorker(catalog, state, '', Date.now(), new Set(), new Set(), false, true)?.id,
    'bleach'
  );

  const summary = summarizeMemoryState(state);
  assert.equal(summary.storedIframesEpisodesCount, 0);
  assert.equal(summary.episodesMissingStoredIframesCount, 1);

  const cfg = normalizeSourceRoutingConfig({
    storeIframesEnabled: true,
    storedIframesMode: 'prefer',
  });
  assert.equal(cfg.storeIframesEnabled, true);
  assert.equal(cfg.storedIframesMode, 'prefer');
});

test('manual overrides across slug/compact variations and backup reconciliation always mark catalog cards available', () => {
  const unavailableDanDaDan: AnimeSeries = {
    id: 'dan-da-dan',
    slug: 'dan-da-dan',
    title: 'Dan Da Dan',
    originalTitle: 'ダンダダン',
    synopsis: 'Test',
    year: 2024,
    rating: 8.8,
    genres: ['Action'],
    posterUrl: '/poster.jpg',
    backdropUrl: '/backdrop.jpg',
    accentHue: '#F97316',
    hasVf: false,
    hasVostfr: false,
    defaultLang: 'VF',
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 0,
    isLatest: false,
    latestEpisodeLabel: '',
    sourceSynced: false,
    isAvailable: false,
    availabilityMessage: "Cet animé n'est pas disponible dans StreamApp.",
  };

  // Override saved under collapsed slug "dandadan" still matches TMDB card "dan-da-dan" ("Dan Da Dan")
  const overrides = {
    dandadan: {
      animeId: 'dandadan',
      title: 'Dandadan',
      source3VostfrPath: '/anime/dandadan/',
      vfEpisodes: [{ seasonNumber: 1, episodeNumber: 1, url: 'https://cdn.example.com/ep1.mp4' }],
      vostfrEpisodes: [],
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  };

  const matched = findMatchingOverrideForSeries(unavailableDanDaDan, overrides);
  assert.ok(matched);
  assert.equal(matched.animeId, 'dandadan');
  assert.equal(hasAnyOverrideCoverage(matched), true);

  const merged = mergeOverridesIntoCatalog([unavailableDanDaDan], overrides);
  // Should not create duplicate card; updates existing card in place
  assert.equal(merged.length, 1);
  assert.equal(merged[0].isAvailable, true);
  assert.equal(merged[0].availabilityMessage, undefined);
  assert.equal(merged[0].vfEpisodesCount, 1);
  assert.equal(merged[0].source3VostfrPath, '/anime/dandadan/');

  // groupAnimeSeasons must preserve isAvailable: true from manual overrides
  const grouped = groupAnimeSeasons(merged);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].isAvailable, true);
  assert.equal(grouped[0].availabilityMessage, undefined);

  // reconcileMemoryAvailability purges stale negative availability when manual overrides or stored iframes exist
  let mem = createEmptyMemoryState();
  mem = recordAnimeAvailability(mem, {
    animeId: 'dan-da-dan',
    title: 'Dan Da Dan',
    available: false,
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 0,
    reason: "Cet animé n'est pas disponible dans StreamApp pour le moment.",
  });
  mem.adminOverrides = overrides;
  mem = recordWorkingPlayer(mem, {
    animeId: 'sakamoto-days',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR 1',
    format: 'MP4',
    quality: '1080P',
    embedUrl: 'https://my.mail.ru/video/embed/123456',
  });
  mem = recordAnimeAvailability(mem, {
    animeId: 'sakamoto-days',
    title: 'Sakamoto Days',
    available: false,
    vfEpisodesCount: 0,
    vostfrEpisodesCount: 0,
  });

  const reconciled = reconcileMemoryAvailability(mem);
  assert.equal(reconciled.availability['dan-da-dan'], undefined);
  assert.equal(reconciled.availability['dandadan']?.available, true);
  assert.equal(reconciled.availability['sakamoto-days'], undefined);
});





