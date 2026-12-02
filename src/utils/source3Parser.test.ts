import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Source3Parser,
  type Source3CatalogEntry,
} from './source3Parser.ts';
import { selectBestSourceResolution } from './source1Parser.ts';

test('Source3Parser.isAnime identifies anime entries and excludes live-action films/series', () => {
  const animeByTag: Source3CatalogEntry = {
    title: 'Kaiju No. 8',
    url: 'https://source3.example/watch/kaiju-no-8',
    categories: ['Action', 'Animation'],
    genres: ['Shonen'],
  };
  assert.equal(Source3Parser.isAnime(animeByTag), true);

  const animeByUrl: Source3CatalogEntry = {
    title: 'DanDaDan',
    url: 'https://source3.example/anime/dandadan',
    categories: ['Action'],
  };
  assert.equal(Source3Parser.isAnime(animeByUrl), true);

  const animeByType: Source3CatalogEntry = {
    title: 'Solo Leveling',
    url: 'https://source3.example/stream/solo-leveling',
    type: 'anime',
  };
  assert.equal(Source3Parser.isAnime(animeByType), true);

  const liveActionMovie: Source3CatalogEntry = {
    title: 'Gladiator II',
    url: 'https://source3.example/films/gladiator-2',
    type: 'movie',
    categories: ['Action', 'Drame', 'Historique'],
  };
  assert.equal(Source3Parser.isAnime(liveActionMovie), false);

  const realityTv: Source3CatalogEntry = {
    title: 'Survivor 2024',
    url: 'https://source3.example/series/survivor',
    categories: ['Téléréalité', 'Aventure'],
  };
  assert.equal(Source3Parser.isAnime(realityTv), false);
});

test('Source3Parser.filterAnimeOnly retains only animes from a mixed catalog', () => {
  const mixed: Source3CatalogEntry[] = [
    { title: 'Frieren', url: 'https://source3.example/anime/frieren', categories: ['Animation'] },
    { title: 'Inception', url: 'https://source3.example/films/inception', categories: ['Sci-Fi'] },
    { title: 'Chainsaw Man', url: 'https://source3.example/anime/chainsaw-man', genres: ['Manga', 'Action'] },
    { title: 'Breaking Bad', url: 'https://source3.example/series/breaking-bad', categories: ['Drame'] },
  ];

  const filtered = Source3Parser.filterAnimeOnly(mixed);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].title, 'Frieren');
  assert.equal(filtered[1].title, 'Chainsaw Man');
});

test('Source3Parser.parseEpisodes parses options and links in ascending order', () => {
  const html = `
    <select id="episode-select">
      <option value="/anime/frieren/ep-1">Épisode 1</option>
      <option value="/anime/frieren/ep-3">Épisode 3</option>
      <option value="/anime/frieren/ep-2">Épisode 2</option>
    </select>
  `;
  const eps = Source3Parser.parseEpisodes(html, 'https://source3.example');
  assert.equal(eps.length, 3);
  assert.equal(eps[0].number, 1);
  assert.equal(eps[1].number, 2);
  assert.equal(eps[2].number, 3);
  assert.equal(eps[0].url, 'https://source3.example/anime/frieren/ep-1');
});

test('Source3Parser.extractStreams differentiates direct MP4, HLS, and EMBED', () => {
  const html = `
    <video controls>
      <source src="https://cdn.source3.example/videos/frieren-ep1.mp4" type="video/mp4">
    </video>
    <iframe src="https://embed.source3.example/player/sibnet/12345"></iframe>
  `;
  const streams = Source3Parser.extractStreams(html, 'https://source3.example/page');
  assert.ok(streams.some((s) => s.format === 'MP4' && s.isDirectDownload));
  assert.ok(streams.some((s) => s.format === 'EMBED' && !s.isDirectDownload));
});

test('selectBestSourceResolution treats Source 1, Source 2, and Source 3 strictly equally', () => {
  // Scenario 1: Source 1 & 2 only have EMBED (watch only), but Source 3 has direct MP4 1080P -> Source 3 wins!
  const s1Candidate = {
    source: 'source1' as const,
    sourceStatus: 'live_embed' as const,
    format: 'EMBED' as const,
    quality: 'HD',
    qualitiesCount: 0,
    hostsCount: 2,
    hasDirectDownload: false,
  };
  const s2Candidate = {
    source: 'source2' as const,
    sourceStatus: 'live_embed' as const,
    format: 'EMBED' as const,
    quality: 'HD',
    qualitiesCount: 0,
    hostsCount: 1,
    hasDirectDownload: false,
  };
  const s3Candidate = {
    source: 'source3' as const,
    sourceStatus: 'live_mp4' as const,
    format: 'MP4' as const,
    quality: '1080P',
    nativeHeight: 1080,
    qualitiesCount: 2,
    hostsCount: 2,
    hasDirectDownload: true,
  };

  const winner = selectBestSourceResolution([s1Candidate, s2Candidate, s3Candidate]);
  assert.ok(winner);
  assert.equal(winner.source, 'source3');
  assert.equal(winner.format, 'MP4');

  // Scenario 2: Source 3 has 720P MP4 while Source 2 has 1080P MP4 -> Source 2 wins by quality without source bias
  const s2Better = {
    source: 'source2' as const,
    sourceStatus: 'live_mp4' as const,
    format: 'MP4' as const,
    quality: '1080P',
    nativeHeight: 1080,
    qualitiesCount: 3,
    hostsCount: 3,
    hasDirectDownload: true,
  };
  const s3Lower = {
    source: 'source3' as const,
    sourceStatus: 'live_mp4' as const,
    format: 'MP4' as const,
    quality: '720P',
    nativeHeight: 720,
    qualitiesCount: 1,
    hostsCount: 1,
    hasDirectDownload: true,
  };
  const winner2 = selectBestSourceResolution([s2Better, s3Lower]);
  assert.ok(winner2);
  assert.equal(winner2.source, 'source2');
});

test('Source3Parser.extractMdthemeNonce extracts live search nonce from HTML/script', () => {
  const html = `
    <script>
      var mdthemeAjax = { "url": "/wp-admin/admin-ajax.php", "nonce": "0dfbe91631" };
    </script>
    <a href="/wp-admin/admin-ajax.php?action=mdtheme_live_search&nonce=abc123456">Search</a>
  `;
  assert.equal(Source3Parser.extractMdthemeNonce(html), 'abc123456');

  const htmlVarOnly = `<script>const cfg = { action: 'mdtheme_live_search', nonce: '9f8e7d6c5b' };</script>`;
  assert.equal(Source3Parser.extractMdthemeNonce(htmlVarOnly), '9f8e7d6c5b');
});

test('Source3Parser.parseSearchResults filters live search JSON & HTML strictly to /anime/ entries', () => {
  const jsonBody = JSON.stringify({
    success: true,
    data: [
      {
        title: 'Jujutsu Kaisen',
        url: 'https://source3.test/anime/jujutsu-kaisen/',
        type: 'anime',
        poster: '/wp-content/uploads/jjk.jpg',
      },
      {
        title: 'Gladiator',
        url: 'https://source3.test/films/gladiator/',
        type: 'movie',
        genres: ['Action', 'Historique'],
      },
      {
        title: 'Jujutsu Kaisen S1 E36',
        url: 'https://source3.test/episode/jujutsu-kaisen-1x36/',
        type: 'anime',
      },
    ],
  });

  const jsonParsed = Source3Parser.parseSearchResults(jsonBody, 'https://source3.test');
  assert.equal(jsonParsed.length, 1);
  assert.equal(jsonParsed[0].slug, 'jujutsu-kaisen');
  assert.equal(jsonParsed[0].path, '/anime/jujutsu-kaisen/');
  assert.equal(jsonParsed[0].posterUrl, 'https://source3.test/wp-content/uploads/jjk.jpg');

  const htmlBody = `
    <div class="search-results">
      <a href="/film/inception/">Inception</a>
      <a href="/anime/solo-leveling-vostfr/">Solo Leveling VOSTFR</a>
      <a href="/episode/solo-leveling-1x1/">Ép 1</a>
    </div>
  `;
  const htmlParsed = Source3Parser.parseSearchResults(htmlBody, 'https://source3.test');
  assert.equal(htmlParsed.length, 1);
  assert.equal(htmlParsed[0].slug, 'solo-leveling-vostfr');
  assert.equal(htmlParsed[0].lang, 'VOSTFR');
});

test('Source3Parser.parseEpisodes parses Coflix div.cf-episode-item & SxE multi-season links', () => {
  const html = `
    <div data-tmdb="95479" data-tid="4412">
      <a href="/episode/jujutsu-kaisen-2x12/">
        <div class="cf-episode-item">2x12 · Épisode 12</div>
      </a>
      <a href="/episode/jujutsu-kaisen-1x36/">
        <div class="cf-episode-item">1x36 · Épisode 36</div>
      </a>
      <a href="/episode/jujutsu-kaisen-1x1/">
        <div class="cf-episode-item">1x1 · Épisode 1</div>
      </a>
    </div>
  `;
  const eps = Source3Parser.parseEpisodes(html, 'https://source3.test');
  assert.equal(eps.length, 3);
  assert.equal(eps[0].seasonNumber, 1);
  assert.equal(eps[0].number, 1);
  assert.equal(eps[0].tmdbId, '95479');
  assert.equal(eps[0].tid, '4412');
  assert.equal(eps[1].seasonNumber, 1);
  assert.equal(eps[1].number, 36);
  assert.equal(eps[2].seasonNumber, 2);
  assert.equal(eps[2].number, 12);
});

test('Source3Parser Coflix resolve & play API helpers extract resolve params, players, and playable URLs', () => {
  const epHtml = `
    <script>
      fetch("https://source3.test/wp-json/coflix/v1/resolve?tmdb=95479&tid=4412&type=tv&season=1&episode=36&anime=1");
    </script>
    <div class="players">
      <button class="cfp-item" data-k="res4:tmdb95479:tv:1:36:t4412" data-i="0">Lecteur Alpha</button>
      <button class="cfp-item" data-k="res4:tmdb95479:tv:1:36:t4412" data-i="1">Lecteur Beta</button>
    </div>
  `;

  const params = Source3Parser.extractCoflixResolveParams(
    epHtml,
    'https://source3.test/episode/jujutsu-kaisen-1x36/',
    1,
    36
  );
  assert.equal(params.tmdb, '95479');
  assert.equal(params.tid, '4412');
  assert.equal(params.season, 1);
  assert.equal(params.episode, 36);
  assert.equal(params.resolveKey, 'res4:tmdb95479:tv:1:36:t4412');

  const domPlayers = Source3Parser.parsePlayers(epHtml, 'https://source3.test');
  assert.equal(domPlayers.length, 2);
  assert.equal(domPlayers[0].resolveKey, 'res4:tmdb95479:tv:1:36:t4412');
  assert.equal(domPlayers[1].playerIndex, 1);

  const resolveJson = JSON.stringify({
    k: 'res4:tmdb95479:tv:1:36:t4412',
    servers: [
      { label: 'Serveur 1', i: 0, url: 'https://embed.example.test/e/abc' },
      { label: 'Serveur 2', i: 1 },
    ],
  });
  const parsedResolve = Source3Parser.parseCoflixResolveJson(resolveJson, 'https://source3.test');
  assert.equal(parsedResolve.resolveKey, 'res4:tmdb95479:tv:1:36:t4412');
  assert.equal(parsedResolve.players.length, 2);
  assert.ok(parsedResolve.directUrls.includes('https://embed.example.test/e/abc'));

  const playJson = JSON.stringify({
    ok: true,
    url: 'https://cdn.example.test/videos/jjk-1x36.mp4',
    html: '<iframe src="https://vidmoly.to/embed-jjk36.html"></iframe>',
  });
  const playUrls = Source3Parser.parseCoflixPlayJson(playJson, 'https://source3.test');
  assert.ok(playUrls.includes('https://cdn.example.test/videos/jjk-1x36.mp4'));
  assert.ok(playUrls.includes('https://vidmoly.to/embed-jjk36.html'));
});

test('Source3Parser.parseEpisodes handles nested divs in cf-episode-item and excludes sidebar episodes from other anime', () => {
  const html = `
    <div class="episodes-grid">
      <a href="/episode/death-note-1x1/">
        <div class="cf-episode-item"><div class="cf-badge">1x1</div><span>Épisode 1</span></div>
      </a>
      <a href="/episode/death-note-1x37/">
        <div class="cf-episode-item"><div class="cf-badge">1x37</div><span>Épisode 37</span></div>
      </a>
    </div>
    <div class="recommendations">
      <a href="/episode/other-anime-1x38/">1x38 · Épisode 38</a>
      <a href="/episode/other-anime-1x44/">1x44 · Épisode 44</a>
    </div>
    <aside class="sidebar">
      <a href="/episode/bleach-1x99/">1x99 · Épisode 99</a>
    </aside>
  `;
  const eps = Source3Parser.parseEpisodes(html, 'https://source3.test/anime/death-note/');
  assert.deepEqual(
    eps.map((e) => e.number),
    [1, 37]
  );
});

