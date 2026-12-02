import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PlaybackMemoryState } from '../src/utils/playbackMemory.ts';
import type { SupabaseStatusInfo, WatchProgressRecord } from '../src/types/stream.ts';

const DEFAULT_STATE_KEY = 'streamapp_memory_v1';
const WATCH_PROGRESS_KEY_PREFIX = 'watch_progress:';

export const SUPABASE_SQL_SETUP = `-- Script SQL à copier-coller dans l'onglet SQL Editor de votre projet Supabase :
CREATE TABLE IF NOT EXISTS public.streamapp_state (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Accorder les droits nécessaires aux clés API Supabase (anon, authenticated, service_role)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON TABLE public.streamapp_state TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

-- Autoriser la lecture et l'écriture pour le client de l'application
ALTER TABLE public.streamapp_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Accès global streamapp" ON public.streamapp_state;
CREATE POLICY "Accès global streamapp" ON public.streamapp_state
  FOR ALL TO anon, authenticated, service_role
  USING (true) WITH CHECK (true);
`;

interface SupabaseCredentials {
  url?: string;
  key?: string;
}

class SupabaseService {
  private client: SupabaseClient | null = null;
  private currentUrl?: string;
  private currentKey?: string;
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
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const key =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY;

    if (url && key) {
      this.configure(url.trim(), key.trim());
    }
  }

  private resetSyncMetrics(): void {
    this.isConnected = false;
    this.syncStatus = 'idle';
    this.lastSyncAt = undefined;
    this.lastError = undefined;
    this.syncedStreamsCount = 0;
    this.syncedSeriesCount = 0;
  }

  public configure(url: string, key: string): boolean {
    const cleanUrl = url.trim().replace(/\/+$/, '');
    const cleanKey = key.trim();

    if (!cleanUrl || !cleanKey) {
      this.client = null;
      this.currentUrl = undefined;
      this.currentKey = undefined;
      this.resetSyncMetrics();
      return false;
    }

    let parsed: URL;
    try {
      parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('URL Supabase invalide.');
      }
    } catch {
      this.resetSyncMetrics();
      this.client = null;
      this.currentUrl = undefined;
      this.currentKey = undefined;
      this.lastError = 'URL Supabase invalide (format attendu : https://xxxx.supabase.co).';
      this.syncStatus = 'error';
      return false;
    }

    const normalizedUrl = parsed.origin;
    const changed = normalizedUrl !== this.currentUrl || cleanKey !== this.currentKey;

    try {
      this.client = createClient(normalizedUrl, cleanKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      });
      this.currentUrl = normalizedUrl;
      this.currentKey = cleanKey;
      if (changed) {
        this.resetSyncMetrics();
      }
      return true;
    } catch (err) {
      this.resetSyncMetrics();
      this.lastError = err instanceof Error ? err.message : String(err);
      this.syncStatus = 'error';
      return false;
    }
  }

  public isConfigured(): boolean {
    return Boolean(this.client && this.currentUrl && this.currentKey);
  }

  public getStatus(): SupabaseStatusInfo {
    return {
      configured: this.isConfigured(),
      connected: this.isConnected,
      url: this.currentUrl ? this.currentUrl.replace(/^(https?:\/\/[^/]+).*$/, '$1') : undefined,
      hasKey: Boolean(this.currentKey),
      lastSyncAt: this.lastSyncAt,
      syncStatus: this.syncStatus,
      lastError: this.lastError,
      syncedStreamsCount: this.syncedStreamsCount,
      syncedSeriesCount: this.syncedSeriesCount,
    };
  }

  public async testConnection(): Promise<{
    ok: boolean;
    connected: boolean;
    tableReady: boolean;
    message: string;
    sqlHelp?: string;
  }> {
    if (!this.client) {
      return {
        ok: false,
        connected: false,
        tableReady: false,
        message: 'Supabase n’est pas configuré. Veuillez renseigner l’URL et la clé API.',
        sqlHelp: SUPABASE_SQL_SETUP,
      };
    }

    try {
      const { data, error } = await this.client
        .from('streamapp_state')
        .select('key, updated_at')
        .limit(1);

      if (error) {
        // Check if relation does not exist
        if (error.code === '42P01' || error.message?.includes('does not exist')) {
          this.isConnected = true;
          this.lastError = 'Table "streamapp_state" manquante. Veuillez exécuter le script SQL.';
          return {
            ok: false,
            connected: true,
            tableReady: false,
            message: 'Connexion à Supabase réussie, mais la table "streamapp_state" doit être créée.',
            sqlHelp: SUPABASE_SQL_SETUP,
          };
        }

        if (error.code === '42501' || /permission denied/i.test(error.message || '')) {
          this.isConnected = true;
          this.lastError = 'Permissions SQL manquantes sur "streamapp_state" (exécutez les commandes GRANT/RLS).';
          return {
            ok: false,
            connected: true,
            tableReady: false,
            message:
              'Connexion à Supabase réussie, mais les permissions SQL sur "streamapp_state" manquent. Exécutez le script SQL ci-dessous dans SQL Editor.',
            sqlHelp: SUPABASE_SQL_SETUP,
          };
        }

        this.isConnected = false;
        this.lastError = error.message;
        return {
          ok: false,
          connected: false,
          tableReady: false,
          message: `Erreur de connexion Supabase : ${error.message}`,
          sqlHelp: SUPABASE_SQL_SETUP,
        };
      }

      this.isConnected = true;
      this.lastError = undefined;
      return {
        ok: true,
        connected: true,
        tableReady: true,
        message: 'Connexion à Supabase établie et table "streamapp_state" opérationnelle.',
      };
    } catch (err) {
      this.isConnected = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      return {
        ok: false,
        connected: false,
        tableReady: false,
        message: `Échec de connexion : ${msg}`,
        sqlHelp: SUPABASE_SQL_SETUP,
      };
    }
  }

  public async pullState(): Promise<{
    ok: boolean;
    state: PlaybackMemoryState | null;
    error?: string;
  }> {
    if (!this.client) {
      return { ok: false, state: null, error: 'Supabase non configuré' };
    }

    this.syncStatus = 'syncing';
    try {
      const { data, error } = await this.client
        .from('streamapp_state')
        .select('payload, updated_at')
        .eq('key', DEFAULT_STATE_KEY)
        .maybeSingle();

      if (error) {
        this.lastError = error.message;
        this.syncStatus = 'error';
        this.isConnected = false;
        return { ok: false, state: null, error: error.message };
      }

      if (data && data.payload) {
        this.isConnected = true;
        this.syncStatus = 'synced';
        this.lastSyncAt = new Date().toISOString();
        this.lastError = undefined;

        const payload = data.payload as PlaybackMemoryState;
        this.syncedStreamsCount = Object.keys(payload.playersByEpisode || {}).length;
        this.syncedSeriesCount = Object.keys(payload.availability || {}).length;
        return { ok: true, state: payload };
      }

      this.isConnected = true;
      this.syncStatus = 'idle';
      this.lastError = undefined;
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
    if (!this.client) {
      return { ok: false, error: 'Supabase non configuré' };
    }

    this.syncStatus = 'syncing';
    try {
      const streamCount = Object.keys(state.playersByEpisode || {}).length;
      const seriesCount = Object.keys(state.availability || {}).length;

      const { error } = await this.client.from('streamapp_state').upsert(
        {
          key: DEFAULT_STATE_KEY,
          payload: state,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );

      if (error) {
        this.lastError = error.message;
        this.syncStatus = 'error';
        return { ok: false, error: error.message };
      }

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

  // --- Cross-device Watch Progress ---
  public async saveWatchProgress(record: WatchProgressRecord): Promise<boolean> {
    if (!this.client || !record.userId || !record.animeId) return false;
    try {
      const key = `${WATCH_PROGRESS_KEY_PREFIX}${record.userId}:${record.animeId}:${record.seasonNumber}:${record.episodeNumber}`;
      await this.client.from('streamapp_state').upsert(
        {
          key,
          payload: record,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
      return true;
    } catch {
      return false;
    }
  }

  public async getWatchProgress(userId: string): Promise<Record<string, WatchProgressRecord>> {
    if (!this.client || !userId) return {};
    try {
      const prefix = `${WATCH_PROGRESS_KEY_PREFIX}${userId}:`;
      const { data, error } = await this.client
        .from('streamapp_state')
        .select('key, payload')
        .like('key', `${prefix}%`);

      if (error || !data) return {};

      const map: Record<string, WatchProgressRecord> = {};
      for (const row of data) {
        if (row.payload && typeof row.payload === 'object') {
          const rec = row.payload as WatchProgressRecord;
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

export const supabaseService = new SupabaseService();
