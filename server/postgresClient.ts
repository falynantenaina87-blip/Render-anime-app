import { Pool } from 'pg';
import type { PlaybackMemoryState } from '../src/utils/playbackMemory.ts';
import type { WatchProgressRecord } from '../src/types/stream.ts';

const DEFAULT_STATE_KEY = 'streamapp_memory_v1';
const WATCH_PROGRESS_KEY_PREFIX = 'watch_progress:';

export interface CloudPullResult {
  ok: boolean;
  state: PlaybackMemoryState | null;
  error?: string;
}

export interface PostgresStatusInfo {
  configured: boolean;
  connected: boolean;
  lastSyncAt?: string;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastError?: string;
  syncedStreamsCount?: number;
  syncedSeriesCount?: number;
}

function getDatabaseUrl(): string | undefined {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.RENDER_POSTGRES_URL,
    process.env.POSTGRES_URL,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return undefined;
}

function shouldUseSsl(connectionString: string): boolean {
  if (/sslmode=disable/i.test(connectionString)) return false;
  if (/sslmode=require|ssl=true/i.test(connectionString)) return true;
  if (Boolean(process.env.RENDER)) return true;
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1';
  } catch {
    return false;
  }
}

class PostgresService {
  private pool: Pool | null = null;
  private tableEnsured = false;
  private syncStatus: 'idle' | 'syncing' | 'synced' | 'error' = 'idle';
  private lastSyncAt?: string;
  private lastError?: string;
  private isConnected = false;
  private syncedStreamsCount = 0;
  private syncedSeriesCount = 0;

  constructor() {
    this.initFromEnv();
  }

  private initFromEnv(): void {
    const connStr = getDatabaseUrl();
    if (!connStr) return;
    try {
      this.pool = new Pool({
        connectionString: connStr,
        ssl: shouldUseSsl(connStr) ? { rejectUnauthorized: false } : undefined,
        max: 5,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 8_000,
      });
      this.pool.on('error', (err) => {
        this.lastError = err.message;
        this.syncStatus = 'error';
      });
    } catch (err) {
      this.pool = null;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.syncStatus = 'error';
    }
  }

  public isConfigured(): boolean {
    return Boolean(this.pool);
  }

  public getStatus(): PostgresStatusInfo {
    return {
      configured: this.isConfigured(),
      connected: this.isConnected,
      lastSyncAt: this.lastSyncAt,
      syncStatus: this.syncStatus,
      lastError: this.lastError,
      syncedStreamsCount: this.syncedStreamsCount,
      syncedSeriesCount: this.syncedSeriesCount,
    };
  }

  private async ensureTable(): Promise<boolean> {
    if (!this.pool) return false;
    if (this.tableEnsured) return true;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS streamapp_state (
        key TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    this.tableEnsured = true;
    return true;
  }

  public async testConnection(): Promise<{
    ok: boolean;
    connected: boolean;
    tableReady: boolean;
    message: string;
  }> {
    if (!this.pool) {
      return {
        ok: false,
        connected: false,
        tableReady: false,
        message: 'Variable DATABASE_URL non configurée sur Render.',
      };
    }

    try {
      await this.ensureTable();
      await this.pool.query('SELECT key, updated_at FROM streamapp_state LIMIT 1');
      this.isConnected = true;
      this.lastError = undefined;
      return {
        ok: true,
        connected: true,
        tableReady: true,
        message: 'Base de données PostgreSQL Render connectée et table prête.',
      };
    } catch (err) {
      this.isConnected = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      return {
        ok: false,
        connected: false,
        tableReady: false,
        message: `Erreur PostgreSQL Render : ${msg}`,
      };
    }
  }

  public async pullState(): Promise<CloudPullResult> {
    if (!this.pool) {
      return { ok: false, state: null, error: 'PostgreSQL non configuré' };
    }

    this.syncStatus = 'syncing';
    try {
      await this.ensureTable();
      const result = await this.pool.query<{ payload: PlaybackMemoryState }>(
        'SELECT payload FROM streamapp_state WHERE key = $1 LIMIT 1',
        [DEFAULT_STATE_KEY]
      );

      this.isConnected = true;
      this.lastError = undefined;

      const row = result.rows[0];
      if (row && row.payload) {
        this.syncStatus = 'synced';
        this.lastSyncAt = new Date().toISOString();
        this.syncedStreamsCount = Object.keys(row.payload.playersByEpisode || {}).length;
        this.syncedSeriesCount = Object.keys(row.payload.availability || {}).length;
        return { ok: true, state: row.payload };
      }

      this.syncStatus = 'idle';
      return { ok: true, state: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.syncStatus = 'error';
      this.isConnected = false;
      return { ok: false, state: null, error: msg };
    }
  }

  public async pushState(state: PlaybackMemoryState): Promise<{ ok: boolean; error?: string }> {
    if (!this.pool) {
      return { ok: false, error: 'PostgreSQL non configuré' };
    }

    this.syncStatus = 'syncing';
    try {
      await this.ensureTable();
      const streamCount = Object.keys(state.playersByEpisode || {}).length;
      const seriesCount = Object.keys(state.availability || {}).length;

      await this.pool.query(
        `INSERT INTO streamapp_state (key, payload, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key)
         DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [DEFAULT_STATE_KEY, JSON.stringify(state)]
      );

      this.isConnected = true;
      this.syncStatus = 'synced';
      this.lastSyncAt = new Date().toISOString();
      this.lastError = undefined;
      this.syncedStreamsCount = streamCount;
      this.syncedSeriesCount = seriesCount;
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.syncStatus = 'error';
      return { ok: false, error: msg };
    }
  }

  public async saveWatchProgress(record: WatchProgressRecord): Promise<boolean> {
    if (!this.pool || !record.userId || !record.animeId) return false;
    try {
      await this.ensureTable();
      const key = `${WATCH_PROGRESS_KEY_PREFIX}${record.userId}:${record.animeId}:${record.seasonNumber}:${record.episodeNumber}`;
      await this.pool.query(
        `INSERT INTO streamapp_state (key, payload, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key)
         DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [key, JSON.stringify(record)]
      );
      return true;
    } catch {
      return false;
    }
  }

  public async getWatchProgress(userId: string): Promise<Record<string, WatchProgressRecord>> {
    if (!this.pool || !userId) return {};
    try {
      await this.ensureTable();
      const prefix = `${WATCH_PROGRESS_KEY_PREFIX}${userId}:%`;
      const result = await this.pool.query<{ payload: WatchProgressRecord }>(
        'SELECT payload FROM streamapp_state WHERE key LIKE $1',
        [prefix]
      );
      const map: Record<string, WatchProgressRecord> = {};
      for (const row of result.rows) {
        if (row.payload && typeof row.payload === 'object') {
          const rec = row.payload;
          const mapKey = `${rec.animeId}:s${rec.seasonNumber}:e${rec.episodeNumber}`;
          map[mapKey] = rec;
        }
      }
      return map;
    } catch {
      return {};
    }
  }
}

export const postgresService = new PostgresService();
