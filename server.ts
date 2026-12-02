import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { BackgroundCatalogWorker } from './server/backgroundWorker.ts';
import { runDownloadBotPool } from './server/batchBots.ts';
import { buildSeedCatalog, buildSeedDetail } from './server/catalogSeed.ts';
import { probeVideoMetadata } from './server/mediaConverter.ts';
import { memoryStore } from './server/memoryStore.ts';
import { SUPABASE_SQL_SETUP } from './server/supabaseClient.ts';
import {
  probeHlsStream,
  probeRemoteVideoStream,
  streamHlsAsMergedDownload,
  streamRemoteVideoResilient,
} from './server/streamProxy.ts';
import type {
  AdSlotConfig,
  AdminOverrideRecord,
  AnimeDetail,
  AnimeSeasonDetail,
  AnimeSeasonEntry,
  AnimeSeries,
  BatchResolveEpisodeResult,
  EpisodeItem,
  HostOptionSummary,
  LanguageMode,
  QualityOption,
  ReportKind,
  ReportStatus,
  ResolveResponse,
  SourceConnectivityState,
  SourceHealthEntry,
  SourceHealthSnapshot,
  SourceResolveStatus,
  SourceRoutingConfig,
  StoredIframeMirror,
} from './src/types/stream.ts';
import {
  clampSeasonNumber,
  findMatchingOverrideForSeries,
  hasAnyOverrideCoverage,
  mergeManualEpisodes,
  mergeOverridesIntoCatalog,
  sanitizeAdminSourcePath,
  sanitizeVisitorMessage,
  slugifyAnimeId,
} from './src/utils/adminData.ts';
import {
  pickStealthHeaders,
  prioritizeDownloadEmbedUrls,
  selectDownloadableCandidate,
} from './src/utils/batchBotPlanner.ts';
import { groupAnimeSeasons, scopeSeriesToSeason } from './src/utils/seasonGrouping.ts';
import {
  hasStoredIframeUrls,
  isHostExcludedForEpisode,
  isStableIframeUrl,
  makeEpisodeMemoryKey,
  makeSeriesMemoryKey,
  matchHostFromMemory,
  mergeStoredIframeMirrors,
  resolveEffectiveSourceSlots,
  sanitizeHttpHeaderValue,
  type EffectiveSourceSlot,
} from './src/utils/playbackMemory.ts';
import {
  buildDownloadQualityChoices,
  buildSearchQueryVariants,
  buildSlugCandidates,
  clampAdSeconds,
  classifyPlayerLabel,
  compactSearchKey,
  detectAntiBotChallenge,
  extractAjaxSearchProIds,
  extractDirectMediaUrlsFromHtml,
  extractEmbedMediaStreams,
  extractEmbedRedirectUrl,
  extractKnownEmbedUrlsFromHtml,
  extractMadaraHostOptionMetas,
  extractMyTvQualityOptions,
  findBestCatalogMatch,
  hasJapaneseChars,
  hasLatinLetters,
  heightToQualityLabel,
  isDeadEmbedPageHtml,
  isHlsStreamUrl,
  isHtmlPayloadSample,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  mapAniListMediaToSeries,
  mapTmdbTvResultToSeries,
  mergeVfVostfrSeries,
  normalizeCandidateUrl,
  normalizeSearchText,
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
  type ParsedEpisodeOption,
  type RawMadaraEntry,
} from './src/utils/source1Parser.ts';
import { Source2Parser } from './src/utils/source2Parser.ts';
import { fetchLiveSource2Search } from './src/utils/source2Search.ts';
import { Source3Parser, type Source3EpisodeOption } from './src/utils/source3Parser.ts';

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const TMDB_API_KEY = (process.env.TMDB_API_KEY || '').trim();
const RAW_SOURCE1_BASE = (process.env.SOURCE1_BASE_URL || '').trim().replace(/\/+$/, '');
const SOURCE1_BASE_URL = isSafePublicHttpUrl(RAW_SOURCE1_BASE) ? RAW_SOURCE1_BASE : '';
const RAW_SOURCE2_BASE = (process.env.SOURCE2_BASE_URL || '').trim().replace(/\/+$/, '');
const SOURCE2_BASE_URL = isSafePublicHttpUrl(RAW_SOURCE2_BASE) ? RAW_SOURCE2_BASE : '';
const RAW_SOURCE3_BASE = (process.env.SOURCE3_BASE_URL || '').trim().replace(/\/+$/, '');
const SOURCE3_BASE_URL = isSafePublicHttpUrl(RAW_SOURCE3_BASE) ? RAW_SOURCE3_BASE : '';
const SOURCES_FINGERPRINT = crypto
  .createHash('sha1')
  .update(`${SOURCE1_BASE_URL}|${SOURCE2_BASE_URL}|${SOURCE3_BASE_URL}`)
  .digest('hex')
  .slice(0, 12);

function getEnvSourceUrls(): { source1: string; source2: string; source3: string } {
  return {
    source1: SOURCE1_BASE_URL,
    source2: SOURCE2_BASE_URL,
    source3: SOURCE3_BASE_URL,
  };
}

const ENV_SOURCE_COOKIE = sanitizeHttpHeaderValue(process.env.SOURCE_COOKIE, 4096);
const ENV_SOURCE_USER_AGENT = sanitizeHttpHeaderValue(process.env.SOURCE_USER_AGENT, 512);
const ENV_SOURCE_COOKIE_BY_SLOT: Record<'source1' | 'source2' | 'source3', string | undefined> = {
  source1: sanitizeHttpHeaderValue(process.env.SOURCE1_COOKIE, 4096),
  source2: sanitizeHttpHeaderValue(process.env.SOURCE2_COOKIE, 4096),
  source3: sanitizeHttpHeaderValue(process.env.SOURCE3_COOKIE, 4096),
};
const ENV_SOURCE_UA_BY_SLOT: Record<'source1' | 'source2' | 'source3', string | undefined> = {
  source1: sanitizeHttpHeaderValue(process.env.SOURCE1_USER_AGENT, 512),
  source2: sanitizeHttpHeaderValue(process.env.SOURCE2_USER_AGENT, 512),
  source3: sanitizeHttpHeaderValue(process.env.SOURCE3_USER_AGENT, 512),
};

function hasAnyEnvCookieFallback(): boolean {
  return Boolean(
    ENV_SOURCE_COOKIE ||
      ENV_SOURCE_COOKIE_BY_SLOT.source1 ||
      ENV_SOURCE_COOKIE_BY_SLOT.source2 ||
      ENV_SOURCE_COOKIE_BY_SLOT.source3
  );
}

function getEffectiveSourceConfigWithEnv(): SourceRoutingConfig {
  const cfg = memoryStore.getSourceConfig();
  return {
    ...cfg,
    globalCookie: cfg.globalCookie || ENV_SOURCE_COOKIE,
    globalUserAgent: cfg.globalUserAgent || ENV_SOURCE_USER_AGENT,
    slots: {
      source1: {
        ...cfg.slots.source1,
        customCookie: cfg.slots.source1.customCookie || ENV_SOURCE_COOKIE_BY_SLOT.source1,
        customUserAgent: cfg.slots.source1.customUserAgent || ENV_SOURCE_UA_BY_SLOT.source1,
      },
      source2: {
        ...cfg.slots.source2,
        customCookie: cfg.slots.source2.customCookie || ENV_SOURCE_COOKIE_BY_SLOT.source2,
        customUserAgent: cfg.slots.source2.customUserAgent || ENV_SOURCE_UA_BY_SLOT.source2,
      },
      source3: {
        ...cfg.slots.source3,
        customCookie: cfg.slots.source3.customCookie || ENV_SOURCE_COOKIE_BY_SLOT.source3,
        customUserAgent: cfg.slots.source3.customUserAgent || ENV_SOURCE_UA_BY_SLOT.source3,
      },
    },
  };
}

function getActiveSourceSlots(): EffectiveSourceSlot[] {
  return resolveEffectiveSourceSlots(getEffectiveSourceConfigWithEnv(), getEnvSourceUrls());
}

function getDeduplicatedActiveSlots(): EffectiveSourceSlot[] {
  const slots = getActiveSourceSlots();
  const seen = new Set<string>();
  const out: EffectiveSourceSlot[] = [];
  for (const s of slots) {
    const sig = `${s.effectiveEngine}|${s.baseUrl}|${s.cookie || ''}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      out.push(s);
    }
  }
  return out;
}

function getEffectivePrimaryUrlForEngine(engine: 'source1' | 'source2' | 'source3'): string {
  const active = getActiveSourceSlots();
  const matched = active.find((s) => s.effectiveEngine === engine);
  if (matched?.baseUrl) return matched.baseUrl;
  const cfg = memoryStore.getSourceConfig();
  const custom = cfg.slots[engine]?.customBaseUrl;
  if (custom && isSafePublicHttpUrl(custom)) return custom.replace(/\/+$/, '');
  return getEnvSourceUrls()[engine];
}

function getDynamicSourcesFingerprint(): string {
  const cfg = getEffectiveSourceConfigWithEnv();
  const slots = getActiveSourceSlots();
  const sig = `v3|${cfg.balanceMode}|${cfg.priorityOrder.join(',')}|${slots
    .map((s) => `${s.slotKey}:${s.effectiveEngine}:${s.baseUrl}:${s.cookie ? '1' : '0'}`)
    .join(';')}`;
  return crypto.createHash('sha1').update(sig).digest('hex').slice(0, 12);
}

function isNonMissHttpStatus(status: number): boolean {
  return status > 0 && status !== 404 && status !== 410;
}

function findMatchingSourceHeadersForUrl(targetUrl: string): {
  cookie?: string;
  userAgent?: string;
} {
  let targetOrigin = '';
  try {
    targetOrigin = new URL(targetUrl).origin;
  } catch {
    return {};
  }
  const cfg = getEffectiveSourceConfigWithEnv();
  const activeSlots = getActiveSourceSlots();
  for (const slot of activeSlots) {
    try {
      if (new URL(slot.baseUrl).origin === targetOrigin) {
        return {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
        };
      }
    } catch {
      // Ignore invalid baseUrl
    }
  }
  const env = getEnvSourceUrls();
  for (const key of ['source1', 'source2', 'source3'] as const) {
    const baseUrl = env[key] || cfg.slots[key]?.customBaseUrl;
    if (!baseUrl) continue;
    try {
      if (new URL(baseUrl).origin === targetOrigin) {
        return {
          cookie: cfg.slots[key]?.customCookie || cfg.globalCookie,
          userAgent: cfg.slots[key]?.customUserAgent || cfg.globalUserAgent,
        };
      }
    } catch {
      // Ignore invalid baseUrl
    }
  }
  return {};
}

function getSource2ExtraHeaders(baseUrl: string, botSeed = 0): Record<string, string> {
  const stealth = pickStealthHeaders(botSeed, `${baseUrl.replace(/\/+$/, '')}/`);
  const matched = findMatchingSourceHeadersForUrl(baseUrl);
  const out: Record<string, string> = { ...stealth };
  if (matched.userAgent) out['User-Agent'] = matched.userAgent;
  if (matched.cookie) out.Cookie = matched.cookie;
  return out;
}

const DEMO_EPISODE_PATH = path.resolve(process.cwd(), 'server/assets/demo-episode.mp4');
const DEMO_AD_PATH = path.resolve(process.cwd(), 'server/assets/demo-ad.mp4');
const ADMIN_PASSCODE = (process.env.ADMIN_PASSCODE || '').trim();
const ADMIN_SESSION_SECRET =
  (process.env.ADMIN_SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function hashAdminPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyAdminPassword(candidate: string): boolean {
  if (!candidate) return false;
  if (ADMIN_PASSCODE) {
    return crypto.timingSafeEqual(sha256Buffer(candidate), sha256Buffer(ADMIN_PASSCODE));
  }
  const stored = memoryStore.getAdminCredentialHash();
  if (!stored || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(candidate, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function issueAdminSessionToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      exp: Date.now() + ADMIN_SESSION_TTL_MS,
      nonce: crypto.randomBytes(8).toString('hex'),
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminSessionToken(token: string): boolean {
  if (!token || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  try {
    const expectedSig = crypto
      .createHmac('sha256', ADMIN_SESSION_SECRET)
      .update(payload)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return decoded.role === 'admin' && typeof decoded.exp === 'number' && Date.now() < decoded.exp;
  } catch {
    return false;
  }
}

function extractBearerToken(req: Request): string {
  const auth = req.headers.authorization;
  if (!auth || typeof auth !== 'string') return '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!verifyAdminSessionToken(token)) {
    res.status(401).json({ error: 'Authentification administrateur requise.' });
    return;
  }
  next();
}

const reportHitsByIp = new Map<string, number[]>();
function isReportRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const prev = (reportHitsByIp.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= 12) {
    reportHitsByIp.set(ip, prev);
    return true;
  }
  prev.push(now);
  reportHitsByIp.set(ip, prev);
  return false;
}

interface ResolvedTokenEntry {
  token: string;
  createdAt: number;
  filename: string;
  animeId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  lang?: LanguageMode;
  remoteMp4Url: string | null;
  embedUrl?: string;
  referer?: string;
  qualityUrls: Record<string, string>;
  nativeHeight?: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO';
  quality: string;
  isLiveSource: boolean;
}

const resolvedTokens = new Map<string, ResolvedTokenEntry>();
const TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_TMDB_DISCOVER_PAGES = 50;

let adConfig: AdSlotConfig = memoryStore.getStoredAdConfig() || {
  durationSeconds: clampAdSeconds(Number.parseInt(process.env.AD_DURATION_SECONDS || '15', 10)),
  sponsorName: 'Partenaire Cinéma · Sponsor',
  headline: 'Lecture HD et téléchargement MP4 offerts grâce au sponsor de la séance',
  ctaLabel: 'Découvrir l’offre partenaire',
  targetUrl: 'https://example.org/sponsor',
};

let catalogCache: { expiresAt: number; items: AnimeSeries[] } | null = null;

interface CachedEpisodeMap {
  expiresAt: number;
  episodes: ParsedEpisodeOption[];
  httpStatus: number;
  antiBotBlocked: boolean;
  transientError?: boolean;
}

const seriesEpisodeCache = new Map<string, CachedEpisodeMap>();
const source2EpisodeCache = new Map<
  string,
  {
    expiresAt: number;
    episodes: ReturnType<typeof Source2Parser.parseEpisodes>;
    pageUrl: string;
    pageHtml: string;
    antiBotBlocked: boolean;
    transientError?: boolean;
  }
>();
const source3EpisodeCache = new Map<
  string,
  {
    expiresAt: number;
    episodes: Source3EpisodeOption[];
    allEpisodes: Source3EpisodeOption[];
    pageUrl: string;
    pageHtml: string;
    antiBotBlocked: boolean;
    transientError?: boolean;
  }
>();
const resolvedEpisodeStreamCache = new Map<
  string,
  { expiresAt: number; result: LiveResolveResult }
>();
const RESOLVED_STREAM_CACHE_TTL_MS = 10 * 60 * 1000;

function clearSeriesEpisodeCachesForAnime(animeId: string): void {
  const cleanId = animeId.trim().toLowerCase();
  if (!cleanId) return;
  for (const cache of [seriesEpisodeCache, source2EpisodeCache, source3EpisodeCache]) {
    for (const key of Array.from(cache.keys())) {
      if (key.startsWith(`${cleanId}:`) || key.includes(`:${cleanId}:`)) {
        cache.delete(key);
      }
    }
  }
}

function clearAllSeriesAndStreamCaches(): void {
  seriesEpisodeCache.clear();
  source2EpisodeCache.clear();
  source3EpisodeCache.clear();
  resolvedEpisodeStreamCache.clear();
  sourceCatalogIndexCache = null;
  catalogCache = null;
}

function invalidateEpisodeResolveCache(
  animeId: string,
  seasonNumber?: number,
  lang?: LanguageMode,
  episodeNumber?: number
): void {
  const cleanId = animeId.trim().toLowerCase();
  if (seasonNumber !== undefined && lang && episodeNumber !== undefined) {
    resolvedEpisodeStreamCache.delete(`${cleanId}:s${seasonNumber}:${lang}:${episodeNumber}:play`);
    resolvedEpisodeStreamCache.delete(`${cleanId}:s${seasonNumber}:${lang}:${episodeNumber}:dl`);
    return;
  }
  for (const key of Array.from(resolvedEpisodeStreamCache.keys())) {
    if (key.startsWith(`${cleanId}:`)) {
      resolvedEpisodeStreamCache.delete(key);
    }
  }
}

function cleanExpiredTokens(): void {
  const now = Date.now();
  for (const [k, v] of resolvedTokens.entries()) {
    if (now - v.createdAt > TOKEN_TTL_MS) {
      resolvedTokens.delete(k);
    }
  }
  for (const [k, v] of resolvedEpisodeStreamCache.entries()) {
    if (now >= v.expiresAt) {
      resolvedEpisodeStreamCache.delete(k);
    }
  }
}

function safeHostname(rawUrl: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return undefined;
  }
}

const sourceHealth: SourceHealthSnapshot = {
  source1: {
    configured: Boolean(SOURCE1_BASE_URL),
    status: SOURCE1_BASE_URL ? 'active' : 'unconfigured',
    hostname: safeHostname(SOURCE1_BASE_URL),
    hitsCount: 0,
    episodesResolvedCount: 0,
  },
  source2: {
    configured: Boolean(SOURCE2_BASE_URL),
    status: SOURCE2_BASE_URL ? 'active' : 'unconfigured',
    hostname: safeHostname(SOURCE2_BASE_URL),
    hitsCount: 0,
    episodesResolvedCount: 0,
  },
  source3: {
    configured: Boolean(SOURCE3_BASE_URL),
    status: SOURCE3_BASE_URL ? 'active' : 'unconfigured',
    hostname: safeHostname(SOURCE3_BASE_URL),
    hitsCount: 0,
    episodesResolvedCount: 0,
  },
  tmdb: {
    configured: Boolean(TMDB_API_KEY),
    status: TMDB_API_KEY ? 'active' : 'unconfigured',
    hostname: 'api.themoviedb.org',
    hitsCount: 0,
    episodesResolvedCount: 0,
  },
};

function syncSourceHealthDescriptors(): void {
  const cfg = memoryStore.getSourceConfig();
  const activeSlots = getActiveSourceSlots();
  const env = getEnvSourceUrls();
  for (const key of ['source1', 'source2', 'source3'] as const) {
    const slotCfg = cfg.slots[key];
    const active = activeSlots.find((s) => s.slotKey === key);
    const effectiveUrl =
      active?.baseUrl ||
      (slotCfg.enabled && slotCfg.engine !== 'disabled'
        ? slotCfg.customBaseUrl ||
          env[slotCfg.engine === 'native' ? key : slotCfg.engine]
        : '');
    const isConfigured = Boolean(slotCfg.enabled && slotCfg.engine !== 'disabled' && effectiveUrl);
    sourceHealth[key].configured = isConfigured;
    sourceHealth[key].hostname = safeHostname(effectiveUrl || '');
    if (!isConfigured) {
      sourceHealth[key].status = 'unconfigured';
    } else if (sourceHealth[key].status === 'unconfigured') {
      sourceHealth[key].status = 'active';
    }
  }
}

function identifySourceHealthKey(url: string): keyof SourceHealthSnapshot | null {
  try {
    const origin = new URL(url).origin;
    const activeSlots = getActiveSourceSlots();
    for (const slot of activeSlots) {
      if (new URL(slot.baseUrl).origin === origin) {
        return slot.slotKey;
      }
    }
    if (SOURCE1_BASE_URL && new URL(SOURCE1_BASE_URL).origin === origin) return 'source1';
    if (SOURCE2_BASE_URL && new URL(SOURCE2_BASE_URL).origin === origin) return 'source2';
    if (SOURCE3_BASE_URL && new URL(SOURCE3_BASE_URL).origin === origin) return 'source3';
  } catch {
    // Fallback to string prefix checks
  }
  if (SOURCE1_BASE_URL && url.startsWith(SOURCE1_BASE_URL)) return 'source1';
  if (SOURCE2_BASE_URL && url.startsWith(SOURCE2_BASE_URL)) return 'source2';
  if (SOURCE3_BASE_URL && url.startsWith(SOURCE3_BASE_URL)) return 'source3';
  if (url.startsWith('https://api.themoviedb.org/')) return 'tmdb';
  return null;
}

function recordSourceHttpOutcome(
  key: keyof SourceHealthSnapshot | null,
  status: number,
  latencyMs: number,
  errorMsg?: string
): void {
  if (!key) return;
  const entry: SourceHealthEntry = sourceHealth[key];
  const nowIso = new Date().toISOString();
  entry.lastCheckedAt = nowIso;
  entry.latencyMs = latencyMs;
  entry.hitsCount += 1;
  if (status > 0) entry.lastHttpStatus = status;

  if (errorMsg) {
    entry.status = 'error';
    entry.lastError = errorMsg;
    return;
  }
  if (status === 403 || status === 429 || status === 503) {
    entry.status = 'antibot';
    entry.lastError = `HTTP ${status}`;
    return;
  }
  if (status >= 200 && status < 400) {
    entry.status = 'active';
    entry.lastOkAt = nowIso;
    entry.lastError = undefined;
    return;
  }
  entry.status = 'error';
  entry.lastError = `HTTP ${status}`;
}

function markSourceAntiBot(key: 'source1' | 'source2' | 'source3', httpStatus = 403): void {
  const entry = sourceHealth[key];
  if (!entry.configured) return;
  entry.status = 'antibot';
  entry.lastCheckedAt = new Date().toISOString();
  if (httpStatus > 0) entry.lastHttpStatus = httpStatus;
  entry.lastError = 'Protection anti-bot détectée';
}

function markSourceEpisodeResolved(source?: 'source1' | 'source2' | 'source3'): void {
  if (!source) return;
  const entry = sourceHealth[source];
  if (!entry || !entry.configured) return;
  entry.status = 'active';
  entry.lastOkAt = new Date().toISOString();
  entry.episodesResolvedCount += 1;
}

async function runLiveSourcesHealthCheck(): Promise<SourceHealthSnapshot> {
  syncSourceHealthDescriptors();
  const activeSlots = getActiveSourceSlots();
  const slotUrl = (k: 'source1' | 'source2' | 'source3') =>
    activeSlots.find((s) => s.slotKey === k)?.baseUrl || '';

  const probeOne = async (
    key: keyof SourceHealthSnapshot,
    url: string,
    referer?: string,
    checkAntiBot = false
  ) => {
    const entry = sourceHealth[key];
    if (!entry.configured || !url) {
      entry.status = 'unconfigured';
      return;
    }
    const started = Date.now();
    try {
      const res = await fetchWithTimeout(
        url,
        referer ? { headers: { Referer: referer } } : {},
        6500
      );
      const elapsed = Date.now() - started;
      if (checkAntiBot) {
        const html = await res.text().catch(() => '');
        if (detectAntiBotChallenge(res.status, html)) {
          markSourceAntiBot(key as 'source1' | 'source2' | 'source3', res.status);
          entry.latencyMs = elapsed;
          return;
        }
      }
      if (res.ok) {
        entry.status = 'active';
        entry.lastError = undefined;
        entry.lastOkAt = new Date().toISOString();
      } else {
        entry.status = res.status === 403 || res.status === 429 || res.status === 503 ? 'antibot' : 'error';
        entry.lastError = `HTTP ${res.status}`;
      }
      entry.latencyMs = elapsed;
      entry.lastHttpStatus = res.status;
      entry.lastCheckedAt = new Date().toISOString();
    } catch (err) {
      entry.status = 'error';
      entry.lastCheckedAt = new Date().toISOString();
      entry.latencyMs = Date.now() - started;
      entry.lastError = err instanceof Error ? err.message : 'Erreur réseau';
    }
  };

  const s1Url = slotUrl('source1');
  const s2Url = slotUrl('source2');
  const s3Url = slotUrl('source3');

  await Promise.all([
    probeOne('source1', s1Url ? `${s1Url}/` : '', s1Url ? `${s1Url}/` : undefined, true),
    probeOne('source2', s2Url ? `${s2Url}/` : '', s2Url ? `${s2Url}/` : undefined, true),
    probeOne('source3', s3Url ? `${s3Url}/` : '', s3Url ? `${s3Url}/` : undefined, true),
    probeOne(
      'tmdb',
      TMDB_API_KEY
        ? `https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(TMDB_API_KEY)}`
        : '',
      undefined,
      false
    ),
  ]);

  return sourceHealth;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<globalThis.Response> {
  if (!isSafePublicHttpUrl(url)) {
    throw new Error('Blocked unsafe upstream URL');
  }
  const sourceKey = identifySourceHealthKey(url);
  const matchedHeaders = findMatchingSourceHeadersForUrl(url);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const incomingHeaders = (init.headers || {}) as Record<string, string>;
    const mergedHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
      ...incomingHeaders,
    };
    if (matchedHeaders.userAgent) {
      mergedHeaders['User-Agent'] = matchedHeaders.userAgent;
    }
    if (matchedHeaders.cookie && !incomingHeaders.Cookie && !incomingHeaders.cookie) {
      mergedHeaders.Cookie = matchedHeaders.cookie;
    }

    const res = await fetch(url, {
      ...init,
      redirect: 'follow',
      signal: controller.signal,
      headers: mergedHeaders,
    });
    recordSourceHttpOutcome(sourceKey, res.status, Date.now() - startedAt);
    return res;
  } catch (err) {
    recordSourceHttpOutcome(
      sourceKey,
      0,
      Date.now() - startedAt,
      err instanceof Error ? err.message : 'Erreur réseau'
    );
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function enrichWithTmdb(seriesList: AnimeSeries[]): Promise<AnimeSeries[]> {
  if (!TMDB_API_KEY) return seriesList;

  const enriched = await Promise.all(
    seriesList.map(async (item) => {
      try {
        const endpoint = item.tmdbId
          ? `https://api.themoviedb.org/3/tv/${item.tmdbId}?api_key=${encodeURIComponent(TMDB_API_KEY)}&language=fr-FR`
          : `https://api.themoviedb.org/3/search/tv?api_key=${encodeURIComponent(TMDB_API_KEY)}&language=fr-FR&query=${encodeURIComponent(item.title)}`;

        const res = await fetchWithTimeout(endpoint, {}, 5000);
        if (!res.ok) return item;
        const data = (await res.json()) as Record<string, unknown>;
        const record = item.tmdbId
          ? data
          : ((Array.isArray(data.results)
              ? (data.results as Array<Record<string, unknown>>).find(
                  (r) => Array.isArray(r.genre_ids) && (r.genre_ids as number[]).includes(16)
                ) || (data.results as Array<Record<string, unknown>>)[0]
              : undefined) as Record<string, unknown> | undefined);

        if (!record) return item;

        const posterPath = typeof record.poster_path === 'string' ? record.poster_path : '';
        const backdropPath = typeof record.backdrop_path === 'string' ? record.backdrop_path : '';
        const overview = typeof record.overview === 'string' && record.overview.trim().length > 12 ? record.overview.trim() : item.synopsis;
        const vote = typeof record.vote_average === 'number' && record.vote_average > 0 ? Number(record.vote_average.toFixed(1)) : item.rating;

        const originalName =
          typeof record.original_name === 'string' && record.original_name.trim().length >= 2
            ? record.original_name.trim()
            : item.originalTitle;
        if (originalName) {
          registerAniListAliases([item.id, item.slug, item.title], [originalName]);
        }

        return {
          ...item,
          originalTitle: originalName,
          synopsis: overview,
          rating: vote,
          posterUrl: posterPath ? `https://image.tmdb.org/t/p/w500${posterPath}` : item.posterUrl,
          backdropUrl: backdropPath ? `https://image.tmdb.org/t/p/w1280${backdropPath}` : item.backdropUrl,
          tmdbId: typeof record.id === 'number' ? record.id : item.tmdbId,
        };
      } catch {
        return item;
      }
    })
  );

  return enriched;
}

const dynamicSeriesCache = new Map<string, AnimeSeries>();
const tmdbSeriesCache = new Map<string, AnimeSeries>();
const tmdbDiscoverPagesCache = new Map<
  number,
  { expiresAt: number; items: AnimeSeries[]; totalPages: number }
>();
let discoveredAsidsCache: { expiresAt: number; ids: string[] } | null = null;

async function fetchTmdbDiscoverPage(
  page: number
): Promise<{ items: AnimeSeries[]; totalPages: number }> {
  if (!TMDB_API_KEY) return { items: [], totalPages: 0 };
  const safePage = Math.max(1, Math.min(MAX_TMDB_DISCOVER_PAGES, Math.floor(page)));
  const cached = tmdbDiscoverPagesCache.get(safePage);
  if (cached && Date.now() < cached.expiresAt) {
    return { items: cached.items, totalPages: cached.totalPages };
  }

  try {
    const endpoint =
      `https://api.themoviedb.org/3/discover/tv?api_key=${encodeURIComponent(TMDB_API_KEY)}` +
      `&language=fr-FR&with_genres=16&with_original_language=ja&sort_by=popularity.desc&page=${safePage}`;
    const res = await fetchWithTimeout(endpoint, {}, 6000);
    if (!res.ok) return { items: [], totalPages: 0 };
    const data = (await res.json()) as {
      results?: Array<Record<string, unknown>>;
      total_pages?: number;
    };
    const totalPages = Math.min(
      MAX_TMDB_DISCOVER_PAGES,
      typeof data.total_pages === 'number' ? data.total_pages : safePage
    );

    const mapped: AnimeSeries[] = [];
    for (const record of data.results || []) {
      const base = mapTmdbTvResultToSeries(record);
      if (!base) continue;
      mapped.push({
        id: base.id,
        slug: base.slug,
        title: base.title,
        originalTitle: base.originalTitle,
        synopsis: base.synopsis,
        year: base.year,
        rating: base.rating,
        genres: base.genres,
        posterUrl: base.posterUrl,
        backdropUrl: base.backdropUrl,
        accentHue: '#F97316',
        hasVf: true,
        hasVostfr: true,
        defaultLang: 'VF',
        vfEpisodesCount: 24,
        vostfrEpisodesCount: 24,
        isLatest: safePage === 1 && mapped.length < 4,
        latestEpisodeLabel: 'Populaire',
        sourceSynced: true,
        tmdbId: base.tmdbId,
      });
    }

    tmdbDiscoverPagesCache.set(safePage, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      items: mapped,
      totalPages,
    });
    return { items: mapped, totalPages };
  } catch {
    return { items: [], totalPages: 0 };
  }
}

async function fetchTmdbSearchAnime(query: string): Promise<AnimeSeries[]> {
  if (!TMDB_API_KEY || query.trim().length < 2) return [];
  try {
    const endpoint =
      `https://api.themoviedb.org/3/search/tv?api_key=${encodeURIComponent(TMDB_API_KEY)}` +
      `&language=fr-FR&query=${encodeURIComponent(query.trim())}`;
    const res = await fetchWithTimeout(endpoint, {}, 5000);
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
    const items: AnimeSeries[] = [];
    for (const record of data.results || []) {
      const genres = Array.isArray(record.genre_ids) ? (record.genre_ids as number[]) : [];
      const origLang = typeof record.original_language === 'string' ? record.original_language : '';
      if (!genres.includes(16) && origLang !== 'ja') continue;
      const base = mapTmdbTvResultToSeries(record);
      if (!base) continue;
      items.push({
        id: base.id,
        slug: base.slug,
        title: base.title,
        originalTitle: base.originalTitle,
        synopsis: base.synopsis,
        year: base.year,
        rating: base.rating,
        genres: base.genres,
        posterUrl: base.posterUrl,
        backdropUrl: base.backdropUrl,
        accentHue: '#F97316',
        hasVf: true,
        hasVostfr: true,
        defaultLang: 'VF',
        vfEpisodesCount: 24,
        vostfrEpisodesCount: 24,
        isLatest: false,
        latestEpisodeLabel: 'Catalogue',
        sourceSynced: true,
        tmdbId: base.tmdbId,
      });
      if (items.length >= 12) break;
    }
    return items;
  } catch {
    return [];
  }
}

const ANILIST_GRAPHQL_URL = 'https://graphql.anilist.co';
const aniListDiscoverPagesCache = new Map<
  number,
  { expiresAt: number; items: AnimeSeries[]; totalPages: number }
>();
const aniListAliasesCache = new Map<string, { expiresAt: number; aliases: string[] }>();

function registerAniListAliases(
  keys: Array<string | undefined>,
  rawAliases: Array<string | undefined>
): void {
  const cleanAliases = Array.from(
    new Set(
      rawAliases
        .map((a) => (a || '').trim())
        .filter((a) => a.length >= 2 && (hasLatinLetters(a) || hasJapaneseChars(a)))
    )
  );
  if (cleanAliases.length === 0) return;
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  for (const rawKey of keys) {
    const k = (rawKey || '').trim().toLowerCase();
    if (!k) continue;
    const prev = aniListAliasesCache.get(k);
    const merged = prev
      ? Array.from(new Set([...prev.aliases, ...cleanAliases]))
      : cleanAliases;
    aniListAliasesCache.set(k, { expiresAt, aliases: merged });
  }
}

function getKnownAliasesForSeries(series: {
  id?: string;
  slug?: string;
  title?: string;
  originalTitle?: string;
  aliases?: string[];
}): string[] {
  const out = new Set<string>(series.aliases || []);
  for (const k of [series.id, series.slug, series.title, series.originalTitle]) {
    const clean = (k || '').trim().toLowerCase();
    if (!clean) continue;
    const entry = aniListAliasesCache.get(clean);
    if (entry && Date.now() < entry.expiresAt) {
      for (const a of entry.aliases) out.add(a);
    }
  }
  return Array.from(out);
}

function withKnownAliases<
  T extends {
    id: string;
    slug: string;
    title: string;
    originalTitle?: string;
    aliases?: string[];
  },
>(series: T): T & { aliases?: string[] } {
  const known = getKnownAliasesForSeries(series);
  return known.length > 0 ? { ...series, aliases: known } : series;
}

function doesSeriesMatchTitleOrSlug(
  item: AnimeSeries,
  srcSlug: string,
  srcTitle: string
): boolean {
  const cleanSrcSlug = srcSlug.trim().toLowerCase();
  if (cleanSrcSlug && (item.slug.toLowerCase() === cleanSrcSlug || item.id.toLowerCase() === cleanSrcSlug)) {
    return true;
  }
  const normSrc = normalizeSearchText(srcTitle);
  const compactSrc = compactSearchKey(srcTitle);
  const candidates = [item.title, item.originalTitle, ...getKnownAliasesForSeries(item)];
  for (const cand of candidates) {
    if (!cand) continue;
    if (normSrc && normalizeSearchText(cand) === normSrc) return true;
    if (compactSrc.length >= 4 && compactSearchKey(cand) === compactSrc) return true;
    if (cand.trim() === srcTitle.trim() && srcTitle.trim().length >= 2) return true;
  }
  return false;
}

async function queryAniListGraphQl(
  query: string,
  variables: Record<string, unknown>,
  timeoutMs = 5500
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchWithTimeout(
      ANILIST_GRAPHQL_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
      },
      timeoutMs
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: Record<string, unknown> };
    return json.data || null;
  } catch {
    return null;
  }
}

const ANILIST_PAGE_QUERY = `
query ($page: Int, $perPage: Int, $search: String) {
  Page(page: $page, perPage: $perPage) {
    pageInfo {
      total
      perPage
      currentPage
      lastPage
      hasNextPage
    }
    media(type: ANIME, sort: POPULARITY_DESC, isAdult: false, search: $search) {
      id
      title {
        romaji
        english
        native
      }
      synonyms
      genres
      averageScore
      startDate {
        year
      }
      description(asHtml: false)
      coverImage {
        extraLarge
        large
      }
      bannerImage
    }
  }
}`;

function aniListRecordToAnimeSeries(
  media: Record<string, unknown>,
  isLatest: boolean,
  latestEpisodeLabel: string
): AnimeSeries | null {
  const base = mapAniListMediaToSeries(media);
  if (!base) return null;
  const titleObj =
    media.title && typeof media.title === 'object'
      ? (media.title as Record<string, unknown>)
      : {};
  const synonyms = Array.isArray(media.synonyms)
    ? (media.synonyms as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];
  registerAniListAliases(
    [base.id, base.slug, base.title, base.originalTitle],
    [
      typeof titleObj.romaji === 'string' ? titleObj.romaji : undefined,
      typeof titleObj.english === 'string' ? titleObj.english : undefined,
      typeof titleObj.native === 'string' ? titleObj.native : undefined,
      ...synonyms,
    ]
  );
  return {
    id: base.id,
    slug: base.slug,
    title: base.title,
    originalTitle: base.originalTitle,
    synopsis: base.synopsis,
    year: base.year,
    rating: base.rating,
    genres: base.genres,
    posterUrl: base.posterUrl,
    backdropUrl: base.backdropUrl,
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    defaultLang: 'VF',
    vfEpisodesCount: 24,
    vostfrEpisodesCount: 24,
    isLatest,
    latestEpisodeLabel,
    sourceSynced: true,
  };
}

async function fetchAniListDiscoverPage(
  page: number
): Promise<{ items: AnimeSeries[]; totalPages: number }> {
  const safePage = Math.max(1, Math.min(MAX_TMDB_DISCOVER_PAGES, Math.floor(page)));
  const cached = aniListDiscoverPagesCache.get(safePage);
  if (cached && Date.now() < cached.expiresAt) {
    return { items: cached.items, totalPages: cached.totalPages };
  }

  const data = await queryAniListGraphQl(
    ANILIST_PAGE_QUERY,
    { page: safePage, perPage: 20 },
    6500
  );
  const pageObj =
    data?.Page && typeof data.Page === 'object'
      ? (data.Page as Record<string, unknown>)
      : null;
  if (!pageObj) return { items: [], totalPages: 0 };

  const pageInfo =
    pageObj.pageInfo && typeof pageObj.pageInfo === 'object'
      ? (pageObj.pageInfo as Record<string, unknown>)
      : {};
  const lastPageRaw = typeof pageInfo.lastPage === 'number' ? pageInfo.lastPage : safePage;
  const totalPages = Math.min(MAX_TMDB_DISCOVER_PAGES, Math.max(safePage, lastPageRaw));
  const mediaList = Array.isArray(pageObj.media)
    ? (pageObj.media as Array<Record<string, unknown>>)
    : [];

  const items: AnimeSeries[] = [];
  for (const media of mediaList) {
    const mapped = aniListRecordToAnimeSeries(
      media,
      safePage === 1 && items.length < 4,
      'Populaire'
    );
    if (mapped) items.push(mapped);
  }

  if (items.length > 0) {
    aniListDiscoverPagesCache.set(safePage, {
      expiresAt: Date.now() + 15 * 60 * 1000,
      items,
      totalPages,
    });
  }
  return { items, totalPages };
}

async function fetchAniListSearchAnime(query: string): Promise<AnimeSeries[]> {
  if (query.trim().length < 2) return [];
  const data = await queryAniListGraphQl(
    ANILIST_PAGE_QUERY,
    { page: 1, perPage: 14, search: query.trim() },
    5000
  );
  const pageObj =
    data?.Page && typeof data.Page === 'object'
      ? (data.Page as Record<string, unknown>)
      : null;
  const mediaList = Array.isArray(pageObj?.media)
    ? (pageObj?.media as Array<Record<string, unknown>>)
    : [];
  const items: AnimeSeries[] = [];
  for (const media of mediaList) {
    const mapped = aniListRecordToAnimeSeries(media, false, 'Catalogue');
    if (mapped) items.push(mapped);
    if (items.length >= 12) break;
  }
  return items;
}

async function enrichWithAniList(seriesList: AnimeSeries[]): Promise<AnimeSeries[]> {
  const needsEnrich = seriesList.filter((item) => !item.posterUrl);
  if (needsEnrich.length === 0) return seriesList;

  const byId = new Map<string, AnimeSeries>();
  await Promise.all(
    needsEnrich.slice(0, 10).map(async (item) => {
      const hits = await fetchAniListSearchAnime(item.title);
      const hit = hits[0];
      if (hit && hit.posterUrl) {
        byId.set(item.id, {
          ...item,
          posterUrl: hit.posterUrl,
          backdropUrl: item.backdropUrl || hit.backdropUrl || hit.posterUrl,
          originalTitle: item.originalTitle || hit.originalTitle,
          synopsis:
            item.synopsis && !item.synopsis.startsWith('Série ')
              ? item.synopsis
              : hit.synopsis,
          rating: item.rating || hit.rating,
          genres: item.genres.length > 0 ? item.genres : hit.genres,
        });
      }
    })
  );

  return seriesList.map((item) => byId.get(item.id) || item);
}

async function lookupAnimeTitleAliases(series: {
  id?: string;
  slug?: string;
  title: string;
  originalTitle?: string;
  tmdbId?: number;
}): Promise<string[]> {
  const cacheKey = (series.id || series.slug || series.title).trim().toLowerCase();
  if (!cacheKey) return [];
  const cached = aniListAliasesCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.aliases;
  }

  const stripSeasonWords = (s: string) =>
    s
      .replace(/\b(?:saison|season|part|partie)\s*\d+\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const cleanSearch = stripSeasonWords(series.title);
  const cleanOrig = series.originalTitle ? stripSeasonWords(series.originalTitle) : '';
  const searchCandidates = Array.from(
    new Set([cleanOrig, cleanSearch].filter((q) => q.length >= 2 && (hasLatinLetters(q) || hasJapaneseChars(q))))
  );
  if (searchCandidates.length === 0) {
    return [];
  }

  const query = `
query ($search: String) {
  Media(type: ANIME, search: $search, sort: SEARCH_MATCH) {
    title {
      romaji
      english
      native
    }
    synonyms
  }
}`;

  const collectedSet = new Set<string>();
  if (cleanOrig) collectedSet.add(cleanOrig);

  // Query AniList by original Japanese/Romaji title first when present, then French/display title
  for (const term of searchCandidates.slice(0, 2)) {
    const data = await queryAniListGraphQl(query, { search: term }, 3800);
    const media =
      data?.Media && typeof data.Media === 'object'
        ? (data.Media as Record<string, unknown>)
        : null;
    if (media) {
      const titleObj =
        media.title && typeof media.title === 'object'
          ? (media.title as Record<string, unknown>)
          : {};
      const synonyms = Array.isArray(media.synonyms)
        ? (media.synonyms as unknown[]).filter((s): s is string => typeof s === 'string')
        : [];
      for (const candidate of [
        typeof titleObj.romaji === 'string' ? titleObj.romaji.trim() : '',
        typeof titleObj.english === 'string' ? titleObj.english.trim() : '',
        typeof titleObj.native === 'string' ? titleObj.native.trim() : '',
        ...synonyms.map((s) => s.trim()),
      ]) {
        if (candidate.length >= 2 && (hasLatinLetters(candidate) || hasJapaneseChars(candidate))) {
          collectedSet.add(candidate);
        }
      }
      if (collectedSet.size >= 3) break;
    }
  }

  // Also fetch TMDB alternative titles (captures English/Romaji/Japanese titles when TMDB main title is French)
  if (TMDB_API_KEY && series.tmdbId) {
    try {
      const altUrl = `https://api.themoviedb.org/3/tv/${series.tmdbId}/alternative_titles?api_key=${encodeURIComponent(TMDB_API_KEY)}`;
      const altRes = await fetchWithTimeout(altUrl, {}, 3500);
      if (altRes.ok) {
        const altJson = (await altRes.json()) as { results?: Array<{ title?: unknown }> };
        for (const row of altJson.results || []) {
          if (typeof row?.title === 'string') {
            const t = row.title.trim();
            if (t.length >= 2 && (hasLatinLetters(t) || hasJapaneseChars(t))) {
              collectedSet.add(t);
            }
          }
        }
      }
    } catch {
      // Non-critical metadata enrichment
    }
  }

  const collected = Array.from(collectedSet).slice(0, 12);

  registerAniListAliases(
    [series.id, series.slug, series.title, series.originalTitle],
    collected
  );
  if (collected.length === 0) {
    aniListAliasesCache.set(cacheKey, {
      expiresAt: Date.now() + 6 * 60 * 60 * 1000,
      aliases: [],
    });
  }
  return collected;
}

const discoveredAsidsByBaseCache = new Map<string, { expiresAt: number; ids: string[] }>();

async function getSource1Asids(baseUrlOverride?: string): Promise<string[]> {
  const s1Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source1')).replace(/\/+$/, '');
  if (!s1Base) return ['1', '2'];
  const cached = discoveredAsidsByBaseCache.get(s1Base);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.ids;
  }
  try {
    const res = await fetchWithTimeout(`${s1Base}/`, {}, 5000);
    if (res.ok) {
      const html = await res.text();
      const ids = extractAjaxSearchProIds(html);
      discoveredAsidsByBaseCache.set(s1Base, { expiresAt: Date.now() + 30 * 60 * 1000, ids });
      return ids;
    }
  } catch {
    // Fallback to default Ajax Search Pro IDs (VF=1, VOSTFR=2)
  }
  return ['1', '2'];
}

interface Source1SearchResult {
  entries: RawMadaraEntry[];
  asidsTried: string[];
  ajaxStatus: number;
  fallbackUsed: boolean;
  antiBotBlocked: boolean;
  transientError: boolean;
}

async function fetchLiveSource1Search(
  query: string,
  baseUrlOverride?: string
): Promise<Source1SearchResult> {
  const s1Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source1')).replace(/\/+$/, '');
  if (!s1Base || !query.trim()) {
    return {
      entries: [],
      asidsTried: [],
      ajaxStatus: 0,
      fallbackUsed: false,
      antiBotBlocked: false,
      transientError: false,
    };
  }

  const trimmed = query.trim();
  const asids = await getSource1Asids(s1Base);
  const combined: RawMadaraEntry[] = [];
  const seenSlugs = new Set<string>();
  let lastStatus = 0;
  let antiBotBlocked = false;
  let transientError = false;

  const pushUnique = (items: RawMadaraEntry[]) => {
    for (const item of items) {
      const key = item.slug.toLowerCase();
      if (seenSlugs.has(key)) continue;
      seenSlugs.add(key);
      combined.push(item);
    }
  };

  await Promise.all(
    asids.map(async (asid) => {
      try {
        const body = new URLSearchParams({
          action: 'ajaxsearchpro_search',
          aspp: trimmed,
          asid,
          asp_active: '1',
        });
        const res = await fetchWithTimeout(`${s1Base}/wp-admin/admin-ajax.php`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: `${s1Base}/`,
          },
          body: body.toString(),
        });
        lastStatus = res.status;
        const raw = await res.text();
        if (detectAntiBotChallenge(res.status, raw)) {
          antiBotBlocked = true;
          return;
        }
        if (!res.ok && isNonMissHttpStatus(res.status)) {
          transientError = true;
        }
        if (res.ok) {
          pushUnique(parseAjaxSearchProResponse(raw, s1Base));
        }
      } catch {
        transientError = true;
      }
    })
  );

  let fallbackUsed = false;
  if (combined.length === 0 && !antiBotBlocked) {
    fallbackUsed = true;
    try {
      const mangaBody = new URLSearchParams({
        action: 'wp-manga-search-manga',
        title: trimmed,
      });
      const mangaRes = await fetchWithTimeout(`${s1Base}/wp-admin/admin-ajax.php`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: `${s1Base}/`,
        },
        body: mangaBody.toString(),
      });
      lastStatus = mangaRes.status || lastStatus;
      const mangaText = await mangaRes.text();
      if (detectAntiBotChallenge(mangaRes.status, mangaText)) {
        antiBotBlocked = true;
      } else if (mangaRes.ok) {
        pushUnique(parseMadaraSearchHtml(mangaText, s1Base));
      } else if (isNonMissHttpStatus(mangaRes.status)) {
        transientError = true;
      }
    } catch {
      transientError = true;
    }
  }

  if (combined.length === 0 && !antiBotBlocked) {
    fallbackUsed = true;
    const htmlSearchUrls = [
      `${s1Base}/?s=${encodeURIComponent(trimmed)}&post_type=wp-manga`,
      `${s1Base}/?s=${encodeURIComponent(trimmed)}`,
      `${s1Base}/anime/?s=${encodeURIComponent(trimmed)}`,
    ];
    for (const searchUrl of htmlSearchUrls) {
      if (combined.length > 0 || antiBotBlocked) break;
      try {
        const htmlRes = await fetchWithTimeout(searchUrl, { headers: { Referer: `${s1Base}/` } });
        lastStatus = htmlRes.status || lastStatus;
        const html = await htmlRes.text();
        if (detectAntiBotChallenge(htmlRes.status, html)) {
          antiBotBlocked = true;
          break;
        }
        if (htmlRes.ok) {
          pushUnique(parseMadaraSearchHtml(html, s1Base));
        } else if (isNonMissHttpStatus(htmlRes.status)) {
          transientError = true;
        }
      } catch {
        transientError = true;
      }
    }
  }

  // WordPress REST API search fallback (/wp-json/wp/v2/search)
  if (combined.length === 0 && !antiBotBlocked) {
    fallbackUsed = true;
    try {
      const restUrl = `${s1Base}/wp-json/wp/v2/search?search=${encodeURIComponent(trimmed)}&per_page=15`;
      const restRes = await fetchWithTimeout(restUrl, { headers: { Referer: `${s1Base}/` } }, 5000);
      lastStatus = restRes.status || lastStatus;
      const restText = await restRes.text();
      if (detectAntiBotChallenge(restRes.status, restText)) {
        antiBotBlocked = true;
      } else if (restRes.ok) {
        const restJson = JSON.parse(restText) as Array<{ title?: string; url?: string }>;
        if (Array.isArray(restJson)) {
          const restEntries: RawMadaraEntry[] = [];
          for (const row of restJson) {
            const href = typeof row.url === 'string' ? row.url.trim() : '';
            const title = typeof row.title === 'string' ? row.title.replace(/<[^>]+>/g, '').trim() : '';
            const slugMatch = href.match(/\/anime\/([^/?#]+)\/?/i);
            if (slugMatch?.[1] && title) {
              restEntries.push({
                slug: slugMatch[1].toLowerCase(),
                title,
                path: `/anime/${slugMatch[1].toLowerCase()}/`,
              });
            }
          }
          pushUnique(restEntries);
        }
      } else if (isNonMissHttpStatus(restRes.status)) {
        transientError = true;
      }
    } catch {
      // Optional REST endpoint; do not overwrite transientError unless already set
    }
  }

  return {
    entries: combined,
    asidsTried: asids,
    ajaxStatus: lastStatus,
    fallbackUsed,
    antiBotBlocked,
    transientError,
  };
}

const coflixNonceByBaseCache = new Map<string, { nonce?: string; expiresAt: number }>();

async function getSource3MdthemeNonce(s3Base: string, botSeed = 0): Promise<{
  nonce?: string;
  antiBotBlocked: boolean;
  transientError?: boolean;
}> {
  const cached = coflixNonceByBaseCache.get(s3Base);
  if (cached && Date.now() < cached.expiresAt) {
    return { nonce: cached.nonce, antiBotBlocked: false, transientError: false };
  }
  try {
    const res = await fetchWithTimeout(
      `${s3Base}/`,
      { headers: pickStealthHeaders(botSeed, `${s3Base}/`) },
      5500
    );
    const html = await res.text();
    if (detectAntiBotChallenge(res.status, html)) {
      markSourceAntiBot('source3', res.status);
      return { antiBotBlocked: true, transientError: false };
    }
    if (!res.ok) {
      return { antiBotBlocked: false, transientError: isNonMissHttpStatus(res.status) };
    }
    const nonce = Source3Parser.extractMdthemeNonce(html);
    coflixNonceByBaseCache.set(s3Base, { nonce, expiresAt: Date.now() + 20 * 60 * 1000 });
    return { nonce, antiBotBlocked: false, transientError: false };
  } catch {
    return { antiBotBlocked: false, transientError: true };
  }
}

async function fetchLiveSource3Search(
  query: string,
  baseUrlOverride?: string,
  botSeed = 0
): Promise<{ entries: RawMadaraEntry[]; antiBotBlocked: boolean; transientError: boolean }> {
  const s3Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source3')).replace(/\/+$/, '');
  if (!s3Base || !query.trim()) {
    return { entries: [], antiBotBlocked: false, transientError: false };
  }
  const trimmed = query.trim();
  const entries: RawMadaraEntry[] = [];
  const seen = new Set<string>();
  let transientError = false;
  const addItems = (items: RawMadaraEntry[]) => {
    for (const item of items) {
      const k = item.slug.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        entries.push(item);
      }
    }
  };

  const nonceRes = await getSource3MdthemeNonce(s3Base, botSeed);
  if (nonceRes.antiBotBlocked) {
    return { entries: [], antiBotBlocked: true, transientError: false };
  }
  if (nonceRes.transientError) transientError = true;

  if (nonceRes.nonce) {
    try {
      const ajaxUrl = `${s3Base}/wp-admin/admin-ajax.php?action=mdtheme_live_search&nonce=${encodeURIComponent(
        nonceRes.nonce
      )}&q=${encodeURIComponent(trimmed)}`;
      const res = await fetchWithTimeout(
        ajaxUrl,
        {
          headers: {
            ...pickStealthHeaders(botSeed, `${s3Base}/`),
            'X-Requested-With': 'XMLHttpRequest',
          },
        },
        6000
      );
      const raw = await res.text();
      if (detectAntiBotChallenge(res.status, raw)) {
        markSourceAntiBot('source3', res.status);
        return { entries: [], antiBotBlocked: true, transientError: false };
      }
      if (res.ok) {
        addItems(Source3Parser.parseSearchResults(raw, s3Base));
      } else if (isNonMissHttpStatus(res.status)) {
        transientError = true;
      }
    } catch {
      transientError = true;
    }
  }

  if (entries.length === 0) {
    const htmlUrls = [
      `${s3Base}/recherche/?s=${encodeURIComponent(trimmed)}`,
      `${s3Base}/?s=${encodeURIComponent(trimmed)}`,
    ];
    for (const searchUrl of htmlUrls) {
      if (entries.length > 0) break;
      try {
        const res = await fetchWithTimeout(
          searchUrl,
          { headers: pickStealthHeaders(botSeed + 1, `${s3Base}/`) },
          6500
        );
        const html = await res.text();
        if (detectAntiBotChallenge(res.status, html)) {
          markSourceAntiBot('source3', res.status);
          return { entries: [], antiBotBlocked: true, transientError: false };
        }
        if (res.ok) {
          addItems(Source3Parser.parseSearchResults(html, s3Base));
        } else if (isNonMissHttpStatus(res.status)) {
          transientError = true;
        }
      } catch {
        transientError = true;
      }
    }
  }

  return { entries, antiBotBlocked: false, transientError };
}

interface SourceCatalogIndexItem {
  baseSlug: string;
  title: string;
  posterUrl?: string;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  hasVf: boolean;
  hasVostfr: boolean;
  defaultLang: LanguageMode;
}

let sourceCatalogIndexCache: {
  expiresAt: number;
  items: SourceCatalogIndexItem[];
} | null = null;

async function fetchSourceCatalogIndex(): Promise<SourceCatalogIndexItem[]> {
  const activeSlots = getDeduplicatedActiveSlots();
  if (activeSlots.length === 0) return [];
  const now = Date.now();
  if (sourceCatalogIndexCache && now < sourceCatalogIndexCache.expiresAt) {
    return sourceCatalogIndexCache.items;
  }

  const byKey = new Map<string, SourceCatalogIndexItem>();
  const registerRawEntries = (
    rawEntries: RawMadaraEntry[],
    origin: 'source1' | 'source2' | 'source3'
  ) => {
    if (rawEntries.length === 0) return;
    const merged = mergeVfVostfrSeries(rawEntries);
    for (const m of merged) {
      const key = m.baseSlug.toLowerCase();
      const existing = byKey.get(key);
      if (existing) {
        if (origin === 'source1') {
          if (m.vfPath && !existing.vfPath) existing.vfPath = m.vfPath;
          if (m.vostfrPath && !existing.vostfrPath) existing.vostfrPath = m.vostfrPath;
        } else if (origin === 'source2') {
          if (m.vfPath && !existing.source2VfPath) existing.source2VfPath = m.vfPath;
          if (m.vostfrPath && !existing.source2VostfrPath) existing.source2VostfrPath = m.vostfrPath;
        } else {
          if (m.vfPath && !existing.source3VfPath) existing.source3VfPath = m.vfPath;
          if (m.vostfrPath && !existing.source3VostfrPath) existing.source3VostfrPath = m.vostfrPath;
        }
        existing.hasVf = existing.hasVf || m.hasVf;
        existing.hasVostfr = existing.hasVostfr || m.hasVostfr;
        if (!existing.posterUrl && m.posterUrl) existing.posterUrl = m.posterUrl;
      } else {
        byKey.set(key, {
          baseSlug: m.baseSlug,
          title: m.title,
          posterUrl: m.posterUrl,
          vfPath: origin === 'source1' ? m.vfPath : undefined,
          vostfrPath: origin === 'source1' ? m.vostfrPath : undefined,
          source2VfPath: origin === 'source2' ? m.vfPath : undefined,
          source2VostfrPath: origin === 'source2' ? m.vostfrPath : undefined,
          source3VfPath: origin === 'source3' ? m.vfPath : undefined,
          source3VostfrPath: origin === 'source3' ? m.vostfrPath : undefined,
          hasVf: m.hasVf,
          hasVostfr: m.hasVostfr,
          defaultLang: m.defaultLang,
        });
      }
    }
  };

  const tasks: Array<Promise<void>> = activeSlots.map(async (slot) => {
    const baseUrl = slot.baseUrl;
    if (slot.effectiveEngine === 'source1') {
      const s1Raw: RawMadaraEntry[] = [];
      const pageUrls = [1, 2, 3].map((p) =>
        p === 1 ? `${baseUrl}/anime/` : `${baseUrl}/anime/page/${p}/`
      );
      const results = await Promise.allSettled(
        pageUrls.map((url) =>
          fetchWithTimeout(url, { headers: { Referer: `${baseUrl}/` } }, 5000)
        )
      );
      for (const r of results) {
        if (r.status !== 'fulfilled' || !r.value.ok) continue;
        const html = await r.value.text();
        if (detectAntiBotChallenge(r.value.status, html)) continue;
        s1Raw.push(...parseMadaraSearchHtml(html, baseUrl));
      }
      registerRawEntries(s1Raw, slot.slotKey);
    } else if (slot.effectiveEngine === 'source2') {
      const s2Raw: RawMadaraEntry[] = [];
      const pageUrls = [1, 2, 3].map((p) =>
        p === 1 ? `${baseUrl}/catalogue/` : `${baseUrl}/catalogue/?page=${p}`
      );
      const results = await Promise.allSettled(
        pageUrls.map((url) =>
          fetchWithTimeout(url, { headers: { Referer: `${baseUrl}/` } }, 5000)
        )
      );
      for (const r of results) {
        if (r.status !== 'fulfilled' || !r.value.ok) continue;
        const html = await r.value.text();
        if (detectAntiBotChallenge(r.value.status, html)) continue;
        s2Raw.push(...Source2Parser.parseSearchHtml(html, baseUrl));
      }
      registerRawEntries(s2Raw, slot.slotKey);
    } else if (slot.effectiveEngine === 'source3') {
      const s3Raw: RawMadaraEntry[] = [];
      const pageUrls = [1, 2].map((p) =>
        p === 1 ? `${baseUrl}/animes/` : `${baseUrl}/animes/page/${p}/`
      );
      const results = await Promise.allSettled(
        pageUrls.map((url) =>
          fetchWithTimeout(url, { headers: { Referer: `${baseUrl}/` } }, 5000)
        )
      );
      for (const r of results) {
        if (r.status !== 'fulfilled' || !r.value.ok) continue;
        const html = await r.value.text();
        if (detectAntiBotChallenge(r.value.status, html)) continue;
        s3Raw.push(...Source3Parser.parseSearchResults(html, baseUrl));
      }
      registerRawEntries(s3Raw, slot.slotKey);
    }
  });

  await Promise.allSettled(tasks);
  const items = Array.from(byKey.values());
  sourceCatalogIndexCache = {
    expiresAt: Date.now() + 15 * 60 * 1000,
    items,
  };
  return items;
}

async function getSyncedCatalog(
  searchQuery = '',
  tmdbPages = 3
): Promise<{
  items: AnimeSeries[];
  liveMatchedIds: Set<string>;
  tmdbTotalPages: number;
  loadedTmdbPages: number;
}> {
  const now = Date.now();
  if (!catalogCache || now > catalogCache.expiresAt) {
    const base = buildSeedCatalog();
    const enriched = await enrichWithTmdb(base);
    for (const item of enriched) {
      tmdbSeriesCache.set(item.id, item);
    }
    catalogCache = {
      items: enriched,
      expiresAt: now + 5 * 60 * 1000,
    };
  }

  const list = [...catalogCache.items];
  const seenTmdbIds = new Set<number>();
  const seenSlugs = new Set<string>();
  const seenTitles = new Set<string>();

  const registerSeries = (item: AnimeSeries) => {
    if (item.tmdbId) seenTmdbIds.add(item.tmdbId);
    seenSlugs.add(item.slug.toLowerCase());
    seenSlugs.add(item.id.toLowerCase());
    seenTitles.add(normalizeSearchText(item.title));
  };

  for (const item of list) {
    registerSeries(item);
  }

  // Merge all TMDB Discover pages (primary) or live AniList pages (when TMDB_API_KEY absent or unavailable)
  const clampedPages = Math.max(1, Math.min(MAX_TMDB_DISCOVER_PAGES, Math.floor(tmdbPages || 3)));
  let tmdbTotalPages = 0;
  let loadedDiscoverCount = 0;

  const mergeDiscoverItems = (pageItems: AnimeSeries[]) => {
    for (const item of pageItems) {
      const titleKey = normalizeSearchText(item.title);
      if (
        (item.tmdbId && seenTmdbIds.has(item.tmdbId)) ||
        seenSlugs.has(item.slug.toLowerCase()) ||
        seenTitles.has(titleKey)
      ) {
        continue;
      }
      const cachedOverride = dynamicSeriesCache.get(item.id);
      const toAdd = cachedOverride
        ? {
            ...cachedOverride,
            posterUrl: cachedOverride.posterUrl || item.posterUrl,
            backdropUrl: cachedOverride.backdropUrl || item.backdropUrl,
            originalTitle: cachedOverride.originalTitle || item.originalTitle,
          }
        : item;
      dynamicSeriesCache.set(toAdd.id, toAdd);
      tmdbSeriesCache.set(toAdd.id, toAdd);
      registerSeries(toAdd);
      list.push(toAdd);
      loadedDiscoverCount++;
    }
  };

  if (TMDB_API_KEY) {
    const pageNumbers = Array.from({ length: clampedPages }, (_, i) => i + 1);
    const pageResults = await Promise.all(pageNumbers.map((p) => fetchTmdbDiscoverPage(p)));
    for (const pageRes of pageResults) {
      if (pageRes.totalPages > tmdbTotalPages) {
        tmdbTotalPages = pageRes.totalPages;
      }
      mergeDiscoverItems(pageRes.items);
    }
  }

  // Fallback to live AniList anime catalog when TMDB_API_KEY is not configured or returned nothing
  if (loadedDiscoverCount === 0) {
    const pageNumbers = Array.from({ length: clampedPages }, (_, i) => i + 1);
    const aniResults = await Promise.all(pageNumbers.map((p) => fetchAniListDiscoverPage(p)));
    for (const pageRes of aniResults) {
      if (pageRes.totalPages > tmdbTotalPages) {
        tmdbTotalPages = pageRes.totalPages;
      }
      mergeDiscoverItems(pageRes.items);
    }
  }

  for (const dyn of dynamicSeriesCache.values()) {
    if (!list.some((item) => item.id === dyn.id || item.slug === dyn.slug)) {
      registerSeries(dyn);
      list.push(dyn);
    }
  }

  // Merge lightweight Source 1, Source 2 & Source 3 directory index (cached 15 min)
  const dedupedSlots = getDeduplicatedActiveSlots();
  if (dedupedSlots.length > 0) {
    const sourceIndexed = await fetchSourceCatalogIndex().catch(() => []);
    const newStubs: AnimeSeries[] = [];
    for (const srcItem of sourceIndexed) {
      const existing = list.find((item) =>
        doesSeriesMatchTitleOrSlug(item, srcItem.baseSlug, srcItem.title)
      );
      if (existing) {
        if (srcItem.vfPath && !existing.vfPath) existing.vfPath = srcItem.vfPath;
        if (srcItem.vostfrPath && !existing.vostfrPath) existing.vostfrPath = srcItem.vostfrPath;
        if (srcItem.source2VfPath && !existing.source2VfPath) {
          existing.source2VfPath = srcItem.source2VfPath;
        }
        if (srcItem.source2VostfrPath && !existing.source2VostfrPath) {
          existing.source2VostfrPath = srcItem.source2VostfrPath;
        }
        if (srcItem.source3VfPath && !existing.source3VfPath) {
          existing.source3VfPath = srcItem.source3VfPath;
        }
        if (srcItem.source3VostfrPath && !existing.source3VostfrPath) {
          existing.source3VostfrPath = srcItem.source3VostfrPath;
        }
        existing.hasVf = existing.hasVf || srcItem.hasVf;
        existing.hasVostfr = existing.hasVostfr || srcItem.hasVostfr;
        continue;
      }

      const titleKey = normalizeSearchText(srcItem.title);
      if (seenSlugs.has(srcItem.baseSlug.toLowerCase()) || seenTitles.has(titleKey)) {
        continue;
      }
      const stub: AnimeSeries = {
        id: srcItem.baseSlug,
        slug: srcItem.baseSlug,
        title: srcItem.title,
        synopsis: 'Série indexée depuis les catalogues sources.',
        year: new Date().getFullYear(),
        rating: 8.2,
        genres: ['Animation', 'Série'],
        posterUrl: srcItem.posterUrl || '',
        backdropUrl: srcItem.posterUrl || '',
        accentHue: '#F97316',
        hasVf: srcItem.hasVf,
        hasVostfr: srcItem.hasVostfr,
        defaultLang: srcItem.defaultLang,
        vfPath: srcItem.vfPath,
        vostfrPath: srcItem.vostfrPath,
        source2VfPath: srcItem.source2VfPath,
        source2VostfrPath: srcItem.source2VostfrPath,
        source3VfPath: srcItem.source3VfPath,
        source3VostfrPath: srcItem.source3VostfrPath,
        vfEpisodesCount: srcItem.hasVf ? 24 : 0,
        vostfrEpisodesCount: srcItem.hasVostfr ? 24 : 0,
        isLatest: true,
        latestEpisodeLabel: srcItem.hasVf ? 'VF disponible' : 'VOSTFR disponible',
        sourceSynced: true,
      };
      newStubs.push(stub);
    }

    if (newStubs.length > 0) {
      const head = newStubs.slice(0, 12);
      const tmdbEnriched = TMDB_API_KEY ? await enrichWithTmdb(head) : head;
      const finalHead = await enrichWithAniList(tmdbEnriched);
      for (const stub of [...finalHead, ...newStubs.slice(12)]) {
        registerSeries(stub);
        dynamicSeriesCache.set(stub.id, stub);
        list.push(stub);
      }
    }
  }

  const liveMatchedIds = new Set<string>();

  // Query configured active sources in parallel on search queries
  if (dedupedSlots.length > 0 && searchQuery.trim().length >= 2) {
    const slotSearchSettled = await Promise.allSettled(
      dedupedSlots.map(async (slot) => {
        if (slot.effectiveEngine === 'source1') {
          const r = await fetchLiveSource1Search(searchQuery, slot.baseUrl);
          return { origin: slot.slotKey, entries: r.entries };
        }
        if (slot.effectiveEngine === 'source2') {
          const r = await fetchLiveSource2Search(
            searchQuery,
            slot.baseUrl,
            getSource2ExtraHeaders(slot.baseUrl)
          );
          return { origin: slot.slotKey, entries: r.entries };
        }
        const r = await fetchLiveSource3Search(searchQuery, slot.baseUrl);
        return { origin: slot.slotKey, entries: r.entries };
      })
    );

    const registerLiveMatches = async (
      rawEntries: RawMadaraEntry[],
      origin: 'source1' | 'source2' | 'source3'
    ): Promise<void> => {
      if (rawEntries.length === 0) return;
      const mergedLive = mergeVfVostfrSeries(rawEntries);
      const toEnrich: AnimeSeries[] = [];

      for (const live of mergedLive) {
        const existing = list.find((item) =>
          doesSeriesMatchTitleOrSlug(item, live.baseSlug, live.title)
        );
        if (existing) {
          if (origin === 'source1') {
            if (live.vfPath && !existing.vfPath) existing.vfPath = live.vfPath;
            if (live.vostfrPath && !existing.vostfrPath) existing.vostfrPath = live.vostfrPath;
          } else if (origin === 'source2') {
            if (live.vfPath && !existing.source2VfPath) existing.source2VfPath = live.vfPath;
            if (live.vostfrPath && !existing.source2VostfrPath)
              existing.source2VostfrPath = live.vostfrPath;
          } else {
            if (live.vfPath && !existing.source3VfPath) existing.source3VfPath = live.vfPath;
            if (live.vostfrPath && !existing.source3VostfrPath)
              existing.source3VostfrPath = live.vostfrPath;
          }
          existing.hasVf = existing.hasVf || live.hasVf;
          existing.hasVostfr = existing.hasVostfr || live.hasVostfr;
          liveMatchedIds.add(existing.id);
          continue;
        }

        const cachedTmdb = tmdbSeriesCache.get(live.baseSlug);
        const seriesStub: AnimeSeries = cachedTmdb
          ? {
              ...cachedTmdb,
              hasVf: cachedTmdb.hasVf || live.hasVf,
              hasVostfr: cachedTmdb.hasVostfr || live.hasVostfr,
              vfPath: origin === 'source1' ? cachedTmdb.vfPath || live.vfPath : cachedTmdb.vfPath,
              vostfrPath:
                origin === 'source1' ? cachedTmdb.vostfrPath || live.vostfrPath : cachedTmdb.vostfrPath,
              source2VfPath:
                origin === 'source2'
                  ? cachedTmdb.source2VfPath || live.vfPath
                  : cachedTmdb.source2VfPath,
              source2VostfrPath:
                origin === 'source2'
                  ? cachedTmdb.source2VostfrPath || live.vostfrPath
                  : cachedTmdb.source2VostfrPath,
              source3VfPath:
                origin === 'source3'
                  ? cachedTmdb.source3VfPath || live.vfPath
                  : cachedTmdb.source3VfPath,
              source3VostfrPath:
                origin === 'source3'
                  ? cachedTmdb.source3VostfrPath || live.vostfrPath
                  : cachedTmdb.source3VostfrPath,
            }
          : {
              id: live.baseSlug,
              slug: live.baseSlug,
              title: live.title,
              synopsis: 'Série synchronisée en direct depuis la source.',
              year: new Date().getFullYear(),
              rating: 8.2,
              genres: ['Animation', 'Série'],
              posterUrl: live.posterUrl || '',
              backdropUrl: live.posterUrl || '',
              accentHue: '#F97316',
              hasVf: live.hasVf,
              hasVostfr: live.hasVostfr,
              defaultLang: live.defaultLang,
              vfPath: origin === 'source1' ? live.vfPath : undefined,
              vostfrPath: origin === 'source1' ? live.vostfrPath : undefined,
              source2VfPath: origin === 'source2' ? live.vfPath : undefined,
              source2VostfrPath: origin === 'source2' ? live.vostfrPath : undefined,
              source3VfPath: origin === 'source3' ? live.vfPath : undefined,
              source3VostfrPath: origin === 'source3' ? live.vostfrPath : undefined,
              vfEpisodesCount: live.hasVf ? 24 : 0,
              vostfrEpisodesCount: live.hasVostfr ? 24 : 0,
              isLatest: true,
              latestEpisodeLabel: live.hasVf ? 'VF disponible' : 'VOSTFR disponible',
              sourceSynced: true,
            };

        liveMatchedIds.add(seriesStub.id);
        if (!cachedTmdb) {
          toEnrich.push(seriesStub);
        } else {
          dynamicSeriesCache.set(seriesStub.id, seriesStub);
          list.unshift(seriesStub);
        }
      }

      if (toEnrich.length > 0) {
        const tmdbStep = TMDB_API_KEY
          ? await enrichWithTmdb(toEnrich.slice(0, 12))
          : toEnrich.slice(0, 12);
        const enrichedLive = await enrichWithAniList(tmdbStep);
        for (const item of [...enrichedLive, ...toEnrich.slice(12)]) {
          tmdbSeriesCache.set(item.id, item);
          dynamicSeriesCache.set(item.id, item);
          list.unshift(item);
        }
      }
    };

    const regTasks: Array<Promise<void>> = [];
    for (const settled of slotSearchSettled) {
      if (settled.status === 'fulfilled' && settled.value.entries.length > 0) {
        regTasks.push(registerLiveMatches(settled.value.entries, settled.value.origin));
      }
    }
    await Promise.all(regTasks);
  }

  // Enrich search results with TMDB Japanese animation hits (or AniList fallback) not yet in the list
  if (searchQuery.trim().length >= 2) {
    const metadataHits = TMDB_API_KEY
      ? await fetchTmdbSearchAnime(searchQuery)
      : await fetchAniListSearchAnime(searchQuery);
    const effectiveHits =
      metadataHits.length > 0 ? metadataHits : await fetchAniListSearchAnime(searchQuery);
    for (const hit of effectiveHits) {
      const titleKey = normalizeSearchText(hit.title);
      if (
        (hit.tmdbId && seenTmdbIds.has(hit.tmdbId)) ||
        seenSlugs.has(hit.slug.toLowerCase()) ||
        seenTitles.has(titleKey)
      ) {
        continue;
      }
      registerSeries(hit);
      dynamicSeriesCache.set(hit.id, hit);
      tmdbSeriesCache.set(hit.id, hit);
      liveMatchedIds.add(hit.id);
      list.push(hit);
    }
  }

  // Retain series stored in Supabase memory (availability or stored iframe mirrors) even when sources are offline/removed
  const memSnap = memoryStore.getState();
  const storedAnimeIds = new Set<string>();
  for (const [epKey, rec] of Object.entries(memSnap.playersByEpisode)) {
    if (hasStoredIframeUrls(rec)) {
      const id = (rec.animeId || epKey.split(':')[0] || '').trim().toLowerCase();
      if (id) storedAnimeIds.add(id);
    }
  }
  const storedStubsToAdd: AnimeSeries[] = [];
  for (const [k, avail] of Object.entries(memSnap.availability)) {
    const id = (avail.animeId || k).trim().toLowerCase();
    if (!id) continue;
    if (!avail.available && !storedAnimeIds.has(id)) continue;
    if (seenSlugs.has(id) || seenTitles.has(normalizeSearchText(avail.title))) continue;
    const cachedTmdb = tmdbSeriesCache.get(id) || dynamicSeriesCache.get(id);
    const stub: AnimeSeries = cachedTmdb || {
      id,
      slug: id,
      title: avail.title || id,
      synopsis: 'Série archivée avec lecteurs disponibles.',
      year: new Date().getFullYear(),
      rating: 8.3,
      genres: ['Animation', 'Série'],
      posterUrl: '',
      backdropUrl: '',
      accentHue: '#F97316',
      hasVf: (avail.vfEpisodesCount || 0) > 0,
      hasVostfr: (avail.vostfrEpisodesCount || 0) > 0 || (avail.vfEpisodesCount || 0) === 0,
      defaultLang: (avail.vfEpisodesCount || 0) > 0 ? 'VF' : 'VOSTFR',
      vfPath: avail.vfPath,
      vostfrPath: avail.vostfrPath,
      source2VfPath: avail.source2VfPath,
      source2VostfrPath: avail.source2VostfrPath,
      source3VfPath: avail.source3VfPath,
      source3VostfrPath: avail.source3VostfrPath,
      vfEpisodesCount: avail.vfEpisodesCount || 0,
      vostfrEpisodesCount: avail.vostfrEpisodesCount || 0,
      isLatest: false,
      latestEpisodeLabel:
        (avail.vfEpisodesCount || 0) > 0
          ? `${avail.vfEpisodesCount} ép. VF`
          : `${avail.vostfrEpisodesCount || 1} ép. VOSTFR`,
      sourceSynced: true,
      seasonsCount: avail.seasonsCount,
    };
    storedStubsToAdd.push(stub);
  }
  if (storedStubsToAdd.length > 0) {
    const head = storedStubsToAdd.slice(0, 8);
    const tmdbStep = TMDB_API_KEY ? await enrichWithTmdb(head) : head;
    const finalHead = await enrichWithAniList(tmdbStep);
    for (const stub of [...finalHead, ...storedStubsToAdd.slice(8)]) {
      registerSeries(stub);
      list.push(stub);
    }
  }

  const mergedWithOverrides = mergeOverridesIntoCatalog(list, memoryStore.getOverrides());
  const grouped = groupAnimeSeasons(mergedWithOverrides);

  for (const g of grouped) {
    if (
      g.seasons?.some(
        (s) =>
          liveMatchedIds.has(s.slug) ||
          liveMatchedIds.has(s.slug.toLowerCase())
      )
    ) {
      liveMatchedIds.add(g.id);
    }
  }

  return {
    items: grouped,
    liveMatchedIds,
    tmdbTotalPages,
    loadedTmdbPages: clampedPages,
  };
}

function findSeriesInCatalog(catalog: AnimeSeries[], idOrSlug: string): AnimeSeries | undefined {
  const needle = idOrSlug.trim().toLowerCase();
  if (!needle) return undefined;
  return catalog.find(
    (item) =>
      item.id.toLowerCase() === needle ||
      item.slug.toLowerCase() === needle ||
      Boolean(item.seasons?.some((s) => s.slug.toLowerCase() === needle))
  );
}

function isSameEngineOrigin(
  candidateUrl: string,
  engine: 'source1' | 'source2' | 'source3',
  baseUrlOverride?: string
): boolean {
  try {
    const candOrigin = new URL(candidateUrl).origin;
    const primary = (baseUrlOverride || getEffectivePrimaryUrlForEngine(engine)).replace(/\/+$/, '');
    if (primary && new URL(primary).origin === candOrigin) return true;
    for (const slot of getActiveSourceSlots()) {
      if (slot.effectiveEngine === engine && new URL(slot.baseUrl).origin === candOrigin) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function isSameSourceOrigin(candidateUrl: string, baseUrlOverride?: string): boolean {
  return isSameEngineOrigin(candidateUrl, 'source1', baseUrlOverride);
}

function isSameSource2Origin(candidateUrl: string, baseUrlOverride?: string): boolean {
  return isSameEngineOrigin(candidateUrl, 'source2', baseUrlOverride);
}

function isSameSource3Origin(candidateUrl: string, baseUrlOverride?: string): boolean {
  return isSameEngineOrigin(candidateUrl, 'source3', baseUrlOverride);
}

async function fetchSeriesEpisodesFromSource1(
  series: AnimeSeries,
  lang: LanguageMode,
  seasonNumber = 1,
  baseUrlOverride?: string
): Promise<CachedEpisodeMap & { matchedPath?: string }> {
  const s1Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source1')).replace(/\/+$/, '');
  if (!s1Base) {
    return { expiresAt: 0, episodes: [], httpStatus: 0, antiBotBlocked: false, transientError: false };
  }
  const cacheKey = `s1:${s1Base}:${series.id}:s${seasonNumber}:${lang}`;
  const cached = seriesEpisodeCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached;
  }

  const seriesWithAliases = withKnownAliases(series);
  const candidatePaths: string[] = [];
  const primaryPath = lang === 'VF' ? series.vfPath : series.vostfrPath;
  if (primaryPath && primaryPath.startsWith('/')) {
    candidatePaths.push(primaryPath.endsWith('/') ? primaryPath : `${primaryPath}/`);
  }
  for (const slugCand of buildSlugCandidates(seriesWithAliases)) {
    if (seasonNumber > 1 && !slugCand.endsWith(`-${seasonNumber}`) && !slugCand.includes(`saison-${seasonNumber}`)) {
      const sSuffix = lang === 'VF' ? '-vf' : '';
      candidatePaths.push(`/anime/${slugCand}-saison-${seasonNumber}${sSuffix}/`);
      candidatePaths.push(`/anime/${slugCand}-${seasonNumber}${sSuffix}/`);
    }
    const p = lang === 'VF' ? `/anime/${slugCand}-vf/` : `/anime/${slugCand}/`;
    if (!candidatePaths.includes(p)) candidatePaths.push(p);
  }

  let lastStatus = 0;
  let transientError = false;

  const trySeriesPagePath = async (
    basePath: string
  ): Promise<(CachedEpisodeMap & { matchedPath?: string }) | null> => {
    const cleanRel = basePath.startsWith('/') ? basePath : `/${basePath}`;
    const normRel = cleanRel.endsWith('/') ? cleanRel : `${cleanRel}/`;
    const seriesUrl = `${s1Base}${normRel}`;
    try {
      const res = await fetchWithTimeout(
        seriesUrl,
        { headers: { Referer: `${s1Base}/` } },
        6500
      );
      lastStatus = res.status;
      const html = await res.text();
      if (detectAntiBotChallenge(res.status, html)) {
        markSourceAntiBot('source1', res.status);
        const entry: CachedEpisodeMap = {
          expiresAt: Date.now() + 2 * 60 * 1000,
          episodes: [],
          httpStatus: res.status,
          antiBotBlocked: true,
          transientError: false,
        };
        seriesEpisodeCache.set(cacheKey, entry);
        return entry;
      }
      if (!res.ok) {
        if (isNonMissHttpStatus(res.status)) transientError = true;
        return null;
      }

      let episodes = parseMadaraEpisodesHtml(html, seriesUrl);
      if (episodes.length <= 1) {
        const ajaxUrl = `${seriesUrl.replace(/\/+$/, '')}/ajax/chapters/`;
        try {
          const ajaxRes = await fetchWithTimeout(
            ajaxUrl,
            {
              method: 'POST',
              headers: {
                Referer: seriesUrl,
                'X-Requested-With': 'XMLHttpRequest',
              },
            },
            5000
          );
          if (ajaxRes.ok) {
            const ajaxHtml = await ajaxRes.text();
            const ajaxEps = parseMadaraEpisodesHtml(ajaxHtml, seriesUrl);
            if (ajaxEps.length > episodes.length) {
              episodes = ajaxEps;
            }
          } else if (ajaxRes.status === 404 || ajaxRes.status === 405) {
            const ajaxGetRes = await fetchWithTimeout(
              ajaxUrl,
              {
                method: 'GET',
                headers: {
                  Referer: seriesUrl,
                  'X-Requested-With': 'XMLHttpRequest',
                },
              },
              5000
            );
            if (ajaxGetRes.ok) {
              const ajaxHtml = await ajaxGetRes.text();
              const ajaxEps = parseMadaraEpisodesHtml(ajaxHtml, seriesUrl);
              if (ajaxEps.length > episodes.length) {
                episodes = ajaxEps;
              }
            } else if (isNonMissHttpStatus(ajaxGetRes.status)) {
              transientError = true;
            }
          } else if (isNonMissHttpStatus(ajaxRes.status)) {
            transientError = true;
          }
        } catch {
          // Keep initial episodes
        }
      }
      if (episodes.length > 0) {
        if (lang === 'VF') series.vfPath = normRel;
        else series.vostfrPath = normRel;
        const entry: CachedEpisodeMap = {
          expiresAt: Date.now() + 10 * 60 * 1000,
          episodes,
          httpStatus: res.status,
          antiBotBlocked: false,
          transientError: false,
        };
        seriesEpisodeCache.set(cacheKey, entry);
        return { ...entry, matchedPath: normRel };
      }
    } catch {
      transientError = true;
    }
    return null;
  };

  for (const basePath of candidatePaths.slice(0, 12)) {
    const hit = await trySeriesPagePath(basePath);
    if (hit) return hit;
  }

  // Fallback: live multi-variant search on Source 1 when direct slug probing misses
  for (const q of buildSearchQueryVariants(seriesWithAliases).slice(0, 5)) {
    const searchRes = await fetchLiveSource1Search(q, s1Base).catch(() => ({
      entries: [] as RawMadaraEntry[],
      asidsTried: [] as string[],
      ajaxStatus: 0,
      fallbackUsed: false,
      antiBotBlocked: false,
      transientError: true,
    }));
    if (searchRes.antiBotBlocked) {
      const blocked: CachedEpisodeMap = {
        expiresAt: Date.now() + 2 * 60 * 1000,
        episodes: [],
        httpStatus: searchRes.ajaxStatus || 403,
        antiBotBlocked: true,
        transientError: false,
      };
      seriesEpisodeCache.set(cacheKey, blocked);
      return blocked;
    }
    if (searchRes.transientError) transientError = true;
    if (searchRes.entries.length > 0) {
      const bestRaw = findBestCatalogMatch(searchRes.entries, seriesWithAliases, { minScore: 25 });
      if (bestRaw) {
        const merged = mergeVfVostfrSeries(searchRes.entries);
        const matched =
          merged.find(
            (m) =>
              m.vfPath === bestRaw.path ||
              m.vostfrPath === bestRaw.path ||
              m.baseSlug === bestRaw.slug
          ) || merged[0];
        const chosenPath =
          lang === 'VF'
            ? matched?.vfPath || (bestRaw.path.endsWith('-vf/') ? bestRaw.path : undefined)
            : matched?.vostfrPath || bestRaw.path;
        if (chosenPath) {
          const hit = await trySeriesPagePath(chosenPath);
          if (hit) return hit;
        }
      }
    }
  }

  const missEntry: CachedEpisodeMap = {
    expiresAt: Date.now() + (transientError ? 10 * 1000 : 60 * 1000),
    episodes: [],
    httpStatus: lastStatus,
    antiBotBlocked: false,
    transientError,
  };
  if (!transientError) {
    seriesEpisodeCache.set(cacheKey, missEntry);
  }
  return missEntry;
}

interface LiveResolveResult {
  remoteMp4Url: string | null;
  qualityUrls: Record<string, string>;
  availableQualities: Array<{ quality: string; label: string; isAutoConverted?: boolean }>;
  nativeHeight?: number;
  durationSec?: number;
  embedUrl?: string;
  workingIframes?: StoredIframeMirror[];
  referer?: string;
  hasDirectDownload: boolean;
  availableHosts: HostOptionSummary[];
  selectedHostIndex?: number;
  fallbackHostIndices?: number[];
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  isLiveSource: boolean;
  sourceOrigin?: 'source1' | 'source2' | 'source3' | 'demo' | 'admin';
  sourceStatus: SourceResolveStatus;
  sourceMessage?: string;
  diagnostics?: {
    seriesPageStatus: number;
    seriesAntiBotBlocked: boolean;
    episodesDiscovered: number;
    episodePageStatus: number;
    episodeAntiBotBlocked: boolean;
    hostsCount: number;
    hostLabels: string[];
    iframesCount: number;
    deadEmbedsSkipped: number;
  };
}

async function tryExtractMyTvStream(
  iframeSrc: string,
  downloadOnly: boolean,
  botSeed = 0
): Promise<{
  options: Array<{ quality: string; url: string }>;
  qualityUrls: Record<string, string>;
  topTag: string;
  nativeHeight?: number;
  durationSec?: number;
} | null> {
  if (!iframeSrc.includes('/video/embed/')) return null;
  const idMatch = iframeSrc.match(/\/video\/embed\/(\d+)/);
  if (!idMatch) return null;
  try {
    const origin = new URL(iframeSrc).origin;
    const metaUrl = `${origin}/+/video/meta/${idMatch[1]}?xemail=&ajax_call=1&ext=1`;
    const metaRes = await fetchWithTimeout(
      metaUrl,
      { headers: pickStealthHeaders(botSeed, iframeSrc) },
      6000
    );
    if (!metaRes.ok) return null;
    const metaJson = (await metaRes.json()) as {
      videos?: Array<{ url?: string; key?: string; duration?: number }>;
    };
    const mappedVideos = (metaJson.videos || []).map((v) => ({
      url: v.url,
      key: v.key,
      durationSec: typeof v.duration === 'number' ? v.duration : undefined,
    }));
    const qualityOpts = extractMyTvQualityOptions(mappedVideos);
    const picked = pickMainMyTvVideoUrl(mappedVideos);
    if (!picked) return null;
    const needsProbe =
      downloadOnly &&
      (qualityOpts.length <= 1 ||
        picked.quality === 'AUTO' ||
        picked.quality === 'HD' ||
        !picked.durationSec);
    const probed = needsProbe ? await probeVideoMetadata(picked.url, iframeSrc) : null;
    const nativeHeight =
      probed?.height || qualityLabelToHeight(picked.quality) || undefined;
    const durationSec = probed?.durationSec ?? picked.durationSec;
    const topTag = probed?.label || (picked.quality !== 'AUTO' ? picked.quality : 'HD');
    const rawOptions =
      qualityOpts.length > 0 ? qualityOpts : [{ quality: topTag, url: picked.url }];
    const qualityUrls: Record<string, string> = {};
    for (const qOpt of rawOptions) {
      if (qOpt.quality !== 'AUTO') {
        qualityUrls[qOpt.quality] = qOpt.url;
      }
    }
    return {
      options: rawOptions,
      qualityUrls,
      topTag,
      nativeHeight,
      durationSec,
    };
  } catch {
    return null;
  }
}

function mergeSeasonDetailsWithStored(
  base: AnimeSeasonDetail[],
  stored: AnimeSeasonDetail[]
): AnimeSeasonDetail[] {
  if (stored.length === 0) return base;
  if (base.length === 0) return stored;
  const bySeason = new Map<number, AnimeSeasonDetail>();
  for (const s of base) {
    bySeason.set(s.seasonNumber, {
      ...s,
      episodesByLang: {
        VF: [...s.episodesByLang.VF],
        VOSTFR: [...s.episodesByLang.VOSTFR],
      },
    });
  }
  for (const st of stored) {
    const existing = bySeason.get(st.seasonNumber);
    if (!existing) {
      bySeason.set(st.seasonNumber, st);
      continue;
    }
    for (const lang of ['VF', 'VOSTFR'] as const) {
      const seenNums = new Set(existing.episodesByLang[lang].map((e) => e.number));
      for (const ep of st.episodesByLang[lang]) {
        if (!seenNums.has(ep.number)) {
          existing.episodesByLang[lang].push(ep);
          seenNums.add(ep.number);
        }
      }
      existing.episodesByLang[lang].sort((a, b) => a.number - b.number);
    }
    existing.hasVf = existing.episodesByLang.VF.length > 0;
    existing.hasVostfr = existing.episodesByLang.VOSTFR.length > 0;
    existing.vfEpisodesCount = existing.episodesByLang.VF.length;
    existing.vostfrEpisodesCount = existing.episodesByLang.VOSTFR.length;
  }
  return Array.from(bySeason.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
}

async function expandStreamQualities(
  streamResult: { format: 'MP4' | 'HLS' | 'VIDEO'; options: Array<{ quality: string; url: string }> },
  referer: string
): Promise<{
  format: 'MP4' | 'HLS' | 'VIDEO';
  options: Array<{ quality: string; url: string }>;
}> {
  if (streamResult.format === 'HLS' && streamResult.options.length === 1) {
    const masterUrl = streamResult.options[0].url;
    try {
      const m3u8Res = await fetchWithTimeout(masterUrl, { headers: { Referer: referer } }, 4500);
      if (m3u8Res.ok) {
        const text = await m3u8Res.text();
        const variants = parseHlsMasterPlaylist(text, masterUrl);
        if (variants.length > 0) {
          return { format: 'HLS', options: variants };
        }
      }
    } catch {
      // Keep single master playlist option
    }
  }
  return streamResult;
}

async function extractStreamFromEmbedPage(
  iframeSrc: string,
  referer: string,
  botSeed = 0
): Promise<{
  dead: boolean;
  finalUrl: string;
  stream: { format: 'MP4' | 'HLS' | 'VIDEO'; options: Array<{ quality: string; url: string }> } | null;
}> {
  const embedRes = await fetchWithTimeout(
    iframeSrc,
    { headers: pickStealthHeaders(botSeed, referer) },
    7000
  );
  let embedHtml = await embedRes.text();
  let finalUrl = embedRes.url || iframeSrc;

  if (isDeadEmbedPageHtml(embedRes.status, embedHtml)) {
    return { dead: true, finalUrl, stream: null };
  }
  if (!embedRes.ok) {
    return { dead: false, finalUrl, stream: null };
  }

  let extracted = extractEmbedMediaStreams(finalUrl, embedHtml);
  if (!extracted) {
    const redirectUrl = extractEmbedRedirectUrl(finalUrl, embedHtml);
    if (redirectUrl && isSafePublicHttpUrl(redirectUrl)) {
      const hopRes = await fetchWithTimeout(
        redirectUrl,
        { headers: pickStealthHeaders(botSeed, finalUrl) },
        7000
      );
      const hopHtml = await hopRes.text();
      if (isDeadEmbedPageHtml(hopRes.status, hopHtml)) {
        return { dead: true, finalUrl: hopRes.url || redirectUrl, stream: null };
      }
      if (hopRes.ok) {
        finalUrl = hopRes.url || redirectUrl;
        embedHtml = hopHtml;
        extracted = extractEmbedMediaStreams(finalUrl, embedHtml);
      }
    }
  }

  if (!extracted) {
    const nestedEmbeds = extractKnownEmbedUrlsFromHtml(embedHtml, finalUrl).filter(
      (u) => u !== finalUrl && u !== iframeSrc
    );
    if (nestedEmbeds[0] && isSafePublicHttpUrl(nestedEmbeds[0])) {
      try {
        const nestedRes = await fetchWithTimeout(
          nestedEmbeds[0],
          { headers: pickStealthHeaders(botSeed, finalUrl) },
          6000
        );
        const nestedHtml = await nestedRes.text();
        if (nestedRes.ok && !isDeadEmbedPageHtml(nestedRes.status, nestedHtml)) {
          const nestedStream = extractEmbedMediaStreams(nestedRes.url || nestedEmbeds[0], nestedHtml);
          if (nestedStream) {
            finalUrl = nestedRes.url || nestedEmbeds[0];
            extracted = nestedStream;
          }
        }
      } catch {
        // Ignore nested iframe probe error
      }
    }
  }

  if (!extracted) {
    return { dead: false, finalUrl, stream: null };
  }

  const expanded = await expandStreamQualities(extracted, finalUrl);
  return { dead: false, finalUrl, stream: expanded };
}

async function resolveFromSource1Live(
  series: AnimeSeries,
  episodeNumber: number,
  lang: LanguageMode,
  preferredHostIndex?: number,
  preferredPlayerLabel?: string,
  downloadOnly = false,
  botSeed = 0,
  seasonNumber = 1,
  excludedHostTokens: string[] = [],
  baseUrlOverride?: string
): Promise<LiveResolveResult> {
  const excludedSet = new Set(
    excludedHostTokens.map((t) => t.trim().toLowerCase()).filter(Boolean)
  );
  const activeSlots = getDeduplicatedActiveSlots();
  const s1Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source1')).replace(/\/+$/, '');
  if (activeSlots.length === 0) {
    const demoHosts: HostOptionSummary[] = [
      { index: 0, label: 'LECTEUR myTV', source: 'source1' },
      { index: 1, label: 'LECTEUR SIBNET', source: 'source1' },
    ];
    let chosenIdx = 0;
    if (
      preferredHostIndex !== undefined &&
      preferredHostIndex >= 0 &&
      preferredHostIndex < demoHosts.length
    ) {
      chosenIdx = preferredHostIndex;
    } else if (preferredPlayerLabel && !isIgnoredVideoHost(preferredPlayerLabel)) {
      const matchedIdx = matchHostFromMemory(demoHosts, {
        hostIndex: 0,
        playerLabel: preferredPlayerLabel,
        format: 'MP4',
        scope: 'series',
      });
      if (matchedIdx !== undefined) chosenIdx = matchedIdx;
    }

    const probedDemo = await probeVideoMetadata(DEMO_EPISODE_PATH);
    const nativeHeight = probedDemo?.height || 720;
    const nativeLabel = probedDemo?.label || heightToQualityLabel(0, nativeHeight);
    const availableQualities = buildDownloadQualityChoices(
      [{ quality: nativeLabel }],
      nativeHeight
    );

    return {
      remoteMp4Url: null,
      qualityUrls: {},
      availableQualities,
      nativeHeight,
      durationSec: probedDemo?.durationSec,
      hasDirectDownload: true,
      availableHosts: demoHosts,
      selectedHostIndex: chosenIdx,
      fallbackHostIndices: demoHosts.filter((h) => h.index !== chosenIdx).map((h) => h.index),
      playerLabel: demoHosts[chosenIdx].label,
      format: 'MP4',
      quality: nativeLabel,
      isLiveSource: false,
      sourceOrigin: 'demo',
      sourceStatus: 'unconfigured',
      sourceMessage: 'Aucune source externe configurée sur le serveur.',
    };
  }

  if (!s1Base) {
    return {
      remoteMp4Url: null,
      qualityUrls: {},
      availableQualities: [],
      hasDirectDownload: false,
      availableHosts: [],
      playerLabel: '',
      format: 'MP4',
      quality: '720P',
      isLiveSource: false,
      sourceOrigin: 'source1',
      sourceStatus: 'unconfigured',
    };
  }

  const basePath =
    lang === 'VF'
      ? series.vfPath || `/anime/${series.slug}-vf/`
      : series.vostfrPath || `/anime/${series.slug}/`;
  const normalizedBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const seriesLookup = await fetchSeriesEpisodesFromSource1(series, lang, seasonNumber, s1Base);
  const matchedEp = seriesLookup.episodes.find((ep) => ep.number === episodeNumber);

  const candidateUrls: string[] = [];
  if (matchedEp) {
    const resolvedTarget = matchedEp.href
      ? normalizeCandidateUrl(matchedEp.href, `${s1Base}${normalizedBase}`)
      : `${s1Base}${normalizedBase}${matchedEp.slug.replace(/^\/+|\/+$/g, '')}/`;
    if (resolvedTarget && isSameSourceOrigin(resolvedTarget, s1Base)) {
      candidateUrls.push(resolvedTarget);
    }
  }

  const pad3 = String(episodeNumber).padStart(3, '0');
  const pad2 = String(episodeNumber).padStart(2, '0');
  const suffix = lang === 'VF' ? 'vf' : 'vostfr';
  for (const rel of [
    `${normalizedBase}${series.slug}-${pad3}-${suffix}/`,
    `${normalizedBase}${series.slug}-${pad2}-${suffix}/`,
    `${normalizedBase}${series.slug}-${episodeNumber}-${suffix}/`,
    `${normalizedBase}episode-${episodeNumber}/`,
    `${normalizedBase}episode-${pad2}/`,
  ]) {
    const full = `${s1Base}${rel}`;
    if (!candidateUrls.includes(full)) candidateUrls.push(full);
  }

  let episodePageStatus = 0;
  let episodeAntiBotBlocked = seriesLookup.antiBotBlocked;
  let hostsCount = 0;
  let hostLabels: string[] = [];
  let availableHosts: Array<{ index: number; label: string }> = [];
  let iframesCount = 0;
  let deadEmbedsSkipped = 0;
  let bestLabel = 'LECTEUR myTV';

  for (const epUrl of candidateUrls) {
    try {
      const epRes = await fetchWithTimeout(
        epUrl,
        { headers: pickStealthHeaders(botSeed, `${s1Base}${normalizedBase}`) },
        7000
      );
      episodePageStatus = epRes.status;
      const epHtml = await epRes.text();

      if (detectAntiBotChallenge(epRes.status, epHtml)) {
        markSourceAntiBot('source1', epRes.status);
        episodeAntiBotBlocked = true;
        break;
      }
      if (!epRes.ok) {
        continue;
      }

      const rankedHosts = parseMadaraHostsHtml(epHtml);
      const hostMetas = extractMadaraHostOptionMetas(epHtml, epUrl);
      hostsCount = hostMetas.length || rankedHosts.length;
      hostLabels = (hostMetas.length > 0 ? hostMetas : rankedHosts).map((h) => h.label);
      availableHosts = (hostMetas.length > 0 ? hostMetas : rankedHosts)
        .filter((h) => !isIgnoredVideoHost(h.label))
        .map((h) => ({
          index: h.index,
          label: h.label,
          source: 'source1' as const,
        }));
      if (rankedHosts[0]?.label) {
        bestLabel = rankedHosts[0].label;
      }

      const directMedia = extractDirectMediaUrlsFromHtml(epHtml).filter(
        (m) => !isIgnoredVideoHost(m.url)
      );
      const preferredDirect =
        directMedia.find((m) => m.format === 'MP4') ||
        directMedia.find((m) => m.format === 'VIDEO') ||
        directMedia[0];
      if (
        preferredDirect &&
        (downloadOnly ||
          (preferredHostIndex === undefined && !preferredPlayerLabel))
      ) {
        const expanded = await expandStreamQualities(
          {
            format: preferredDirect.format,
            options: [{ quality: 'AUTO', url: preferredDirect.url }],
          },
          epUrl
        );
        const topOpt = expanded.options[0];
        const probedTop = downloadOnly
          ? await probeVideoMetadata(topOpt.url, epUrl)
          : null;
        const nativeHeight =
          probedTop?.height ||
          (topOpt.quality !== 'AUTO' ? qualityLabelToHeight(topOpt.quality) : 0) ||
          undefined;
        const honestTopQuality =
          probedTop?.label || (topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
        const normalizedOptions = expanded.options.map((opt, idx) => ({
          quality: idx === 0 && opt.quality === 'AUTO' ? honestTopQuality : opt.quality,
          url: opt.url,
        }));
        const qualityUrls: Record<string, string> = {};
        for (const opt of normalizedOptions) {
          if (opt.quality !== 'AUTO') {
            qualityUrls[opt.quality] = opt.url;
          }
        }
        const availableQualities = buildDownloadQualityChoices(normalizedOptions, nativeHeight);
        return {
          remoteMp4Url: topOpt.url,
          qualityUrls,
          availableQualities,
          nativeHeight,
          durationSec: probedTop?.durationSec,
          referer: epUrl,
          hasDirectDownload: true,
          availableHosts,
          selectedHostIndex: availableHosts[0]?.index ?? 0,
          fallbackHostIndices: [],
          playerLabel: bestLabel,
          format: expanded.format,
          quality: honestTopQuality,
          isLiveSource: true,
          sourceOrigin: 'source1',
          sourceStatus: 'live_mp4',
          diagnostics: {
            seriesPageStatus: seriesLookup.httpStatus,
            seriesAntiBotBlocked: seriesLookup.antiBotBlocked,
            episodesDiscovered: seriesLookup.episodes.length,
            episodePageStatus,
            episodeAntiBotBlocked,
            hostsCount,
            hostLabels,
            iframesCount: 1,
            deadEmbedsSkipped: 0,
          },
        };
      }

      const candidateEmbeds = extractKnownEmbedUrlsFromHtml(epHtml, epUrl).filter(
        (u) => !isIgnoredVideoHost(u)
      );

      const embedLabelByUrl = new Map<string, string>();
      if (hostMetas.length === candidateEmbeds.length) {
        candidateEmbeds.forEach((u, idx) => {
          if (hostMetas[idx]?.label) embedLabelByUrl.set(u, hostMetas[idx].label);
        });
      }

      // If Madara lists alternate hosts in host-select without embedding all URLs in initial HTML,
      // probe `?host=...` variants in parallel (excluding VOE/Moon & watch-only excluded hosts) so downloadOnly probes discover MP4 mirrors.
      if (
        hostMetas.length > 1 &&
        (downloadOnly || candidateEmbeds.length <= 1 || candidateEmbeds.length < hostMetas.length)
      ) {
        const hostRank: Record<string, number> = {
          mytv: 1,
          stape: 2,
          sb: 3,
          other: 4,
          moon: 99,
          voe: 99,
        };
        const nonIgnoredMetas = hostMetas
          .filter(
            (h) =>
              !isIgnoredVideoHost(h.label) &&
              !isIgnoredVideoHost(h.candidateUrl || '') &&
              (!downloadOnly ||
                excludedSet.size === 0 ||
                (!isHostExcludedForEpisode(h.label, excludedSet) &&
                  !isHostExcludedForEpisode(h.candidateUrl, excludedSet)))
          )
          .sort((a, b) => {
            const rankA = hostRank[classifyPlayerLabel(a.label)] ?? 4;
            const rankB = hostRank[classifyPlayerLabel(b.label)] ?? 4;
            return rankA - rankB || a.index - b.index;
          });

        const probeTargets =
          !downloadOnly && preferredHostIndex !== undefined
            ? nonIgnoredMetas.filter((h) => h.index === preferredHostIndex)
            : nonIgnoredMetas.slice(0, downloadOnly ? (excludedSet.size > 0 ? 12 : 6) : 5);

        await Promise.all(
          probeTargets.map(async (meta, pIdx) => {
            const paramVal = meta.value && !meta.value.startsWith('http') ? meta.value : meta.label;
            const sep = epUrl.includes('?') ? '&' : '?';
            const altUrl = `${epUrl}${sep}host=${encodeURIComponent(paramVal)}`;
            try {
              const altRes = await fetchWithTimeout(
                altUrl,
                { headers: pickStealthHeaders(botSeed + pIdx, epUrl) },
                5500
              );
              if (!altRes.ok) return;
              const altHtml = await altRes.text();
              for (const found of extractKnownEmbedUrlsFromHtml(altHtml, altUrl)) {
                if (!embedLabelByUrl.has(found)) {
                  embedLabelByUrl.set(found, meta.label);
                }
                if (!isIgnoredVideoHost(found) && !candidateEmbeds.includes(found)) {
                  candidateEmbeds.push(found);
                }
              }
            } catch {
              // Ignore failed host probe
            }
          })
        );
      }

      iframesCount = candidateEmbeds.length;

      let effectivePreferredIdx = preferredHostIndex;
      if (preferredPlayerLabel && !isIgnoredVideoHost(preferredPlayerLabel)) {
        const labelMatchedIdx = matchHostFromMemory(availableHosts, {
          hostIndex: preferredHostIndex ?? 0,
          playerLabel: preferredPlayerLabel,
          format: 'MP4',
          scope: 'series',
        });
        if (labelMatchedIdx !== undefined) {
          effectivePreferredIdx = labelMatchedIdx;
        }
      }

      const maxEmbedProbes = downloadOnly ? (excludedSet.size > 0 ? 12 : 8) : 6;
      const indexedCandidates = candidateEmbeds
        .map((url, originalIndex) => ({ url, originalIndex }))
        .filter((item) => {
          if (isIgnoredVideoHost(item.url)) return false;
          if (downloadOnly && excludedSet.size > 0) {
            const mappedLabel =
              embedLabelByUrl.get(item.url) ||
              (candidateEmbeds.length === availableHosts.length
                ? availableHosts.find((h) => h.index === item.originalIndex)?.label
                : undefined);
            if (
              isHostExcludedForEpisode(item.url, excludedSet) ||
              isHostExcludedForEpisode(mappedLabel, excludedSet)
            ) {
              return false;
            }
          }
          return true;
        });

      let orderedCandidates = indexedCandidates;
      if (downloadOnly && indexedCandidates.length > 1) {
        const prioritizedUrls = prioritizeDownloadEmbedUrls(indexedCandidates.map((c) => c.url));
        const rankByUrl = new Map<string, number>();
        prioritizedUrls.forEach((u, idx) => {
          if (!rankByUrl.has(u)) rankByUrl.set(u, idx);
        });
        orderedCandidates = [...indexedCandidates].sort(
          (a, b) =>
            (rankByUrl.get(a.url) ?? 999) - (rankByUrl.get(b.url) ?? 999) ||
            a.originalIndex - b.originalIndex
        );
      }

      const embedsToProbe = orderedCandidates.slice(0, maxEmbedProbes);

      if (
        effectivePreferredIdx !== undefined &&
        effectivePreferredIdx < candidateEmbeds.length &&
        !isIgnoredVideoHost(candidateEmbeds[effectivePreferredIdx]) &&
        !(
          downloadOnly &&
          excludedSet.size > 0 &&
          isHostExcludedForEpisode(candidateEmbeds[effectivePreferredIdx], excludedSet)
        ) &&
        !embedsToProbe.some((e) => e.originalIndex === effectivePreferredIdx) &&
        embedsToProbe.length > 0
      ) {
        embedsToProbe[embedsToProbe.length - 1] = {
          url: candidateEmbeds[effectivePreferredIdx],
          originalIndex: effectivePreferredIdx,
        };
      }

      interface ProbedHostCandidate {
        originalIndex: number;
        dead: boolean;
        isPlaceholder?: boolean;
        format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
        isPreferred: boolean;
        qualitiesCount: number;
        maxQualityTag: string;
        nativeHeight?: number;
        durationSec?: number;
        options?: Array<{ quality: string; url: string }>;
        qualityUrls?: Record<string, string>;
        referer?: string;
        embedUrl?: string;
      }

      const probeSingleSource1Candidate = async (
        candidate: { url: string; originalIndex: number }
      ): Promise<ProbedHostCandidate | null> => {
        const iframeSrc = candidate.url;
        const originalIndex = candidate.originalIndex;
        const isPreferred = originalIndex === effectivePreferredIdx;

        const myTvHit = await tryExtractMyTvStream(iframeSrc, downloadOnly, botSeed);
        if (myTvHit) {
          return {
            originalIndex,
            dead: false,
            format: 'MP4',
            isPreferred,
            qualitiesCount: myTvHit.options.length,
            maxQualityTag: myTvHit.topTag,
            nativeHeight: myTvHit.nativeHeight,
            durationSec: myTvHit.durationSec,
            options: myTvHit.options,
            qualityUrls: myTvHit.qualityUrls,
            referer: iframeSrc,
            embedUrl: isStableIframeUrl(iframeSrc) ? iframeSrc : undefined,
          };
        }

        try {
          const probe = await extractStreamFromEmbedPage(iframeSrc, epUrl, botSeed);
          if (isIgnoredVideoHost(probe.finalUrl)) {
            return null;
          }
          if (probe.dead) {
            return {
              originalIndex,
              dead: true,
              format: 'EMBED',
              isPreferred,
              qualitiesCount: 0,
              maxQualityTag: '',
            };
          }
          if (probe.stream && probe.stream.options.length > 0) {
            const topOpt = probe.stream.options[0];
            const shouldProbeMeta =
              downloadOnly &&
              (probe.stream.format !== 'HLS' || topOpt.quality === 'AUTO');
            const probed = shouldProbeMeta
              ? await probeVideoMetadata(topOpt.url, probe.finalUrl)
              : null;
            if (downloadOnly && !probed) {
              if (probe.stream.format === 'HLS') {
                const hlsCheck = await probeHlsStream(topOpt.url, probe.finalUrl, 4500);
                if (!hlsCheck.ok) {
                  return null;
                }
              } else {
                const byteCheck = await probeRemoteVideoStream(topOpt.url, probe.finalUrl, 4500);
                if (!byteCheck.ok) {
                  return null;
                }
              }
            }
            const nativeHeight =
              probed?.height || qualityLabelToHeight(topOpt.quality) || undefined;
            const topTag =
              probed?.label || (topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
            const normalizedOptions = probe.stream.options.map((qOpt, idx) => ({
              quality:
                idx === 0 && (qOpt.quality === 'AUTO' || qOpt.quality === 'HD')
                  ? topTag
                  : qOpt.quality,
              url: qOpt.url,
            }));
            const qualityUrls: Record<string, string> = {};
            for (const qOpt of normalizedOptions) {
              if (qOpt.quality !== 'AUTO' && qOpt.quality !== 'HD') {
                qualityUrls[qOpt.quality] = qOpt.url;
              }
            }
            const stableEmbed = isStableIframeUrl(iframeSrc)
              ? iframeSrc
              : isStableIframeUrl(probe.finalUrl)
              ? probe.finalUrl
              : undefined;
            return {
              originalIndex,
              dead: false,
              format: probe.stream.format,
              isPreferred,
              qualitiesCount: normalizedOptions.length,
              maxQualityTag: topTag,
              nativeHeight,
              durationSec: probed?.durationSec,
              options: normalizedOptions,
              qualityUrls,
              referer: probe.finalUrl,
              embedUrl: stableEmbed,
            };
          }
        } catch {
          // Host blocked server fetch, keep as browser iframe fallback candidate
        }

        try {
          if (new URL(iframeSrc).protocol === 'https:' && !isIgnoredVideoHost(iframeSrc)) {
            return {
              originalIndex,
              dead: false,
              format: 'EMBED',
              isPreferred,
              qualitiesCount: 0,
              maxQualityTag: 'HD',
              embedUrl: iframeSrc,
            };
          }
        } catch {
          // Invalid URL
        }
        return null;
      };

      let probeResults: Array<ProbedHostCandidate | null> = [];
      const fastPreferredCandidate =
        !downloadOnly && effectivePreferredIdx !== undefined
          ? embedsToProbe.find((c) => c.originalIndex === effectivePreferredIdx)
          : undefined;

      if (fastPreferredCandidate) {
        const fastHit = await probeSingleSource1Candidate(fastPreferredCandidate);
        if (fastHit && !fastHit.dead) {
          const placeholderSiblings: ProbedHostCandidate[] = embedsToProbe
            .filter((c) => c.originalIndex !== fastHit.originalIndex)
            .map((c) => ({
              originalIndex: c.originalIndex,
              dead: false,
              isPlaceholder: true,
              format: 'EMBED',
              isPreferred: false,
              qualitiesCount: 0,
              maxQualityTag: 'HD',
              embedUrl: c.url,
            }));
          probeResults = [fastHit, ...placeholderSiblings];
        } else {
          const rest = embedsToProbe.filter(
            (c) => c.originalIndex !== fastPreferredCandidate.originalIndex
          );
          const restResults = await Promise.all(
            rest.map((c) => probeSingleSource1Candidate(c))
          );
          probeResults = [fastHit, ...restResults];
        }
      } else {
        probeResults = await Promise.all(
          embedsToProbe.map((candidate) => probeSingleSource1Candidate(candidate))
        );
      }

      const nonNullResults = probeResults.filter(
        (item): item is ProbedHostCandidate => item !== null
      );
      deadEmbedsSkipped = nonNullResults.filter((item) => item.dead).length;

      const workingCandidates = nonNullResults.filter((item) => !item.dead);
      const nowIso = new Date().toISOString();
      const s1WorkingIframes: StoredIframeMirror[] = mergeStoredIframeMirrors(
        undefined,
        workingCandidates
          .filter((item) => !item.isPlaceholder && item.embedUrl && isStableIframeUrl(item.embedUrl))
          .map((item) => ({
            url: item.embedUrl!,
            playerLabel:
              (item.embedUrl ? embedLabelByUrl.get(item.embedUrl) : undefined) ||
              availableHosts.find((h) => h.index === item.originalIndex)?.label ||
              bestLabel,
            hostIndex: item.originalIndex,
            format: item.format,
            quality: item.maxQualityTag || 'HD',
            source: 'source1' as const,
            lastWorkedAt: nowIso,
          }))
      );
      const bestMediaWinner = downloadOnly
        ? selectDownloadableCandidate(
            workingCandidates
              .filter(
                (item) =>
                  item.format !== 'EMBED' &&
                  item.options &&
                  item.options.length > 0
              )
              .map((item) => ({
                originalIndex: item.originalIndex,
                label: availableHosts.find((h) => h.index === item.originalIndex)?.label || bestLabel,
                source: 'source1' as const,
                format: item.format,
                url: item.options?.[0]?.url,
                quality: item.maxQualityTag,
                nativeHeight: item.nativeHeight,
                qualitiesCount: item.qualitiesCount,
                isPreferred: item.isPreferred,
                dead: item.dead,
              }))
          )
        : null;
      const resolvedMediaWinner = downloadOnly
        ? workingCandidates.find((item) => item.originalIndex === bestMediaWinner?.originalIndex) ||
          null
        : selectBestParallelCandidate(
            workingCandidates.filter(
              (item) => item.format !== 'EMBED' && item.options && item.options.length > 0
            )
          );

      if (
        resolvedMediaWinner &&
        resolvedMediaWinner.options &&
        resolvedMediaWinner.options.length > 0
      ) {
        const remainingFallbacks: number[] = [];
        let pool = workingCandidates.filter(
          (item) => item.originalIndex !== resolvedMediaWinner.originalIndex
        );
        while (pool.length > 0) {
          const nextBest = selectBestParallelCandidate(pool);
          if (!nextBest) break;
          remainingFallbacks.push(nextBest.originalIndex);
          pool = pool.filter((item) => item.originalIndex !== nextBest.originalIndex);
        }

        const availableQualities = buildDownloadQualityChoices(
          resolvedMediaWinner.options,
          resolvedMediaWinner.nativeHeight
        );

        return {
          remoteMp4Url: resolvedMediaWinner.options[0].url,
          qualityUrls: resolvedMediaWinner.qualityUrls || {},
          availableQualities,
          nativeHeight: resolvedMediaWinner.nativeHeight,
          durationSec: resolvedMediaWinner.durationSec,
          embedUrl: resolvedMediaWinner.embedUrl,
          workingIframes: s1WorkingIframes.length > 0 ? s1WorkingIframes : undefined,
          referer: resolvedMediaWinner.referer,
          hasDirectDownload: true,
          availableHosts,
          selectedHostIndex: resolvedMediaWinner.originalIndex,
          fallbackHostIndices: remainingFallbacks,
          playerLabel:
            availableHosts.find((h) => h.index === resolvedMediaWinner.originalIndex)?.label ||
            bestLabel,
          format: resolvedMediaWinner.format,
          quality: resolvedMediaWinner.maxQualityTag || 'Source',
          isLiveSource: true,
          sourceOrigin: 'source1',
          sourceStatus: 'live_mp4',
          diagnostics: {
            seriesPageStatus: seriesLookup.httpStatus,
            seriesAntiBotBlocked: seriesLookup.antiBotBlocked,
            episodesDiscovered: seriesLookup.episodes.length,
            episodePageStatus,
            episodeAntiBotBlocked,
            hostsCount,
            hostLabels,
            iframesCount,
            deadEmbedsSkipped,
          },
        };
      }

      for (const item of workingCandidates) {
        if (!item.isPlaceholder && item.format === 'EMBED' && item.embedUrl) {
          const hostLbl =
            embedLabelByUrl.get(item.embedUrl) ||
            availableHosts.find((h) => h.index === item.originalIndex)?.label ||
            bestLabel;
          memoryStore.saveWatchOnlyHostForEpisode({
            animeId: series.id,
            seasonNumber,
            lang,
            episodeNumber,
            playerLabel: hostLbl,
            embedUrl: item.embedUrl,
          });
        }
      }

      const bestEmbedWinner = downloadOnly
        ? null
        : selectBestParallelCandidate(
            workingCandidates.filter((item) => item.format === 'EMBED' && Boolean(item.embedUrl))
          );

      if (bestEmbedWinner?.embedUrl) {
        const remainingFallbacks = workingCandidates
          .filter((item) => item.originalIndex !== bestEmbedWinner.originalIndex)
          .map((item) => item.originalIndex);

        return {
          remoteMp4Url: null,
          qualityUrls: {},
          availableQualities: [],
          embedUrl: bestEmbedWinner.embedUrl,
          workingIframes: s1WorkingIframes.length > 0 ? s1WorkingIframes : undefined,
          referer: epUrl,
          hasDirectDownload: false,
          availableHosts,
          selectedHostIndex: bestEmbedWinner.originalIndex,
          fallbackHostIndices: remainingFallbacks,
          playerLabel:
            embedLabelByUrl.get(bestEmbedWinner.embedUrl) ||
            availableHosts.find((h) => h.index === bestEmbedWinner.originalIndex)?.label ||
            bestLabel,
          format: 'EMBED',
          quality: 'HD',
          isLiveSource: true,
          sourceOrigin: 'source1',
          sourceStatus: 'live_embed',
          diagnostics: {
            seriesPageStatus: seriesLookup.httpStatus,
            seriesAntiBotBlocked: seriesLookup.antiBotBlocked,
            episodesDiscovered: seriesLookup.episodes.length,
            episodePageStatus,
            episodeAntiBotBlocked,
            hostsCount,
            hostLabels,
            iframesCount,
            deadEmbedsSkipped,
          },
        };
      }

      break;
    } catch {
      // Try next URL candidate
    }
  }

  let sourceStatus: SourceResolveStatus = 'fallback_demo';
  let sourceMessage =
    deadEmbedsSkipped > 0
      ? 'Les lecteurs testés sur la source indiquent « vidéo introuvable » — vidéo de démonstration affichée.'
      : 'Impossible d’extraire le flux vidéo depuis la source pour cet épisode (vidéo de démonstration affichée).';

  if (episodeAntiBotBlocked || seriesLookup.antiBotBlocked) {
    sourceStatus = 'bot_blocked';
    sourceMessage =
      'Protection anti-bot (Cloudflare) active sur la source depuis le serveur Render — vidéo de démonstration affichée.';
  } else if (episodePageStatus === 404 || seriesLookup.httpStatus === 404) {
    sourceStatus = 'not_found';
    sourceMessage =
      'Page épisode introuvable sur la source (HTTP 404) — vidéo de démonstration affichée.';
  }

  return {
    remoteMp4Url: null,
    qualityUrls: {},
    availableQualities: [],
    hasDirectDownload: false,
    availableHosts,
    playerLabel: bestLabel,
    format: 'MP4',
    quality: '720P',
    isLiveSource: false,
    sourceOrigin: 'source1',
    sourceStatus,
    sourceMessage,
    diagnostics: {
      seriesPageStatus: seriesLookup.httpStatus,
      seriesAntiBotBlocked: seriesLookup.antiBotBlocked,
      episodesDiscovered: seriesLookup.episodes.length,
      episodePageStatus,
      episodeAntiBotBlocked,
      hostsCount,
      hostLabels,
      iframesCount,
      deadEmbedsSkipped,
    },
  };
}

function buildSource2CandidatePages(
  series: AnimeSeries,
  lang: LanguageMode,
  seasonNumber = 1,
  baseUrlOverride?: string
): string[] {
  const s2Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source2')).replace(/\/+$/, '');
  if (!s2Base) return [];
  const suffix = lang === 'VF' ? 'vf' : 'vostfr';
  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber >= 1 ? Math.floor(seasonNumber) : 1;
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (u: string) => {
    if (!seen.has(u)) {
      seen.add(u);
      urls.push(u);
    }
  };

  const storedPath = lang === 'VF' ? series.source2VfPath : series.source2VostfrPath;
  if (storedPath) {
    const cleanStored = storedPath.startsWith('http')
      ? storedPath
      : `${s2Base}${storedPath.startsWith('/') ? '' : '/'}${storedPath}`;
    if (isSafePublicHttpUrl(cleanStored)) {
      const normalizedStored = cleanStored.endsWith('/') ? cleanStored : `${cleanStored}/`;
      if (safeSeason === 1 || normalizedStored.includes(`saison${safeSeason}`) || normalizedStored.includes(`saison-${safeSeason}`)) {
        add(normalizedStored);
      }
      if (!normalizedStored.includes(`/${suffix}/`)) {
        const base = normalizedStored.replace(/\/+$/, '');
        add(`${base}/saison${safeSeason}/${suffix}/`);
        if (safeSeason === 1) add(`${base}/${suffix}/`);
      }
    }
  }

  for (const cand of buildSlugCandidates(withKnownAliases(series)).slice(0, 8)) {
    add(`${s2Base}/catalogue/${cand}/saison${safeSeason}/${suffix}/`);
    add(`${s2Base}/catalogue/${cand}/saison-${safeSeason}/${suffix}/`);
    if (safeSeason === 1) {
      add(`${s2Base}/catalogue/${cand}/${suffix}/`);
      add(`${s2Base}/anime/${cand}-${suffix}/`);
      add(`${s2Base}/anime/${cand}/`);
    } else {
      add(`${s2Base}/catalogue/${cand}/saison${safeSeason}hs/${suffix}/`);
    }
  }

  return urls;
}

async function discoverSource2AllSeasonsFromRoot(
  series: AnimeSeries,
  botSeed = 0,
  baseUrlOverride?: string
): Promise<{
  seasonsByNumber: Map<number, { vfUrl?: string; vostfrUrl?: string; label: string }>;
  antiBotBlocked: boolean;
  transientError: boolean;
}> {
  const seasonsByNumber = new Map<number, { vfUrl?: string; vostfrUrl?: string; label: string }>();
  const s2Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source2')).replace(/\/+$/, '');
  if (!s2Base) return { seasonsByNumber, antiBotBlocked: false, transientError: false };
  let transientError = false;

  for (const cand of buildSlugCandidates(series).slice(0, 4)) {
    const rootUrl = `${s2Base}/catalogue/${cand}/`;
    try {
      const rootRes = await fetchWithTimeout(
        rootUrl,
        { headers: pickStealthHeaders(botSeed, `${s2Base}/`) },
        5500
      );
      const rootHtml = await rootRes.text();
      if (detectAntiBotChallenge(rootRes.status, rootHtml)) {
        markSourceAntiBot('source2', rootRes.status);
        return { seasonsByNumber, antiBotBlocked: true, transientError: false };
      }
      if (!rootRes.ok) {
        if (isNonMissHttpStatus(rootRes.status)) transientError = true;
        continue;
      }

      const vfLinks = Source2Parser.parseSeasonLinksWithNumbers(rootHtml, rootUrl, 'VF');
      const vostfrLinks = Source2Parser.parseSeasonLinksWithNumbers(rootHtml, rootUrl, 'VOSTFR');
      for (const link of vfLinks) {
        const prev = seasonsByNumber.get(link.seasonNumber) || { label: link.label };
        if (!prev.vfUrl) prev.vfUrl = link.url;
        seasonsByNumber.set(link.seasonNumber, prev);
      }
      for (const link of vostfrLinks) {
        const prev = seasonsByNumber.get(link.seasonNumber) || { label: link.label };
        if (!prev.vostfrUrl) prev.vostfrUrl = link.url;
        seasonsByNumber.set(link.seasonNumber, prev);
      }
      if (seasonsByNumber.size > 0) break;
    } catch {
      transientError = true;
    }
  }

  return { seasonsByNumber, antiBotBlocked: false, transientError };
}

async function fetchSeriesEpisodesFromSource2(
  series: AnimeSeries,
  lang: LanguageMode,
  forceRefresh = false,
  botSeed = 0,
  seasonNumber = 1,
  baseUrlOverride?: string
): Promise<{
  episodes: ReturnType<typeof Source2Parser.parseEpisodes>;
  pageUrl: string;
  pageHtml: string;
  antiBotBlocked: boolean;
  transientError?: boolean;
}> {
  const s2Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source2')).replace(/\/+$/, '');
  if (!s2Base) {
    return { episodes: [], pageUrl: '', pageHtml: '', antiBotBlocked: false, transientError: false };
  }

  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber >= 1 ? Math.floor(seasonNumber) : 1;
  const cacheKey = `s2:${s2Base}:${series.id}:s${safeSeason}:${lang}`;
  if (!forceRefresh) {
    const cached = source2EpisodeCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached;
    }
  }

  let transientError = false;

  const loadSeasonUrl = async (pageUrl: string) => {
    const res = await fetchWithTimeout(
      pageUrl,
      { headers: pickStealthHeaders(botSeed, `${s2Base}/`) },
      6500
    );
    const html = await res.text();
    if (detectAntiBotChallenge(res.status, html)) {
      markSourceAntiBot('source2', res.status);
      return { episodes: [], pageUrl, pageHtml: '', antiBotBlocked: true };
    }
    if (!res.ok) {
      if (isNonMissHttpStatus(res.status)) transientError = true;
      return null;
    }

    let episodes = Source2Parser.parseEpisodes(html, pageUrl);
    let combinedHtml = html;
    if (episodes.length === 0) {
      const scriptSrcMatch = html.match(
        /<script\b[^>]*\bsrc=["']([^"']*episodes[^"']*\.js[^"']*)["']/i
      );
      const scriptJsUrl = scriptSrcMatch?.[1]
        ? normalizeCandidateUrl(scriptSrcMatch[1], pageUrl)
        : null;
      const defaultJsUrl = `${pageUrl.replace(/\/+$/, '')}/episodes.js`;
      const epJsCandidates = Array.from(
        new Set([scriptJsUrl, defaultJsUrl].filter((u): u is string => Boolean(u)))
      );

      for (const epJsUrl of epJsCandidates) {
        try {
          const jsRes = await fetchWithTimeout(
            epJsUrl,
            { headers: pickStealthHeaders(botSeed, pageUrl) },
            5500
          );
          const jsText = await jsRes.text();
          if (detectAntiBotChallenge(jsRes.status, jsText)) {
            markSourceAntiBot('source2', jsRes.status);
            return { episodes: [], pageUrl, pageHtml: '', antiBotBlocked: true };
          }
          if (!jsRes.ok) {
            if (isNonMissHttpStatus(jsRes.status)) transientError = true;
            continue;
          }
          combinedHtml = `${html}\n${jsText}`;
          episodes = Source2Parser.parseEpisodes(combinedHtml, pageUrl);
          if (episodes.length > 0) break;
        } catch {
          transientError = true;
        }
      }
    }
    if (episodes.length > 0) {
      return { episodes, pageUrl, pageHtml: combinedHtml, antiBotBlocked: false, transientError: false };
    }
    return null;
  };

  const loadRootUrl = async (rootUrl: string) => {
    const rootRes = await fetchWithTimeout(
      rootUrl,
      { headers: pickStealthHeaders(botSeed, `${s2Base}/`) },
      5500
    );
    const rootHtml = await rootRes.text();
    if (detectAntiBotChallenge(rootRes.status, rootHtml)) {
      markSourceAntiBot('source2', rootRes.status);
      return { episodes: [], pageUrl: rootUrl, pageHtml: '', antiBotBlocked: true };
    }
    if (!rootRes.ok) {
      if (isNonMissHttpStatus(rootRes.status)) transientError = true;
      return null;
    }
    const numberedSeasons = Source2Parser.parseSeasonLinksWithNumbers(rootHtml, rootUrl, lang);
    const matchingSeasonLinks = numberedSeasons
      .filter((s) => s.seasonNumber === safeSeason)
      .map((s) => s.url);
    const fallbackLinks =
      matchingSeasonLinks.length > 0
        ? matchingSeasonLinks
        : safeSeason === 1
        ? Source2Parser.parseSeasonLinks(rootHtml, rootUrl, lang)
        : [];
    for (const sUrl of fallbackLinks.slice(0, 3)) {
      const hit = await loadSeasonUrl(sUrl);
      if (hit?.antiBotBlocked) return hit;
      if (hit && hit.episodes.length > 0) return hit;
    }
    return null;
  };

  for (const pageUrl of buildSource2CandidatePages(series, lang, safeSeason, s2Base)) {
    try {
      const hit = await loadSeasonUrl(pageUrl);
      if (hit?.antiBotBlocked) {
        const blocked = { ...hit, expiresAt: Date.now() + 2 * 60 * 1000 };
        source2EpisodeCache.set(cacheKey, blocked);
        return hit;
      }
      if (hit && hit.episodes.length > 0) {
        try {
          const relPath = new URL(hit.pageUrl).pathname;
          if (safeSeason === 1) {
            if (lang === 'VF') series.source2VfPath = relPath;
            else series.source2VostfrPath = relPath;
          }
        } catch {
          // Ignore URL parse error
        }
        source2EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 10 * 60 * 1000 });
        return hit;
      }
    } catch {
      transientError = true;
    }
  }

  const seriesWithAliases = withKnownAliases(series);
  // Fallback: inspect `/catalogue/<slug>/` root page to discover season links
  for (const cand of buildSlugCandidates(seriesWithAliases).slice(0, 8)) {
    const rootUrl = `${s2Base}/catalogue/${cand}/`;
    try {
      const hit = await loadRootUrl(rootUrl);
      if (hit?.antiBotBlocked) {
        source2EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 2 * 60 * 1000 });
        return hit;
      }
      if (hit && hit.episodes.length > 0) {
        try {
          const relPath = new URL(hit.pageUrl).pathname;
          if (safeSeason === 1) {
            if (lang === 'VF') series.source2VfPath = relPath;
            else series.source2VostfrPath = relPath;
          }
        } catch {
          // Ignore URL parse error
        }
        source2EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 10 * 60 * 1000 });
        return hit;
      }
    } catch {
      transientError = true;
    }
  }

  // Fallback: live search on Source 2 using Latin/Romaji/Japanese variants
  for (const q of buildSearchQueryVariants(seriesWithAliases).slice(0, 5)) {
    const searchRes = await fetchLiveSource2Search(
      q,
      s2Base,
      getSource2ExtraHeaders(s2Base, botSeed)
    ).catch(() => ({
      entries: [] as RawMadaraEntry[],
      antiBotBlocked: false,
      transientError: true,
    }));
    if (searchRes.antiBotBlocked) {
      const blocked = { episodes: [], pageUrl: '', pageHtml: '', antiBotBlocked: true };
      source2EpisodeCache.set(cacheKey, { ...blocked, expiresAt: Date.now() + 2 * 60 * 1000 });
      return blocked;
    }
    if (searchRes.transientError) transientError = true;
    if (searchRes.entries.length > 0) {
      const bestRaw = findBestCatalogMatch(searchRes.entries, seriesWithAliases, { minScore: 25 });
      if (bestRaw?.path) {
        const foundUrl = bestRaw.path.startsWith('http')
          ? bestRaw.path
          : `${s2Base}${bestRaw.path.startsWith('/') ? '' : '/'}${bestRaw.path}`;
        const hit =
          (await loadSeasonUrl(foundUrl).catch(() => null)) ||
          (await loadRootUrl(foundUrl).catch(() => null));
        if (hit?.antiBotBlocked) {
          source2EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 2 * 60 * 1000 });
          return hit;
        }
        if (hit && hit.episodes.length > 0) {
          try {
            const relPath = new URL(hit.pageUrl).pathname;
            if (safeSeason === 1) {
              if (lang === 'VF') series.source2VfPath = relPath;
              else series.source2VostfrPath = relPath;
            }
          } catch {
            // Ignore URL parse error
          }
          source2EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 10 * 60 * 1000 });
          return hit;
        }
      }
    }
  }

  const empty = { episodes: [], pageUrl: '', pageHtml: '', antiBotBlocked: false, transientError };
  if (!transientError) {
    source2EpisodeCache.set(cacheKey, { ...empty, expiresAt: Date.now() + 60 * 1000 });
  }
  return empty;
}

async function resolveFromSource2Live(
  series: AnimeSeries,
  episodeNumber: number,
  lang: LanguageMode,
  preferredHostIndex?: number,
  downloadOnly = false,
  botSeed = 0,
  seasonNumber = 1,
  excludedHostTokens: string[] = [],
  baseUrlOverride?: string
): Promise<LiveResolveResult | null> {
  const s2Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source2')).replace(/\/+$/, '');
  if (!s2Base) return null;
  const excludedSet = new Set(
    excludedHostTokens.map((t) => t.trim().toLowerCase()).filter(Boolean)
  );

  const lookup = await fetchSeriesEpisodesFromSource2(
    series,
    lang,
    false,
    botSeed,
    seasonNumber,
    s2Base
  );
  if (lookup.antiBotBlocked) {
    return {
      remoteMp4Url: null,
      qualityUrls: {},
      availableQualities: [],
      hasDirectDownload: false,
      availableHosts: [],
      playerLabel: '',
      format: 'MP4',
      quality: '720P',
      isLiveSource: false,
      sourceOrigin: 'source2',
      sourceStatus: 'bot_blocked',
    };
  }
  if (lookup.episodes.length === 0) return null;

  const matchedEp = lookup.episodes.find((e) => e.number === episodeNumber);
  if (!matchedEp) return null;

  let targetHtml = lookup.pageHtml;
  let refererUrl = lookup.pageUrl;

  if (matchedEp.linkId && lookup.pageUrl && !lookup.pageHtml.includes('var eps1')) {
    const sep = lookup.pageUrl.includes('?') ? '&' : '?';
    const epQueryUrl = `${lookup.pageUrl}${sep}l=${encodeURIComponent(matchedEp.linkId)}`;
    try {
      const epRes = await fetchWithTimeout(
        epQueryUrl,
        { headers: pickStealthHeaders(botSeed, lookup.pageUrl) },
        6500
      );
      if (epRes.ok) {
        targetHtml = await epRes.text();
        refererUrl = epRes.url || epQueryUrl;
      }
    } catch {
      // Keep initial page HTML
    }
  }

  const players = Source2Parser.parsePlayers(targetHtml, refererUrl);
  const availableHosts: HostOptionSummary[] = players
    .filter((p) => !isIgnoredVideoHost(p.label))
    .map((p) => ({ index: p.index, label: p.label, source: 'source2' as const }));

  const candidateEmbeds = Source2Parser.extractEpisodeEmbeds(targetHtml, episodeNumber, refererUrl).filter(
    (u) => !isIgnoredVideoHost(u)
  );
  if (
    matchedEp.url &&
    isSafePublicHttpUrl(matchedEp.url) &&
    !isIgnoredVideoHost(matchedEp.url) &&
    !candidateEmbeds.includes(matchedEp.url)
  ) {
    candidateEmbeds.unshift(matchedEp.url);
  }

  const directMedia = extractDirectMediaUrlsFromHtml(targetHtml).filter(
    (m) => !isIgnoredVideoHost(m.url)
  );
  const directHls = directMedia.find((m) => m.format === 'HLS');
  if (directHls && candidateEmbeds.length === 0) {
    const s2Variants = Source2Parser.extractQualitiesFromHls(directHls.url);
    const expanded = await expandStreamQualities(
      { format: 'HLS', options: s2Variants },
      refererUrl
    );
    const topOpt = expanded.options[0];
    const probed =
      downloadOnly && topOpt ? await probeVideoMetadata(topOpt.url, refererUrl) : null;
    const nativeHeight =
      probed?.height || (topOpt ? qualityLabelToHeight(topOpt.quality) : 0) || undefined;
    const qualityUrls: Record<string, string> = {};
    for (const opt of expanded.options) {
      if (opt.quality !== 'AUTO') qualityUrls[opt.quality] = opt.url;
    }
    const availableQualities = buildDownloadQualityChoices(expanded.options, nativeHeight);
    return {
      remoteMp4Url: topOpt?.url || directHls.url,
      qualityUrls,
      availableQualities,
      nativeHeight,
      durationSec: probed?.durationSec,
      referer: refererUrl,
      hasDirectDownload: true,
      availableHosts,
      selectedHostIndex: availableHosts[0]?.index ?? 0,
      fallbackHostIndices: [],
      playerLabel: availableHosts[0]?.label || 'Lecteur HD',
      format: 'HLS',
      quality: probed?.label || (topOpt?.quality !== 'AUTO' ? topOpt.quality : 'HD'),
      isLiveSource: true,
      sourceOrigin: 'source2',
      sourceStatus: 'live_mp4',
    };
  }

  if (candidateEmbeds.length === 0) return null;

  const indexedS2Candidates = candidateEmbeds
    .map((url, originalIndex) => ({ url, originalIndex }))
    .filter((item) => {
      if (isIgnoredVideoHost(item.url)) return false;
      if (downloadOnly && excludedSet.size > 0) {
        const mappedLabel =
          availableHosts.find((h) => h.index === item.originalIndex)?.label ||
          availableHosts[item.originalIndex]?.label;
        if (
          isHostExcludedForEpisode(item.url, excludedSet) ||
          isHostExcludedForEpisode(mappedLabel, excludedSet)
        ) {
          return false;
        }
      }
      return true;
    });

  let orderedS2Candidates = indexedS2Candidates;
  if (downloadOnly && indexedS2Candidates.length > 1) {
    const prioritizedUrls = prioritizeDownloadEmbedUrls(indexedS2Candidates.map((c) => c.url));
    const rankByUrl = new Map<string, number>();
    prioritizedUrls.forEach((u, idx) => {
      if (!rankByUrl.has(u)) rankByUrl.set(u, idx);
    });
    orderedS2Candidates = [...indexedS2Candidates].sort(
      (a, b) =>
        (rankByUrl.get(a.url) ?? 999) - (rankByUrl.get(b.url) ?? 999) ||
        a.originalIndex - b.originalIndex
    );
  }

  const embedsToProbe = orderedS2Candidates.slice(
    0,
    downloadOnly ? (excludedSet.size > 0 ? 12 : 8) : 5
  );

  const probeS2Candidate = async (
    cand: { url: string; originalIndex: number },
    cIdx: number
  ) => {
    try {
      const probe = await extractStreamFromEmbedPage(cand.url, refererUrl, botSeed + cIdx);
      if (probe.dead || isIgnoredVideoHost(probe.finalUrl)) return null;
      if (probe.stream && probe.stream.options.length > 0) {
        let options = probe.stream.options;
        if (probe.stream.format === 'HLS' && options.length === 1) {
          const s2Opts = Source2Parser.extractQualitiesFromHls(options[0].url);
          if (s2Opts.length > 1) options = s2Opts;
        }
        const topOpt = options[0];
        const shouldProbeMeta =
          downloadOnly &&
          (probe.stream.format !== 'HLS' || topOpt.quality === 'AUTO');
        const probed = shouldProbeMeta
          ? await probeVideoMetadata(topOpt.url, probe.finalUrl)
          : null;
        if (downloadOnly && probe.stream.format !== 'HLS' && !probed) {
          const byteCheck = await probeRemoteVideoStream(topOpt.url, probe.finalUrl, 4500);
          if (!byteCheck.ok) {
            return null;
          }
        }
        const nativeHeight =
          probed?.height || qualityLabelToHeight(topOpt.quality) || undefined;
        const topTag =
          probed?.label || (topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
        const qualityUrls: Record<string, string> = {};
        for (const opt of options) {
          if (opt.quality !== 'AUTO' && opt.quality !== 'HD') {
            qualityUrls[opt.quality] = opt.url;
          }
        }
        return {
          originalIndex: cand.originalIndex,
          format: probe.stream.format,
          isPreferred: cand.originalIndex === preferredHostIndex,
          isPlaceholder: false,
          qualitiesCount: options.length,
          maxQualityTag: topTag,
          nativeHeight,
          durationSec: probed?.durationSec,
          options,
          qualityUrls,
          referer: probe.finalUrl,
          embedUrl: isStableIframeUrl(cand.url)
            ? cand.url
            : isStableIframeUrl(probe.finalUrl)
            ? probe.finalUrl
            : undefined,
        };
      }
    } catch {
      // Ignore probe failure
    }
    if (
      isSafePublicHttpUrl(cand.url) &&
      cand.url.startsWith('https://') &&
      !isIgnoredVideoHost(cand.url)
    ) {
      return {
        originalIndex: cand.originalIndex,
        format: 'EMBED' as const,
        isPreferred: cand.originalIndex === preferredHostIndex,
        isPlaceholder: false,
        qualitiesCount: 0,
        maxQualityTag: 'HD',
        embedUrl: cand.url,
      };
    }
    return null;
  };

  type S2ProbeItem = Awaited<ReturnType<typeof probeS2Candidate>>;
  let probeResults: S2ProbeItem[] = [];
  const preferredS2Cand =
    !downloadOnly && preferredHostIndex !== undefined
      ? embedsToProbe.find((c) => c.originalIndex === preferredHostIndex)
      : undefined;

  if (preferredS2Cand) {
    const fastHit = await probeS2Candidate(preferredS2Cand, 0);
    if (fastHit) {
      const placeholderSiblings: S2ProbeItem[] = embedsToProbe
        .filter((c) => c.originalIndex !== fastHit.originalIndex)
        .map((c) => ({
          originalIndex: c.originalIndex,
          format: 'EMBED' as const,
          isPreferred: false,
          isPlaceholder: true,
          qualitiesCount: 0,
          maxQualityTag: 'HD',
          embedUrl: c.url,
        }));
      probeResults = [fastHit, ...placeholderSiblings];
    } else {
      const rest = embedsToProbe.filter(
        (c) => c.originalIndex !== preferredS2Cand.originalIndex
      );
      const restResults = await Promise.all(
        rest.map((cand, cIdx) => probeS2Candidate(cand, cIdx + 1))
      );
      probeResults = [fastHit, ...restResults];
    }
  } else {
    probeResults = await Promise.all(
      embedsToProbe.map((cand, cIdx) => probeS2Candidate(cand, cIdx))
    );
  }

  const valid = probeResults.filter((x): x is NonNullable<typeof x> => x !== null);
  const nowIso = new Date().toISOString();
  const s2WorkingIframes: StoredIframeMirror[] = mergeStoredIframeMirrors(
    undefined,
    valid
      .filter((v) => !v.isPlaceholder && v.embedUrl && isStableIframeUrl(v.embedUrl))
      .map((v) => ({
        url: v.embedUrl!,
        playerLabel:
          availableHosts.find((h) => h.index === v.originalIndex)?.label ||
          availableHosts[v.originalIndex]?.label ||
          'Lecteur HD',
        hostIndex: v.originalIndex,
        format: v.format,
        quality: v.maxQualityTag || 'HD',
        source: 'source2' as const,
        lastWorkedAt: nowIso,
      }))
  );

  const dlPick = downloadOnly
    ? selectDownloadableCandidate(
        valid
          .filter((v) => v.format !== 'EMBED' && 'options' in v && v.options)
          .map((v) => ({
            originalIndex: v.originalIndex,
            label:
              availableHosts.find((h) => h.index === v.originalIndex)?.label ||
              availableHosts[v.originalIndex]?.label ||
              'Lecteur HD',
            source: 'source2' as const,
            format: v.format,
            url: 'options' in v && v.options ? v.options[0]?.url : undefined,
            quality: v.maxQualityTag,
            nativeHeight: v.nativeHeight,
            qualitiesCount: v.qualitiesCount,
            isPreferred: v.isPreferred,
          }))
      )
    : null;
  const mediaWinner = downloadOnly
    ? valid.find((v) => v.originalIndex === dlPick?.originalIndex) || null
    : selectBestParallelCandidate(valid.filter((v) => v.format !== 'EMBED' && 'options' in v));

  if (mediaWinner && 'options' in mediaWinner && mediaWinner.options) {
    return {
      remoteMp4Url: mediaWinner.options[0].url,
      qualityUrls: mediaWinner.qualityUrls || {},
      availableQualities: buildDownloadQualityChoices(
        mediaWinner.options,
        mediaWinner.nativeHeight
      ),
      nativeHeight: mediaWinner.nativeHeight,
      durationSec: mediaWinner.durationSec,
      embedUrl: mediaWinner.embedUrl,
      workingIframes: s2WorkingIframes.length > 0 ? s2WorkingIframes : undefined,
      referer: mediaWinner.referer,
      hasDirectDownload: true,
      availableHosts,
      selectedHostIndex: mediaWinner.originalIndex,
      fallbackHostIndices: valid
        .filter((v) => v.originalIndex !== mediaWinner.originalIndex)
        .map((v) => v.originalIndex),
      playerLabel:
        availableHosts.find((h) => h.index === mediaWinner.originalIndex)?.label ||
        availableHosts[mediaWinner.originalIndex]?.label ||
        'Lecteur HD',
      format: mediaWinner.format,
      quality: mediaWinner.maxQualityTag,
      isLiveSource: true,
      sourceOrigin: 'source2',
      sourceStatus: 'live_mp4',
    };
  }

  for (const item of valid) {
    if (!item.isPlaceholder && item.format === 'EMBED' && 'embedUrl' in item && item.embedUrl) {
      const hostLbl =
        availableHosts.find((h) => h.index === item.originalIndex)?.label ||
        availableHosts[item.originalIndex]?.label ||
        'Lecteur HD';
      memoryStore.saveWatchOnlyHostForEpisode({
        animeId: series.id,
        seasonNumber,
        lang,
        episodeNumber,
        playerLabel: hostLbl,
        embedUrl: item.embedUrl,
      });
    }
  }

  const embedWinner = downloadOnly
    ? undefined
    : valid.find((v) => v.format === 'EMBED' && 'embedUrl' in v);
  if (embedWinner && 'embedUrl' in embedWinner && embedWinner.embedUrl) {
    return {
      remoteMp4Url: null,
      qualityUrls: {},
      availableQualities: [],
      embedUrl: embedWinner.embedUrl,
      workingIframes: s2WorkingIframes.length > 0 ? s2WorkingIframes : undefined,
      referer: refererUrl,
      hasDirectDownload: false,
      availableHosts,
      selectedHostIndex: embedWinner.originalIndex,
      fallbackHostIndices: valid
        .filter((v) => v.originalIndex !== embedWinner.originalIndex)
        .map((v) => v.originalIndex),
      playerLabel:
        availableHosts.find((h) => h.index === embedWinner.originalIndex)?.label ||
        availableHosts[embedWinner.originalIndex]?.label ||
        'Lecteur HD',
      format: 'EMBED',
      quality: 'HD',
      isLiveSource: true,
      sourceOrigin: 'source2',
      sourceStatus: 'live_embed',
    };
  }

  return null;
}

interface MergedHostMapEntry {
  unifiedIndex: number;
  source: 'source1' | 'source2' | 'source3';
  originalIndex: number;
  label: string;
}

const mergedHostsCache = new Map<
  string,
  { expiresAt: number; entries: MergedHostMapEntry[] }
>();

function hydrateSeriesPathsFromMemory(series: AnimeSeries): void {
  const ov = findMatchingOverrideForSeries(series, memoryStore.getOverrides());
  if (ov) {
    if (ov.source1VfPath) series.vfPath = ov.source1VfPath;
    if (ov.source1VostfrPath) series.vostfrPath = ov.source1VostfrPath;
    if (ov.source2VfPath) series.source2VfPath = ov.source2VfPath;
    if (ov.source2VostfrPath) series.source2VostfrPath = ov.source2VostfrPath;
    if (ov.source3VfPath) series.source3VfPath = ov.source3VfPath;
    if (ov.source3VostfrPath) series.source3VostfrPath = ov.source3VostfrPath;
  }
  const cached = memoryStore.getAvailability(series.id, undefined, getDynamicSourcesFingerprint());
  if (!cached) return;
  if (cached.vfPath && !series.vfPath) series.vfPath = cached.vfPath;
  if (cached.vostfrPath && !series.vostfrPath) series.vostfrPath = cached.vostfrPath;
  if (cached.source2VfPath && !series.source2VfPath) series.source2VfPath = cached.source2VfPath;
  if (cached.source2VostfrPath && !series.source2VostfrPath) {
    series.source2VostfrPath = cached.source2VostfrPath;
  }
  if (cached.source3VfPath && !series.source3VfPath) series.source3VfPath = cached.source3VfPath;
  if (cached.source3VostfrPath && !series.source3VostfrPath) {
    series.source3VostfrPath = cached.source3VostfrPath;
  }
}

async function fetchSeriesEpisodesFromSource3(
  series: AnimeSeries,
  lang: LanguageMode,
  forceRefresh = false,
  botSeed = 0,
  seasonNumber = 1,
  baseUrlOverride?: string
): Promise<{
  episodes: Source3EpisodeOption[];
  allEpisodes: Source3EpisodeOption[];
  pageUrl: string;
  pageHtml: string;
  antiBotBlocked: boolean;
  transientError?: boolean;
}> {
  const s3Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source3')).replace(/\/+$/, '');
  if (!s3Base) {
    return {
      episodes: [],
      allEpisodes: [],
      pageUrl: '',
      pageHtml: '',
      antiBotBlocked: false,
      transientError: false,
    };
  }

  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber >= 1 ? Math.floor(seasonNumber) : 1;
  const cacheKey = `s3:${s3Base}:${series.id}:s${safeSeason}:${lang}`;
  if (!forceRefresh) {
    const cached = source3EpisodeCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached;
    }
  }

  let transientError = false;

  const filterSeasonEpisodes = (allEps: Source3EpisodeOption[]): Source3EpisodeOption[] => {
    const exact = allEps.filter((e) => (e.seasonNumber || 1) === safeSeason);
    if (exact.length > 0) return exact;
    if (safeSeason === 1 && allEps.every((e) => !e.seasonNumber || e.seasonNumber === 1)) {
      return allEps;
    }
    return [];
  };

  const tryAnimePage = async (pageUrl: string) => {
    const res = await fetchWithTimeout(
      pageUrl,
      { headers: pickStealthHeaders(botSeed, `${s3Base}/`) },
      6500
    );
    const html = await res.text();
    if (detectAntiBotChallenge(res.status, html)) {
      markSourceAntiBot('source3', res.status);
      return {
        episodes: [],
        allEpisodes: [],
        pageUrl,
        pageHtml: '',
        antiBotBlocked: true,
        transientError: false,
      };
    }
    if (!res.ok) {
      if (isNonMissHttpStatus(res.status)) transientError = true;
      return null;
    }

    const finalUrl = res.url || pageUrl;
    const allEpisodes = Source3Parser.parseEpisodes(html, finalUrl);
    if (allEpisodes.length > 0) {
      try {
        const relPath = new URL(finalUrl).pathname;
        if (lang === 'VF') series.source3VfPath = relPath;
        else series.source3VostfrPath = relPath;
      } catch {
        // ignore URL parse error
      }
      return {
        episodes: filterSeasonEpisodes(allEpisodes),
        allEpisodes,
        pageUrl: finalUrl,
        pageHtml: html,
        antiBotBlocked: false,
        transientError: false,
      };
    }
    return null;
  };

  const candidateUrls: string[] = [];
  const addCand = (u: string) => {
    if (u && isSafePublicHttpUrl(u) && !candidateUrls.includes(u)) candidateUrls.push(u);
  };

  const storedPath = lang === 'VF' ? series.source3VfPath : series.source3VostfrPath;
  const altStored = series.source3VfPath || series.source3VostfrPath;
  for (const p of [storedPath, altStored]) {
    if (p) {
      addCand(p.startsWith('http') ? p : `${s3Base}${p.startsWith('/') ? '' : '/'}${p}`);
    }
  }
  const seriesWithAliases = withKnownAliases(series);
  for (const cand of buildSlugCandidates(seriesWithAliases).slice(0, 8)) {
    addCand(`${s3Base}/anime/${cand}/`);
    addCand(`${s3Base}/anime/${cand}-${lang === 'VF' ? 'vf' : 'vostfr'}/`);
    addCand(`${s3Base}/animes/${cand}/`);
  }

  for (const candUrl of candidateUrls.slice(0, 12)) {
    try {
      const hit = await tryAnimePage(candUrl);
      if (hit?.antiBotBlocked) {
        const blocked = { ...hit, expiresAt: Date.now() + 2 * 60 * 1000 };
        source3EpisodeCache.set(cacheKey, blocked);
        return hit;
      }
      if (hit && hit.allEpisodes.length > 0) {
        source3EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 10 * 60 * 1000 });
        return hit;
      }
    } catch {
      transientError = true;
    }
  }

  // Fallback: Coflix live search (`mdtheme_live_search` / `/recherche/?s=`) with Latin/Romaji/Japanese variants
  for (const q of buildSearchQueryVariants(seriesWithAliases).slice(0, 5)) {
    const searchRes = await fetchLiveSource3Search(q, s3Base, botSeed).catch(() => ({
      entries: [] as RawMadaraEntry[],
      antiBotBlocked: false,
      transientError: true,
    }));
    if (searchRes.antiBotBlocked) {
      const blocked = {
        episodes: [],
        allEpisodes: [],
        pageUrl: '',
        pageHtml: '',
        antiBotBlocked: true,
        transientError: false,
      };
      source3EpisodeCache.set(cacheKey, { ...blocked, expiresAt: Date.now() + 2 * 60 * 1000 });
      return blocked;
    }
    if (searchRes.transientError) transientError = true;
    if (searchRes.entries.length > 0) {
      const best = findBestCatalogMatch(searchRes.entries, seriesWithAliases, { minScore: 25 });
      if (best?.path) {
        const foundUrl = best.path.startsWith('http')
          ? best.path
          : `${s3Base}${best.path.startsWith('/') ? '' : '/'}${best.path}`;
        const hit = await tryAnimePage(foundUrl).catch(() => null);
        if (hit?.antiBotBlocked) {
          source3EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 2 * 60 * 1000 });
          return hit;
        }
        if (hit && hit.allEpisodes.length > 0) {
          source3EpisodeCache.set(cacheKey, { ...hit, expiresAt: Date.now() + 10 * 60 * 1000 });
          return hit;
        }
      }
    }
  }

  const empty = {
    episodes: [],
    allEpisodes: [],
    pageUrl: '',
    pageHtml: '',
    antiBotBlocked: false,
    transientError,
  };
  if (!transientError) {
    source3EpisodeCache.set(cacheKey, { ...empty, expiresAt: Date.now() + 60 * 1000 });
  }
  return empty;
}

async function resolveFromSource3Live(
  series: AnimeSeries,
  episodeNumber: number,
  lang: LanguageMode,
  preferredHostIndex?: number,
  downloadOnly = false,
  botSeed = 0,
  seasonNumber = 1,
  excludedHostTokens: string[] = [],
  baseUrlOverride?: string
): Promise<LiveResolveResult | null> {
  const s3Base = (baseUrlOverride || getEffectivePrimaryUrlForEngine('source3')).replace(/\/+$/, '');
  if (!s3Base) return null;
  const excludedSet = new Set(
    excludedHostTokens.map((t) => t.trim().toLowerCase()).filter(Boolean)
  );

  const lookup = await fetchSeriesEpisodesFromSource3(
    series,
    lang,
    false,
    botSeed,
    seasonNumber,
    s3Base
  );
  if (lookup.antiBotBlocked) {
    return {
      remoteMp4Url: null,
      qualityUrls: {},
      availableQualities: [],
      hasDirectDownload: false,
      availableHosts: [],
      playerLabel: '',
      format: 'MP4',
      quality: '720P',
      isLiveSource: false,
      sourceOrigin: 'source3',
      sourceStatus: 'bot_blocked',
    };
  }

  const matchedEp =
    lookup.episodes.find((e) => e.number === episodeNumber) ||
    lookup.allEpisodes.find(
      (e) => e.number === episodeNumber && (e.seasonNumber || 1) === seasonNumber
    );

  const episodeUrls: string[] = [];
  const pushEpUrl = (u?: string) => {
    if (u && isSafePublicHttpUrl(u) && !episodeUrls.includes(u)) {
      episodeUrls.push(u);
    }
  };
  if (matchedEp?.url) pushEpUrl(matchedEp.url);
  for (const slugCand of buildSlugCandidates(series).slice(0, 3)) {
    const cleanSlug = slugCand.replace(/-(?:vf|vostfr)$/i, '');
    pushEpUrl(`${s3Base}/episode/${cleanSlug}-${seasonNumber}x${episodeNumber}/`);
    pushEpUrl(
      `${s3Base}/episode/${cleanSlug}-${seasonNumber}x${String(episodeNumber).padStart(2, '0')}/`
    );
  }
  if (lookup.pageUrl && episodeUrls.length === 0) {
    pushEpUrl(lookup.pageUrl);
  }

  for (const epUrl of episodeUrls.slice(0, 4)) {
    let epHtml = '';
    let refererUrl = epUrl;
    try {
      const res = await fetchWithTimeout(
        epUrl,
        { headers: pickStealthHeaders(botSeed, lookup.pageUrl || `${s3Base}/`) },
        6500
      );
      const rawHtml = await res.text();
      if (detectAntiBotChallenge(res.status, rawHtml)) {
        markSourceAntiBot('source3', res.status);
        return {
          remoteMp4Url: null,
          qualityUrls: {},
          availableQualities: [],
          hasDirectDownload: false,
          availableHosts: [],
          playerLabel: '',
          format: 'MP4',
          quality: '720P',
          isLiveSource: false,
          sourceOrigin: 'source3',
          sourceStatus: 'bot_blocked',
        };
      }
      if (!res.ok) continue;
      epHtml = rawHtml;
      refererUrl = res.url || epUrl;
    } catch {
      continue;
    }

    const parsedPlayers = Source3Parser.parsePlayers(epHtml, refererUrl);
    const resolveParams = Source3Parser.extractCoflixResolveParams(
      epHtml,
      refererUrl,
      seasonNumber,
      episodeNumber,
      matchedEp?.tmdbId ? Number.parseInt(matchedEp.tmdbId, 10) : series.tmdbId
    );
    const effectiveTmdb = resolveParams.tmdb || matchedEp?.tmdbId;
    const effectiveTid = resolveParams.tid || matchedEp?.tid;

    let apiResolveKey = resolveParams.resolveKey;
    let apiPlayers: ReturnType<typeof Source3Parser.parseCoflixResolveJson>['players'] = [];
    let apiDirectUrls: string[] = [];

    const resolveApiUrl =
      resolveParams.resolveUrl ||
      (effectiveTmdb && effectiveTid
        ? `${s3Base}/wp-json/coflix/v1/resolve?tmdb=${encodeURIComponent(
            effectiveTmdb
          )}&type=${encodeURIComponent(
            resolveParams.type || 'tv'
          )}&season=${seasonNumber}&episode=${episodeNumber}&tid=${encodeURIComponent(
            effectiveTid
          )}&anime=${encodeURIComponent(resolveParams.anime || '1')}`
        : undefined);

    if (resolveApiUrl && isSafePublicHttpUrl(resolveApiUrl)) {
      try {
        const resApi = await fetchWithTimeout(
          resolveApiUrl,
          {
            headers: {
              ...pickStealthHeaders(botSeed, refererUrl),
              Accept: 'application/json, text/plain, */*',
            },
          },
          6000
        );
        if (resApi.ok) {
          const resolveRaw = await resApi.text();
          const parsedApi = Source3Parser.parseCoflixResolveJson(resolveRaw, s3Base);
          if (parsedApi.resolveKey) apiResolveKey = parsedApi.resolveKey;
          apiPlayers = parsedApi.players;
          apiDirectUrls = parsedApi.directUrls;
        }
      } catch {
        // Fallback to HTML players & streams below
      }
    }

    const mergedPlayersRaw = apiPlayers.length > 0 ? apiPlayers : parsedPlayers;
    const availableHosts: HostOptionSummary[] = mergedPlayersRaw
      .filter((p) => !isIgnoredVideoHost(p.label))
      .map((p, idx) => ({
        index: idx,
        label: p.label,
        source: 'source3' as const,
      }));

    interface S3EmbedCandidate {
      url: string;
      originalIndex: number;
      label: string;
    }
    const embedCandidates: S3EmbedCandidate[] = [];
    const seenCandUrls = new Set<string>();
    const addCandidateUrl = (rawUrl: string | undefined, idx: number, lbl: string) => {
      if (!rawUrl || !isSafePublicHttpUrl(rawUrl) || isIgnoredVideoHost(rawUrl)) return;
      if (seenCandUrls.has(rawUrl)) return;
      seenCandUrls.add(rawUrl);
      embedCandidates.push({ url: rawUrl, originalIndex: idx, label: lbl });
    };

    for (const p of mergedPlayersRaw) {
      if (p.url) addCandidateUrl(p.url, p.index, p.label);
    }

    // Resolve `/wp-json/coflix/v1/play?k=...&i=...` slots in parallel when a resolve key exists
    if (apiResolveKey) {
      const playIndices =
        mergedPlayersRaw.length > 0
          ? mergedPlayersRaw
              .filter(
                (p) =>
                  !downloadOnly ||
                  excludedSet.size === 0 ||
                  !isHostExcludedForEpisode(p.label, excludedSet)
              )
              .slice(0, downloadOnly ? 8 : 5)
              .map((p, idx) => ({
                playIdx: p.playerIndex ?? idx,
                origIdx: idx,
                label: p.label,
                key: p.resolveKey || apiResolveKey!,
              }))
          : Array.from({ length: downloadOnly ? 6 : 4 }, (_, idx) => ({
              playIdx: idx,
              origIdx: idx,
              label: `Lecteur ${idx + 1}`,
              key: apiResolveKey!,
            }));

      await Promise.all(
        playIndices.map(async (item, iOffset) => {
          const playUrl = `${s3Base}/wp-json/coflix/v1/play?k=${encodeURIComponent(
            item.key
          )}&i=${item.playIdx}`;
          try {
            const pRes = await fetchWithTimeout(
              playUrl,
              {
                headers: {
                  ...pickStealthHeaders(botSeed + iOffset, refererUrl),
                  Accept: 'application/json, text/plain, */*',
                },
              },
              5500
            );
            if (!pRes.ok) return;
            const pBody = await pRes.text();
            const urls = Source3Parser.parseCoflixPlayJson(pBody, s3Base);
            for (const u of urls) {
              addCandidateUrl(u, item.origIdx, item.label);
            }
          } catch {
            // Ignore failed single play index
          }
        })
      );
    }

    for (const u of apiDirectUrls) {
      addCandidateUrl(u, embedCandidates.length, 'Lecteur Source 3');
    }

    const htmlStreams = Source3Parser.extractStreams(epHtml, refererUrl);
    for (const hs of htmlStreams) {
      addCandidateUrl(hs.url, embedCandidates.length, hs.label);
    }

    if (availableHosts.length === 0 && embedCandidates.length > 0) {
      embedCandidates.forEach((c, idx) => {
        availableHosts.push({ index: idx, label: c.label, source: 'source3' });
      });
    }

    const nonExcludedCands = embedCandidates.filter((c) => {
      if (isIgnoredVideoHost(c.url) || isIgnoredVideoHost(c.label)) return false;
      if (downloadOnly && excludedSet.size > 0) {
        if (
          isHostExcludedForEpisode(c.url, excludedSet) ||
          isHostExcludedForEpisode(c.label, excludedSet)
        ) {
          return false;
        }
      }
      return true;
    });

    // Check direct MP4/HLS streams first
    const directCandidates = nonExcludedCands.filter(
      (c) => /\.(mp4|m4v|webm|mkv|mov)(\?|$|#)/i.test(c.url) || isHlsStreamUrl(c.url)
    );
    if (directCandidates.length > 0) {
      const pickedDirect = directCandidates[0];
      const isHls = isHlsStreamUrl(pickedDirect.url);
      const expanded = await expandStreamQualities(
        {
          format: isHls ? 'HLS' : 'MP4',
          options: [{ quality: 'AUTO', url: pickedDirect.url }],
        },
        refererUrl
      );
      const topOpt = expanded.options[0];
      const probed = downloadOnly && topOpt ? await probeVideoMetadata(topOpt.url, refererUrl) : null;
      const nativeHeight =
        probed?.height || (topOpt ? qualityLabelToHeight(topOpt.quality) : 0) || undefined;
      const topQuality =
        probed?.label || (topOpt?.quality && topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
      const qualityUrls: Record<string, string> = {};
      for (const opt of expanded.options) {
        if (opt.quality !== 'AUTO') qualityUrls[opt.quality] = opt.url;
      }
      markSourceEpisodeResolved('source3');
      return {
        remoteMp4Url: topOpt?.url || pickedDirect.url,
        qualityUrls,
        availableQualities: buildDownloadQualityChoices(expanded.options, nativeHeight),
        nativeHeight,
        durationSec: probed?.durationSec,
        referer: refererUrl,
        hasDirectDownload: true,
        availableHosts,
        selectedHostIndex: pickedDirect.originalIndex,
        fallbackHostIndices: availableHosts
          .filter((h) => h.index !== pickedDirect.originalIndex)
          .map((h) => h.index),
        playerLabel: pickedDirect.label || 'Lecteur Source 3',
        format: expanded.format,
        quality: topQuality,
        isLiveSource: true,
        sourceOrigin: 'source3',
        sourceStatus: 'live_mp4',
      };
    }

    if (nonExcludedCands.length === 0) continue;

    let orderedCands = nonExcludedCands;
    if (downloadOnly && nonExcludedCands.length > 1) {
      const prioritizedUrls = prioritizeDownloadEmbedUrls(nonExcludedCands.map((c) => c.url));
      const rankByUrl = new Map<string, number>();
      prioritizedUrls.forEach((u, idx) => {
        if (!rankByUrl.has(u)) rankByUrl.set(u, idx);
      });
      orderedCands = [...nonExcludedCands].sort(
        (a, b) =>
          (rankByUrl.get(a.url) ?? 999) - (rankByUrl.get(b.url) ?? 999) ||
          a.originalIndex - b.originalIndex
      );
    }

    const embedsToProbe = orderedCands.slice(
      0,
      downloadOnly ? (excludedSet.size > 0 ? 10 : 8) : 5
    );

    const probeS3Cand = async (cand: S3EmbedCandidate, cIdx: number) => {
      try {
        const probe = await extractStreamFromEmbedPage(cand.url, refererUrl, botSeed + cIdx);
        if (probe.dead || isIgnoredVideoHost(probe.finalUrl)) return null;
        if (probe.stream && probe.stream.options.length > 0) {
          const topOpt = probe.stream.options[0];
          const shouldProbeMeta =
            downloadOnly && (probe.stream.format !== 'HLS' || topOpt.quality === 'AUTO');
          const probed = shouldProbeMeta
            ? await probeVideoMetadata(topOpt.url, probe.finalUrl)
            : null;
          if (downloadOnly && !probed) {
            const ok =
              probe.stream.format === 'HLS'
                ? (await probeHlsStream(topOpt.url, probe.finalUrl, 4500)).ok
                : (await probeRemoteVideoStream(topOpt.url, probe.finalUrl, 4500)).ok;
            if (!ok) return null;
          }
          const nativeHeight =
            probed?.height || qualityLabelToHeight(topOpt.quality) || undefined;
          const topTag =
            probed?.label || (topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
          const qualityUrls: Record<string, string> = {};
          for (const opt of probe.stream.options) {
            if (opt.quality !== 'AUTO' && opt.quality !== 'HD') {
              qualityUrls[opt.quality] = opt.url;
            }
          }
          return {
            originalIndex: cand.originalIndex,
            label: cand.label,
            format: probe.stream.format,
            isPreferred: cand.originalIndex === preferredHostIndex,
            qualitiesCount: probe.stream.options.length,
            maxQualityTag: topTag,
            nativeHeight,
            durationSec: probed?.durationSec,
            options: probe.stream.options,
            qualityUrls,
            referer: probe.finalUrl,
            embedUrl: isStableIframeUrl(cand.url)
              ? cand.url
              : isStableIframeUrl(probe.finalUrl)
              ? probe.finalUrl
              : undefined,
          };
        }
      } catch {
        // Ignore probe failure
      }
      if (
        isSafePublicHttpUrl(cand.url) &&
        cand.url.startsWith('https://') &&
        !isIgnoredVideoHost(cand.url)
      ) {
        return {
          originalIndex: cand.originalIndex,
          label: cand.label,
          format: 'EMBED' as const,
          isPreferred: cand.originalIndex === preferredHostIndex,
          qualitiesCount: 0,
          maxQualityTag: 'HD',
          embedUrl: cand.url,
        };
      }
      return null;
    };

    const probeResults = await Promise.all(embedsToProbe.map((c, idx) => probeS3Cand(c, idx)));
    const valid = probeResults.filter((x): x is NonNullable<typeof x> => x !== null);
    const nowIso = new Date().toISOString();
    const s3WorkingIframes: StoredIframeMirror[] = mergeStoredIframeMirrors(
      undefined,
      valid
        .filter((v) => v.embedUrl && isStableIframeUrl(v.embedUrl))
        .map((v) => ({
          url: v.embedUrl!,
          playerLabel: v.label || 'Lecteur Source 3',
          hostIndex: v.originalIndex,
          format: v.format,
          quality: v.maxQualityTag || 'HD',
          source: 'source3' as const,
          lastWorkedAt: nowIso,
        }))
    );

    const dlPick = downloadOnly
      ? selectDownloadableCandidate(
          valid
            .filter((v) => v.format !== 'EMBED' && 'options' in v && v.options)
            .map((v) => ({
              originalIndex: v.originalIndex,
              label: v.label,
              source: 'source3' as const,
              format: v.format,
              url: 'options' in v && v.options ? v.options[0]?.url : undefined,
              quality: v.maxQualityTag,
              nativeHeight: v.nativeHeight,
              qualitiesCount: v.qualitiesCount,
              isPreferred: v.isPreferred,
            }))
        )
      : null;

    const mediaWinner = downloadOnly
      ? valid.find((v) => v.originalIndex === dlPick?.originalIndex) || null
      : selectBestParallelCandidate(valid.filter((v) => v.format !== 'EMBED' && 'options' in v));

    if (mediaWinner && 'options' in mediaWinner && mediaWinner.options) {
      markSourceEpisodeResolved('source3');
      return {
        remoteMp4Url: mediaWinner.options[0].url,
        qualityUrls: mediaWinner.qualityUrls || {},
        availableQualities: buildDownloadQualityChoices(
          mediaWinner.options,
          mediaWinner.nativeHeight
        ),
        nativeHeight: mediaWinner.nativeHeight,
        durationSec: mediaWinner.durationSec,
        embedUrl: mediaWinner.embedUrl,
        workingIframes: s3WorkingIframes.length > 0 ? s3WorkingIframes : undefined,
        referer: mediaWinner.referer,
        hasDirectDownload: true,
        availableHosts,
        selectedHostIndex: mediaWinner.originalIndex,
        fallbackHostIndices: valid
          .filter((v) => v.originalIndex !== mediaWinner.originalIndex)
          .map((v) => v.originalIndex),
        playerLabel: mediaWinner.label || 'Lecteur Source 3',
        format: mediaWinner.format,
        quality: mediaWinner.maxQualityTag,
        isLiveSource: true,
        sourceOrigin: 'source3',
        sourceStatus: 'live_mp4',
      };
    }

    for (const item of valid) {
      if (item.format === 'EMBED' && 'embedUrl' in item && item.embedUrl) {
        memoryStore.saveWatchOnlyHostForEpisode({
          animeId: series.id,
          seasonNumber,
          lang,
          episodeNumber,
          playerLabel: item.label,
          embedUrl: item.embedUrl,
        });
      }
    }

    const embedWinner = downloadOnly
      ? undefined
      : valid.find((v) => v.format === 'EMBED' && 'embedUrl' in v);
    if (embedWinner && 'embedUrl' in embedWinner && embedWinner.embedUrl) {
      markSourceEpisodeResolved('source3');
      return {
        remoteMp4Url: null,
        qualityUrls: {},
        availableQualities: [],
        embedUrl: embedWinner.embedUrl,
        workingIframes: s3WorkingIframes.length > 0 ? s3WorkingIframes : undefined,
        referer: refererUrl,
        hasDirectDownload: false,
        availableHosts,
        selectedHostIndex: embedWinner.originalIndex,
        fallbackHostIndices: valid
          .filter((v) => v.originalIndex !== embedWinner.originalIndex)
          .map((v) => v.originalIndex),
        playerLabel: embedWinner.label || 'Lecteur Source 3',
        format: 'EMBED',
        quality: 'HD',
        isLiveSource: true,
        sourceOrigin: 'source3',
        sourceStatus: 'live_embed',
      };
    }
  }

  return null;
}

async function resolveManualAdminOverride(
  series: AnimeSeries,
  episodeNumber: number,
  lang: LanguageMode,
  downloadOnly = false,
  seasonNumber = 1
): Promise<LiveResolveResult | null> {
  const override = memoryStore.getOverride(series.id);
  if (!override) return null;
  const targetSeason = clampSeasonNumber(seasonNumber);
  const list = lang === 'VF' ? override.vfEpisodes : override.vostfrEpisodes;
  const link = list.find(
    (ep) =>
      clampSeasonNumber(ep.seasonNumber) === targetSeason &&
      ep.episodeNumber === episodeNumber
  );
  if (!link || !isSafePublicHttpUrl(link.url)) return null;

  const rawUrl = link.url.trim();
  const label = link.label || 'Lien Admin';

  if (isHlsStreamUrl(rawUrl)) {
    const expanded = await expandStreamQualities(
      { format: 'HLS', options: [{ quality: 'AUTO', url: rawUrl }] },
      rawUrl
    );
    const qualityUrls: Record<string, string> = {};
    for (const opt of expanded.options) {
      if (opt.quality !== 'AUTO') qualityUrls[opt.quality] = opt.url;
    }
    return {
      remoteMp4Url: expanded.options[0]?.url || rawUrl,
      qualityUrls,
      availableQualities: buildDownloadQualityChoices(expanded.options),
      referer: rawUrl,
      hasDirectDownload: true,
      availableHosts: [{ index: 0, label }],
      selectedHostIndex: 0,
      fallbackHostIndices: [],
      playerLabel: label,
      format: 'HLS',
      quality: expanded.options[0]?.quality !== 'AUTO' ? expanded.options[0].quality : 'HD',
      isLiveSource: true,
      sourceOrigin: 'admin',
      sourceStatus: 'live_mp4',
    };
  }

  const looksLikeDirectVideo = /\.(mp4|m4v|webm|mkv|mov)(\?|$|#)/i.test(rawUrl);
  if (looksLikeDirectVideo) {
    const probed = await probeVideoMetadata(rawUrl, rawUrl).catch(() => null);
    const nativeHeight = probed?.height || 720;
    const topQuality = probed?.label || heightToQualityLabel(0, nativeHeight);
    return {
      remoteMp4Url: rawUrl,
      qualityUrls: { [topQuality]: rawUrl },
      availableQualities: buildDownloadQualityChoices([{ quality: topQuality }], nativeHeight),
      nativeHeight,
      durationSec: probed?.durationSec,
      referer: rawUrl,
      hasDirectDownload: true,
      availableHosts: [{ index: 0, label }],
      selectedHostIndex: 0,
      fallbackHostIndices: [],
      playerLabel: label,
      format: 'MP4',
      quality: topQuality,
      isLiveSource: true,
      sourceOrigin: 'admin',
      sourceStatus: 'live_mp4',
    };
  }

  // Try extracting direct MP4/HLS if admin pasted an embed link
  try {
    const probe = await extractStreamFromEmbedPage(rawUrl, rawUrl);
    if (!probe.dead && probe.stream && probe.stream.options.length > 0) {
      const topOpt = probe.stream.options[0];
      const probed = await probeVideoMetadata(topOpt.url, probe.finalUrl).catch(() => null);
      const nativeHeight = probed?.height || qualityLabelToHeight(topOpt.quality) || undefined;
      const topTag = probed?.label || (topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
      const qualityUrls: Record<string, string> = {};
      for (const opt of probe.stream.options) {
        if (opt.quality !== 'AUTO' && opt.quality !== 'HD') qualityUrls[opt.quality] = opt.url;
      }
      return {
        remoteMp4Url: topOpt.url,
        qualityUrls,
        availableQualities: buildDownloadQualityChoices(probe.stream.options, nativeHeight),
        nativeHeight,
        durationSec: probed?.durationSec,
        referer: probe.finalUrl,
        hasDirectDownload: true,
        availableHosts: [{ index: 0, label }],
        selectedHostIndex: 0,
        fallbackHostIndices: [],
        playerLabel: label,
        format: probe.stream.format,
        quality: topTag,
        isLiveSource: true,
        sourceOrigin: 'admin',
        sourceStatus: 'live_mp4',
      };
    }
  } catch {
    // Fallback to embed or direct video URL
  }

  if (downloadOnly) return null;

  return {
    remoteMp4Url: null,
    qualityUrls: {},
    availableQualities: [],
    embedUrl: rawUrl,
    referer: rawUrl,
    hasDirectDownload: false,
    availableHosts: [{ index: 0, label }],
    selectedHostIndex: 0,
    fallbackHostIndices: [],
    playerLabel: label,
    format: 'EMBED',
    quality: 'HD',
    isLiveSource: true,
    sourceOrigin: 'admin',
    sourceStatus: 'live_embed',
  };
}

async function resolveFromStoredIframes(
  series: AnimeSeries,
  episodeNumber: number,
  lang: LanguageMode,
  preferredHostIndex?: number,
  preferredPlayerLabel?: string,
  downloadOnly = false,
  botSeed = 0,
  seasonNumber = 1,
  excludedHostTokens: string[] = []
): Promise<LiveResolveResult | null> {
  const rawMirrors = memoryStore.getRememberedWorkingIframes(
    series.id,
    lang,
    episodeNumber,
    seasonNumber
  );
  if (rawMirrors.length === 0) return null;

  const excludedSet = new Set(
    excludedHostTokens.map((t) => t.trim().toLowerCase()).filter(Boolean)
  );
  const eligible = rawMirrors.filter((m) => {
    if (!isStableIframeUrl(m.url) || isIgnoredVideoHost(m.url) || isIgnoredVideoHost(m.playerLabel)) {
      return false;
    }
    if (
      downloadOnly &&
      excludedSet.size > 0 &&
      (isHostExcludedForEpisode(m.url, excludedSet) ||
        isHostExcludedForEpisode(m.playerLabel, excludedSet))
    ) {
      return false;
    }
    return true;
  });
  if (eligible.length === 0) return null;

  const availableHosts: HostOptionSummary[] = eligible.map((m, idx) => ({
    index: idx,
    label: m.playerLabel || `Lecteur ${idx + 1}`,
    source: m.source,
  }));

  let orderedIndices = eligible.map((_, idx) => idx);
  if (downloadOnly && eligible.length > 1) {
    const prioritizedUrls = prioritizeDownloadEmbedUrls(eligible.map((m) => m.url));
    const rankByUrl = new Map<string, number>();
    prioritizedUrls.forEach((u, rIdx) => {
      if (!rankByUrl.has(u)) rankByUrl.set(u, rIdx);
    });
    orderedIndices = [...orderedIndices].sort(
      (a, b) => (rankByUrl.get(eligible[a].url) ?? 999) - (rankByUrl.get(eligible[b].url) ?? 999) || a - b
    );
  } else if (preferredHostIndex !== undefined && preferredHostIndex >= 0 && preferredHostIndex < eligible.length) {
    orderedIndices = [preferredHostIndex, ...orderedIndices.filter((i) => i !== preferredHostIndex)];
  } else if (preferredPlayerLabel) {
    const targetLbl = preferredPlayerLabel.trim().toLowerCase();
    orderedIndices = [...orderedIndices].sort((a, b) => {
      const matchA = eligible[a].playerLabel.trim().toLowerCase() === targetLbl ? 0 : 1;
      const matchB = eligible[b].playerLabel.trim().toLowerCase() === targetLbl ? 0 : 1;
      return matchA - matchB || a - b;
    });
  }

  const targets = orderedIndices.slice(0, downloadOnly ? 8 : 6);
  const probeStoredMirror = async (mirrorIdx: number, offset: number) => {
    const m = eligible[mirrorIdx];
    const isPref =
      preferredHostIndex !== undefined
        ? mirrorIdx === preferredHostIndex
        : Boolean(
            preferredPlayerLabel &&
              m.playerLabel.trim().toLowerCase() === preferredPlayerLabel.trim().toLowerCase()
          );

    const myTvHit = await tryExtractMyTvStream(m.url, downloadOnly, botSeed + offset);
    if (myTvHit) {
      return {
        originalIndex: mirrorIdx,
        mirror: m,
        format: 'MP4' as const,
        isPreferred: isPref,
        qualitiesCount: myTvHit.options.length,
        maxQualityTag: myTvHit.topTag,
        nativeHeight: myTvHit.nativeHeight,
        durationSec: myTvHit.durationSec,
        options: myTvHit.options,
        qualityUrls: myTvHit.qualityUrls,
        referer: m.url,
        embedUrl: m.url,
      };
    }

    try {
      const probe = await extractStreamFromEmbedPage(m.url, m.url, botSeed + offset);
      if (probe.dead || isIgnoredVideoHost(probe.finalUrl)) {
        return null;
      }
      if (probe.stream && probe.stream.options.length > 0) {
        const topOpt = probe.stream.options[0];
        const shouldProbeMeta =
          downloadOnly && (probe.stream.format !== 'HLS' || topOpt.quality === 'AUTO');
        const probed = shouldProbeMeta
          ? await probeVideoMetadata(topOpt.url, probe.finalUrl)
          : null;
        if (downloadOnly && !probed) {
          const ok =
            probe.stream.format === 'HLS'
              ? (await probeHlsStream(topOpt.url, probe.finalUrl, 4500)).ok
              : (await probeRemoteVideoStream(topOpt.url, probe.finalUrl, 4500)).ok;
          if (!ok) return null;
        }
        const nativeHeight =
          probed?.height || qualityLabelToHeight(topOpt.quality) || undefined;
        const topTag =
          probed?.label || (topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD');
        const normalizedOptions = probe.stream.options.map((qOpt, idx) => ({
          quality:
            idx === 0 && (qOpt.quality === 'AUTO' || qOpt.quality === 'HD')
              ? topTag
              : qOpt.quality,
          url: qOpt.url,
        }));
        const qualityUrls: Record<string, string> = {};
        for (const qOpt of normalizedOptions) {
          if (qOpt.quality !== 'AUTO' && qOpt.quality !== 'HD') {
            qualityUrls[qOpt.quality] = qOpt.url;
          }
        }
        return {
          originalIndex: mirrorIdx,
          mirror: m,
          format: probe.stream.format,
          isPreferred: isPref,
          qualitiesCount: normalizedOptions.length,
          maxQualityTag: topTag,
          nativeHeight,
          durationSec: probed?.durationSec,
          options: normalizedOptions,
          qualityUrls,
          referer: probe.finalUrl,
          embedUrl: m.url,
        };
      }
    } catch {
      // Host may still play smoothly inside visitor browser iframe
    }

    return {
      originalIndex: mirrorIdx,
      mirror: m,
      format: 'EMBED' as const,
      isPreferred: isPref,
      qualitiesCount: 0,
      maxQualityTag: m.quality || 'HD',
      embedUrl: m.url,
    };
  };

  const results = await Promise.all(targets.map((mIdx, offset) => probeStoredMirror(mIdx, offset)));
  const valid = results.filter((x): x is NonNullable<typeof x> => x !== null);
  if (valid.length === 0) return null;

  const dlPick = downloadOnly
    ? selectDownloadableCandidate(
        valid
          .filter((v) => v.format !== 'EMBED' && 'options' in v && v.options)
          .map((v) => ({
            originalIndex: v.originalIndex,
            label: v.mirror.playerLabel,
            source: v.mirror.source || 'source1',
            format: v.format,
            url: 'options' in v && v.options ? v.options[0]?.url : undefined,
            quality: v.maxQualityTag,
            nativeHeight: v.nativeHeight,
            qualitiesCount: v.qualitiesCount,
            isPreferred: v.isPreferred,
          }))
      )
    : null;

  const mediaWinner = downloadOnly
    ? valid.find((v) => v.originalIndex === dlPick?.originalIndex) || null
    : selectBestParallelCandidate(valid.filter((v) => v.format !== 'EMBED' && 'options' in v));

  if (mediaWinner && 'options' in mediaWinner && mediaWinner.options) {
    return {
      remoteMp4Url: mediaWinner.options[0].url,
      qualityUrls: mediaWinner.qualityUrls || {},
      availableQualities: buildDownloadQualityChoices(
        mediaWinner.options,
        mediaWinner.nativeHeight
      ),
      nativeHeight: mediaWinner.nativeHeight,
      durationSec: mediaWinner.durationSec,
      embedUrl: mediaWinner.embedUrl,
      workingIframes: eligible,
      referer: mediaWinner.referer,
      hasDirectDownload: true,
      availableHosts,
      selectedHostIndex: mediaWinner.originalIndex,
      fallbackHostIndices: valid
        .filter((v) => v.originalIndex !== mediaWinner.originalIndex)
        .map((v) => v.originalIndex),
      playerLabel: mediaWinner.mirror.playerLabel || 'Lecteur HD',
      format: mediaWinner.format,
      quality: mediaWinner.maxQualityTag || 'HD',
      isLiveSource: true,
      sourceOrigin: mediaWinner.mirror.source || 'source1',
      sourceStatus: 'live_mp4',
    };
  }

  if (downloadOnly) {
    return null;
  }

  const embedWinner =
    valid.find((v) => v.isPreferred && v.format === 'EMBED') ||
    valid.find((v) => v.format === 'EMBED');
  if (embedWinner?.embedUrl) {
    return {
      remoteMp4Url: null,
      qualityUrls: {},
      availableQualities: [],
      embedUrl: embedWinner.embedUrl,
      workingIframes: eligible,
      referer: embedWinner.embedUrl,
      hasDirectDownload: false,
      availableHosts,
      selectedHostIndex: embedWinner.originalIndex,
      fallbackHostIndices: valid
        .filter((v) => v.originalIndex !== embedWinner.originalIndex)
        .map((v) => v.originalIndex),
      playerLabel: embedWinner.mirror.playerLabel || 'Lecteur HD',
      format: 'EMBED',
      quality: embedWinner.mirror.quality || 'HD',
      isLiveSource: true,
      sourceOrigin: embedWinner.mirror.source || 'source1',
      sourceStatus: 'live_embed',
    };
  }

  return null;
}

async function resolveFromConfiguredSources(
  series: AnimeSeries,
  episodeNumber: number,
  lang: LanguageMode,
  preferredHostIndex?: number,
  preferredPlayerLabel?: string,
  downloadOnly = false,
  botSeed = 0,
  seasonNumber = 1,
  preferredSource?: 'source1' | 'source2' | 'source3',
  excludedHostTokens: string[] = []
): Promise<LiveResolveResult> {
  const safeSeason = Number.isFinite(seasonNumber) && seasonNumber >= 1 ? Math.floor(seasonNumber) : 1;
  const scopedSeries = scopeSeriesToSeason(series, safeSeason);
  const adminHit = await resolveManualAdminOverride(
    scopedSeries,
    episodeNumber,
    lang,
    downloadOnly,
    safeSeason
  );
  if (adminHit) {
    return adminHit;
  }

  hydrateSeriesPathsFromMemory(scopedSeries);
  const hostMapKey = `${series.id}:s${safeSeason}:${lang}:${episodeNumber}`;
  const streamCacheKey = `${hostMapKey}:${downloadOnly ? 'dl' : 'play'}`;

  const sourceCfg = memoryStore.getSourceConfig();
  const storedMode = sourceCfg.storedIframesMode || 'fallback';
  const allActiveSlots = getActiveSourceSlots();
  const dedupedSlots = getDeduplicatedActiveSlots();

  const tagSlotResult = (
    res: LiveResolveResult | null,
    slotKey: 'source1' | 'source2' | 'source3'
  ): LiveResolveResult | null => {
    if (!res) return null;
    const isSpecialOrigin = res.sourceOrigin === 'demo' || res.sourceOrigin === 'admin';
    return {
      ...res,
      sourceOrigin: isSpecialOrigin ? res.sourceOrigin : slotKey,
      availableHosts: res.availableHosts.map((h) => ({
        ...h,
        source: isSpecialOrigin ? h.source : slotKey,
      })),
    };
  };

  const runSlotLive = async (
    slot: EffectiveSourceSlot,
    hostIdxOverride?: number,
    playerLabelOverride?: string
  ): Promise<LiveResolveResult | null> => {
    let raw: LiveResolveResult | null = null;
    if (slot.effectiveEngine === 'source1') {
      raw = await resolveFromSource1Live(
        scopedSeries,
        episodeNumber,
        lang,
        hostIdxOverride,
        playerLabelOverride,
        downloadOnly,
        botSeed,
        safeSeason,
        excludedHostTokens,
        slot.baseUrl
      );
    } else if (slot.effectiveEngine === 'source2') {
      raw = await resolveFromSource2Live(
        scopedSeries,
        episodeNumber,
        lang,
        hostIdxOverride,
        downloadOnly,
        botSeed,
        safeSeason,
        excludedHostTokens,
        slot.baseUrl
      );
    } else {
      raw = await resolveFromSource3Live(
        scopedSeries,
        episodeNumber,
        lang,
        hostIdxOverride,
        downloadOnly,
        botSeed,
        safeSeason,
        excludedHostTokens,
        slot.baseUrl
      );
    }
    return tagSlotResult(raw, slot.slotKey);
  };

  // Instant return from short-TTL resolved stream cache when not switching hosts explicitly
  if (preferredHostIndex === undefined && !downloadOnly && excludedHostTokens.length === 0) {
    const cachedStream = resolvedEpisodeStreamCache.get(streamCacheKey);
    if (
      cachedStream &&
      Date.now() < cachedStream.expiresAt &&
      (cachedStream.result.sourceStatus === 'live_mp4' ||
        cachedStream.result.sourceStatus === 'live_embed')
    ) {
      return cachedStream.result;
    }
  }

  // Autonomous-first mode ("100% Autonome d'abord"): resolve directly from stored Supabase iframes
  if (storedMode === 'prefer') {
    const preferHostIdx = dedupedSlots.length === 0 ? preferredHostIndex : undefined;
    const storedFirst = await resolveFromStoredIframes(
      scopedSeries,
      episodeNumber,
      lang,
      preferHostIdx,
      preferredPlayerLabel,
      downloadOnly,
      botSeed,
      safeSeason,
      excludedHostTokens
    );
    if (
      storedFirst &&
      (storedFirst.sourceStatus === 'live_mp4' ||
        (!downloadOnly && storedFirst.sourceStatus === 'live_embed'))
    ) {
      if (!downloadOnly && preferredHostIndex === undefined) {
        resolvedEpisodeStreamCache.set(streamCacheKey, {
          expiresAt: Date.now() + RESOLVED_STREAM_CACHE_TTL_MS,
          result: storedFirst,
        });
      }
      return storedFirst;
    }
  }

  // If caller explicitly selected a unified host index (fallback or user switch), route to its exact slot
  if (preferredHostIndex !== undefined) {
    const cachedMap = mergedHostsCache.get(hostMapKey);
    if (cachedMap && Date.now() < cachedMap.expiresAt) {
      const target = cachedMap.entries.find((e) => e.unifiedIndex === preferredHostIndex);
      if (
        target &&
        !(
          downloadOnly &&
          excludedHostTokens.length > 0 &&
          isHostExcludedForEpisode(target.label, excludedHostTokens)
        )
      ) {
        const matchedSlot =
          allActiveSlots.find((s) => s.slotKey === target.source) ||
          dedupedSlots.find((s) => s.slotKey === target.source);
        const directRes = matchedSlot
          ? await runSlotLive(matchedSlot, target.originalIndex)
          : target.source === 'source3'
          ? await resolveFromSource3Live(
              scopedSeries,
              episodeNumber,
              lang,
              target.originalIndex,
              downloadOnly,
              botSeed,
              safeSeason,
              excludedHostTokens
            )
          : target.source === 'source2'
          ? await resolveFromSource2Live(
              scopedSeries,
              episodeNumber,
              lang,
              target.originalIndex,
              downloadOnly,
              botSeed,
              safeSeason,
              excludedHostTokens
            )
          : await resolveFromSource1Live(
              scopedSeries,
              episodeNumber,
              lang,
              target.originalIndex,
              undefined,
              downloadOnly,
              botSeed,
              safeSeason,
              excludedHostTokens
            );

        const directIsUsable =
          directRes &&
          (downloadOnly
            ? directRes.hasDirectDownload && directRes.format !== 'EMBED'
            : directRes.sourceStatus === 'live_mp4' || directRes.sourceStatus === 'live_embed');
        if (directRes && directIsUsable) {
          const unifiedHosts: HostOptionSummary[] = cachedMap.entries.map((e) => ({
            index: e.unifiedIndex,
            label: e.label,
            source: e.source,
          }));
          markSourceEpisodeResolved(target.source);
          return {
            ...directRes,
            availableHosts: unifiedHosts,
            selectedHostIndex: target.unifiedIndex,
            fallbackHostIndices: cachedMap.entries
              .filter((e) => e.unifiedIndex !== target.unifiedIndex)
              .map((e) => e.unifiedIndex),
          };
        }
      }
    }
  }

  // Fast-path: if memory knows exact source slot + host/player for playback,
  // try ONLY that active slot first instead of probing all sources + embeds.
  if (!downloadOnly && excludedHostTokens.length === 0 && preferredSource) {
    const fastSlot =
      allActiveSlots.find((s) => s.slotKey === preferredSource) ||
      dedupedSlots.find((s) => s.slotKey === preferredSource);
    if (fastSlot) {
      const fastRes = await runSlotLive(
        fastSlot,
        preferredHostIndex,
        fastSlot.effectiveEngine === 'source1' ? preferredPlayerLabel : undefined
      );
      if (
        fastRes &&
        (fastRes.sourceStatus === 'live_mp4' || fastRes.sourceStatus === 'live_embed') &&
        (fastRes.remoteMp4Url || fastRes.embedUrl)
      ) {
        markSourceEpisodeResolved(fastSlot.slotKey);
        resolvedEpisodeStreamCache.set(streamCacheKey, {
          expiresAt: Date.now() + RESOLVED_STREAM_CACHE_TTL_MS,
          result: fastRes,
        });
        return fastRes;
      }
    }
  }

  if (dedupedSlots.length === 0) {
    if (storedMode !== 'off') {
      const storedStandalone = await resolveFromStoredIframes(
        scopedSeries,
        episodeNumber,
        lang,
        preferredHostIndex,
        preferredPlayerLabel,
        downloadOnly,
        botSeed,
        safeSeason,
        excludedHostTokens
      );
      if (storedStandalone) {
        return storedStandalone;
      }
      if (downloadOnly) {
        // When downloadOnly found no MP4 in stored iframes, check if stored embed exists instead of demo MP4
        const storedEmbedOnly = await resolveFromStoredIframes(
          scopedSeries,
          episodeNumber,
          lang,
          preferredHostIndex,
          preferredPlayerLabel,
          false,
          botSeed,
          safeSeason,
          excludedHostTokens
        );
        if (storedEmbedOnly) {
          return {
            ...storedEmbedOnly,
            hasDirectDownload: false,
            sourceStatus: 'live_embed',
            format: 'EMBED',
            remoteMp4Url: null,
          };
        }
      }
    }

    return resolveFromSource1Live(
      scopedSeries,
      episodeNumber,
      lang,
      preferredHostIndex,
      preferredPlayerLabel,
      downloadOnly,
      botSeed,
      safeSeason,
      excludedHostTokens
    );
  }

  // Probe active deduplicated slots either sequentially (ordered priority) or in parallel (equal mode)
  const slotResults: Array<{ slot: EffectiveSourceSlot; result: LiveResolveResult | null }> = [];
  if (sourceCfg.balanceMode === 'ordered') {
    for (const slot of dedupedSlots) {
      const res = await runSlotLive(
        slot,
        undefined,
        slot.effectiveEngine === 'source1' ? preferredPlayerLabel : undefined
      ).catch(() => null);
      slotResults.push({ slot, result: res });
      const isDirectOk = Boolean(
        res &&
          res.hasDirectDownload &&
          res.format !== 'EMBED' &&
          res.sourceStatus === 'live_mp4' &&
          (res.remoteMp4Url || res.sourceOrigin === 'admin')
      );
      if (downloadOnly && isDirectOk) break;
      if (!downloadOnly && isDirectOk) break;
    }
  } else {
    const settled = await Promise.allSettled(
      dedupedSlots.map((slot) =>
        runSlotLive(
          slot,
          undefined,
          slot.effectiveEngine === 'source1' ? preferredPlayerLabel : undefined
        )
      )
    );
    dedupedSlots.forEach((slot, idx) => {
      const s = settled[idx];
      slotResults.push({
        slot,
        result: s && s.status === 'fulfilled' ? s.value : null,
      });
    });
  }

  let combinedWorkingIframes: StoredIframeMirror[] = [];
  const unifiedEntries: MergedHostMapEntry[] = [];
  for (const { slot, result } of slotResults) {
    if (!result) continue;
    const fromResult: StoredIframeMirror[] =
      result.workingIframes && result.workingIframes.length > 0
        ? result.workingIframes
        : result.embedUrl && isStableIframeUrl(result.embedUrl)
        ? [
            {
              url: result.embedUrl,
              playerLabel: result.playerLabel || 'Lecteur',
              hostIndex: result.selectedHostIndex ?? 0,
              format: result.format,
              quality: result.quality,
              source: slot.slotKey,
              lastWorkedAt: new Date().toISOString(),
            },
          ]
        : [];
    combinedWorkingIframes = mergeStoredIframeMirrors(combinedWorkingIframes, fromResult);
    for (const h of result.availableHosts) {
      if (!isIgnoredVideoHost(h.label)) {
        unifiedEntries.push({
          unifiedIndex: unifiedEntries.length,
          source: slot.slotKey,
          originalIndex: h.index,
          label: h.label,
        });
      }
    }
  }

  if (unifiedEntries.length > 0) {
    mergedHostsCache.set(hostMapKey, {
      expiresAt: Date.now() + 15 * 60 * 1000,
      entries: unifiedEntries,
    });
  }

  const scoredPool: Array<
    LiveResolveResult & {
      source: 'source1' | 'source2' | 'source3';
      qualitiesCount: number;
      hostsCount: number;
    }
  > = [];

  for (const { slot, result } of slotResults) {
    if (!result) continue;
    scoredPool.push({
      ...result,
      source: slot.slotKey,
      qualitiesCount: result.availableQualities.length,
      hostsCount: result.availableHosts.length,
    });
  }

  const effectivePool = downloadOnly
    ? scoredPool.filter(
        (item) =>
          item.hasDirectDownload &&
          item.format !== 'EMBED' &&
          (Boolean(item.remoteMp4Url) || item.sourceOrigin === 'admin')
      )
    : scoredPool;

  const winner = selectBestSourceResolution(effectivePool.length > 0 ? effectivePool : scoredPool);
  if (winner && (winner.sourceStatus === 'live_mp4' || winner.sourceStatus === 'live_embed')) {
    if (
      downloadOnly &&
      (winner.format === 'EMBED' || !winner.hasDirectDownload) &&
      storedMode !== 'off'
    ) {
      const storedRescue = await resolveFromStoredIframes(
        scopedSeries,
        episodeNumber,
        lang,
        undefined,
        preferredPlayerLabel,
        true,
        botSeed,
        safeSeason,
        excludedHostTokens
      );
      if (storedRescue && storedRescue.hasDirectDownload && storedRescue.format !== 'EMBED') {
        return {
          ...storedRescue,
          workingIframes: mergeStoredIframeMirrors(
            combinedWorkingIframes,
            storedRescue.workingIframes
          ),
        };
      }
    }

    const unifiedHosts: HostOptionSummary[] = unifiedEntries.map((e) => ({
      index: e.unifiedIndex,
      label: e.label,
      source: e.source,
    }));
    const winnerEntry = unifiedEntries.find(
      (e) => e.source === winner.source && e.originalIndex === winner.selectedHostIndex
    );
    const chosenUnifiedIdx = winnerEntry?.unifiedIndex ?? 0;

    // Put same-source fallbacks first, then alternate-source fallbacks across all active slots
    const sameSourceFallbacks = (winner.fallbackHostIndices || [])
      .map(
        (origIdx) =>
          unifiedEntries.find((e) => e.source === winner.source && e.originalIndex === origIdx)
            ?.unifiedIndex
      )
      .filter((idx): idx is number => idx !== undefined && idx !== chosenUnifiedIdx);
    const otherSourceFallbacks = unifiedEntries
      .filter((e) => e.source !== winner.source)
      .map((e) => e.unifiedIndex);

    markSourceEpisodeResolved(winner.source);
    const finalRes: LiveResolveResult = {
      ...winner,
      workingIframes:
        combinedWorkingIframes.length > 0 ? combinedWorkingIframes : winner.workingIframes,
      availableHosts: unifiedHosts.length > 0 ? unifiedHosts : winner.availableHosts,
      selectedHostIndex: unifiedHosts.length > 0 ? chosenUnifiedIdx : winner.selectedHostIndex,
      fallbackHostIndices:
        unifiedHosts.length > 0
          ? [...sameSourceFallbacks, ...otherSourceFallbacks]
          : winner.fallbackHostIndices,
    };
    if (!downloadOnly) {
      resolvedEpisodeStreamCache.set(streamCacheKey, {
        expiresAt: Date.now() + RESOLVED_STREAM_CACHE_TTL_MS,
        result: finalRes,
      });
    }
    return finalRes;
  }

  if (storedMode !== 'off') {
    const storedFallback = await resolveFromStoredIframes(
      scopedSeries,
      episodeNumber,
      lang,
      preferredHostIndex,
      preferredPlayerLabel,
      downloadOnly,
      botSeed,
      safeSeason,
      excludedHostTokens
    );
    if (storedFallback) {
      return storedFallback;
    }
  }

  const firstNonNull = slotResults.find((x) => x.result !== null)?.result;
  if (firstNonNull) return firstNonNull;

  return resolveFromSource1Live(
    scopedSeries,
    episodeNumber,
    lang,
    preferredHostIndex,
    preferredPlayerLabel,
    downloadOnly,
    botSeed,
    safeSeason,
    excludedHostTokens
  );
}

function sendFileWithRanges(req: Request, res: Response, filePath: string, contentType: string, downloadFilename?: string): void {
  if (!fs.existsSync(filePath)) {
    if (downloadFilename) {
      res.status(404).type('text/plain; charset=utf-8').send('Média introuvable');
    } else {
      res.status(404).json({ error: 'Média introuvable' });
    }
    return;
  }

  const stat = fs.statSync(filePath);
  const total = stat.size;

  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  if (downloadFilename) {
    const safeName = downloadFilename.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), total - 1) : total - 1;
      if (start >= 0 && start <= end && end < total) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.status(200);
  res.setHeader('Content-Length', String(total));
  fs.createReadStream(filePath).pipe(res);
}

function applyAdminOverrideToSeasonDetails(
  series: AnimeSeries,
  baseSeasons: AnimeSeasonDetail[],
  adminOverride?: AdminOverrideRecord
): AnimeSeasonDetail[] {
  const bySeason = new Map<number, AnimeSeasonDetail>();
  for (const season of baseSeasons) {
    bySeason.set(season.seasonNumber, {
      ...season,
      episodesByLang: {
        VF: [...season.episodesByLang.VF],
        VOSTFR: [...season.episodesByLang.VOSTFR],
      },
    });
  }

  if (adminOverride) {
    for (const ms of adminOverride.manualSeasons || []) {
      const prev = bySeason.get(ms.seasonNumber);
      if (!prev) {
        bySeason.set(ms.seasonNumber, {
          seasonNumber: ms.seasonNumber,
          label: ms.label || `Saison ${ms.seasonNumber}`,
          slug: series.slug,
          hasVf: Boolean(ms.source1VfPath || ms.source2VfPath || ms.source3VfPath),
          hasVostfr: Boolean(ms.source1VostfrPath || ms.source2VostfrPath || ms.source3VostfrPath),
          vfPath: ms.source1VfPath,
          vostfrPath: ms.source1VostfrPath,
          source2VfPath: ms.source2VfPath,
          source2VostfrPath: ms.source2VostfrPath,
          source3VfPath: ms.source3VfPath,
          source3VostfrPath: ms.source3VostfrPath,
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
          episodesByLang: { VF: [], VOSTFR: [] },
        });
      } else {
        if (ms.label) prev.label = ms.label;
        if (ms.source1VfPath) prev.vfPath = ms.source1VfPath;
        if (ms.source1VostfrPath) prev.vostfrPath = ms.source1VostfrPath;
        if (ms.source2VfPath) prev.source2VfPath = ms.source2VfPath;
        if (ms.source2VostfrPath) prev.source2VostfrPath = ms.source2VostfrPath;
        if (ms.source3VfPath) prev.source3VfPath = ms.source3VfPath;
        if (ms.source3VostfrPath) prev.source3VostfrPath = ms.source3VostfrPath;
      }
    }

    for (const ep of adminOverride.vfEpisodes) {
      const sNum = clampSeasonNumber(ep.seasonNumber);
      if (!bySeason.has(sNum)) {
        bySeason.set(sNum, {
          seasonNumber: sNum,
          label: `Saison ${sNum}`,
          slug: series.slug,
          hasVf: true,
          hasVostfr: false,
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
          episodesByLang: { VF: [], VOSTFR: [] },
        });
      }
    }
    for (const ep of adminOverride.vostfrEpisodes) {
      const sNum = clampSeasonNumber(ep.seasonNumber);
      if (!bySeason.has(sNum)) {
        bySeason.set(sNum, {
          seasonNumber: sNum,
          label: `Saison ${sNum}`,
          slug: series.slug,
          hasVf: false,
          hasVostfr: true,
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
          episodesByLang: { VF: [], VOSTFR: [] },
        });
      }
    }
  }

  return Array.from(bySeason.values())
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .map((season) => {
      const vfMerged = mergeManualEpisodes(
        season.episodesByLang.VF,
        adminOverride?.vfEpisodes || [],
        'VF',
        season.seasonNumber
      );
      const vostfrMerged = mergeManualEpisodes(
        season.episodesByLang.VOSTFR,
        adminOverride?.vostfrEpisodes || [],
        'VOSTFR',
        season.seasonNumber
      );
      return {
        ...season,
        hasVf: vfMerged.length > 0,
        hasVostfr: vostfrMerged.length > 0,
        vfEpisodesCount: vfMerged.length,
        vostfrEpisodesCount: vostfrMerged.length,
        episodesByLang: {
          VF: vfMerged,
          VOSTFR: vostfrMerged,
        },
      };
    });
}

async function discoverSeriesEpisodesAndPaths(
  series: AnimeSeries,
  options: { forceRefresh?: boolean; checkedBy?: 'worker' | 'user' } = {}
): Promise<{
  vfEpisodes: EpisodeItem[];
  vostfrEpisodes: EpisodeItem[];
  seasons: AnimeSeasonDetail[];
  antiBotEncountered: boolean;
  transientErrorEncountered?: boolean;
}> {
  const forceRefresh = Boolean(options.forceRefresh);
  const checkedBy = options.checkedBy || 'user';
  const adminOverride = findMatchingOverrideForSeries(series, memoryStore.getOverrides());
  hydrateSeriesPathsFromMemory(series);
  const activeSlots = getDeduplicatedActiveSlots();

  if (activeSlots.length === 0) {
    const seedDetail = buildSeedDetail(series);
    const baseSeasons =
      series.seasons && series.seasons.length > 0
        ? series.seasons
        : [
            {
              seasonNumber: 1,
              label: 'Saison 1',
              slug: series.slug,
              hasVf: Boolean(series.isSeed && seedDetail.hasVf),
              hasVostfr: Boolean(series.isSeed && seedDetail.hasVostfr),
              vfEpisodesCount: series.isSeed ? seedDetail.episodesByLang.VF.length : 0,
              vostfrEpisodesCount: series.isSeed ? seedDetail.episodesByLang.VOSTFR.length : 0,
              year: series.year,
            } satisfies AnimeSeasonEntry,
          ];
    const rawDetailSeasons: AnimeSeasonDetail[] = baseSeasons.map((entry) => {
      const scoped = scopeSeriesToSeason(series, entry.seasonNumber);
      const sd = series.isSeed
        ? buildSeedDetail(scoped)
        : {
            hasVf: false,
            hasVostfr: false,
            episodesByLang: { VF: [] as EpisodeItem[], VOSTFR: [] as EpisodeItem[] },
          };
      return {
        ...entry,
        hasVf: sd.episodesByLang.VF.length > 0,
        hasVostfr: sd.episodesByLang.VOSTFR.length > 0,
        vfEpisodesCount: sd.episodesByLang.VF.length,
        vostfrEpisodesCount: sd.episodesByLang.VOSTFR.length,
        episodesByLang: sd.episodesByLang,
      };
    });
    const detailSeasons = applyAdminOverrideToSeasonDetails(
      series,
      rawDetailSeasons,
      adminOverride
    ).filter(
      (s) =>
        s.episodesByLang.VF.length > 0 ||
        s.episodesByLang.VOSTFR.length > 0 ||
        Boolean(adminOverride?.manualSeasons?.some((ms) => ms.seasonNumber === s.seasonNumber))
    );
    const first = detailSeasons[0];
    return {
      vfEpisodes: first?.episodesByLang.VF || [],
      vostfrEpisodes: first?.episodesByLang.VOSTFR || [],
      seasons: detailSeasons,
      antiBotEncountered: false,
      transientErrorEncountered: false,
    };
  }

  if (forceRefresh) {
    clearSeriesEpisodeCachesForAnime(series.id);
  }

  // Hydrate missing source paths from cached source directory index before probing
  if (sourceCatalogIndexCache && sourceCatalogIndexCache.items.length > 0) {
    const indexEntries: RawMadaraEntry[] = sourceCatalogIndexCache.items.map((idx) => ({
      slug: idx.baseSlug,
      title: idx.title,
      path: idx.vfPath || idx.vostfrPath || idx.source2VfPath || idx.source2VostfrPath || idx.source3VfPath || idx.source3VostfrPath || '',
    }));
    const idxBest = findBestCatalogMatch(indexEntries, series, { minScore: 45 });
    const matchedIdx = idxBest
      ? sourceCatalogIndexCache.items.find((i) => i.baseSlug === idxBest.slug)
      : undefined;
    if (matchedIdx) {
      if (matchedIdx.vfPath && !series.vfPath) series.vfPath = matchedIdx.vfPath;
      if (matchedIdx.vostfrPath && !series.vostfrPath) series.vostfrPath = matchedIdx.vostfrPath;
      if (matchedIdx.source2VfPath && !series.source2VfPath) series.source2VfPath = matchedIdx.source2VfPath;
      if (matchedIdx.source2VostfrPath && !series.source2VostfrPath) series.source2VostfrPath = matchedIdx.source2VostfrPath;
      if (matchedIdx.source3VfPath && !series.source3VfPath) series.source3VfPath = matchedIdx.source3VfPath;
      if (matchedIdx.source3VostfrPath && !series.source3VostfrPath) series.source3VostfrPath = matchedIdx.source3VostfrPath;
    }
  }

  let antiBotEncountered = false;
  let transientErrorEncountered = false;
  let s1HadAnyHit = false;
  let s2HadAnyHit = false;
  let s3HadAnyHit = false;

  const s1Slots = activeSlots.filter((s) => s.effectiveEngine === 'source1');
  const s2Slots = activeSlots.filter((s) => s.effectiveEngine === 'source2');
  const s3Slots = activeSlots.filter((s) => s.effectiveEngine === 'source3');

  const probeSeasonAcrossSources = async (
    seasonTarget: AnimeSeries,
    seasonNumber: number,
    lang: LanguageMode
  ): Promise<EpisodeItem[]> => {
    const slotSettled = await Promise.allSettled(
      activeSlots.map(async (slot) => {
        if (slot.effectiveEngine === 'source1') {
          const r = await fetchSeriesEpisodesFromSource1(seasonTarget, lang, seasonNumber, slot.baseUrl);
          return { engine: 'source1' as const, r };
        }
        if (slot.effectiveEngine === 'source2') {
          const r = await fetchSeriesEpisodesFromSource2(
            seasonTarget,
            lang,
            false,
            0,
            seasonNumber,
            slot.baseUrl
          );
          return { engine: 'source2' as const, r };
        }
        const r = await fetchSeriesEpisodesFromSource3(
          seasonTarget,
          lang,
          false,
          0,
          seasonNumber,
          slot.baseUrl
        );
        return { engine: 'source3' as const, r };
      })
    );

    const byEpNum = new Map<number, EpisodeItem>();
    for (const item of slotSettled) {
      if (item.status !== 'fulfilled' || !item.value) {
        transientErrorEncountered = true;
        continue;
      }
      const { engine, r } = item.value;
      if (r.antiBotBlocked) antiBotEncountered = true;
      if (r.transientError) transientErrorEncountered = true;
      if (engine === 'source1' && r.episodes.length > 0) {
        s1HadAnyHit = true;
        const basePath =
          lang === 'VF'
            ? seasonTarget.vfPath || `/anime/${seasonTarget.slug}-vf/`
            : seasonTarget.vostfrPath || `/anime/${seasonTarget.slug}/`;
        for (const ep of r.episodes) {
          if (!byEpNum.has(ep.number)) {
            byEpNum.set(ep.number, {
              number: ep.number,
              title: `Épisode ${String(ep.number).padStart(2, '0')} · ${lang}`,
              slug: ep.slug,
              sourcePath: `${basePath}${ep.slug}/`,
              durationMinutes: 24,
            });
          }
        }
      } else if (engine === 'source2' && r.episodes.length > 0) {
        s2HadAnyHit = true;
        for (const ep of r.episodes) {
          if (!byEpNum.has(ep.number)) {
            byEpNum.set(ep.number, {
              number: ep.number,
              title: `Épisode ${String(ep.number).padStart(2, '0')} · ${lang}`,
              slug: `ep-${ep.number}`,
              sourcePath: ep.url || r.pageUrl,
              durationMinutes: 24,
            });
          }
        }
      } else if (engine === 'source3' && r.episodes.length > 0) {
        s3HadAnyHit = true;
        for (const ep of r.episodes) {
          if (!byEpNum.has(ep.number)) {
            byEpNum.set(ep.number, {
              number: ep.number,
              title: `Épisode ${String(ep.number).padStart(2, '0')} · ${lang}`,
              slug: `ep-${ep.number}`,
              sourcePath: ep.url || r.pageUrl,
              durationMinutes: 24,
            });
          }
        }
      }
    }

    return Array.from(byEpNum.values()).sort((a, b) => a.number - b.number);
  };

  // Collect known season numbers from grouped catalog entry + admin overrides + Source 2/Source 3 root pages
  const seasonEntryMap = new Map<number, AnimeSeasonEntry>();
  if (series.seasons && series.seasons.length > 0) {
    for (const entry of series.seasons) {
      seasonEntryMap.set(entry.seasonNumber, { ...entry });
    }
  } else {
    seasonEntryMap.set(1, {
      seasonNumber: 1,
      label: 'Saison 1',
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
    });
  }

  if (adminOverride) {
    for (const ms of adminOverride.manualSeasons || []) {
      const prev = seasonEntryMap.get(ms.seasonNumber);
      seasonEntryMap.set(ms.seasonNumber, {
        seasonNumber: ms.seasonNumber,
        label: ms.label || prev?.label || `Saison ${ms.seasonNumber}`,
        slug: prev?.slug || series.slug,
        hasVf: Boolean(prev?.hasVf || ms.source1VfPath || ms.source2VfPath || ms.source3VfPath),
        hasVostfr: Boolean(
          prev?.hasVostfr || ms.source1VostfrPath || ms.source2VostfrPath || ms.source3VostfrPath
        ),
        vfPath: ms.source1VfPath || prev?.vfPath,
        vostfrPath: ms.source1VostfrPath || prev?.vostfrPath,
        source2VfPath: ms.source2VfPath || prev?.source2VfPath,
        source2VostfrPath: ms.source2VostfrPath || prev?.source2VostfrPath,
        source3VfPath: ms.source3VfPath || prev?.source3VfPath,
        source3VostfrPath: ms.source3VostfrPath || prev?.source3VostfrPath,
        vfEpisodesCount: prev?.vfEpisodesCount || 0,
        vostfrEpisodesCount: prev?.vostfrEpisodesCount || 0,
        tmdbId: prev?.tmdbId,
        year: prev?.year,
      });
    }
    for (const ep of [...adminOverride.vfEpisodes, ...adminOverride.vostfrEpisodes]) {
      const sNum = clampSeasonNumber(ep.seasonNumber);
      if (!seasonEntryMap.has(sNum)) {
        seasonEntryMap.set(sNum, {
          seasonNumber: sNum,
          label: `Saison ${sNum}`,
          slug: series.slug,
          hasVf: false,
          hasVostfr: false,
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
        });
      }
    }
  }

  for (const s2Slot of s2Slots) {
    const rootDiscovery = await discoverSource2AllSeasonsFromRoot(series, 0, s2Slot.baseUrl).catch(() => ({
      seasonsByNumber: new Map(),
      antiBotBlocked: false,
      transientError: true,
    }));
    if (rootDiscovery.antiBotBlocked) antiBotEncountered = true;
    if (rootDiscovery.transientError) transientErrorEncountered = true;
    for (const [sNum, sInfo] of rootDiscovery.seasonsByNumber.entries()) {
      const existing = seasonEntryMap.get(sNum);
      const toRel = (u?: string) => {
        if (!u) return undefined;
        try {
          return new URL(u).pathname;
        } catch {
          return u;
        }
      };
      if (existing) {
        if (!existing.source2VfPath && sInfo.vfUrl) existing.source2VfPath = toRel(sInfo.vfUrl);
        if (!existing.source2VostfrPath && sInfo.vostfrUrl) {
          existing.source2VostfrPath = toRel(sInfo.vostfrUrl);
        }
      } else {
        seasonEntryMap.set(sNum, {
          seasonNumber: sNum,
          label: sInfo.label || `Saison ${sNum}`,
          slug: series.slug,
          hasVf: Boolean(sInfo.vfUrl),
          hasVostfr: Boolean(sInfo.vostfrUrl),
          source2VfPath: toRel(sInfo.vfUrl),
          source2VostfrPath: toRel(sInfo.vostfrUrl),
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
        });
      }
    }
  }

  for (const s3Slot of s3Slots) {
    const s3Discovery = await fetchSeriesEpisodesFromSource3(
      series,
      'VOSTFR',
      false,
      0,
      1,
      s3Slot.baseUrl
    ).catch(() => ({
      episodes: [],
      allEpisodes: [],
      pageUrl: '',
      pageHtml: '',
      antiBotBlocked: false,
      transientError: true,
    }));
    if (s3Discovery.antiBotBlocked) antiBotEncountered = true;
    if (s3Discovery.transientError) transientErrorEncountered = true;
    if (s3Discovery.allEpisodes.length > 0) {
      let relPath: string | undefined;
      try {
        relPath = s3Discovery.pageUrl ? new URL(s3Discovery.pageUrl).pathname : undefined;
      } catch {
        relPath = s3Discovery.pageUrl || undefined;
      }
      const s3SeasonNums = new Set(
        s3Discovery.allEpisodes.map((ep) => clampSeasonNumber(ep.seasonNumber || 1))
      );
      for (const sNum of s3SeasonNums) {
        const existing = seasonEntryMap.get(sNum);
        if (existing) {
          if (relPath && !existing.source3VostfrPath) existing.source3VostfrPath = relPath;
          if (relPath && !existing.source3VfPath) existing.source3VfPath = relPath;
        } else {
          seasonEntryMap.set(sNum, {
            seasonNumber: sNum,
            label: `Saison ${sNum}`,
            slug: series.slug,
            hasVf: Boolean(relPath),
            hasVostfr: Boolean(relPath),
            source3VfPath: relPath,
            source3VostfrPath: relPath,
            vfEpisodesCount: 0,
            vostfrEpisodesCount: 0,
          });
        }
      }
    }
  }

  const orderedSeasonEntries = Array.from(seasonEntryMap.values())
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .slice(0, 20);

  const probeAllSeasons = async (): Promise<AnimeSeasonDetail[]> => {
    const out: AnimeSeasonDetail[] = [];
    for (const entry of orderedSeasonEntries) {
      const seasonTarget: AnimeSeries = {
        ...series,
        slug: entry.slug || series.slug,
        vfPath: entry.vfPath ?? (entry.seasonNumber === 1 ? series.vfPath : undefined),
        vostfrPath: entry.vostfrPath ?? (entry.seasonNumber === 1 ? series.vostfrPath : undefined),
        source2VfPath:
          entry.source2VfPath ?? (entry.seasonNumber === 1 ? series.source2VfPath : undefined),
        source2VostfrPath:
          entry.source2VostfrPath ??
          (entry.seasonNumber === 1 ? series.source2VostfrPath : undefined),
        source3VfPath:
          entry.source3VfPath ?? (entry.seasonNumber === 1 ? series.source3VfPath : undefined),
        source3VostfrPath:
          entry.source3VostfrPath ??
          (entry.seasonNumber === 1 ? series.source3VostfrPath : undefined),
      };
      const [vfEpsRaw, vostfrEpsRaw] = await Promise.all([
        probeSeasonAcrossSources(seasonTarget, entry.seasonNumber, 'VF'),
        probeSeasonAcrossSources(seasonTarget, entry.seasonNumber, 'VOSTFR'),
      ]);
      const vfEps = mergeManualEpisodes(
        vfEpsRaw,
        adminOverride?.vfEpisodes || [],
        'VF',
        entry.seasonNumber
      );
      const vostfrEps = mergeManualEpisodes(
        vostfrEpsRaw,
        adminOverride?.vostfrEpisodes || [],
        'VOSTFR',
        entry.seasonNumber
      );
      if (entry.seasonNumber === 1) {
        if (seasonTarget.vfPath) series.vfPath = seasonTarget.vfPath;
        if (seasonTarget.vostfrPath) series.vostfrPath = seasonTarget.vostfrPath;
        if (seasonTarget.source2VfPath) series.source2VfPath = seasonTarget.source2VfPath;
        if (seasonTarget.source2VostfrPath) series.source2VostfrPath = seasonTarget.source2VostfrPath;
        if (seasonTarget.source3VfPath) series.source3VfPath = seasonTarget.source3VfPath;
        if (seasonTarget.source3VostfrPath) series.source3VostfrPath = seasonTarget.source3VostfrPath;
      }
      const isManualSeason = Boolean(
        adminOverride?.manualSeasons?.some((ms) => ms.seasonNumber === entry.seasonNumber)
      );
      if (vfEps.length > 0 || vostfrEps.length > 0 || entry.seasonNumber === 1 || isManualSeason) {
        out.push({
          ...entry,
          vfPath: seasonTarget.vfPath || entry.vfPath,
          vostfrPath: seasonTarget.vostfrPath || entry.vostfrPath,
          source2VfPath: seasonTarget.source2VfPath || entry.source2VfPath,
          source2VostfrPath: seasonTarget.source2VostfrPath || entry.source2VostfrPath,
          source3VfPath: seasonTarget.source3VfPath || entry.source3VfPath,
          source3VostfrPath: seasonTarget.source3VostfrPath || entry.source3VostfrPath,
          hasVf: vfEps.length > 0,
          hasVostfr: vostfrEps.length > 0,
          vfEpisodesCount: vfEps.length,
          vostfrEpisodesCount: vostfrEps.length,
          episodesByLang: { VF: vfEps, VOSTFR: vostfrEps },
        });
      }
    }
    return out;
  };

  let detailedSeasons = await probeAllSeasons();
  let vfEpisodes = detailedSeasons[0]?.episodesByLang.VF || [];
  let vostfrEpisodes = detailedSeasons[0]?.episodesByLang.VOSTFR || [];
  const hasAnyEpInitial = detailedSeasons.some(
    (s) => s.episodesByLang.VF.length > 0 || s.episodesByLang.VOSTFR.length > 0
  );

  // Fallback live catalog search across Source 1 / Source 2 / Source 3 with Latin/Romaji aliases
  const needS1Search = s1Slots.length > 0 && !s1HadAnyHit && !antiBotEncountered;
  const needS2Search = s2Slots.length > 0 && !s2HadAnyHit && !antiBotEncountered;
  const needS3Search = s3Slots.length > 0 && !s3HadAnyHit && !antiBotEncountered;

  if (needS1Search || needS2Search || needS3Search) {
    const aniAliases = await lookupAnimeTitleAliases(series).catch(() => []);
    const targetWithAliases = {
      ...series,
      aliases: Array.from(new Set([...getKnownAliasesForSeries(series), ...aniAliases])),
    };
    const searchQueries = buildSearchQueryVariants(targetWithAliases).slice(0, 10);

    let foundNewS1Path = false;
    let foundNewS2Path = false;
    let foundNewS3Path = false;

    for (const candidateQ of searchQueries) {
      const [s1SearchSettled, s2SearchSettled, s3SearchSettled] = await Promise.allSettled([
        needS1Search && !foundNewS1Path
          ? fetchLiveSource1Search(candidateQ, s1Slots[0]?.baseUrl)
          : Promise.resolve(null),
        needS2Search && !foundNewS2Path
          ? fetchLiveSource2Search(
              candidateQ,
              s2Slots[0]?.baseUrl || '',
              s2Slots[0]?.baseUrl ? getSource2ExtraHeaders(s2Slots[0].baseUrl) : {}
            )
          : Promise.resolve(null),
        needS3Search && !foundNewS3Path
          ? fetchLiveSource3Search(candidateQ, s3Slots[0]?.baseUrl)
          : Promise.resolve(null),
      ]);

      const s1Search = s1SearchSettled.status === 'fulfilled' ? s1SearchSettled.value : null;
      const s2Search = s2SearchSettled.status === 'fulfilled' ? s2SearchSettled.value : null;
      const s3Search = s3SearchSettled.status === 'fulfilled' ? s3SearchSettled.value : null;

      if (s1Search?.antiBotBlocked || s2Search?.antiBotBlocked || s3Search?.antiBotBlocked) {
        antiBotEncountered = true;
      }
      if (s1Search?.transientError || s2Search?.transientError || s3Search?.transientError) {
        transientErrorEncountered = true;
      }

      if (s1Search && s1Search.entries.length > 0 && !foundNewS1Path) {
        const bestRaw = findBestCatalogMatch(s1Search.entries, targetWithAliases, { minScore: 25 });
        if (bestRaw) {
          const merged = mergeVfVostfrSeries(s1Search.entries);
          const matched =
            merged.find(
              (m) =>
                m.vfPath === bestRaw.path ||
                m.vostfrPath === bestRaw.path ||
                m.baseSlug === bestRaw.slug
            ) || merged[0];
          if (matched) {
            if (matched.vfPath) series.vfPath = matched.vfPath;
            if (matched.vostfrPath) series.vostfrPath = matched.vostfrPath;
            if (orderedSeasonEntries[0]) {
              orderedSeasonEntries[0].vfPath = series.vfPath;
              orderedSeasonEntries[0].vostfrPath = series.vostfrPath;
            }
            series.hasVf = series.hasVf || matched.hasVf;
            series.hasVostfr = series.hasVostfr || matched.hasVostfr;
            clearSeriesEpisodeCachesForAnime(series.id);
            foundNewS1Path = true;
          }
        }
      }

      if (s2Search && s2Search.entries.length > 0 && !foundNewS2Path) {
        const bestRaw = findBestCatalogMatch(s2Search.entries, targetWithAliases, { minScore: 25 });
        if (bestRaw) {
          const merged = mergeVfVostfrSeries(s2Search.entries);
          const matched =
            merged.find(
              (m) =>
                m.vfPath === bestRaw.path ||
                m.vostfrPath === bestRaw.path ||
                m.baseSlug === bestRaw.slug
            ) || merged[0];
          if (matched) {
            if (matched.vfPath) series.source2VfPath = matched.vfPath;
            if (matched.vostfrPath) series.source2VostfrPath = matched.vostfrPath;
            if (orderedSeasonEntries[0]) {
              orderedSeasonEntries[0].source2VfPath = series.source2VfPath;
              orderedSeasonEntries[0].source2VostfrPath = series.source2VostfrPath;
            }
            series.hasVf = series.hasVf || matched.hasVf;
            series.hasVostfr = series.hasVostfr || matched.hasVostfr;
            clearSeriesEpisodeCachesForAnime(series.id);
            foundNewS2Path = true;
          }
        }
      }

      if (s3Search && s3Search.entries.length > 0 && !foundNewS3Path) {
        const bestRaw = findBestCatalogMatch(s3Search.entries, targetWithAliases, { minScore: 25 });
        if (bestRaw) {
          const merged = mergeVfVostfrSeries(s3Search.entries);
          const matched =
            merged.find(
              (m) =>
                m.vfPath === bestRaw.path ||
                m.vostfrPath === bestRaw.path ||
                m.baseSlug === bestRaw.slug
            ) || merged[0];
          if (matched) {
            if (matched.vfPath) series.source3VfPath = matched.vfPath;
            if (matched.vostfrPath) series.source3VostfrPath = matched.vostfrPath;
            if (orderedSeasonEntries[0]) {
              orderedSeasonEntries[0].source3VfPath = series.source3VfPath;
              orderedSeasonEntries[0].source3VostfrPath = series.source3VostfrPath;
            }
            series.hasVf = series.hasVf || matched.hasVf;
            series.hasVostfr = series.hasVostfr || matched.hasVostfr;
            clearSeriesEpisodeCachesForAnime(series.id);
            foundNewS3Path = true;
          }
        }
      }

      if (
        (!needS1Search || foundNewS1Path) &&
        (!needS2Search || foundNewS2Path) &&
        (!needS3Search || foundNewS3Path)
      ) {
        break;
      }
    }

    // Final index check with enriched aliases before probing again
    if (!foundNewS1Path && !foundNewS2Path && !foundNewS3Path && aniAliases.length > 0) {
      const idxItems = await fetchSourceCatalogIndex().catch(() => []);
      if (idxItems.length > 0) {
        const idxRaw: RawMadaraEntry[] = idxItems.map((i) => ({
          slug: i.baseSlug,
          title: i.title,
          path: i.vfPath || i.vostfrPath || i.source2VfPath || i.source2VostfrPath || i.source3VfPath || i.source3VostfrPath || '',
        }));
        const bestIdx = findBestCatalogMatch(idxRaw, targetWithAliases, { minScore: 35 });
        const matchedIdx = bestIdx ? idxItems.find((i) => i.baseSlug === bestIdx.slug) : undefined;
        if (matchedIdx) {
          if (matchedIdx.vfPath && !series.vfPath) {
            series.vfPath = matchedIdx.vfPath;
            foundNewS1Path = true;
          }
          if (matchedIdx.vostfrPath && !series.vostfrPath) {
            series.vostfrPath = matchedIdx.vostfrPath;
            foundNewS1Path = true;
          }
          if (matchedIdx.source2VfPath && !series.source2VfPath) {
            series.source2VfPath = matchedIdx.source2VfPath;
            foundNewS2Path = true;
          }
          if (matchedIdx.source2VostfrPath && !series.source2VostfrPath) {
            series.source2VostfrPath = matchedIdx.source2VostfrPath;
            foundNewS2Path = true;
          }
          if (matchedIdx.source3VfPath && !series.source3VfPath) {
            series.source3VfPath = matchedIdx.source3VfPath;
            foundNewS3Path = true;
          }
          if (matchedIdx.source3VostfrPath && !series.source3VostfrPath) {
            series.source3VostfrPath = matchedIdx.source3VostfrPath;
            foundNewS3Path = true;
          }
          if (orderedSeasonEntries[0]) {
            orderedSeasonEntries[0].vfPath = series.vfPath;
            orderedSeasonEntries[0].vostfrPath = series.vostfrPath;
            orderedSeasonEntries[0].source2VfPath = series.source2VfPath;
            orderedSeasonEntries[0].source2VostfrPath = series.source2VostfrPath;
            orderedSeasonEntries[0].source3VfPath = series.source3VfPath;
            orderedSeasonEntries[0].source3VostfrPath = series.source3VostfrPath;
          }
        }
      }
    }

    if (foundNewS1Path || foundNewS2Path || foundNewS3Path) {
      dynamicSeriesCache.set(series.id, series);
      clearSeriesEpisodeCachesForAnime(series.id);
      detailedSeasons = await probeAllSeasons();
      vfEpisodes = detailedSeasons[0]?.episodesByLang.VF || [];
      vostfrEpisodes = detailedSeasons[0]?.episodesByLang.VOSTFR || [];
    }
  }

  const nonEmptySeasons = detailedSeasons.filter(
    (s) => s.episodesByLang.VF.length > 0 || s.episodesByLang.VOSTFR.length > 0
  );
  const totalVfCount = nonEmptySeasons.reduce((acc, s) => acc + s.episodesByLang.VF.length, 0);
  const totalVostfrCount = nonEmptySeasons.reduce(
    (acc, s) => acc + s.episodesByLang.VOSTFR.length,
    0
  );

  const dynamicFingerprint = getDynamicSourcesFingerprint();

  if (!hasAnyEpInitial && totalVfCount === 0 && totalVostfrCount === 0) {
    const prevAvailability = memoryStore.getAvailability(series.id, Infinity);
    const hasStoredBackup =
      memoryStore.getSourceConfig().storedIframesMode !== 'off' &&
      memoryStore.getStoredSeasonsDetailForAnime(series).length > 0;
    const hasAdminCoverage = hasAnyOverrideCoverage(adminOverride);
    const preservePriorPositive = Boolean(
      checkedBy === 'worker' &&
        prevAvailability?.available &&
        !hasAdminCoverage
    );

    const reason = antiBotEncountered
      ? 'Vérification bloquée temporairement par la protection anti-bot de la source.'
      : transientErrorEncountered || preservePriorPositive
      ? 'Erreur réseau temporaire lors de la recherche sur les sources.'
      : "Cet animé n'est pas disponible dans StreamApp (aucun épisode trouvé sur les sources).";

    // Only persist unavailable when all sources responded cleanly without anti-bot, transient errors, or prior verified/stored coverage
    if (
      !antiBotEncountered &&
      !transientErrorEncountered &&
      !preservePriorPositive &&
      !hasStoredBackup &&
      !hasAdminCoverage &&
      activeSlots.length > 0
    ) {
      memoryStore.saveAvailability({
        animeId: series.id,
        title: series.title,
        available: false,
        vfEpisodesCount: 0,
        vostfrEpisodesCount: 0,
        vfPath: series.vfPath,
        vostfrPath: series.vostfrPath,
        source2VfPath: series.source2VfPath,
        source2VostfrPath: series.source2VostfrPath,
        source3VfPath: series.source3VfPath,
        source3VostfrPath: series.source3VostfrPath,
        sourcesFingerprint: dynamicFingerprint,
        checkedBy,
        reason,
      });
    }
    return {
      vfEpisodes: [],
      vostfrEpisodes: [],
      seasons: [],
      antiBotEncountered,
      transientErrorEncountered: Boolean(transientErrorEncountered || preservePriorPositive),
    };
  }

  const finalSeasons = nonEmptySeasons.length > 0 ? nonEmptySeasons : detailedSeasons;
  series.seasons = finalSeasons.map(({ episodesByLang: _epMap, ...entry }) => entry);
  series.seasonsCount = finalSeasons.length;
  series.hasVf = totalVfCount > 0;
  series.hasVostfr = totalVostfrCount > 0;
  series.vfEpisodesCount = totalVfCount;
  series.vostfrEpisodesCount = totalVostfrCount;
  dynamicSeriesCache.set(series.id, series);

  memoryStore.saveAvailability({
    animeId: series.id,
    title: series.title,
    available: true,
    vfEpisodesCount: totalVfCount,
    vostfrEpisodesCount: totalVostfrCount,
    vfPath: series.vfPath,
    vostfrPath: series.vostfrPath,
    source2VfPath: series.source2VfPath,
    source2VostfrPath: series.source2VostfrPath,
    source3VfPath: series.source3VfPath,
    source3VostfrPath: series.source3VostfrPath,
    sourcesFingerprint: dynamicFingerprint,
    checkedBy,
    seasonsCount: finalSeasons.length,
  });

  return {
    vfEpisodes: finalSeasons[0]?.episodesByLang.VF || vfEpisodes,
    vostfrEpisodes: finalSeasons[0]?.episodesByLang.VOSTFR || vostfrEpisodes,
    seasons: finalSeasons,
    antiBotEncountered,
    transientErrorEncountered,
  };
}

async function startServer(): Promise<void> {
  await memoryStore.waitForInitialSync();
  const syncedAdConfig = memoryStore.getStoredAdConfig();
  if (syncedAdConfig) {
    adConfig = syncedAdConfig;
  }

  const app = express();
  app.use(express.json({ limit: '512kb' }));
  app.use((_, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/api/health', (_req, res) => {
    syncSourceHealthDescriptors();
    res.json({
      ok: true,
      tmdbConfigured: Boolean(TMDB_API_KEY),
      source1Configured: sourceHealth.source1.configured,
      source2Configured: sourceHealth.source2.configured,
      source3Configured: sourceHealth.source3.configured,
      worker: {
        ...memoryStore.getSummary(),
        ...worker.getSwarmStatus(),
      },
    });
  });

  app.get('/api/catalog', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const lang = req.query.lang === 'VF' || req.query.lang === 'VOSTFR' ? req.query.lang : 'ALL';
      const genre = typeof req.query.genre === 'string' ? req.query.genre.trim() : '';
      const section = typeof req.query.section === 'string' ? req.query.section.trim() : 'all';
      const sort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'default';
      const requestedPages = Number.parseInt(String(req.query.pages || '3'), 10);
      const tmdbPages = Number.isFinite(requestedPages)
        ? Math.max(1, Math.min(MAX_TMDB_DISCOVER_PAGES, requestedPages))
        : 3;

      const {
        items: rawItems,
        liveMatchedIds,
        tmdbTotalPages,
        loadedTmdbPages,
      } = await getSyncedCatalog(q, tmdbPages);
      let items = [...rawItems];

      if (section === 'latest' && !q) {
        items = items
          .filter((item) => item.isLatest || item.year >= 2022)
          .sort((a, b) => b.year - a.year || b.rating - a.rating);
      }
      if (genre && genre !== 'Tous') {
        const targetGenre = normalizeSearchText(genre);
        items = items.filter((item) =>
          item.genres.some((g) => normalizeSearchText(g) === targetGenre)
        );
      }
      if (q) {
        const lower = normalizeSearchText(q);
        const compactQ = compactSearchKey(q);
        items = items.filter((item) => {
          if (liveMatchedIds.has(item.id)) return true;
          if (normalizeSearchText(item.title).includes(lower)) return true;
          if (normalizeSearchText(item.slug).includes(lower)) return true;
          if (normalizeSearchText(item.originalTitle || '').includes(lower)) return true;
          if (compactQ.length >= 3) {
            if (compactSearchKey(item.title).includes(compactQ)) return true;
            if (compactSearchKey(item.originalTitle || '').includes(compactQ)) return true;
            if (
              getKnownAliasesForSeries(item).some((a) => compactSearchKey(a).includes(compactQ))
            ) {
              return true;
            }
          }
          if (
            (item.originalTitle && item.originalTitle.includes(q.trim())) ||
            getKnownAliasesForSeries(item).some((a) => a.toLowerCase().includes(q.trim().toLowerCase()))
          ) {
            return true;
          }
          return item.genres.some((g) => normalizeSearchText(g).includes(lower));
        });
      }

      if (sort === 'rating') {
        items.sort((a, b) => b.rating - a.rating || b.year - a.year);
      } else if (sort === 'recent') {
        items.sort((a, b) => b.year - a.year || b.rating - a.rating);
      } else if (sort === 'title') {
        items.sort((a, b) => a.title.localeCompare(b.title, 'fr'));
      }

      if (lang === 'VF') {
        const vfFiltered = items.filter((item) => item.hasVf);
        items = q && vfFiltered.length === 0 ? items : vfFiltered;
      } else if (lang === 'VOSTFR') {
        const vostfrFiltered = items.filter((item) => item.hasVostfr);
        items = q && vostfrFiltered.length === 0 ? items : vostfrFiltered;
      }

      const dynamicFingerprint = getDynamicSourcesFingerprint();
      const storedIframesMode = memoryStore.getSourceConfig().storedIframesMode || 'fallback';
      const storedAnimeIds = new Set<string>();
      if (storedIframesMode !== 'off') {
        for (const rec of Object.values(memoryStore.getState().playersByEpisode)) {
          if (hasStoredIframeUrls(rec) && rec.animeId) {
            storedAnimeIds.add(rec.animeId.trim().toLowerCase());
          }
        }
      }
      const allOverrides = memoryStore.getOverrides();
      const annotatedItems = items.map((item) => {
        const avail = memoryStore.getAvailability(item.id, undefined, dynamicFingerprint);
        const preferredLangForItem: LanguageMode =
          lang === 'VF' && item.hasVf
            ? 'VF'
            : lang === 'VOSTFR' && item.hasVostfr
            ? 'VOSTFR'
            : item.defaultLang;
        const rememberedPlayerLabel = memoryStore.getRememberedSeriesPlayerLabel(
          item.id,
          preferredLangForItem,
          1
        );

        const ov = findMatchingOverrideForSeries(item, allOverrides);
        const hasAdminCoverage = hasAnyOverrideCoverage(ov);
        const lookupKeys = [
          item.id.trim().toLowerCase(),
          item.slug.trim().toLowerCase(),
          slugifyAnimeId(item.title),
          ...(item.seasons?.map((s) => s.slug.trim().toLowerCase()) || []),
        ].filter(Boolean);
        const hasStoredCoverage = lookupKeys.some((k) => storedAnimeIds.has(k));

        if (
          avail &&
          !avail.available &&
          !hasAdminCoverage &&
          !hasStoredCoverage &&
          item.isAvailable !== true
        ) {
          return {
            ...item,
            isAvailable: false,
            vfEpisodesCount: 0,
            vostfrEpisodesCount: 0,
            availabilityMessage: sanitizeVisitorMessage(
              avail.reason,
              "Cet animé n'est pas disponible dans StreamApp pour le moment."
            ),
            rememberedPlayerLabel,
          };
        }
        if (hasAdminCoverage || hasStoredCoverage) {
          return {
            ...item,
            isAvailable: true,
            availabilityMessage: undefined,
            hasVf: (avail?.vfEpisodesCount || 0) > 0 || item.hasVf,
            hasVostfr: (avail?.vostfrEpisodesCount || 0) > 0 || item.hasVostfr,
            vfEpisodesCount: Math.max(avail?.vfEpisodesCount || 0, item.vfEpisodesCount),
            vostfrEpisodesCount: Math.max(avail?.vostfrEpisodesCount || 0, item.vostfrEpisodesCount),
            seasonsCount: Math.max(avail?.seasonsCount || 1, item.seasonsCount || 1),
            rememberedPlayerLabel,
          };
        }
        if (avail && avail.available) {
          return {
            ...item,
            isAvailable: true,
            availabilityMessage: undefined,
            hasVf: avail.vfEpisodesCount > 0 || item.hasVf,
            hasVostfr: avail.vostfrEpisodesCount > 0 || item.hasVostfr,
            vfEpisodesCount: avail.vfEpisodesCount || item.vfEpisodesCount,
            vostfrEpisodesCount: avail.vostfrEpisodesCount || item.vostfrEpisodesCount,
            seasonsCount: Math.max(avail.seasonsCount || 1, item.seasonsCount || 1),
            rememberedPlayerLabel,
          };
        }
        return {
          ...item,
          rememberedPlayerLabel,
        };
      });

      res.json({
        items: annotatedItems,
        sourceSynced: true,
        tmdbEnriched: Boolean(TMDB_API_KEY) || annotatedItems.some((i) => Boolean(i.posterUrl)),
        loadedTmdbPages,
        tmdbTotalPages,
        hasMoreTmdb: tmdbTotalPages > 0 && loadedTmdbPages < tmdbTotalPages,
      });
    } catch {
      res.status(500).json({ error: 'Impossible de charger le catalogue synchronisé.' });
    }
  });

  app.get('/api/anime/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim().toLowerCase();
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const { items: catalog } = await getSyncedCatalog();
      const series = findSeriesInCatalog(catalog, id);
      if (!series) {
        res.status(404).json({
          isAvailable: false,
          availabilityMessage: "Cet animé n'est pas disponible dans StreamApp.",
          error: 'Série animée introuvable dans le catalogue.',
        });
        return;
      }

      const adminOverride = findMatchingOverrideForSeries(series, memoryStore.getOverrides());
      const hasSourceBindings = Boolean(
        adminOverride &&
          (adminOverride.source1VfPath ||
            adminOverride.source1VostfrPath ||
            adminOverride.source2VfPath ||
            adminOverride.source2VostfrPath ||
            adminOverride.source3VfPath ||
            adminOverride.source3VostfrPath ||
            adminOverride.manualSeasons?.some(
              (ms) =>
                ms.source1VfPath ||
                ms.source1VostfrPath ||
                ms.source2VfPath ||
                ms.source2VostfrPath ||
                ms.source3VfPath ||
                ms.source3VostfrPath
            ))
      );
      const hasAdminOverrideLinks = Boolean(
        hasSourceBindings ||
          (adminOverride &&
            (adminOverride.vfEpisodes.length > 0 ||
              adminOverride.vostfrEpisodes.length > 0 ||
              (adminOverride.manualSeasons && adminOverride.manualSeasons.length > 0)))
      );

      const dynamicFingerprint = getDynamicSourcesFingerprint();
      const storedMode = memoryStore.getSourceConfig().storedIframesMode || 'fallback';
      const storedSeasons =
        storedMode !== 'off' ? memoryStore.getStoredSeasonsDetailForAnime(series) : [];
      const cachedAvailability = !forceRefresh
        ? memoryStore.getAvailability(series.id, undefined, dynamicFingerprint)
        : null;
      if (
        cachedAvailability &&
        !cachedAvailability.available &&
        !hasAdminOverrideLinks &&
        storedSeasons.length === 0
      ) {
        const unavailableDetail: AnimeDetail = {
          ...series,
          hasVf: false,
          hasVostfr: false,
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
          isAvailable: false,
          availabilityMessage: sanitizeVisitorMessage(
            cachedAvailability.reason,
            "Cet animé n'est pas disponible dans StreamApp pour le moment."
          ),
          episodesByLang: { VF: [], VOSTFR: [] },
          seasons: [],
          seasonsCount: 0,
        };
        res.json(unavailableDetail);
        return;
      }

      let detail: AnimeDetail = buildSeedDetail(series);

      if (getDeduplicatedActiveSlots().length > 0) {
        const discovered = await discoverSeriesEpisodesAndPaths(series, {
          forceRefresh,
          checkedBy: 'user',
        });

        const baseSeasons: AnimeSeasonDetail[] =
          discovered.seasons.length > 0
            ? discovered.seasons
            : [
                {
                  seasonNumber: 1,
                  label: 'Saison 1',
                  slug: series.slug,
                  hasVf: discovered.vfEpisodes.length > 0,
                  hasVostfr: discovered.vostfrEpisodes.length > 0,
                  vfPath: series.vfPath,
                  vostfrPath: series.vostfrPath,
                  source2VfPath: series.source2VfPath,
                  source2VostfrPath: series.source2VostfrPath,
                  source3VfPath: series.source3VfPath,
                  source3VostfrPath: series.source3VostfrPath,
                  vfEpisodesCount: discovered.vfEpisodes.length,
                  vostfrEpisodesCount: discovered.vostfrEpisodes.length,
                  episodesByLang: {
                    VF: discovered.vfEpisodes,
                    VOSTFR: discovered.vostfrEpisodes,
                  },
                },
              ];

        const mergedWithOverrides = applyAdminOverrideToSeasonDetails(
          series,
          baseSeasons,
          adminOverride
        );
        const mergedSeasons = mergeSeasonDetailsWithStored(mergedWithOverrides, storedSeasons);

        const firstSeason = mergedSeasons[0];
        const totalVfCount = mergedSeasons.reduce((acc, s) => acc + s.episodesByLang.VF.length, 0);
        const totalVostfrCount = mergedSeasons.reduce(
          (acc, s) => acc + s.episodesByLang.VOSTFR.length,
          0
        );

        if (totalVfCount === 0 && totalVostfrCount === 0) {
          const reason =
            discovered.antiBotEncountered || discovered.transientErrorEncountered
              ? 'Cet animé est temporairement indisponible. Réessayez dans quelques instants.'
              : "Cet animé n'est pas disponible dans StreamApp pour le moment.";

          detail = {
            ...detail,
            hasVf: false,
            hasVostfr: false,
            vfEpisodesCount: 0,
            vostfrEpisodesCount: 0,
            isAvailable: false,
            availabilityMessage: reason,
            episodesByLang: { VF: [], VOSTFR: [] },
            seasons: [],
            seasonsCount: 0,
          };
          res.json(detail);
          return;
        }

        const primarySeasonNum = firstSeason?.seasonNumber || 1;
        const rememberedPlayerLabel = memoryStore.getRememberedSeriesPlayerLabel(
          series.id,
          totalVfCount > 0 ? 'VF' : 'VOSTFR',
          primarySeasonNum
        );

        detail = {
          ...detail,
          hasVf: totalVfCount > 0,
          hasVostfr: totalVostfrCount > 0,
          defaultLang: totalVfCount > 0 ? 'VF' : 'VOSTFR',
          vfEpisodesCount: totalVfCount,
          vostfrEpisodesCount: totalVostfrCount,
          isAvailable: true,
          rememberedPlayerLabel,
          episodesByLang: firstSeason?.episodesByLang || { VF: [], VOSTFR: [] },
          seasons: mergedSeasons,
          seasonsCount: mergedSeasons.length,
        };
      } else {
        const baseSeedSeasons: AnimeSeasonDetail[] =
          series.seasons && series.seasons.length > 0
            ? series.seasons.map((entry) => {
                const scopedDetail = series.isSeed
                  ? buildSeedDetail(scopeSeriesToSeason(series, entry.seasonNumber))
                  : {
                      episodesByLang: { VF: [] as EpisodeItem[], VOSTFR: [] as EpisodeItem[] },
                    };
                return {
                  ...entry,
                  hasVf: scopedDetail.episodesByLang.VF.length > 0,
                  hasVostfr: scopedDetail.episodesByLang.VOSTFR.length > 0,
                  vfEpisodesCount: scopedDetail.episodesByLang.VF.length,
                  vostfrEpisodesCount: scopedDetail.episodesByLang.VOSTFR.length,
                  episodesByLang: scopedDetail.episodesByLang,
                };
              })
            : [
                {
                  seasonNumber: 1,
                  label: 'Saison 1',
                  slug: series.slug,
                  hasVf: Boolean(series.isSeed && detail.episodesByLang.VF.length > 0),
                  hasVostfr: Boolean(series.isSeed && detail.episodesByLang.VOSTFR.length > 0),
                  vfEpisodesCount: series.isSeed ? detail.episodesByLang.VF.length : 0,
                  vostfrEpisodesCount: series.isSeed ? detail.episodesByLang.VOSTFR.length : 0,
                  episodesByLang: series.isSeed
                    ? detail.episodesByLang
                    : { VF: [], VOSTFR: [] },
                },
              ];

        const seedWithStored = mergeSeasonDetailsWithStored(baseSeedSeasons, storedSeasons);
        const seedSeasonsAll = applyAdminOverrideToSeasonDetails(
          series,
          seedWithStored,
          adminOverride
        );
        const seedSeasons = seedSeasonsAll.filter(
          (s) =>
            s.episodesByLang.VF.length > 0 ||
            s.episodesByLang.VOSTFR.length > 0 ||
            Boolean(adminOverride?.manualSeasons?.some((ms) => ms.seasonNumber === s.seasonNumber))
        );

        const totalSeedVf = seedSeasons.reduce((acc, s) => acc + s.episodesByLang.VF.length, 0);
        const totalSeedVostfr = seedSeasons.reduce(
          (acc, s) => acc + s.episodesByLang.VOSTFR.length,
          0
        );

        if (totalSeedVf === 0 && totalSeedVostfr === 0 && seedSeasons.length === 0) {
          const reason = hasSourceBindings
            ? "Cet animé est en cours d'ajout. Revenez très bientôt !"
            : "Cet animé n'est pas disponible dans StreamApp pour le moment.";
          if (!hasSourceBindings) {
            memoryStore.saveAvailability({
              animeId: series.id,
              title: series.title,
              available: false,
              vfEpisodesCount: 0,
              vostfrEpisodesCount: 0,
              sourcesFingerprint: dynamicFingerprint,
              checkedBy: 'user',
              reason,
            });
          }
          detail = {
            ...detail,
            hasVf: Boolean(
              adminOverride?.source1VfPath ||
                adminOverride?.source2VfPath ||
                adminOverride?.source3VfPath
            ),
            hasVostfr: Boolean(
              adminOverride?.source1VostfrPath ||
                adminOverride?.source2VostfrPath ||
                adminOverride?.source3VostfrPath
            ),
            vfEpisodesCount: 0,
            vostfrEpisodesCount: 0,
            isAvailable: hasSourceBindings,
            availabilityMessage: reason,
            episodesByLang: { VF: [], VOSTFR: [] },
            seasons: [],
            seasonsCount: 0,
          };
          res.json(detail);
          return;
        }

        const primarySeedSeason = seedSeasons[0];
        const rememberedPlayerLabel = memoryStore.getRememberedSeriesPlayerLabel(
          series.id,
          totalSeedVf > 0 ? 'VF' : 'VOSTFR',
          primarySeedSeason?.seasonNumber || 1
        );

        detail = {
          ...detail,
          hasVf: totalSeedVf > 0,
          hasVostfr: totalSeedVostfr > 0,
          defaultLang: totalSeedVf > 0 ? 'VF' : 'VOSTFR',
          vfEpisodesCount: totalSeedVf,
          vostfrEpisodesCount: totalSeedVostfr,
          isAvailable: totalSeedVf > 0 || totalSeedVostfr > 0 || hasSourceBindings,
          rememberedPlayerLabel,
          episodesByLang: primarySeedSeason?.episodesByLang || { VF: [], VOSTFR: [] },
          seasons: seedSeasons,
          seasonsCount: seedSeasons.length,
        };
      }

      res.json(detail);
    } catch {
      res.status(500).json({ error: 'Erreur lors du chargement de la fiche.' });
    }
  });

  app.post('/api/resolve', async (req, res) => {
    try {
      cleanExpiredTokens();
      const body = req.body as Record<string, unknown>;
      const animeId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
      const episodeNumber = typeof body.episodeNumber === 'number' ? Math.floor(body.episodeNumber) : 1;
      const seasonNumber =
        typeof body.seasonNumber === 'number' && Number.isFinite(body.seasonNumber) && body.seasonNumber >= 1
          ? Math.min(20, Math.floor(body.seasonNumber))
          : 1;
      const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
      const explicitHostIndex =
        typeof body.hostIndex === 'number' && body.hostIndex >= 0
          ? Math.floor(body.hostIndex)
          : undefined;

      if (!animeId || !Number.isFinite(episodeNumber) || episodeNumber < 1 || episodeNumber > 5000) {
        res.status(400).json({ error: 'Paramètres épisode invalides.' });
        return;
      }

      const { items: catalog } = await getSyncedCatalog();
      const series = findSeriesInCatalog(catalog, animeId);
      if (!series) {
        res.status(404).json({
          isAvailable: false,
          sourceStatus: 'unavailable',
          error: "Cet animé n'est pas disponible dans StreamApp.",
        });
        return;
      }
      const seriesForSeason = scopeSeriesToSeason(series, seasonNumber);

      const downloadOnly = body.intent === 'download';
      const override = memoryStore.getOverride(series.id);
      const hasManualEp = Boolean(
        override &&
          (lang === 'VF' ? override.vfEpisodes : override.vostfrEpisodes).some(
            (e) =>
              clampSeasonNumber(e.seasonNumber) === seasonNumber &&
              e.episodeNumber === episodeNumber
          )
      );

      const sourceCfgForResolve = memoryStore.getSourceConfig();
      const storedModeForResolve = sourceCfgForResolve.storedIframesMode || 'fallback';
      const hasStoredMirrorsForEp =
        storedModeForResolve !== 'off' &&
        (memoryStore.getRememberedWorkingIframes(series.id, lang, episodeNumber, seasonNumber)
          .length > 0 ||
          memoryStore.getRememberedWorkingIframes(
            series.id,
            lang === 'VF' ? 'VOSTFR' : 'VF',
            episodeNumber,
            seasonNumber
          ).length > 0);
      const cachedAvailability = memoryStore.getAvailability(
        series.id,
        undefined,
        getDynamicSourcesFingerprint()
      );
      if (
        !hasManualEp &&
        !hasStoredMirrorsForEp &&
        ((cachedAvailability && !cachedAvailability.available) || series.isAvailable === false)
      ) {
        const msg = sanitizeVisitorMessage(
          cachedAvailability?.reason,
          "Cet animé n'est pas disponible dans StreamApp."
        );
        res.json({
          token: '',
          animeId: series.id,
          animeTitle: series.title,
          seasonNumber,
          episodeNumber,
          lang,
          playerLabel: '',
          format: 'MP4',
          quality: '',
          streamUrl: '',
          downloadUrl: '',
          hasDirectDownload: false,
          isLiveSource: false,
          isAvailable: false,
          sourceStatus: 'unavailable',
          sourceMessage: msg,
        } satisfies ResolveResponse);
        return;
      }

      const resolvedLang: LanguageMode =
        lang === 'VF' && !seriesForSeason.hasVf
          ? seriesForSeason.hasVostfr
            ? 'VOSTFR'
            : lang
          : lang === 'VOSTFR' && !seriesForSeason.hasVostfr
          ? seriesForSeason.hasVf
            ? 'VF'
            : lang
          : lang;

      const excludePlayerLabel =
        typeof body.excludePlayerLabel === 'string' ? body.excludePlayerLabel.trim() : '';

      if (downloadOnly && excludePlayerLabel) {
        memoryStore.saveWatchOnlyHostForEpisode({
          animeId: series.id,
          seasonNumber,
          lang: resolvedLang,
          episodeNumber,
          playerLabel: excludePlayerLabel,
        });
        invalidateEpisodeResolveCache(series.id, seasonNumber, resolvedLang, episodeNumber);
      }

      const initialWatchOnlyExclusions = downloadOnly
        ? memoryStore.getWatchOnlyHostsForEpisode(
            series.id,
            resolvedLang,
            episodeNumber,
            seasonNumber
          )
        : [];
      const anyMemPlayer = memoryStore.getRememberedPlayer(
        series.id,
        resolvedLang,
        episodeNumber,
        seasonNumber
      );
      const hadKnownWatchOnly =
        initialWatchOnlyExclusions.length > 0 || anyMemPlayer?.format === 'EMBED';

      const remembered =
        explicitHostIndex === undefined
          ? downloadOnly
            ? memoryStore.getRememberedDownloadPlayer(
                series.id,
                resolvedLang,
                episodeNumber,
                seasonNumber
              )
            : anyMemPlayer
          : null;

      let resolved = await resolveFromConfiguredSources(
        seriesForSeason,
        episodeNumber,
        resolvedLang,
        explicitHostIndex ?? remembered?.hostIndex,
        explicitHostIndex === undefined ? remembered?.playerLabel : undefined,
        downloadOnly,
        0,
        seasonNumber,
        explicitHostIndex === undefined ? remembered?.source : undefined,
        initialWatchOnlyExclusions
      );

      const hasLiveSources = getDeduplicatedActiveSlots().length > 0;

      const canUseStoredMirrors = storedModeForResolve !== 'off';

      // Immediate rescue bot pass on user download when current/remembered host is watch-only or unavailable:
      // excludes the watch-only host(s) for THIS exact episode and probes all alternatives across active sources & stored iframes.
      if (
        downloadOnly &&
        (hasLiveSources || canUseStoredMirrors) &&
        (resolved.hasDirectDownload === false ||
          resolved.format === 'EMBED' ||
          !resolved.remoteMp4Url ||
          (resolved.sourceStatus !== 'live_mp4' && resolved.sourceStatus !== 'live_embed'))
      ) {
        if (
          resolved.playerLabel &&
          (resolved.format === 'EMBED' || resolved.hasDirectDownload === false)
        ) {
          memoryStore.saveWatchOnlyHostForEpisode({
            animeId: series.id,
            seasonNumber,
            lang: resolvedLang,
            episodeNumber,
            playerLabel: resolved.playerLabel,
            embedUrl: resolved.embedUrl,
          });
        }
        invalidateEpisodeResolveCache(series.id, seasonNumber, resolvedLang, episodeNumber);
        const updatedExclusions = memoryStore.getWatchOnlyHostsForEpisode(
          series.id,
          resolvedLang,
          episodeNumber,
          seasonNumber
        );
        const rescueResolved = await resolveFromConfiguredSources(
          seriesForSeason,
          episodeNumber,
          resolvedLang,
          undefined,
          undefined,
          true,
          13,
          seasonNumber,
          undefined,
          updatedExclusions
        );
        if (
          rescueResolved.hasDirectDownload !== false &&
          rescueResolved.format !== 'EMBED' &&
          (rescueResolved.remoteMp4Url ||
            rescueResolved.sourceStatus === 'live_mp4' ||
            rescueResolved.sourceOrigin === 'admin')
        ) {
          resolved = rescueResolved;
        }
      }

      // Self-heal on first click for playback if remembered host/source failed or returned fallback_demo
      if (
        !downloadOnly &&
        explicitHostIndex === undefined &&
        (hasLiveSources || canUseStoredMirrors) &&
        resolved.sourceStatus !== 'live_mp4' &&
        resolved.sourceStatus !== 'live_embed'
      ) {
        invalidateEpisodeResolveCache(series.id, seasonNumber, resolvedLang, episodeNumber);
        const retryResolved = await resolveFromConfiguredSources(
          seriesForSeason,
          episodeNumber,
          resolvedLang,
          undefined,
          undefined,
          false,
          7,
          seasonNumber,
          undefined,
          []
        );
        if (
          retryResolved.sourceStatus === 'live_mp4' ||
          retryResolved.sourceStatus === 'live_embed'
        ) {
          resolved = retryResolved;
        }
      }

      const existingIsFinishedDownloadable = memoryStore.isEpisodeFinishedForBackgroundBot(
        series.id,
        resolvedLang,
        episodeNumber,
        seasonNumber
      );

      if (
        resolved.format === 'EMBED' &&
        (resolved.sourceStatus === 'live_embed' || resolved.hasDirectDownload === false)
      ) {
        memoryStore.saveWatchOnlyHostForEpisode({
          animeId: series.id,
          seasonNumber,
          lang: resolvedLang,
          episodeNumber,
          playerLabel: resolved.playerLabel,
          embedUrl: resolved.embedUrl,
        });
      }

      const shouldRecordWorkingPlayer =
        !isIgnoredVideoHost(resolved.playerLabel) &&
        (resolved.sourceStatus === 'live_mp4' ||
          resolved.sourceStatus === 'live_embed' ||
          (!hasLiveSources && (explicitHostIndex !== undefined || !remembered))) &&
        !(downloadOnly && resolved.format === 'EMBED' && existingIsFinishedDownloadable);

      if (shouldRecordWorkingPlayer && resolved.selectedHostIndex !== undefined) {
        const allowStoreIframes = sourceCfgForResolve.storeIframesEnabled !== false;
        memoryStore.saveWorkingPlayer({
          animeId: series.id,
          seasonNumber,
          lang: resolvedLang,
          episodeNumber,
          hostIndex: resolved.selectedHostIndex,
          playerLabel: resolved.playerLabel,
          format: resolved.format,
          quality: resolved.quality,
          source:
            resolved.sourceOrigin === 'source1' ||
            resolved.sourceOrigin === 'source2' ||
            resolved.sourceOrigin === 'source3'
              ? resolved.sourceOrigin
              : undefined,
          embedUrl:
            allowStoreIframes && resolved.embedUrl && isStableIframeUrl(resolved.embedUrl)
              ? resolved.embedUrl
              : undefined,
          workingIframes: allowStoreIframes ? resolved.workingIframes : undefined,
        });
      }

      const fromMemory = Boolean(
        explicitHostIndex === undefined &&
          remembered &&
          (resolved.selectedHostIndex === remembered.hostIndex ||
            resolved.playerLabel.trim().toLowerCase() ===
              remembered.playerLabel.trim().toLowerCase())
      );

      const token = crypto.randomUUID();
      const epPad = String(episodeNumber).padStart(3, '0');
      const seasonTag = seasonNumber > 1 ? `-s${seasonNumber}` : '';
      const filename = `${series.slug}${seasonTag}-ep-${epPad}-${resolvedLang.toLowerCase()}.mp4`;

      resolvedTokens.set(token, {
        token,
        createdAt: Date.now(),
        filename,
        animeId: series.id,
        seasonNumber,
        episodeNumber,
        lang: resolvedLang,
        remoteMp4Url: resolved.remoteMp4Url,
        embedUrl: resolved.embedUrl,
        referer: resolved.referer,
        qualityUrls: resolved.qualityUrls,
        nativeHeight: resolved.nativeHeight,
        playerLabel: resolved.playerLabel,
        format:
          resolved.format === 'HLS'
            ? 'HLS'
            : resolved.format === 'VIDEO'
            ? 'VIDEO'
            : 'MP4',
        quality: resolved.quality,
        isLiveSource: resolved.isLiveSource,
      });

      const downloadFallbackParams = `animeId=${encodeURIComponent(series.id)}&s=${seasonNumber}&ep=${episodeNumber}&lang=${resolvedLang}`;
      const useHlsProxy = resolved.format === 'HLS';
      const availableQualities: QualityOption[] = resolved.availableQualities.map((q) => ({
        quality: q.quality,
        label: q.label,
        streamUrl: useHlsProxy
          ? `/api/hls-proxy/${encodeURIComponent(token)}?q=${encodeURIComponent(q.quality)}`
          : `/api/stream/${encodeURIComponent(token)}?q=${encodeURIComponent(q.quality)}`,
        downloadUrl: `/api/download/${encodeURIComponent(token)}?q=${encodeURIComponent(q.quality)}&${downloadFallbackParams}`,
        isAutoConverted: false,
      }));

      const defaultOption =
        availableQualities.find((q) => q.quality === resolved.quality) || availableQualities[0];

      const canDirectDownload = resolved.hasDirectDownload !== false;

      const payload: ResolveResponse = {
        token,
        animeId: series.id,
        animeTitle: series.title,
        seasonNumber,
        episodeNumber,
        lang: resolvedLang,
        playerLabel: resolved.playerLabel,
        format: resolved.format,
        quality: resolved.quality,
        streamUrl:
          defaultOption?.streamUrl ||
          (useHlsProxy
            ? `/api/hls-proxy/${encodeURIComponent(token)}`
            : `/api/stream/${encodeURIComponent(token)}`),
        downloadUrl:
          defaultOption?.downloadUrl ||
          `/api/download/${encodeURIComponent(token)}?${downloadFallbackParams}`,
        embedUrl: resolved.embedUrl,
        hasDirectDownload: canDirectDownload,
        availableHosts: resolved.availableHosts,
        selectedHostIndex: resolved.selectedHostIndex,
        fallbackHostIndices: resolved.fallbackHostIndices,
        availableQualities: availableQualities.length > 0 ? availableQualities : undefined,
        selectedQuality: resolved.quality,
        isLiveSource: resolved.isLiveSource,
        isAvailable: true,
        fromMemory,
        rescuedFromWatchOnly: Boolean(
          canDirectDownload && resolved.format !== 'EMBED' && hadKnownWatchOnly
        ),
        sourceOrigin: resolved.sourceOrigin,
        durationSec: resolved.durationSec,
        sourceStatus: resolved.sourceStatus,
        sourceMessage: resolved.sourceMessage
          ? sanitizeVisitorMessage(resolved.sourceMessage, 'Épisode prêt pour la lecture.')
          : undefined,
      };

      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Impossible de résoudre le lecteur vidéo.' });
    }
  });

  app.get('/api/memory', (_req, res) => {
    res.json(memoryStore.getSnapshot());
  });

  app.post('/api/memory/player', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const animeId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
    const episodeNumber = typeof body.episodeNumber === 'number' ? Math.floor(body.episodeNumber) : 1;
    const seasonNumber =
      typeof body.seasonNumber === 'number' && Number.isFinite(body.seasonNumber) && body.seasonNumber >= 1
        ? Math.min(20, Math.floor(body.seasonNumber))
        : 1;
    const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
    const hostIndex = typeof body.hostIndex === 'number' ? Math.floor(body.hostIndex) : 0;
    const playerLabel = typeof body.playerLabel === 'string' ? body.playerLabel.trim() : '';
    const format =
      body.format === 'EMBED' || body.format === 'HLS' || body.format === 'VIDEO'
        ? body.format
        : 'MP4';
    const quality = typeof body.quality === 'string' ? body.quality.trim() : '720P';
    const source =
      body.source === 'source1' || body.source === 'source2' || body.source === 'source3'
        ? body.source
        : undefined;

    if (!animeId || !playerLabel || episodeNumber < 1 || hostIndex < 0) {
      res.status(400).json({ error: 'Paramètres mémoire invalides.' });
      return;
    }

    if (isIgnoredVideoHost(playerLabel)) {
      res.json({ ok: true, ignored: true, summary: memoryStore.getSummary() });
      return;
    }

    const embedUrl =
      typeof body.embedUrl === 'string' && isStableIframeUrl(body.embedUrl)
        ? body.embedUrl.trim()
        : undefined;
    memoryStore.saveWorkingPlayer({
      animeId,
      seasonNumber,
      lang,
      episodeNumber,
      hostIndex,
      playerLabel,
      format,
      quality,
      source,
      embedUrl,
    });
    res.json({ ok: true, summary: memoryStore.getSummary() });
  });

  app.delete('/api/memory', requireAdminAuth, (_req, res) => {
    resolvedEpisodeStreamCache.clear();
    memoryStore.clearAll();
    res.json({ ok: true, summary: memoryStore.getSummary() });
  });

  app.post('/api/batch-resolve', async (req, res) => {
    try {
      cleanExpiredTokens();
      const body = req.body as Record<string, unknown>;
      const animeId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
      const seasonNumber =
        typeof body.seasonNumber === 'number' && Number.isFinite(body.seasonNumber) && body.seasonNumber >= 1
          ? Math.min(20, Math.floor(body.seasonNumber))
          : 1;
      const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
      const rawEps = Array.isArray(body.episodeNumbers) ? body.episodeNumbers : [];
      const episodeNumbers = Array.from(
        new Set(
          rawEps
            .map((n) => (typeof n === 'number' ? Math.floor(n) : Number.parseInt(String(n), 10)))
            .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5000)
        )
      )
        .sort((a, b) => a - b)
        .slice(0, 24);

      if (!animeId || episodeNumbers.length === 0) {
        res.status(400).json({ error: 'Sélectionnez au moins un épisode valide (max 24).' });
        return;
      }

      const { items: catalog } = await getSyncedCatalog();
      const series = findSeriesInCatalog(catalog, animeId);
      if (!series) {
        res.status(404).json({ error: "Cet animé n'est pas disponible dans StreamApp." });
        return;
      }
      const seriesForSeason = scopeSeriesToSeason(series, seasonNumber);

      const resolvedLang: LanguageMode =
        lang === 'VF' && !seriesForSeason.hasVf
          ? seriesForSeason.hasVostfr
            ? 'VOSTFR'
            : lang
          : lang === 'VOSTFR' && !seriesForSeason.hasVostfr
          ? seriesForSeason.hasVf
            ? 'VF'
            : lang
          : lang;

      const hasLiveSources = getDeduplicatedActiveSlots().length > 0;
      let s1BlockedUntil = 0;
      let s2BlockedUntil = 0;
      let s3BlockedUntil = 0;

      const poolResult = await runDownloadBotPool({
        episodeNumbers,
        lang: resolvedLang,
        maxLanes: 3,
        probeEpisode: async (epNum, botLane): Promise<BatchResolveEpisodeResult> => {
          const rememberedDl = memoryStore.getRememberedDownloadPlayer(
            series.id,
            resolvedLang,
            epNum,
            seasonNumber
          );
          const allowS1 = Date.now() >= s1BlockedUntil;
          const allowS2 = Date.now() >= s2BlockedUntil;
          const allowS3 = Date.now() >= s3BlockedUntil;
          if (!allowS1 && !allowS2 && !allowS3) {
            return {
              episodeNumber: epNum,
              lang: resolvedLang,
              downloadable: false,
              reason: 'Épisode temporairement indisponible. Réessayez dans un instant.',
            };
          }

          const epWatchOnlyExclusions = memoryStore.getWatchOnlyHostsForEpisode(
            series.id,
            resolvedLang,
            epNum,
            seasonNumber
          );
          let resolved = await resolveFromConfiguredSources(
            seriesForSeason,
            epNum,
            resolvedLang,
            rememberedDl?.hostIndex,
            rememberedDl?.playerLabel,
            true,
            botLane,
            seasonNumber,
            rememberedDl?.source,
            epWatchOnlyExclusions
          );

          if (
            hasLiveSources &&
            resolved.sourceStatus !== 'bot_blocked' &&
            (!resolved.hasDirectDownload || resolved.format === 'EMBED')
          ) {
            if (resolved.playerLabel) {
              memoryStore.saveWatchOnlyHostForEpisode({
                animeId: series.id,
                seasonNumber,
                lang: resolvedLang,
                episodeNumber: epNum,
                playerLabel: resolved.playerLabel,
                embedUrl: resolved.embedUrl,
              });
            }
            const nextExclusions = memoryStore.getWatchOnlyHostsForEpisode(
              series.id,
              resolvedLang,
              epNum,
              seasonNumber
            );
            const rescueRes = await resolveFromConfiguredSources(
              seriesForSeason,
              epNum,
              resolvedLang,
              undefined,
              undefined,
              true,
              botLane + 21,
              seasonNumber,
              undefined,
              nextExclusions
            );
            if (rescueRes.hasDirectDownload && rescueRes.format !== 'EMBED') {
              resolved = rescueRes;
            }
          }

          if (resolved.sourceStatus === 'bot_blocked') {
            if (resolved.sourceOrigin === 'source1') s1BlockedUntil = Date.now() + 30_000;
            if (resolved.sourceOrigin === 'source2') s2BlockedUntil = Date.now() + 30_000;
            if (resolved.sourceOrigin === 'source3') s3BlockedUntil = Date.now() + 30_000;
          }

          const isDownloadable = Boolean(
            resolved &&
              resolved.sourceStatus !== 'bot_blocked' &&
              resolved.hasDirectDownload &&
              resolved.format !== 'EMBED' &&
              (resolved.isLiveSource || !hasLiveSources)
          );

          if (!isDownloadable) {
            return {
              episodeNumber: epNum,
              lang: resolvedLang,
              downloadable: false,
              playerLabel: resolved.playerLabel || undefined,
              format: resolved.format,
              sourceOrigin: resolved.sourceOrigin,
              reason:
                resolved.sourceStatus === 'bot_blocked'
                  ? 'Épisode temporairement indisponible.'
                  : 'Disponible uniquement en lecture en ligne.',
            };
          }

          if (
            !isIgnoredVideoHost(resolved.playerLabel) &&
            resolved.selectedHostIndex !== undefined &&
            (resolved.sourceStatus === 'live_mp4' ||
              resolved.isLiveSource ||
              resolved.sourceOrigin === 'admin')
          ) {
            const allowStoreIframes = memoryStore.getSourceConfig().storeIframesEnabled !== false;
            memoryStore.saveWorkingPlayer({
              animeId: series.id,
              seasonNumber,
              lang: resolvedLang,
              episodeNumber: epNum,
              hostIndex: resolved.selectedHostIndex,
              playerLabel: resolved.playerLabel,
              format: resolved.format,
              quality: resolved.quality,
              source:
                resolved.sourceOrigin === 'source1' ||
                resolved.sourceOrigin === 'source2' ||
                resolved.sourceOrigin === 'source3'
                  ? resolved.sourceOrigin
                  : undefined,
              embedUrl:
                allowStoreIframes && resolved.embedUrl && isStableIframeUrl(resolved.embedUrl)
                  ? resolved.embedUrl
                  : undefined,
              workingIframes: allowStoreIframes ? resolved.workingIframes : undefined,
            });
          }

          const token = crypto.randomUUID();
          const epPad = String(epNum).padStart(3, '0');
          const seasonTag = seasonNumber > 1 ? `-s${seasonNumber}` : '';
          const filename = `${series.slug}${seasonTag}-ep-${epPad}-${resolvedLang.toLowerCase()}.mp4`;

          resolvedTokens.set(token, {
            token,
            createdAt: Date.now(),
            filename,
            animeId: series.id,
            seasonNumber,
            episodeNumber: epNum,
            lang: resolvedLang,
            remoteMp4Url: resolved.remoteMp4Url,
            embedUrl: resolved.embedUrl,
            referer: resolved.referer,
            qualityUrls: resolved.qualityUrls,
            nativeHeight: resolved.nativeHeight,
            playerLabel: resolved.playerLabel,
            format:
              resolved.format === 'HLS'
                ? 'HLS'
                : resolved.format === 'VIDEO'
                ? 'VIDEO'
                : 'MP4',
            quality: resolved.quality,
            isLiveSource: resolved.isLiveSource,
          });

          const streamPath =
            resolved.format === 'HLS'
              ? `/api/hls-proxy/${encodeURIComponent(token)}?q=${encodeURIComponent(resolved.quality)}`
              : `/api/stream/${encodeURIComponent(token)}?q=${encodeURIComponent(resolved.quality)}`;

          return {
            episodeNumber: epNum,
            lang: resolvedLang,
            downloadable: true,
            token,
            downloadUrl: `/api/download/${encodeURIComponent(token)}?q=${encodeURIComponent(resolved.quality)}&animeId=${encodeURIComponent(series.id)}&s=${seasonNumber}&ep=${epNum}&lang=${resolvedLang}`,
            streamUrl: streamPath,
            playerLabel: resolved.playerLabel,
            quality: resolved.quality,
            format: resolved.format,
            sourceOrigin: resolved.sourceOrigin,
          };
        },
      });

      res.json({
        animeId: series.id,
        animeTitle: series.title,
        seasonNumber,
        lang: resolvedLang,
        botsUsed: poolResult.botsUsed,
        downloadableCount: poolResult.results.filter((r) => r.downloadable).length,
        totalRequested: episodeNumbers.length,
        results: poolResult.results,
      });
    } catch {
      res.status(500).json({ error: 'Erreur lors de la vérification par lot des épisodes.' });
    }
  });

  app.get('/api/source1/diagnose', async (req, res) => {
    try {
      const animeId = typeof req.query.anime === 'string' ? req.query.anime.trim().toLowerCase() : 'naruto';
      const episodeNumber = Math.max(1, Math.min(5000, Number.parseInt(String(req.query.ep || '1'), 10) || 1));
      const lang: LanguageMode = req.query.lang === 'VF' ? 'VF' : 'VOSTFR';

      const { items: catalog } = await getSyncedCatalog();
      const series = findSeriesInCatalog(catalog, animeId);
      if (!series) {
        res.status(404).json({ error: 'Série animée introuvable dans le catalogue.' });
        return;
      }

      const result = await resolveFromSource1Live(series, episodeNumber, lang);
      res.json({
        configured: Boolean(SOURCE1_BASE_URL),
        animeId: series.id,
        episodeNumber,
        lang,
        resolvedStatus: result.sourceStatus,
        isLiveSource: result.isLiveSource,
        hasDirectMp4: Boolean(result.remoteMp4Url),
        hasEmbedFallback: Boolean(result.embedUrl),
        playerLabel: result.playerLabel,
        message: result.sourceMessage || 'Flux vidéo résolu avec succès.',
        diagnostics: result.diagnostics || null,
      });
    } catch {
      res.status(500).json({ error: 'Diagnostic impossible.' });
    }
  });

  app.get('/api/source1/diagnose-search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : 'naruto';
      const searchRes = await fetchLiveSource1Search(q);
      res.json({
        configured: Boolean(SOURCE1_BASE_URL),
        query: q,
        asidsTried: searchRes.asidsTried,
        ajaxStatus: searchRes.ajaxStatus,
        fallbackUsed: searchRes.fallbackUsed,
        antiBotBlocked: searchRes.antiBotBlocked,
        matchesCount: searchRes.entries.length,
        sampleTitles: searchRes.entries.slice(0, 10).map((e) => e.title),
      });
    } catch {
      res.status(500).json({ error: 'Diagnostic recherche impossible.' });
    }
  });

  app.get('/api/hls-proxy/:token', async (req, res) => {
    const token = String(req.params.token || '');
    const entry = resolvedTokens.get(token);
    if (!entry) {
      res.status(404).json({ error: 'Session de lecture expirée.' });
      return;
    }

    const rawU = typeof req.query.u === 'string' ? req.query.u.trim() : '';
    const requestedQ = typeof req.query.q === 'string' ? req.query.q.trim().toUpperCase() : '';
    const targetUrl = rawU
      ? rawU
      : (requestedQ && entry.qualityUrls[requestedQ]) || entry.remoteMp4Url;

    if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
      res.status(400).json({ error: 'Flux HLS invalide.' });
      return;
    }

    const headers: Record<string, string> = { Accept: '*/*' };
    if (entry.referer && isSafePublicHttpUrl(entry.referer)) {
      headers.Referer = entry.referer;
    }

    let upstream: globalThis.Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const candidate = await fetchWithTimeout(targetUrl, { headers }, 18000);
        if (candidate.ok && candidate.body) {
          upstream = candidate;
          break;
        }
        if (candidate.status >= 500 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        res.status(502).json({ error: 'Flux HLS indisponible.' });
        return;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
      }
    }

    if (!upstream || !upstream.body) {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Flux HLS indisponible.' });
      }
      return;
    }

    try {
      const contentType = upstream.headers.get('content-type') || '';
      const finalUrl = upstream.url || targetUrl;
      if (isHlsStreamUrl(finalUrl, undefined, contentType)) {
        const playlistText = await upstream.text();
        if (isHtmlPayloadSample(contentType, playlistText)) {
          res.status(502).json({ error: 'Flux HLS protégé ou expiré.' });
          return;
        }
        const rewritten = rewriteHlsPlaylistUrls(
          playlistText,
          finalUrl,
          `/api/hls-proxy/${encodeURIComponent(token)}`
        );
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
        return;
      }

      const reader = upstream.body.getReader();
      const firstRead = await reader.read();
      if (firstRead.done) {
        res.status(502).json({ error: 'Segment vidéo vide.' });
        return;
      }
      const firstBuf = Buffer.from(firstRead.value);
      const firstSample = firstBuf.subarray(0, 256).toString('utf8');
      if (isHtmlPayloadSample(contentType, firstSample)) {
        res.status(502).json({ error: 'Segment vidéo invalide.' });
        return;
      }
      if (firstSample.trimStart().startsWith('#EXTM3U')) {
        const restChunks: Buffer[] = [firstBuf];
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          restChunks.push(Buffer.from(next.value));
        }
        const rewritten = rewriteHlsPlaylistUrls(
          Buffer.concat(restChunks).toString('utf8'),
          finalUrl,
          `/api/hls-proxy/${encodeURIComponent(token)}`
        );
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
        return;
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', contentType || 'video/mp2t');
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (!res.write(firstBuf)) {
        await new Promise<void>((resolve) => {
          res.once('drain', resolve);
          res.once('close', resolve);
        });
      }
      while (!res.destroyed && !res.writableEnded) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0 && !res.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => {
            res.once('drain', resolve);
            res.once('close', resolve);
          });
        }
      }
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    } catch {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Flux HLS indisponible.' });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  });

  app.get('/api/stream/:token', async (req, res) => {
    const token = String(req.params.token || '');
    const entry = resolvedTokens.get(token);
    if (!entry) {
      res.status(404).json({ error: 'Session de lecture expirée.' });
      return;
    }

    const requestedQ = typeof req.query.q === 'string' ? req.query.q.trim().toUpperCase() : '';
    const targetStreamUrl = (requestedQ && entry.qualityUrls[requestedQ]) || entry.remoteMp4Url;

    if (targetStreamUrl && isSafePublicHttpUrl(targetStreamUrl)) {
      const streamed = await streamRemoteVideoResilient(targetStreamUrl, req, res, {
        referer: entry.referer,
        isDownload: false,
        timeoutMs: 18000,
        maxResumeAttempts: 3,
      });
      if (streamed || res.headersSent) {
        return;
      }

      // Upstream CDN link failed or expired before headers — auto-re-resolve once without forcing a manual episode switch
      if (entry.animeId && entry.episodeNumber && entry.lang) {
        invalidateEpisodeResolveCache(
          entry.animeId,
          entry.seasonNumber || 1,
          entry.lang,
          entry.episodeNumber
        );
        try {
          const { items: catalog } = await getSyncedCatalog();
          const series = findSeriesInCatalog(catalog, entry.animeId);
          if (series) {
            const seasonNum = entry.seasonNumber || 1;
            const fresh = await resolveFromConfiguredSources(
              scopeSeriesToSeason(series, seasonNum),
              entry.episodeNumber,
              entry.lang,
              undefined,
              undefined,
              false,
              11,
              seasonNum
            );
            const retryUrl =
              (requestedQ && fresh.qualityUrls[requestedQ]) || fresh.remoteMp4Url;
            if (retryUrl && retryUrl !== targetStreamUrl && isSafePublicHttpUrl(retryUrl)) {
              entry.remoteMp4Url = fresh.remoteMp4Url;
              entry.qualityUrls = fresh.qualityUrls;
              entry.referer = fresh.referer;
              const retried = await streamRemoteVideoResilient(retryUrl, req, res, {
                referer: fresh.referer,
                isDownload: false,
                timeoutMs: 18000,
                maxResumeAttempts: 3,
              });
              if (retried || res.headersSent) {
                return;
              }
            }
          }
        } catch {
          // Fall through to honest 502 error below
        }
      }
    }

    // Never silently serve the 6s demo clip when real streaming sources are configured
    if (getDeduplicatedActiveSlots().length > 0) {
      if (!res.headersSent) {
        res.status(502).json({
          error: 'Flux vidéo temporairement indisponible, bascule vers un autre lecteur…',
        });
      }
      return;
    }

    sendFileWithRanges(req, res, DEMO_EPISODE_PATH, 'video/mp4');
  });

  async function recoverDownloadTokenEntry(
    token: string,
    animeIdRaw: unknown,
    epRaw: unknown,
    langRaw: unknown,
    seasonRaw?: unknown
  ): Promise<ResolvedTokenEntry | null> {
    const existing = resolvedTokens.get(token);
    if (existing) return existing;

    const animeId = typeof animeIdRaw === 'string' ? animeIdRaw.trim().toLowerCase() : '';
    const epNum = Number.parseInt(String(epRaw ?? ''), 10);
    const parsedSeason = Number.parseInt(String(seasonRaw ?? '1'), 10);
    const seasonNumber = Number.isFinite(parsedSeason) && parsedSeason >= 1 ? Math.min(20, parsedSeason) : 1;
    const lang: LanguageMode = langRaw === 'VOSTFR' ? 'VOSTFR' : 'VF';
    if (!animeId || !Number.isFinite(epNum) || epNum < 1 || epNum > 5000) {
      return null;
    }

    const { items: catalog } = await getSyncedCatalog();
    const series = findSeriesInCatalog(catalog, animeId);
    if (!series) return null;
    const seriesForSeason = scopeSeriesToSeason(series, seasonNumber);

    const excludedHosts = memoryStore.getWatchOnlyHostsForEpisode(
      series.id,
      lang,
      epNum,
      seasonNumber
    );
    const fresh = await resolveFromConfiguredSources(
      seriesForSeason,
      epNum,
      lang,
      undefined,
      undefined,
      true,
      0,
      seasonNumber,
      undefined,
      excludedHosts
    );
    if (!fresh.hasDirectDownload || fresh.format === 'EMBED') {
      return null;
    }

    const epPad = String(epNum).padStart(3, '0');
    const seasonTag = seasonNumber > 1 ? `-s${seasonNumber}` : '';
    const recovered: ResolvedTokenEntry = {
      token,
      createdAt: Date.now(),
      filename: `${series.slug}${seasonTag}-ep-${epPad}-${lang.toLowerCase()}.mp4`,
      animeId: series.id,
      seasonNumber,
      episodeNumber: epNum,
      lang,
      remoteMp4Url: fresh.remoteMp4Url,
      embedUrl: fresh.embedUrl,
      referer: fresh.referer,
      qualityUrls: fresh.qualityUrls,
      nativeHeight: fresh.nativeHeight,
      playerLabel: fresh.playerLabel,
      format:
        fresh.format === 'HLS'
          ? 'HLS'
          : fresh.format === 'VIDEO'
          ? 'VIDEO'
          : 'MP4',
      quality: fresh.quality,
      isLiveSource: fresh.isLiveSource,
    };
    resolvedTokens.set(token, recovered);
    return recovered;
  }

  app.get('/api/download-check/:token', async (req, res) => {
    const token = String(req.params.token || '');
    const entry = await recoverDownloadTokenEntry(
      token,
      req.query.animeId,
      req.query.ep,
      req.query.lang,
      req.query.s
    );
    if (!entry) {
      res.status(404).json({ error: 'Lien de téléchargement expiré.', expired: true });
      return;
    }
    if (!entry.remoteMp4Url && !entry.embedUrl && getDeduplicatedActiveSlots().length > 0) {
      res.status(409).json({
        error: 'Téléchargement indisponible sur ce lecteur externe, essayez un autre lecteur.',
      });
      return;
    }

    const requestedQ =
      typeof req.query.q === 'string'
        ? req.query.q.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
        : '';
    const checkUrl = (requestedQ && entry.qualityUrls[requestedQ]) || entry.remoteMp4Url;

    if (checkUrl && isSafePublicHttpUrl(checkUrl)) {
      const isHls = entry.format === 'HLS' || checkUrl.toLowerCase().includes('.m3u8');
      const probe = isHls
        ? await probeHlsStream(checkUrl, entry.referer, 4500)
        : await probeRemoteVideoStream(checkUrl, entry.referer, 4500);
      if (!probe.ok) {
        // Attempt one live re-resolve in case upstream signed CDN link expired
        if (entry.animeId && entry.episodeNumber && entry.lang) {
          resolvedTokens.delete(token);
          const refreshed = await recoverDownloadTokenEntry(
            token,
            entry.animeId,
            entry.episodeNumber,
            entry.lang,
            entry.seasonNumber
          );
          const refreshedUrl =
            refreshed && ((requestedQ && refreshed.qualityUrls[requestedQ]) || refreshed.remoteMp4Url);
          if (refreshed && refreshedUrl && isSafePublicHttpUrl(refreshedUrl)) {
            const retryIsHls = refreshed.format === 'HLS' || refreshedUrl.toLowerCase().includes('.m3u8');
            const retryProbe = retryIsHls
              ? await probeHlsStream(refreshedUrl, refreshed.referer, 4500)
              : await probeRemoteVideoStream(refreshedUrl, refreshed.referer, 4500);
            if (retryProbe.ok) {
              res.json({ ok: true });
              return;
            }
          }
        }
        res.status(409).json({
          error: isHls
            ? 'Flux HLS indisponible ou bloqué par la source externe.'
            : 'Flux MP4 indisponible ou bloqué par la source externe.',
        });
        return;
      }
    }

    res.json({ ok: true });
  });

  app.get('/api/download/:token', async (req, res) => {
    const token = String(req.params.token || '');
    const entry = await recoverDownloadTokenEntry(
      token,
      req.query.animeId,
      req.query.ep,
      req.query.lang,
      req.query.s
    );
    if (!entry) {
      res.status(404).type('text/plain; charset=utf-8').send('Lien de téléchargement expiré.');
      return;
    }

    const requestedQ =
      typeof req.query.q === 'string'
        ? req.query.q.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
        : '';
    const chosenQ = requestedQ || entry.quality;
    const downloadName = chosenQ
      ? entry.filename.replace(/\.mp4$/i, `-${chosenQ.toLowerCase()}.mp4`)
      : entry.filename;

    let targetStreamUrl = (requestedQ && entry.qualityUrls[requestedQ]) || entry.remoteMp4Url;
    let streamFormat: 'MP4' | 'HLS' | 'VIDEO' = entry.format;
    let streamReferer = entry.referer;

    if (!targetStreamUrl && entry.embedUrl && isSafePublicHttpUrl(entry.embedUrl)) {
      try {
        const probe = await extractStreamFromEmbedPage(
          entry.embedUrl,
          entry.referer ||
            getEffectivePrimaryUrlForEngine('source1') ||
            getEffectivePrimaryUrlForEngine('source2') ||
            getEffectivePrimaryUrlForEngine('source3') ||
            entry.embedUrl
        );
        if (probe.stream && probe.stream.options.length > 0) {
          targetStreamUrl = probe.stream.options[0].url;
          streamFormat = probe.stream.format;
          streamReferer = probe.finalUrl;
          entry.remoteMp4Url = targetStreamUrl;
          entry.format = streamFormat;
          entry.referer = streamReferer;
        }
      } catch {
        // Ignore extraction retry failure
      }
    }

    if (streamFormat === 'HLS' && targetStreamUrl && isSafePublicHttpUrl(targetStreamUrl)) {
      const downloaded = await streamHlsAsMergedDownload(targetStreamUrl, req, res, {
        referer: streamReferer,
        downloadFilename: downloadName,
        isDownload: true,
      });
      if (downloaded || res.headersSent) {
        return;
      }

      // If upstream failed before headers, attempt one fresh re-resolve
      if (entry.animeId && entry.episodeNumber && entry.lang) {
        resolvedTokens.delete(token);
        const refreshed = await recoverDownloadTokenEntry(
          token,
          entry.animeId,
          entry.episodeNumber,
          entry.lang,
          entry.seasonNumber
        );
        const retryUrl =
          refreshed && ((requestedQ && refreshed.qualityUrls[requestedQ]) || refreshed.remoteMp4Url);
        if (refreshed && retryUrl && retryUrl !== targetStreamUrl && isSafePublicHttpUrl(retryUrl)) {
          const retried = await streamHlsAsMergedDownload(retryUrl, req, res, {
            referer: refreshed.referer,
            downloadFilename: downloadName,
            isDownload: true,
          });
          if (retried || res.headersSent) {
            return;
          }
        }
      }

      if (!res.headersSent) {
        res.status(502).type('text/plain; charset=utf-8').send('Échec de la fusion du flux HLS en MP4.');
      }
      return;
    }

    if (targetStreamUrl && isSafePublicHttpUrl(targetStreamUrl)) {
      const downloaded = await streamRemoteVideoResilient(targetStreamUrl, req, res, {
        referer: streamReferer,
        downloadFilename: downloadName,
        isDownload: true,
        timeoutMs: 25000,
        maxResumeAttempts: 8,
      });
      if (downloaded || res.headersSent) {
        return;
      }

      // If upstream failed before headers (e.g. expired CDN link), attempt one fresh re-resolve
      if (entry.animeId && entry.episodeNumber && entry.lang) {
        resolvedTokens.delete(token);
        const refreshed = await recoverDownloadTokenEntry(
          token,
          entry.animeId,
          entry.episodeNumber,
          entry.lang,
          entry.seasonNumber
        );
        const retryUrl =
          refreshed && ((requestedQ && refreshed.qualityUrls[requestedQ]) || refreshed.remoteMp4Url);
        if (refreshed && retryUrl && retryUrl !== targetStreamUrl && isSafePublicHttpUrl(retryUrl)) {
          const retried = await streamRemoteVideoResilient(retryUrl, req, res, {
            referer: refreshed.referer,
            downloadFilename: downloadName,
            isDownload: true,
            timeoutMs: 25000,
            maxResumeAttempts: 8,
          });
          if (retried || res.headersSent) {
            return;
          }
        }
      }
    }

    const hasLiveSources = getDeduplicatedActiveSlots().length > 0;
    if (!entry.remoteMp4Url && hasLiveSources) {
      res
        .status(409)
        .type('text/plain; charset=utf-8')
        .send('Téléchargement indisponible sur ce lecteur externe, essayez un autre lecteur.');
      return;
    }

    if (hasLiveSources) {
      res
        .status(502)
        .type('text/plain; charset=utf-8')
        .send('Impossible de récupérer la vidéo complète depuis la source.');
      return;
    }

    sendFileWithRanges(req, res, DEMO_EPISODE_PATH, 'video/mp4', downloadName);
  });

  app.get('/api/ad-media', (req, res) => {
    sendFileWithRanges(req, res, DEMO_AD_PATH, 'video/mp4');
  });

  app.get('/api/ads/config', (_req, res) => {
    const current = memoryStore.getStoredAdConfig() || adConfig;
    adConfig = current;
    res.json(current);
  });

  app.post('/api/ads/config', requireAdminAuth, (req, res) => {
    const current = memoryStore.getStoredAdConfig() || adConfig;
    const body = req.body as Record<string, unknown>;
    const duration =
      typeof body.durationSeconds === 'number'
        ? clampAdSeconds(body.durationSeconds)
        : current.durationSeconds;
    const sponsorName =
      typeof body.sponsorName === 'string' && body.sponsorName.trim().length > 0
        ? body.sponsorName.trim().slice(0, 60)
        : current.sponsorName;
    const headline =
      typeof body.headline === 'string' && body.headline.trim().length > 0
        ? body.headline.trim().slice(0, 140)
        : current.headline;
    const ctaLabel =
      typeof body.ctaLabel === 'string' && body.ctaLabel.trim().length > 0
        ? body.ctaLabel.trim().slice(0, 40)
        : current.ctaLabel;
    const targetUrl =
      typeof body.targetUrl === 'string' && isSafePublicHttpUrl(body.targetUrl)
        ? body.targetUrl.trim()
        : current.targetUrl;

    const enabled =
      typeof body.enabled === 'boolean'
        ? body.enabled
        : current.enabled ?? true;

    adConfig = {
      enabled,
      durationSeconds: duration,
      sponsorName,
      headline,
      ctaLabel,
      targetUrl,
      updatedAt: new Date().toISOString(),
    };
    memoryStore.saveStoredAdConfig(adConfig);
    res.json(adConfig);
  });

  // --- Public Site Highlights (Announcements + Staff Picks) ---
  app.get('/api/site-highlights', async (_req, res) => {
    try {
      const announcements = memoryStore.getAnnouncements(true);
      const { title: staffPicksTitle, items: rawPicks } = memoryStore.getStaffPicks();
      const { items: catalog } = await getSyncedCatalog('', 3);
      const byId = new Map(catalog.map((s) => [s.id.toLowerCase(), s]));
      const staffPicks = rawPicks.map((pick) => ({
        ...pick,
        series: byId.get(pick.animeId.toLowerCase()),
      }));
      res.json({
        announcements,
        staffPicksTitle,
        staffPicks,
      });
    } catch {
      res.json({
        announcements: memoryStore.getAnnouncements(true),
        staffPicksTitle: 'Suggestions de la semaine',
        staffPicks: [],
      });
    }
  });

  // --- Public User Reports / Missing Anime Requests ---
  app.post('/api/reports', (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (isReportRateLimited(clientIp)) {
      res.status(429).json({ error: 'Trop de signalements envoyés. Patientez quelques minutes.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const rawKind = body.kind;
    const kind: ReportKind =
      rawKind === 'unavailable_anime' || rawKind === 'broken_episode'
        ? rawKind
        : 'missing_anime';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
    const animeId =
      typeof body.animeId === 'string' && body.animeId.trim()
        ? body.animeId.trim().toLowerCase()
        : undefined;
    const lang: LanguageMode | undefined =
      body.lang === 'VF' || body.lang === 'VOSTFR' ? body.lang : undefined;
    const episodeNumber =
      typeof body.episodeNumber === 'number' && Number.isFinite(body.episodeNumber) && body.episodeNumber >= 1
        ? Math.floor(body.episodeNumber)
        : undefined;
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 400) : undefined;

    if (!title || title.length < 2) {
      res.status(400).json({ error: 'Indiquez le titre de l’animé à signaler.' });
      return;
    }

    memoryStore.submitReport({
      id: crypto.randomUUID(),
      kind,
      animeId,
      title,
      lang,
      episodeNumber,
      note,
    });

    res.status(201).json({
      ok: true,
      message: 'Signalement transmis à l’administrateur.',
    });
  });

  // --- Discreet Admin Authentication & Management API ---
  app.get('/api/admin/status', (req, res) => {
    const token = extractBearerToken(req);
    const hasEnvPasscode = Boolean(ADMIN_PASSCODE);
    const hasClaimedHash = Boolean(memoryStore.getAdminCredentialHash());
    res.json({
      configuredViaEnv: hasEnvPasscode,
      claimed: hasEnvPasscode || hasClaimedHash,
      authenticated: verifyAdminSessionToken(token),
    });
  });

  app.post('/api/admin/claim', (req, res) => {
    if (ADMIN_PASSCODE || memoryStore.getAdminCredentialHash()) {
      res.status(409).json({ error: 'Un mot de passe administrateur est déjà configuré.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password.trim() : '';
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'Le mot de passe doit contenir au moins 6 caractères.' });
      return;
    }
    const ok = memoryStore.claimAdminCredentialHash(hashAdminPassword(password));
    if (!ok) {
      res.status(409).json({ error: 'Un mot de passe administrateur est déjà configuré.' });
      return;
    }
    const token = issueAdminSessionToken();
    res.status(201).json({ token });
  });

  app.post('/api/admin/login', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password.trim() : '';
    if (!ADMIN_PASSCODE && !memoryStore.getAdminCredentialHash()) {
      res.status(409).json({ error: 'Aucun mot de passe administrateur configuré.' });
      return;
    }
    if (!verifyAdminPassword(password)) {
      res.status(401).json({ error: 'Code d’accès administrateur invalide.' });
      return;
    }
    const token = issueAdminSessionToken();
    res.json({ token });
  });

  app.get('/api/admin/dashboard', requireAdminAuth, async (_req, res) => {
    try {
      syncSourceHealthDescriptors();
      const { items: catalog } = await getSyncedCatalog('', 8);
      const staff = memoryStore.getStaffPicks();
      const incompleteIds = memoryStore.getIncompleteAnimeIds(catalog);
      const missingIframesIds = memoryStore.getAnimesMissingStoredIframesIds(catalog);
      res.json({
        reports: memoryStore.getReports(),
        overrides: Object.values(memoryStore.getOverrides()),
        announcements: memoryStore.getAnnouncements(false),
        staffPicksTitle: staff.title,
        staffPicks: staff.items,
        adConfig: memoryStore.getStoredAdConfig() || adConfig,
        memory: {
          ...memoryStore.getSummary(),
          ...worker.getSwarmStatus(),
          recentLogs: memoryStore.getSnapshot().worker.recentLogs,
        },
        supabase: memoryStore.getSupabaseStatus(),
        sourceConfig: memoryStore.getSourceConfig(),
        hasEnvCookieFallback: hasAnyEnvCookieFallback(),
        incompleteCount: incompleteIds.length,
        missingIframesAnimeCount: missingIframesIds.length,
        sourceStatus: {
          source1Configured: sourceHealth.source1.configured,
          source2Configured: sourceHealth.source2.configured,
          source3Configured: sourceHealth.source3.configured,
          tmdbConfigured: Boolean(TMDB_API_KEY),
        },
        sourceDetails: sourceHealth,
        analyzedCoverage: memoryStore.getAnalyzedCoverageSummaries(catalog),
        catalogOptions: catalog.slice(0, 1000).map((s) => ({
          id: s.id,
          title: s.title,
          posterUrl: s.posterUrl,
          year: s.year,
          isAvailable: s.isAvailable,
          vfEpisodesCount: s.vfEpisodesCount,
          vostfrEpisodesCount: s.vostfrEpisodesCount,
          seasonsCount: s.seasonsCount || 1,
          seasons: s.seasons?.map((se) => ({
            seasonNumber: se.seasonNumber,
            label: se.label,
            vfPath: se.vfPath,
            vostfrPath: se.vostfrPath,
            source2VfPath: se.source2VfPath,
            source2VostfrPath: se.source2VostfrPath,
            source3VfPath: se.source3VfPath,
            source3VostfrPath: se.source3VostfrPath,
            vfEpisodesCount: se.vfEpisodesCount,
            vostfrEpisodesCount: se.vostfrEpisodesCount,
          })),
        })),
      });
    } catch {
      res.status(500).json({ error: 'Impossible de charger le tableau de bord admin.' });
    }
  });

  app.post('/api/admin/source-config', requireAdminAuth, (req, res) => {
    const saved = memoryStore.saveSourceConfig(req.body);
    clearAllSeriesAndStreamCaches();
    syncSourceHealthDescriptors();
    worker.clearRecentlyAttempted();
    worker.start();
    res.json({
      ok: true,
      sourceConfig: saved,
      sourceDetails: sourceHealth,
    });
  });

  app.post('/api/admin/worker/complete-incomplete', requireAdminAuth, async (_req, res) => {
    try {
      const { items: catalog } = await getSyncedCatalog('', 8);
      const queuedIds = memoryStore.requeueIncompleteAnimes(catalog);
      const botsStarted = await worker.triggerIncompleteNow();
      res.json({
        ok: true,
        queuedCount: queuedIds.length,
        botsStarted,
        summary: memoryStore.getSummary(),
      });
    } catch {
      res.status(500).json({ error: 'Impossible de relancer les animés inachevés.' });
    }
  });

  app.post('/api/admin/worker/collect-iframes', requireAdminAuth, async (_req, res) => {
    try {
      const { items: catalog } = await getSyncedCatalog('', 8);
      const queuedIds = memoryStore.requeueAnimesMissingIframes(catalog);
      const botsStarted = await worker.triggerIncompleteNow();
      res.json({
        ok: true,
        queuedCount: queuedIds.length,
        botsStarted,
        summary: memoryStore.getSummary(),
      });
    } catch {
      res.status(500).json({ error: 'Impossible de lancer la collecte des iframes manquantes.' });
    }
  });

  app.post('/api/admin/test-sources', requireAdminAuth, async (_req, res) => {
    try {
      const details = await runLiveSourcesHealthCheck();
      res.json({ ok: true, sourceDetails: details });
    } catch {
      res.status(500).json({ ok: false, error: 'Impossible de tester les sources.' });
    }
  });

  app.get('/api/admin/analyzed-anime/:animeId', requireAdminAuth, async (req, res) => {
    try {
      const animeId = String(req.params.animeId || '').trim().toLowerCase();
      if (!animeId) {
        res.status(400).json({ error: 'Identifiant animé manquant.' });
        return;
      }
      const { items: catalog } = await getSyncedCatalog('', 8);
      const series = findSeriesInCatalog(catalog, animeId);
      if (!series) {
        res.status(404).json({ error: 'Animé introuvable dans le catalogue.' });
        return;
      }
      let seasonsDetail: AnimeSeasonDetail[] | undefined;
      if (req.query.discover === '1') {
        const discovered = await discoverSeriesEpisodesAndPaths(series, {
          forceRefresh: false,
          checkedBy: 'worker',
        });
        if (discovered.seasons.length > 0) {
          seasonsDetail = discovered.seasons;
        }
      }
      const detail = memoryStore.getAnalyzedAnimeDetail(series, seasonsDetail);
      res.json(detail);
    } catch {
      res.status(500).json({ error: 'Impossible de charger le détail des analyses.' });
    }
  });

  app.post('/api/admin/probe-source-link', requireAdminAuth, async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const source =
        body.source === 'source3'
          ? 'source3'
          : body.source === 'source2'
          ? 'source2'
          : body.source === 'source1'
          ? 'source1'
          : null;
      const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
      const rawPathOrUrl = typeof body.pathOrUrl === 'string' ? body.pathOrUrl.trim() : '';
      if (!source || !rawPathOrUrl) {
        res.status(400).json({ error: 'Source et lien/chemin requis.' });
        return;
      }

      const normalizedPath = sanitizeAdminSourcePath(rawPathOrUrl);
      if (!normalizedPath) {
        res.status(400).json({ error: 'Chemin ou URL source invalide ou non autorisé.' });
        return;
      }

      const effectiveBaseUrl = getEffectivePrimaryUrlForEngine(source);
      if (!effectiveBaseUrl) {
        res.json({
          ok: true,
          configured: false,
          source,
          lang,
          normalizedPath,
          episodesCount: 0,
          antiBotBlocked: false,
          sampleEpisodeNumbers: [],
        });
        return;
      }

      if (source === 'source1') {
        const originMismatch =
          /^https?:\/\//i.test(rawPathOrUrl) && !isSameSourceOrigin(rawPathOrUrl, effectiveBaseUrl);
        const pathWithSlash = normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`;
        const targetUrl = `${effectiveBaseUrl}${pathWithSlash}`;
        const pageRes = await fetchWithTimeout(
          targetUrl,
          { headers: { Referer: `${effectiveBaseUrl}/` } },
          6500
        );
        const html = await pageRes.text();
        const antiBotBlocked = detectAntiBotChallenge(pageRes.status, html);
        let episodes = !antiBotBlocked && pageRes.ok ? parseMadaraEpisodesHtml(html, targetUrl) : [];
        if (!antiBotBlocked && pageRes.ok && episodes.length <= 1) {
          const ajaxUrl = `${targetUrl.replace(/\/+$/, '')}/ajax/chapters/`;
          try {
            const ajaxRes = await fetchWithTimeout(
              ajaxUrl,
              {
                method: 'POST',
                headers: {
                  Referer: targetUrl,
                  'X-Requested-With': 'XMLHttpRequest',
                },
              },
              5500
            );
            if (ajaxRes.ok) {
              const ajaxHtml = await ajaxRes.text();
              const ajaxEps = parseMadaraEpisodesHtml(ajaxHtml, targetUrl);
              if (ajaxEps.length > episodes.length) {
                episodes = ajaxEps;
              }
            } else if (ajaxRes.status === 404 || ajaxRes.status === 405) {
              const ajaxGetRes = await fetchWithTimeout(
                ajaxUrl,
                {
                  method: 'GET',
                  headers: {
                    Referer: targetUrl,
                    'X-Requested-With': 'XMLHttpRequest',
                  },
                },
                5500
              );
              if (ajaxGetRes.ok) {
                const ajaxHtml = await ajaxGetRes.text();
                const ajaxEps = parseMadaraEpisodesHtml(ajaxHtml, targetUrl);
                if (ajaxEps.length > episodes.length) {
                  episodes = ajaxEps;
                }
              }
            }
          } catch {
            // Keep initial episodes
          }
        }
        res.json({
          ok: true,
          configured: true,
          source,
          lang,
          normalizedPath: pathWithSlash,
          httpStatus: pageRes.status,
          antiBotBlocked,
          originMismatch,
          episodesCount: episodes.length,
          sampleEpisodeNumbers: episodes.slice(0, 5).map((e) => e.number),
        });
        return;
      }

      if (source === 'source3') {
        const originMismatch =
          /^https?:\/\//i.test(rawPathOrUrl) && !isSameSource3Origin(rawPathOrUrl, effectiveBaseUrl);
        const pathWithSlash = normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`;
        const targetUrl = `${effectiveBaseUrl}${pathWithSlash}`;
        const pageRes = await fetchWithTimeout(
          targetUrl,
          { headers: pickStealthHeaders(0, `${effectiveBaseUrl}/`) },
          6500
        );
        const html = await pageRes.text();
        const antiBotBlocked = detectAntiBotChallenge(pageRes.status, html);
        const episodes = !antiBotBlocked && pageRes.ok ? Source3Parser.parseEpisodes(html, targetUrl) : [];
        res.json({
          ok: true,
          configured: true,
          source,
          lang,
          normalizedPath: pathWithSlash,
          httpStatus: pageRes.status,
          antiBotBlocked,
          originMismatch,
          episodesCount: episodes.length,
          sampleEpisodeNumbers: episodes.slice(0, 5).map((e) => e.number),
        });
        return;
      }

      const originMismatch =
        /^https?:\/\//i.test(rawPathOrUrl) && !isSameSource2Origin(rawPathOrUrl, effectiveBaseUrl);
      const pathWithSlash = normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`;
      const targetUrl = `${effectiveBaseUrl}${pathWithSlash}`;
      const pageRes = await fetchWithTimeout(
        targetUrl,
        { headers: pickStealthHeaders(0, `${effectiveBaseUrl}/`) },
        6500
      );
      const html = await pageRes.text();
      const antiBotBlocked = detectAntiBotChallenge(pageRes.status, html);
      let episodes = !antiBotBlocked && pageRes.ok ? Source2Parser.parseEpisodes(html, targetUrl) : [];
      if (!antiBotBlocked && pageRes.ok && episodes.length === 0) {
        const epJsUrl = `${targetUrl.replace(/\/+$/, '')}/episodes.js`;
        const jsRes = await fetchWithTimeout(
          epJsUrl,
          { headers: pickStealthHeaders(1, targetUrl) },
          5500
        ).catch(() => null);
        if (jsRes && jsRes.ok) {
          const jsText = await jsRes.text();
          episodes = Source2Parser.parseEpisodes(`${html}\n${jsText}`, targetUrl);
        }
      }
      res.json({
        ok: true,
        configured: true,
        source,
        lang,
        normalizedPath: pathWithSlash,
        httpStatus: pageRes.status,
        antiBotBlocked,
        originMismatch,
        episodesCount: episodes.length,
        sampleEpisodeNumbers: episodes.slice(0, 5).map((e) => e.number),
      });
    } catch {
      res.status(502).json({ error: 'Impossible de tester la page source pour le moment.' });
    }
  });

  app.post('/api/admin/probe-episode-link', requireAdminAuth, async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
      if (!rawUrl || !isSafePublicHttpUrl(rawUrl)) {
        res.status(400).json({ error: 'URL http(s) valide requise.' });
        return;
      }

      if (isIgnoredVideoHost(rawUrl)) {
        res.json({
          ok: true,
          detected: false,
          kind: 'unreachable',
          downloadable: false,
          episodesCount: 0,
          reason: 'Hébergeur ignoré (VOE / Moon)',
        });
        return;
      }

      if (isHlsStreamUrl(rawUrl)) {
        const hlsCheck = await probeHlsStream(rawUrl, rawUrl, 5500);
        if (!hlsCheck.ok) {
          res.json({
            ok: true,
            detected: false,
            kind: 'unreachable',
            downloadable: false,
            episodesCount: 0,
            httpStatus: hlsCheck.status,
            reason: hlsCheck.reason || 'Flux HLS inaccessible',
          });
          return;
        }
        const expanded = await expandStreamQualities(
          { format: 'HLS', options: [{ quality: 'AUTO', url: rawUrl }] },
          rawUrl
        ).catch(() => ({ format: 'HLS' as const, options: [{ quality: 'AUTO', url: rawUrl }] }));
        const topQuality =
          expanded.options[0]?.quality && expanded.options[0].quality !== 'AUTO'
            ? expanded.options[0].quality
            : 'HD';
        res.json({
          ok: true,
          detected: true,
          kind: 'hls',
          format: 'HLS',
          quality: topQuality,
          downloadable: true,
          episodesCount: 1,
          httpStatus: hlsCheck.status,
        });
        return;
      }

      const looksLikeDirectVideo = /\.(mp4|m4v|webm|mkv|mov)(\?|$|#)/i.test(rawUrl);
      if (looksLikeDirectVideo) {
        const check = await probeRemoteVideoStream(rawUrl, rawUrl, 5500);
        if (!check.ok) {
          res.json({
            ok: true,
            detected: false,
            kind: 'unreachable',
            downloadable: false,
            episodesCount: 0,
            httpStatus: check.status,
            reason: check.reason || 'Flux vidéo inaccessible',
          });
          return;
        }
        const meta = await probeVideoMetadata(rawUrl, rawUrl).catch(() => null);
        const extMatch = rawUrl.match(/\.(mp4|m4v|webm|mkv|mov)(?:\?|$|#)/i);
        const format = extMatch ? extMatch[1].toUpperCase() : 'MP4';
        res.json({
          ok: true,
          detected: true,
          kind: 'mp4',
          format: format === 'M4V' || format === 'MOV' ? 'MP4' : format,
          quality: meta?.label || '720p',
          durationSec: meta?.durationSec,
          downloadable: true,
          episodesCount: 1,
          httpStatus: check.status,
        });
        return;
      }

      const pageRes = await fetchWithTimeout(
        rawUrl,
        { headers: pickStealthHeaders(0, rawUrl) },
        6500
      );
      const finalUrl = pageRes.url || rawUrl;
      const ct = (pageRes.headers.get('content-type') || '').toLowerCase();

      if (ct.startsWith('video/')) {
        const check = await probeRemoteVideoStream(finalUrl, rawUrl, 5500);
        if (check.ok) {
          const meta = await probeVideoMetadata(finalUrl, rawUrl).catch(() => null);
          res.json({
            ok: true,
            detected: true,
            kind: 'mp4',
            format: ct.includes('webm') ? 'WEBM' : ct.includes('matroska') ? 'MKV' : 'MP4',
            quality: meta?.label || '720p',
            durationSec: meta?.durationSec,
            downloadable: true,
            episodesCount: 1,
            httpStatus: pageRes.status,
          });
          return;
        }
      }

      const html = await pageRes.text();
      if (detectAntiBotChallenge(pageRes.status, html)) {
        res.json({
          ok: true,
          detected: false,
          kind: 'antibot',
          downloadable: false,
          episodesCount: 0,
          httpStatus: pageRes.status,
          reason: 'Protection anti-bot détectée',
        });
        return;
      }

      if (ct.includes('mpegurl') || html.trimStart().startsWith('#EXTM3U')) {
        res.json({
          ok: true,
          detected: true,
          kind: 'hls',
          format: 'HLS',
          quality: 'HD',
          downloadable: true,
          episodesCount: 1,
          httpStatus: pageRes.status,
        });
        return;
      }

      // Check if URL is an episode listing page (Source 1 / Source 2)
      let madaraEps = pageRes.ok ? parseMadaraEpisodesHtml(html, finalUrl) : [];
      if (pageRes.ok && madaraEps.length <= 1 && /^https?:\/\//i.test(finalUrl)) {
        const ajaxUrl = `${finalUrl.replace(/\/+$/, '')}/ajax/chapters/`;
        try {
          const ajaxRes = await fetchWithTimeout(
            ajaxUrl,
            {
              method: 'POST',
              headers: {
                Referer: finalUrl,
                'X-Requested-With': 'XMLHttpRequest',
              },
            },
            5000
          );
          if (ajaxRes.ok) {
            const ajaxHtml = await ajaxRes.text();
            const ajaxEps = parseMadaraEpisodesHtml(ajaxHtml, finalUrl);
            if (ajaxEps.length > madaraEps.length) {
              madaraEps = ajaxEps;
            }
          } else if (ajaxRes.status === 404 || ajaxRes.status === 405) {
            const ajaxGetRes = await fetchWithTimeout(
              ajaxUrl,
              {
                method: 'GET',
                headers: {
                  Referer: finalUrl,
                  'X-Requested-With': 'XMLHttpRequest',
                },
              },
              5000
            );
            if (ajaxGetRes.ok) {
              const ajaxHtml = await ajaxGetRes.text();
              const ajaxEps = parseMadaraEpisodesHtml(ajaxHtml, finalUrl);
              if (ajaxEps.length > madaraEps.length) {
                madaraEps = ajaxEps;
              }
            }
          }
        } catch {
          // ignore
        }
      }
      const source2Eps =
        pageRes.ok && madaraEps.length === 0 ? Source2Parser.parseEpisodes(html, finalUrl) : [];
      const listedEpisodes = madaraEps.length > 0 ? madaraEps : source2Eps;

      // Also check embed/direct stream extraction
      const embedProbe = await extractStreamFromEmbedPage(finalUrl, rawUrl).catch(() => ({
        dead: false,
        finalUrl,
        stream: null,
      }));

      if (!embedProbe.dead && embedProbe.stream && embedProbe.stream.options.length > 0) {
        const topOpt = embedProbe.stream.options[0];
        const isHls = embedProbe.stream.format === 'HLS' || isHlsStreamUrl(topOpt.url);
        const streamOk = isHls
          ? (await probeHlsStream(topOpt.url, embedProbe.finalUrl, 4500)).ok
          : (await probeRemoteVideoStream(topOpt.url, embedProbe.finalUrl, 4500)).ok;
        if (streamOk) {
          const meta = !isHls
            ? await probeVideoMetadata(topOpt.url, embedProbe.finalUrl).catch(() => null)
            : null;
          res.json({
            ok: true,
            detected: true,
            kind: isHls ? 'hls' : 'mp4',
            format: embedProbe.stream.format,
            quality:
              meta?.label || (topOpt.quality && topOpt.quality !== 'AUTO' ? topOpt.quality : 'HD'),
            durationSec: meta?.durationSec,
            downloadable: true,
            episodesCount: listedEpisodes.length > 1 ? listedEpisodes.length : 1,
            httpStatus: pageRes.status,
          });
          return;
        }
      }

      if (listedEpisodes.length > 0) {
        res.json({
          ok: true,
          detected: true,
          kind: 'page_episodes',
          downloadable: false,
          episodesCount: listedEpisodes.length,
          sampleEpisodeNumbers: listedEpisodes.slice(0, 5).map((e) => e.number),
          httpStatus: pageRes.status,
        });
        return;
      }

      const knownEmbeds = extractKnownEmbedUrlsFromHtml(html, finalUrl);
      if (
        pageRes.ok &&
        !isDeadEmbedPageHtml(pageRes.status, html) &&
        (knownEmbeds.length > 0 || /<video\b|<iframe\b/i.test(html))
      ) {
        res.json({
          ok: true,
          detected: true,
          kind: 'embed',
          format: 'EMBED',
          quality: 'HD',
          downloadable: false,
          episodesCount: 1,
          httpStatus: pageRes.status,
        });
        return;
      }

      res.json({
        ok: true,
        detected: false,
        kind: 'unreachable',
        downloadable: false,
        episodesCount: 0,
        httpStatus: pageRes.status,
        reason: pageRes.ok ? 'Aucun flux vidéo détecté' : `HTTP ${pageRes.status}`,
      });
    } catch {
      res.status(502).json({ error: 'Impossible de tester ce lien pour le moment.' });
    }
  });

  app.post('/api/admin/overrides', requireAdminAuth, (req, res) => {
    const body = req.body as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const rawId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
    const animeId = rawId || slugifyAnimeId(title);
    if (!animeId || !title) {
      res.status(400).json({ error: 'Titre et identifiant requis.' });
      return;
    }
    const saved = memoryStore.saveOverride({ ...body, animeId, title });
    if (!saved) {
      res.status(400).json({ error: 'Données de surcharge invalides.' });
      return;
    }
    clearSeriesEpisodeCachesForAnime(animeId);
    invalidateEpisodeResolveCache(animeId);
    const titleSlug = slugifyAnimeId(title);
    if (titleSlug && titleSlug !== animeId) {
      clearSeriesEpisodeCachesForAnime(titleSlug);
      invalidateEpisodeResolveCache(titleSlug);
    }
    for (const [dynKey, dynSeries] of Array.from(dynamicSeriesCache.entries())) {
      if (
        dynKey.toLowerCase() === animeId ||
        dynSeries.slug.toLowerCase() === animeId ||
        (titleSlug && slugifyAnimeId(dynSeries.title) === titleSlug)
      ) {
        dynamicSeriesCache.delete(dynKey);
      }
    }
    catalogCache = null;
    res.json({ ok: true, override: saved });
  });

  app.delete('/api/admin/overrides/:animeId', requireAdminAuth, (req, res) => {
    const animeId = String(req.params.animeId || '').trim().toLowerCase();
    const removed = memoryStore.deleteOverride(animeId);
    if (!removed) {
      res.status(404).json({ error: 'Surcharge introuvable.' });
      return;
    }
    clearSeriesEpisodeCachesForAnime(animeId);
    invalidateEpisodeResolveCache(animeId);
    for (const [dynKey, dynSeries] of Array.from(dynamicSeriesCache.entries())) {
      if (dynKey.toLowerCase() === animeId || dynSeries.slug.toLowerCase() === animeId) {
        dynamicSeriesCache.delete(dynKey);
      }
    }
    catalogCache = null;
    res.json({ ok: true });
  });

  app.patch('/api/admin/reports/:id', requireAdminAuth, (req, res) => {
    const id = String(req.params.id || '').trim();
    const body = req.body as Record<string, unknown>;
    const status: ReportStatus =
      body.status === 'resolved' || body.status === 'dismissed' ? body.status : 'pending';
    const updated = memoryStore.updateReportStatus(id, status);
    if (!updated) {
      res.status(404).json({ error: 'Signalement introuvable.' });
      return;
    }
    res.json({ ok: true, report: updated });
  });

  app.delete('/api/admin/reports/:id', requireAdminAuth, (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!memoryStore.deleteReport(id)) {
      res.status(404).json({ error: 'Signalement introuvable.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/admin/announcements', requireAdminAuth, (req, res) => {
    const body = req.body as Record<string, unknown>;
    const id =
      typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID();
    const saved = memoryStore.saveAnnouncement({ ...body, id });
    if (!saved) {
      res.status(400).json({ error: 'Message d’annonce requis.' });
      return;
    }
    res.json({ ok: true, announcement: saved });
  });

  app.delete('/api/admin/announcements/:id', requireAdminAuth, (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!memoryStore.deleteAnnouncement(id)) {
      res.status(404).json({ error: 'Annonce introuvable.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/admin/staff-picks', requireAdminAuth, (req, res) => {
    const body = req.body as Record<string, unknown>;
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim()
        : 'Suggestions de la semaine';
    const saved = memoryStore.saveStaffPicks(title, body.items);
    res.json({ ok: true, ...saved });
  });

  app.post('/api/admin/worker/trigger', requireAdminAuth, async (_req, res) => {
    const triggered = await worker.triggerNow();
    res.json({
      ok: true,
      triggered,
      summary: memoryStore.getSummary(),
    });
  });

  app.post('/api/admin/worker/reset-antibot', requireAdminAuth, (_req, res) => {
    const cleared = worker.resetAntiBotPauses();
    res.json({
      ok: true,
      cleared,
      ...worker.getSwarmStatus(),
    });
  });

  app.post('/api/admin/deep-scan-anime', requireAdminAuth, async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const animeId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
    const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
    const scanAllSeasons = body.seasonNumber === 'all';
    const requestedSeason =
      typeof body.seasonNumber === 'number' && Number.isFinite(body.seasonNumber) && body.seasonNumber >= 1
        ? Math.min(20, Math.floor(body.seasonNumber))
        : 1;
    if (!animeId) {
      res.status(400).json({ error: 'Identifiant animé manquant.' });
      return;
    }

    const { items: catalog } = await getSyncedCatalog();
    const series = findSeriesInCatalog(catalog, animeId);
    if (!series) {
      res.status(404).json({ error: 'Animé introuvable dans le catalogue.' });
      return;
    }

    try {
      const discovered = await discoverSeriesEpisodesAndPaths(series, { forceRefresh: false, checkedBy: 'worker' });
      const targetSeasons = scanAllSeasons
        ? discovered.seasons
        : discovered.seasons.filter((s) => s.seasonNumber === requestedSeason);
      const seasonsToScan =
        targetSeasons.length > 0
          ? targetSeasons
          : [
              {
                seasonNumber: requestedSeason,
                label: `Saison ${requestedSeason}`,
                slug: series.slug,
                hasVf: discovered.vfEpisodes.length > 0,
                hasVostfr: discovered.vostfrEpisodes.length > 0,
                vfEpisodesCount: discovered.vfEpisodes.length,
                vostfrEpisodesCount: discovered.vostfrEpisodes.length,
                episodesByLang: {
                  VF: discovered.vfEpisodes,
                  VOSTFR: discovered.vostfrEpisodes,
                },
              },
            ];

      const targetItems: Array<{ seasonNumber: number; episodeNumber: number }> = [];
      for (const sEntry of seasonsToScan) {
        const eps = sEntry.episodesByLang[lang] || [];
        const nums = eps.length > 0 ? eps.map((e) => e.number) : [1, 2, 3, 4, 5];
        for (const epNum of nums) {
          targetItems.push({ seasonNumber: sEntry.seasonNumber, episodeNumber: epNum });
        }
      }

      let scannedCount = 0;
      let downloadableCount = 0;
      let notDownloadableCount = 0;
      let workingPlayersFound = 0;
      const episodeResults: Array<{
        seasonNumber?: number;
        episodeNumber: number;
        success: boolean;
        downloadable: boolean;
        playerLabel?: string;
        quality?: string;
        format?: string;
        reason?: string;
      }> = [];

      for (const item of targetItems.slice(0, 40)) {
        const humanDelay = 1200 + Math.floor(Math.random() * 2000);
        await new Promise((r) => setTimeout(r, humanDelay));

        const seasonSeries = scopeSeriesToSeason(series, item.seasonNumber);

        try {
          const resolved = await resolveFromConfiguredSources(
            seasonSeries,
            item.episodeNumber,
            lang,
            undefined,
            undefined,
            true,
            Math.floor(Math.random() * 10000),
            item.seasonNumber
          );
          scannedCount++;

          let downloadable = false;
          let downloadReason = '';
          const candidateUrl =
            (resolved?.quality && resolved?.qualityUrls?.[resolved.quality]) || resolved?.remoteMp4Url;

          const isDirectCandidate =
            resolved &&
            resolved.hasDirectDownload &&
            resolved.format !== 'EMBED' &&
            !isIgnoredVideoHost(resolved.playerLabel) &&
            resolved.selectedHostIndex !== undefined &&
            (resolved.sourceStatus === 'live_mp4' || resolved.sourceStatus === 'live_embed');

          if (isDirectCandidate && candidateUrl && isSafePublicHttpUrl(candidateUrl)) {
            if (resolved.format === 'HLS' || candidateUrl.toLowerCase().includes('.m3u8')) {
              const hlsProbe = await probeHlsStream(candidateUrl, resolved.referer, 4500);
              if (hlsProbe.ok) {
                downloadable = true;
                downloadReason = 'Flux HLS fusionnable vérifié (Téléchargement MP4)';
              } else {
                downloadReason = `Flux HLS refusé par la source (${hlsProbe.reason || 'inaccessible'})`;
              }
            } else {
              const probe = await probeRemoteVideoStream(candidateUrl, resolved.referer, 4500);
              if (probe.ok) {
                downloadable = true;
                downloadReason = `Flux MP4 direct vérifié (${probe.contentType || 'video/mp4'})`;
              } else {
                downloadReason = `Flux refusé par la source (${probe.reason || 'inaccessible'})`;
              }
            }
          } else if (isDirectCandidate && getDeduplicatedActiveSlots().length === 0) {
            downloadable = true;
            downloadReason = 'Flux local MP4 vérifié';
          }

          if (downloadable && resolved) {
            const allowStoreIframes = memoryStore.getSourceConfig().storeIframesEnabled !== false;
            memoryStore.saveWorkingPlayer({
              animeId: series.id,
              seasonNumber: item.seasonNumber,
              lang,
              episodeNumber: item.episodeNumber,
              hostIndex: resolved.selectedHostIndex!,
              playerLabel: resolved.playerLabel,
              format:
                resolved.format === 'EMBED' ||
                resolved.format === 'HLS' ||
                resolved.format === 'VIDEO'
                  ? resolved.format
                  : 'MP4',
              quality: resolved.quality || '720P',
              source:
                resolved.sourceOrigin === 'source1' ||
                resolved.sourceOrigin === 'source2' ||
                resolved.sourceOrigin === 'source3'
                  ? resolved.sourceOrigin
                  : undefined,
              embedUrl:
                allowStoreIframes && resolved.embedUrl && isStableIframeUrl(resolved.embedUrl)
                  ? resolved.embedUrl
                  : undefined,
              workingIframes: allowStoreIframes ? resolved.workingIframes : undefined,
            });
            downloadableCount++;
            workingPlayersFound++;
            episodeResults.push({
              seasonNumber: item.seasonNumber,
              episodeNumber: item.episodeNumber,
              success: true,
              downloadable: true,
              playerLabel: resolved.playerLabel,
              quality: resolved.quality || '720P',
              format: resolved.format,
              reason:
                downloadReason ||
                (resolved.format === 'HLS'
                  ? 'Flux HLS fusionnable validé (MP4)'
                  : 'Flux téléchargeable validé (MP4 direct)'),
            });
          } else {
            notDownloadableCount++;
            let streamOnlyLabel: string | undefined = undefined;
            if (resolved?.format === 'HLS' || resolved?.format === 'EMBED') {
              streamOnlyLabel = resolved.playerLabel;
            } else {
              try {
                const watchCheck = await resolveFromConfiguredSources(
                  seasonSeries,
                  item.episodeNumber,
                  lang,
                  undefined,
                  undefined,
                  false,
                  0,
                  item.seasonNumber
                );
                if (watchCheck?.sourceStatus === 'live_mp4' || watchCheck?.sourceStatus === 'live_embed') {
                  streamOnlyLabel = watchCheck.playerLabel;
                }
              } catch {
                // ignore
              }
            }

            const finalReason = downloadReason
              ? downloadReason
              : streamOnlyLabel
              ? `Lecture seule (${streamOnlyLabel}) · Non téléchargeable direct`
              : resolved?.sourceStatus === 'bot_blocked'
              ? 'Protection anti-bot'
              : 'Lecteur indisponible';

            episodeResults.push({
              seasonNumber: item.seasonNumber,
              episodeNumber: item.episodeNumber,
              success: false,
              downloadable: false,
              playerLabel: streamOnlyLabel || resolved?.playerLabel,
              quality: resolved?.quality,
              format: resolved?.format,
              reason: finalReason,
            });
          }
        } catch (err: any) {
          scannedCount++;
          notDownloadableCount++;
          episodeResults.push({
            seasonNumber: item.seasonNumber,
            episodeNumber: item.episodeNumber,
            success: false,
            downloadable: false,
            reason: err?.message || 'Erreur réseau',
          });
        }
      }

      res.json({
        ok: true,
        animeTitle: series.title,
        scannedCount,
        downloadableCount,
        notDownloadableCount,
        workingPlayersFound,
        episodeResults,
        summary: memoryStore.getSummary(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erreur lors du traitement robot.' });
    }
  });

  // --- Background Bot for Specific Anime ---
  app.post('/api/admin/background-bot-anime', requireAdminAuth, async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const animeId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
    if (!animeId) {
      res.status(400).json({ ok: false, error: 'Identifiant animé manquant.' });
      return;
    }

    const { items: catalog } = await getSyncedCatalog();
    const series = findSeriesInCatalog(catalog, animeId);
    if (!series) {
      res.status(404).json({ ok: false, error: 'Animé introuvable dans le catalogue.' });
      return;
    }

    const customBotId = 100;
    worker.registerCustomTask({
      botId: customBotId,
      animeId: series.id,
      title: series.title,
      phase: 'Initialisation analyse continue',
      startedAt: new Date().toISOString(),
    });

    // Trigger asynchronous background bot analysis for this series across all seasons & save into memoryStore
    void (async () => {
      try {
        const discovered = await discoverSeriesEpisodesAndPaths(series, {
          forceRefresh: false,
          checkedBy: 'worker',
        });
        const seasons = [
          ...(discovered.seasons.length > 0
            ? discovered.seasons
            : [
                {
                  seasonNumber: 1,
                  label: 'Saison 1',
                  slug: series.slug,
                  episodesByLang: {
                    VF: discovered.vfEpisodes,
                    VOSTFR: discovered.vostfrEpisodes,
                  },
                },
              ]),
        ].sort((a, b) => a.seasonNumber - b.seasonNumber);

        const totalVfCount = seasons.reduce(
          (acc, s) => acc + (s.episodesByLang?.VF?.length || 0),
          0
        );
        const totalVostfrCount = seasons.reduce(
          (acc, s) => acc + (s.episodesByLang?.VOSTFR?.length || 0),
          0
        );

        let bestPlayerLabel: string | undefined;
        let bestSource: 'source1' | 'source2' | 'source3' | undefined;
        let lastScannedEp: number | undefined;
        const hasLiveSources = getDeduplicatedActiveSlots().length > 0;
        const expectedEpisodeKeys: string[] = [];

        for (const s of seasons) {
          for (const lang of ['VF', 'VOSTFR'] as const) {
            const eps = [...(s.episodesByLang?.[lang] || [])].sort(
              (a, b) => a.number - b.number
            );
            for (const ep of eps) {
              expectedEpisodeKeys.push(
                makeEpisodeMemoryKey(series.id, lang, ep.number, s.seasonNumber).toLowerCase()
              );
              const requireStoredIframes =
                memoryStore.getSourceConfig().storeIframesEnabled !== false;
              // Skip strictly episodes already finished with downloadable streams (and stored iframes if enabled);
              // never skip unanalyzed, watch-only (EMBED), or missing-iframe episodes.
              if (
                memoryStore.isEpisodeFinishedForBackgroundBot(
                  series.id,
                  lang,
                  ep.number,
                  s.seasonNumber,
                  requireStoredIframes
                )
              ) {
                continue;
              }
              const excludedWatchOnly = memoryStore.getWatchOnlyHostsForEpisode(
                series.id,
                lang,
                ep.number,
                s.seasonNumber
              );
              const existingRecord =
                memoryStore.getState().playersByEpisode[
                  makeEpisodeMemoryKey(series.id, lang, ep.number, s.seasonNumber)
                ];

              worker.updateCustomTask(
                customBotId,
                existingRecord?.format === 'EMBED'
                  ? `Ré-analyse watch-only (${lang})`
                  : existingRecord && !hasStoredIframeUrls(existingRecord)
                  ? `Collecte iframes (${lang})`
                  : `Analyse séquentielle (${lang})`,
                s.seasonNumber,
                ep.number
              );
              lastScannedEp = ep.number;
              await new Promise((r) => setTimeout(r, 1000 + Math.floor(Math.random() * 1100)));

              const seasonSeries = scopeSeriesToSeason(series, s.seasonNumber);
              let resolved = await resolveFromConfiguredSources(
                seasonSeries,
                ep.number,
                lang,
                undefined,
                undefined,
                true,
                900 + ep.number,
                s.seasonNumber,
                undefined,
                excludedWatchOnly
              ).catch(() => null);

              if (resolved?.sourceStatus === 'bot_blocked') {
                worker.updateCustomTask(
                  customBotId,
                  'Pause anti-bot 45 s…',
                  s.seasonNumber,
                  ep.number
                );
                await new Promise((r) => setTimeout(r, 45_000));
                resolved = await resolveFromConfiguredSources(
                  seasonSeries,
                  ep.number,
                  lang,
                  undefined,
                  undefined,
                  true,
                  950 + ep.number,
                  s.seasonNumber,
                  undefined,
                  excludedWatchOnly
                ).catch(() => null);
              }

              if (
                !resolved ||
                (!resolved.remoteMp4Url && !resolved.embedUrl && hasLiveSources)
              ) {
                if (!existingRecord || (requireStoredIframes && !hasStoredIframeUrls(existingRecord))) {
                  resolved = await resolveFromConfiguredSources(
                    seasonSeries,
                    ep.number,
                    lang,
                    undefined,
                    undefined,
                    false,
                    980 + ep.number,
                    s.seasonNumber
                  ).catch(() => null);
                }
              }

              const allowStoreIframes = requireStoredIframes;
              const resolvedHasMirrors = Boolean(
                resolved &&
                  ((resolved.workingIframes && resolved.workingIframes.length > 0) ||
                    (resolved.embedUrl && isStableIframeUrl(resolved.embedUrl)))
              );
              if (
                resolved &&
                !isIgnoredVideoHost(resolved.playerLabel) &&
                resolved.selectedHostIndex !== undefined &&
                (resolved.sourceStatus === 'live_mp4' || resolved.sourceStatus === 'live_embed') &&
                (!(existingRecord?.format === 'EMBED' && resolved.format === 'EMBED') ||
                  (!hasStoredIframeUrls(existingRecord) && resolvedHasMirrors))
              ) {
                const preserveDl =
                  Boolean(existingRecord && existingRecord.format !== 'EMBED' && resolved.format === 'EMBED');
                memoryStore.saveWorkingPlayer({
                  animeId: series.id,
                  seasonNumber: s.seasonNumber,
                  lang,
                  episodeNumber: ep.number,
                  hostIndex: preserveDl ? existingRecord!.hostIndex : resolved.selectedHostIndex,
                  playerLabel: preserveDl ? existingRecord!.playerLabel : resolved.playerLabel,
                  format: preserveDl ? existingRecord!.format : resolved.format,
                  quality: preserveDl ? existingRecord!.quality : resolved.quality || '720P',
                  source: preserveDl
                    ? existingRecord!.source
                    : resolved.sourceOrigin === 'source1' ||
                      resolved.sourceOrigin === 'source2' ||
                      resolved.sourceOrigin === 'source3'
                    ? resolved.sourceOrigin
                    : undefined,
                  embedUrl:
                    allowStoreIframes && resolved.embedUrl && isStableIframeUrl(resolved.embedUrl)
                      ? resolved.embedUrl
                      : undefined,
                  workingIframes: allowStoreIframes ? resolved.workingIframes : undefined,
                });
                if (!bestPlayerLabel) {
                  bestPlayerLabel = resolved.playerLabel;
                  bestSource =
                    resolved.sourceOrigin === 'source1' ||
                    resolved.sourceOrigin === 'source2' ||
                    resolved.sourceOrigin === 'source3'
                      ? resolved.sourceOrigin
                      : undefined;
                }
              }
            }
          }
        }

        const latestMem = memoryStore.getState();
        const seriesKeyPrefix = `${series.id.trim().toLowerCase()}:`;
        const seriesPlayers = Object.entries(latestMem.playersByEpisode)
          .filter(([k]) => k.startsWith(seriesKeyPrefix))
          .map(([, v]) => v);
        const coveredKeys = new Set(
          Object.keys(latestMem.playersByEpisode).map((k) => k.toLowerCase())
        );
        const stillPendingCount = expectedEpisodeKeys.filter((k) => !coveredKeys.has(k)).length;
        const remainingWatchOnlyCount = seriesPlayers.filter((p) => p.format === 'EMBED').length;
        const scanComplete =
          expectedEpisodeKeys.length > 0 &&
          stillPendingCount === 0 &&
          remainingWatchOnlyCount === 0;

        memoryStore.saveAvailability({
          animeId: series.id,
          title: series.title,
          available: totalVfCount > 0 || totalVostfrCount > 0,
          vfEpisodesCount: totalVfCount,
          vostfrEpisodesCount: totalVostfrCount,
          vfPath: series.vfPath,
          vostfrPath: series.vostfrPath,
          source2VfPath: series.source2VfPath,
          source2VostfrPath: series.source2VostfrPath,
          source3VfPath: series.source3VfPath,
          source3VostfrPath: series.source3VostfrPath,
          sourcesFingerprint: getDynamicSourcesFingerprint(),
          checkedBy: 'worker',
          scannedEpisodesCount: seriesPlayers.length,
          downloadableEpisodesCount: seriesPlayers.filter(
            (p) => p.format === 'MP4' || p.format === 'VIDEO' || p.format === 'HLS'
          ).length,
          lastScannedEpisode: lastScannedEp,
          scanComplete,
          seasonsCount: seasons.length,
        });

        memoryStore.recordWorkerTask({
          botId: customBotId,
          animeId: series.id,
          title: series.title,
          status: 'available',
          vfEpisodesCount: totalVfCount,
          vostfrEpisodesCount: totalVostfrCount,
          scannedEpisodesCount: seriesPlayers.length,
          downloadableEpisodesCount: seriesPlayers.filter(
            (p) => p.format === 'MP4' || p.format === 'VIDEO' || p.format === 'HLS'
          ).length,
          bestPlayerLabel,
          bestSource,
          checkedAt: new Date().toISOString(),
        });
      } catch {
        // background task
      } finally {
        worker.clearCustomTask(customBotId);
      }
    })();

    res.json({
      ok: true,
      message: `Bot d'arrière-plan lancé pour "${series.title}". Il analyse toutes les saisons et épisodes en continu.`,
    });
  });

  // --- Supabase & Cloud Database API ---
  app.get('/api/admin/supabase-status', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      status: memoryStore.getSupabaseStatus(),
      sqlHelp: SUPABASE_SQL_SETUP,
    });
  });

  app.post('/api/admin/supabase-config', requireAdminAuth, (req, res) => {
    const { url, key } = req.body as { url?: string; key?: string };
    if (!url || !key) {
      res.status(400).json({ ok: false, error: 'URL et clé Supabase requises.' });
      return;
    }
    const ok = memoryStore.updateSupabaseConfig(url, key);
    const status = memoryStore.getSupabaseStatus();
    if (!ok) {
      res.status(400).json({ ok: false, error: status.lastError || 'Configuration Supabase invalide.', status });
      return;
    }
    res.json({ ok: true, status });
  });

  app.post('/api/admin/supabase-test', requireAdminAuth, async (req, res) => {
    const { url, key } = req.body as { url?: string; key?: string };
    const cleanUrl = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
    const cleanKey = typeof key === 'string' ? key.trim() : '';
    const currentStatus = memoryStore.getSupabaseStatus();

    const urlChanged = Boolean(cleanUrl && currentStatus.url && cleanUrl !== currentStatus.url);
    if (urlChanged && !cleanKey) {
      res.status(400).json({
        ok: false,
        connected: false,
        tableReady: false,
        message: 'Vous avez modifié l’URL du projet Supabase : veuillez également coller la clé API du nouveau projet.',
        status: currentStatus,
      });
      return;
    }

    if (cleanUrl && cleanKey) {
      const configured = memoryStore.updateSupabaseConfig(cleanUrl, cleanKey, false);
      if (!configured) {
        const failedStatus = memoryStore.getSupabaseStatus();
        res.status(400).json({
          ok: false,
          connected: false,
          tableReady: false,
          message: failedStatus.lastError || 'URL ou clé Supabase invalide.',
          status: failedStatus,
        });
        return;
      }
    } else if (cleanUrl && !currentStatus.configured && !cleanKey) {
      res.status(400).json({
        ok: false,
        connected: false,
        tableReady: false,
        message: 'Veuillez renseigner la clé API Supabase (service_role ou anon).',
        status: currentStatus,
      });
      return;
    }

    const testResult = await memoryStore.testSupabaseConnection();
    let syncResult: Awaited<ReturnType<typeof memoryStore.syncWithSupabase>> | undefined;
    if (testResult.ok) {
      syncResult = await memoryStore.syncWithSupabase();
      const syncedAd = memoryStore.getStoredAdConfig();
      if (syncedAd) adConfig = syncedAd;
    }
    res.json({
      ...testResult,
      message:
        testResult.ok && syncResult?.ok
          ? `${testResult.message} (${syncResult.message})`
          : testResult.message,
      status: memoryStore.getSupabaseStatus(),
      syncResult,
    });
  });

  app.post('/api/admin/supabase-sync', requireAdminAuth, async (_req, res) => {
    const syncResult = await memoryStore.syncWithSupabase();
    const syncedAd = memoryStore.getStoredAdConfig();
    if (syncedAd) adConfig = syncedAd;
    clearAllSeriesAndStreamCaches();
    dynamicSeriesCache.clear();
    res.json(syncResult);
  });

  // --- Snapshot Export / Import Backup ---
  app.get('/api/admin/export-memory', requireAdminAuth, (_req, res) => {
    const json = memoryStore.exportSnapshot();
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="streamapp-backup-${dateStr}.json"`);
    res.send(json);
  });

  app.post('/api/admin/import-memory', requireAdminAuth, (req, res) => {
    const body = req.body as { json?: string | object };
    if (!body || !body.json) {
      res.status(400).json({ ok: false, error: 'Contenu JSON manquant.' });
      return;
    }
    const raw = typeof body.json === 'string' ? body.json : JSON.stringify(body.json);
    const ok = memoryStore.importSnapshot(raw);
    if (!ok) {
      res.status(400).json({ ok: false, error: 'Format JSON invalide ou corrompu.' });
      return;
    }
    clearAllSeriesAndStreamCaches();
    dynamicSeriesCache.clear();
    res.json({ ok: true, summary: memoryStore.getSummary(), supabase: memoryStore.getSupabaseStatus() });
  });

  // --- Cross-device Watch Progress ---
  app.post('/api/user/watch-progress', async (req, res) => {
    const body = req.body as {
      userId?: string;
      animeId?: string;
      episodeNumber?: number;
      seasonNumber?: number;
      positionSec?: number;
      durationSec?: number;
      completed?: boolean;
    };
    const userId = (body.userId || req.headers['x-user-id'] || '').toString().trim();
    const animeId = (body.animeId || '').toString().trim();
    if (!userId || !animeId) {
      res.status(400).json({ ok: false, error: 'userId et animeId requis.' });
      return;
    }
    const episodeNumber = typeof body.episodeNumber === 'number' ? body.episodeNumber : 1;
    const seasonNumber = typeof body.seasonNumber === 'number' ? body.seasonNumber : 1;
    const positionSec = typeof body.positionSec === 'number' ? Math.max(0, body.positionSec) : 0;
    const durationSec = typeof body.durationSec === 'number' ? Math.max(0, body.durationSec) : 0;
    const completed = Boolean(body.completed || (durationSec > 0 && positionSec >= durationSec * 0.9));

    await memoryStore.saveWatchProgress({
      userId,
      animeId,
      episodeNumber,
      seasonNumber,
      positionSec,
      durationSec,
      completed,
      updatedAt: new Date().toISOString(),
    });

    res.json({ ok: true });
  });

  app.get('/api/user/watch-progress', async (req, res) => {
    const userId = (req.query.userId || req.headers['x-user-id'] || '').toString().trim();
    if (!userId) {
      res.json({ ok: true, progress: {} });
      return;
    }
    const progress = await memoryStore.getWatchProgress(userId);
    res.json({ ok: true, progress });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const shouldServeProdDist =
    process.env.NODE_ENV === 'production' ||
    (Boolean(process.env.RENDER) && fs.existsSync(path.join(distDir, 'index.html')));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Route API introuvable.' });
  });

  if (shouldServeProdDist) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const worker = new BackgroundCatalogWorker({
    getSourcesFingerprint: () => getDynamicSourcesFingerprint(),
    isConfigured: () => getDeduplicatedActiveSlots().length > 0,
    shouldRequireStoredIframes: () =>
      memoryStore.getSourceConfig().storeIframesEnabled !== false,
    getCatalog: async () => {
      const { items } = await getSyncedCatalog('', 5);
      return items;
    },
    verifySeries: async (series, botId, reportProgress) => {
      try {
        reportProgress('Chargement des saisons & épisodes');
        const discovered = await discoverSeriesEpisodesAndPaths(series, {
          forceRefresh: false,
          checkedBy: 'worker',
        });

        const totalVfCount = discovered.seasons.reduce(
          (acc, s) => acc + s.episodesByLang.VF.length,
          0
        ) || discovered.vfEpisodes.length;
        const totalVostfrCount = discovered.seasons.reduce(
          (acc, s) => acc + s.episodesByLang.VOSTFR.length,
          0
        ) || discovered.vostfrEpisodes.length;

        if (totalVfCount === 0 && totalVostfrCount === 0) {
          return {
            status: discovered.antiBotEncountered
              ? 'bot_blocked'
              : discovered.transientErrorEncountered
              ? 'error'
              : 'unavailable',
            vfEpisodesCount: 0,
            vostfrEpisodesCount: 0,
          };
        }

        const requireStoredIframes =
          memoryStore.getSourceConfig().storeIframesEnabled !== false;
        const memSnapshot = memoryStore.getState();
        const allEpisodeTargets: Array<{
          seasonNumber: number;
          lang: LanguageMode;
          episodeNumber: number;
          finishedDownloadable: boolean;
          isWatchOnly: boolean;
          missingStoredIframes: boolean;
        }> = [];

        const seasonsForScan = [
          ...(discovered.seasons.length > 0
            ? discovered.seasons
            : [
                {
                  seasonNumber: 1,
                  label: 'Saison 1',
                  slug: series.slug,
                  hasVf: discovered.vfEpisodes.length > 0,
                  hasVostfr: discovered.vostfrEpisodes.length > 0,
                  vfEpisodesCount: discovered.vfEpisodes.length,
                  vostfrEpisodesCount: discovered.vostfrEpisodes.length,
                  episodesByLang: {
                    VF: discovered.vfEpisodes,
                    VOSTFR: discovered.vostfrEpisodes,
                  },
                },
              ]),
        ].sort((a, b) => a.seasonNumber - b.seasonNumber);

        for (const sEntry of seasonsForScan) {
          for (const targetLang of ['VF', 'VOSTFR'] as const) {
            const eps = [...(sEntry.episodesByLang[targetLang] || [])].sort(
              (a, b) => a.number - b.number
            );
            for (const ep of eps) {
              const epKey = makeEpisodeMemoryKey(
                series.id,
                targetLang,
                ep.number,
                sEntry.seasonNumber
              );
              const existingRec = memSnapshot.playersByEpisode[epKey];
              const finishedDownloadable = memoryStore.isEpisodeFinishedForBackgroundBot(
                series.id,
                targetLang,
                ep.number,
                sEntry.seasonNumber,
                requireStoredIframes
              );
              allEpisodeTargets.push({
                seasonNumber: sEntry.seasonNumber,
                lang: targetLang,
                episodeNumber: ep.number,
                finishedDownloadable,
                isWatchOnly: existingRec?.format === 'EMBED',
                missingStoredIframes: Boolean(existingRec && !hasStoredIframeUrls(existingRec)),
              });
            }
          }
        }

        // Skip strictly episodes already finished with downloadable streams (and stored iframes when enabled);
        // never skip unanalyzed, watch-only (EMBED), or missing-iframe episodes.
        const pendingOrWatchOnlyTargets = allEpisodeTargets.filter(
          (t) => !t.finishedDownloadable
        );
        if (pendingOrWatchOnlyTargets.length === 0 && allEpisodeTargets.length > 0) {
          const existingPlayers = Object.entries(memSnapshot.playersByEpisode)
            .filter(([k]) => k.startsWith(`${series.id.trim().toLowerCase()}:`))
            .map(([, v]) => v);
          const scannedCount = existingPlayers.length;
          const dlCount = existingPlayers.filter(
            (p) => p.format === 'MP4' || p.format === 'VIDEO' || p.format === 'HLS'
          ).length;

          memoryStore.saveAvailability({
            animeId: series.id,
            title: series.title,
            available: true,
            vfEpisodesCount: totalVfCount,
            vostfrEpisodesCount: totalVostfrCount,
            vfPath: series.vfPath,
            vostfrPath: series.vostfrPath,
            source2VfPath: series.source2VfPath,
            source2VostfrPath: series.source2VostfrPath,
            source3VfPath: series.source3VfPath,
            source3VostfrPath: series.source3VostfrPath,
            sourcesFingerprint: getDynamicSourcesFingerprint(),
            checkedBy: 'worker',
            scannedEpisodesCount: scannedCount,
            downloadableEpisodesCount: dlCount,
            scanComplete: true,
            seasonsCount: seasonsForScan.length,
          });

          return {
            status: 'available',
            vfEpisodesCount: totalVfCount,
            vostfrEpisodesCount: totalVostfrCount,
            scannedEpisodesCount: scannedCount,
            downloadableEpisodesCount: dlCount,
          };
        }

        const batchTargets = pendingOrWatchOnlyTargets;

        let bestPlayerLabel: string | undefined;
        let bestSource: 'source1' | 'source2' | 'source3' | undefined;
        let bestDurationSec: number | undefined;
        let lastScannedEp: number | undefined;

        for (const target of batchTargets) {
          const humanDelay = 1100 + Math.floor(Math.random() * 1400);
          await new Promise((r) => setTimeout(r, humanDelay));

          reportProgress(
            target.isWatchOnly
              ? 'Recherche lecteur téléchargeable (watch-only)'
              : target.missingStoredIframes
              ? 'Collecte de tous les liens iframes'
              : 'Analyse séquentielle lecture & téléchargement',
            target.seasonNumber,
            target.episodeNumber
          );
          lastScannedEp = target.episodeNumber;

          const excludedWatchOnly = memoryStore.getWatchOnlyHostsForEpisode(
            series.id,
            target.lang,
            target.episodeNumber,
            target.seasonNumber
          );
          const seasonSeries = scopeSeriesToSeason(series, target.seasonNumber);
          const resolved = await resolveFromConfiguredSources(
            seasonSeries,
            target.episodeNumber,
            target.lang,
            undefined,
            undefined,
            true,
            botId * 100 + target.episodeNumber,
            target.seasonNumber,
            undefined,
            excludedWatchOnly
          );

          if (resolved.sourceStatus === 'bot_blocked') {
            return {
              status: 'bot_blocked',
              vfEpisodesCount: totalVfCount,
              vostfrEpisodesCount: totalVostfrCount,
            };
          }

          let savedForEpisode = false;
          const candidateUrl =
            (resolved?.quality && resolved?.qualityUrls?.[resolved.quality]) ||
            resolved?.remoteMp4Url;

          const isDirectCandidate =
            resolved &&
            resolved.hasDirectDownload &&
            resolved.format !== 'EMBED' &&
            !isIgnoredVideoHost(resolved.playerLabel) &&
            resolved.selectedHostIndex !== undefined &&
            (resolved.sourceStatus === 'live_mp4' || resolved.sourceStatus === 'live_embed');

          if (isDirectCandidate && candidateUrl && isSafePublicHttpUrl(candidateUrl)) {
            const isHls = resolved.format === 'HLS' || candidateUrl.toLowerCase().includes('.m3u8');
            const probe = isHls
              ? await probeHlsStream(candidateUrl, resolved.referer, 4500)
              : await probeRemoteVideoStream(candidateUrl, resolved.referer, 4500);
            if (probe.ok) {
              memoryStore.saveWorkingPlayer({
                animeId: series.id,
                seasonNumber: target.seasonNumber,
                lang: target.lang,
                episodeNumber: target.episodeNumber,
                hostIndex: resolved.selectedHostIndex!,
                playerLabel: resolved.playerLabel,
                format:
                  resolved.format === 'HLS'
                    ? 'HLS'
                    : resolved.format === 'VIDEO'
                    ? 'VIDEO'
                    : 'MP4',
                quality: resolved.quality || '720P',
                source:
                  resolved.sourceOrigin === 'source1' ||
                  resolved.sourceOrigin === 'source2' ||
                  resolved.sourceOrigin === 'source3'
                    ? resolved.sourceOrigin
                    : undefined,
                embedUrl:
                  requireStoredIframes && resolved.embedUrl && isStableIframeUrl(resolved.embedUrl)
                    ? resolved.embedUrl
                    : undefined,
                workingIframes: requireStoredIframes ? resolved.workingIframes : undefined,
              });
              savedForEpisode = true;
              if (!bestPlayerLabel) {
                bestPlayerLabel = resolved.playerLabel;
                bestSource =
                  resolved.sourceOrigin === 'source1' ||
                  resolved.sourceOrigin === 'source2' ||
                  resolved.sourceOrigin === 'source3'
                    ? resolved.sourceOrigin
                    : undefined;
              }
              if (resolved.durationSec && !bestDurationSec) {
                bestDurationSec = resolved.durationSec;
              }
            }
          }

          if (!savedForEpisode && (!target.isWatchOnly || target.missingStoredIframes)) {
            const watchCheck = await resolveFromConfiguredSources(
              seasonSeries,
              target.episodeNumber,
              target.lang,
              undefined,
              undefined,
              false,
              botId * 100 + target.episodeNumber,
              target.seasonNumber
            );
            if (watchCheck.sourceStatus === 'bot_blocked') {
              return {
                status: 'bot_blocked',
                vfEpisodesCount: totalVfCount,
                vostfrEpisodesCount: totalVostfrCount,
              };
            }
            if (
              !isIgnoredVideoHost(watchCheck.playerLabel) &&
              watchCheck.selectedHostIndex !== undefined &&
              (watchCheck.sourceStatus === 'live_mp4' || watchCheck.sourceStatus === 'live_embed')
            ) {
              const existingRec =
                memSnapshot.playersByEpisode[
                  makeEpisodeMemoryKey(series.id, target.lang, target.episodeNumber, target.seasonNumber)
                ];
              const preserveExistingDl = Boolean(
                existingRec && existingRec.format !== 'EMBED' && watchCheck.format === 'EMBED'
              );
              memoryStore.saveWorkingPlayer({
                animeId: series.id,
                seasonNumber: target.seasonNumber,
                lang: target.lang,
                episodeNumber: target.episodeNumber,
                hostIndex: preserveExistingDl ? existingRec!.hostIndex : watchCheck.selectedHostIndex,
                playerLabel: preserveExistingDl ? existingRec!.playerLabel : watchCheck.playerLabel,
                format: preserveExistingDl ? existingRec!.format : watchCheck.format,
                quality: preserveExistingDl ? existingRec!.quality : watchCheck.quality || '720P',
                source: preserveExistingDl
                  ? existingRec!.source
                  : watchCheck.sourceOrigin === 'source1' ||
                    watchCheck.sourceOrigin === 'source2' ||
                    watchCheck.sourceOrigin === 'source3'
                  ? watchCheck.sourceOrigin
                  : undefined,
                embedUrl:
                  requireStoredIframes && watchCheck.embedUrl && isStableIframeUrl(watchCheck.embedUrl)
                    ? watchCheck.embedUrl
                    : undefined,
                workingIframes: requireStoredIframes ? watchCheck.workingIframes : undefined,
              });
              if (!bestPlayerLabel) {
                bestPlayerLabel = watchCheck.playerLabel;
                bestSource =
                  watchCheck.sourceOrigin === 'source1' ||
                  watchCheck.sourceOrigin === 'source2' ||
                  watchCheck.sourceOrigin === 'source3'
                    ? watchCheck.sourceOrigin
                    : undefined;
              }
              if (watchCheck.durationSec && !bestDurationSec) {
                bestDurationSec = watchCheck.durationSec;
              }
            }
          }
        }

        const latestMem = memoryStore.getState();
        const seriesKeyPrefix = `${series.id.trim().toLowerCase()}:`;
        const seriesPlayers = Object.entries(latestMem.playersByEpisode)
          .filter(([k]) => k.startsWith(seriesKeyPrefix))
          .map(([, v]) => v);
        const scannedEpisodesCount = seriesPlayers.length;
        const downloadableEpisodesCount = seriesPlayers.filter(
          (p) => p.format === 'MP4' || p.format === 'VIDEO' || p.format === 'HLS'
        ).length;
        const coveredKeys = new Set(
          Object.keys(latestMem.playersByEpisode).map((k) => k.toLowerCase())
        );
        const stillPendingCount = allEpisodeTargets.filter(
          (t) =>
            !coveredKeys.has(
              makeEpisodeMemoryKey(
                series.id,
                t.lang,
                t.episodeNumber,
                t.seasonNumber
              ).toLowerCase()
            )
        ).length;
        const remainingWatchOnlyCount = seriesPlayers.filter((p) => p.format === 'EMBED').length;
        const scanComplete =
          allEpisodeTargets.length > 0 &&
          stillPendingCount === 0 &&
          remainingWatchOnlyCount === 0;

        memoryStore.saveAvailability({
          animeId: series.id,
          title: series.title,
          available: true,
          vfEpisodesCount: totalVfCount,
          vostfrEpisodesCount: totalVostfrCount,
          vfPath: series.vfPath,
          vostfrPath: series.vostfrPath,
          source2VfPath: series.source2VfPath,
          source2VostfrPath: series.source2VostfrPath,
          source3VfPath: series.source3VfPath,
          source3VostfrPath: series.source3VostfrPath,
          sourcesFingerprint: getDynamicSourcesFingerprint(),
          checkedBy: 'worker',
          verifiedDurationSec: bestDurationSec,
          scannedEpisodesCount,
          downloadableEpisodesCount,
          lastScannedEpisode: lastScannedEp,
          scanComplete,
          seasonsCount: seasonsForScan.length,
        });

        return {
          status: 'available',
          vfEpisodesCount: totalVfCount,
          vostfrEpisodesCount: totalVostfrCount,
          scannedEpisodesCount,
          downloadableEpisodesCount,
          bestPlayerLabel,
          bestSource,
          durationSec: bestDurationSec,
        };
      } catch {
        return {
          status: 'error',
          vfEpisodesCount: 0,
          vostfrEpisodesCount: 0,
        };
      }
    },
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StreamApp server listening on http://0.0.0.0:${PORT}`);
    worker.start();
  });

  const stopWorker = () => worker.stop();
  process.once('SIGTERM', stopWorker);
  process.once('SIGINT', stopWorker);
}

startServer().catch((err) => {
  console.error('Failed to start StreamApp server:', err);
  process.exit(1);
});
