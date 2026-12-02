import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileText,
  KeyRound,
  Link2,
  LogOut,
  Megaphone,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import type {
  AdSlotConfig,
  AdminEpisodeLink,
  AdminEpisodeProbeResult,
  AdminOverrideRecord,
  AdminSeasonOverride,
  AnalyzedAnimeCoverageSummary,
  AnalyzedAnimeDetailResponse,
  AnimeReportItem,
  AnnouncementVariant,
  BotWorkerStatus,
  LanguageMode,
  MemorySummary,
  SiteAnnouncement,
  SourceBalanceMode,
  SourceHealthEntry,
  SourceHealthSnapshot,
  SourceKey,
  SourceRoutingConfig,
  SourceSlotEngine,
  StaffPickItem,
  StoredIframesMode,
  SupabaseStatusInfo,
} from '../types/stream';
import {
  clampSeasonNumber,
  formatAdminCatalogOptionLabel,
  formatEpisodeProbeSummary,
  parseBulkEpisodeLines,
  slugifyAnimeId,
} from '../utils/adminData';
import {
  createDefaultSourceRoutingConfig,
  type WorkerTaskLog,
} from '../utils/playbackMemory';

interface AdminCatalogOption {
  id: string;
  title: string;
  posterUrl: string;
  year: number;
  isAvailable?: boolean;
  vfEpisodesCount?: number;
  vostfrEpisodesCount?: number;
  seasonsCount?: number;
  seasons?: Array<{
    seasonNumber: number;
    label: string;
    vfPath?: string;
    vostfrPath?: string;
    source2VfPath?: string;
    source2VostfrPath?: string;
    source3VfPath?: string;
    source3VostfrPath?: string;
    vfEpisodesCount?: number;
    vostfrEpisodesCount?: number;
  }>;
}

interface AdminDashboardPayload {
  reports: AnimeReportItem[];
  overrides: AdminOverrideRecord[];
  announcements: SiteAnnouncement[];
  staffPicksTitle: string;
  staffPicks: StaffPickItem[];
  adConfig: AdSlotConfig;
  memory: MemorySummary & { recentLogs?: WorkerTaskLog[] };
  sourceConfig?: SourceRoutingConfig;
  hasEnvCookieFallback?: boolean;
  incompleteCount?: number;
  missingIframesAnimeCount?: number;
  sourceStatus: {
    source1Configured: boolean;
    source2Configured: boolean;
    source3Configured?: boolean;
    tmdbConfigured: boolean;
  };
  sourceDetails?: SourceHealthSnapshot;
  analyzedCoverage?: AnalyzedAnimeCoverageSummary[];
  catalogOptions: AdminCatalogOption[];
  supabase?: SupabaseStatusInfo;
}

interface AdminStatusResponse {
  configuredViaEnv: boolean;
  claimed: boolean;
  authenticated: boolean;
}

type AdminTab = 'reports' | 'overrides' | 'announcements' | 'picks' | 'system';

function formatAntiBotCountdown(pauseUntil: number | undefined, nowMs: number): string {
  if (!pauseUntil || pauseUntil <= nowMs) return '00:00';
  const totalSec = Math.max(0, Math.ceil((pauseUntil - nowMs) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface AdminConsoleModalProps {
  adminToken: string | null;
  onTokenChange: (token: string | null) => void;
  onClose: () => void;
  onCatalogUpdated: () => void;
  onAdConfigUpdated: (cfg: AdSlotConfig) => void;
  onNotify: (msg: string) => void;
}

export function AdminConsoleModal({
  adminToken,
  onTokenChange,
  onClose,
  onCatalogUpdated,
  onAdConfigUpdated,
  onNotify,
}: AdminConsoleModalProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<AdminStatusResponse | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('reports');
  const [dashboard, setDashboard] = useState<AdminDashboardPayload | null>(null);
  const [dashLoading, setDashLoading] = useState(false);
  const [dashError, setDashError] = useState<string | null>(null);

  // Override editor state
  const [ovIsCustom, setOvIsCustom] = useState(false);
  const [ovAnimeId, setOvAnimeId] = useState('');
  const [ovTitle, setOvTitle] = useState('');
  const [ovSynopsis, setOvSynopsis] = useState('');
  const [ovPosterUrl, setOvPosterUrl] = useState('');
  const [ovYear, setOvYear] = useState(String(new Date().getFullYear()));
  const [ovGenresText, setOvGenresText] = useState('Action, Animation');
  const [ovVfLinks, setOvVfLinks] = useState<AdminEpisodeLink[]>([]);
  const [ovVostfrLinks, setOvVostfrLinks] = useState<AdminEpisodeLink[]>([]);
  const [ovManualSeasons, setOvManualSeasons] = useState<AdminSeasonOverride[]>([]);
  const [ovSelectedSeason, setOvSelectedSeason] = useState<number>(1);
  const [ovPosterError, setOvPosterError] = useState(false);
  const [ovS1VfPath, setOvS1VfPath] = useState('');
  const [ovS1VostfrPath, setOvS1VostfrPath] = useState('');
  const [ovS2VfPath, setOvS2VfPath] = useState('');
  const [ovS2VostfrPath, setOvS2VostfrPath] = useState('');
  const [ovS3VfPath, setOvS3VfPath] = useState('');
  const [ovS3VostfrPath, setOvS3VostfrPath] = useState('');
  const [ovCatalogFilter, setOvCatalogFilter] = useState('');
  const [probingKey, setProbingKey] = useState<string | null>(null);
  const [probeResultByKey, setProbeResultByKey] = useState<Record<string, string>>({});
  const [epProbeByUrl, setEpProbeByUrl] = useState<
    Record<string, { loading?: boolean; result?: AdminEpisodeProbeResult; summary?: string }>
  >({});
  const [epBatchProbingLang, setEpBatchProbingLang] = useState<LanguageMode | null>(null);
  const [bulkLang, setBulkLang] = useState<LanguageMode>('VF');
  const [bulkText, setBulkText] = useState('');
  const [ovSaving, setOvSaving] = useState(false);

  // Announcement editor state
  const [annMessage, setAnnMessage] = useState('');
  const [annVariant, setAnnVariant] = useState<AnnouncementVariant>('release');
  const [annAnimeId, setAnnAnimeId] = useState('');
  const [annAnimeFilter, setAnnAnimeFilter] = useState('');
  const [annSaving, setAnnSaving] = useState(false);

  // Staff picks editor state
  const [picksTitle, setPicksTitle] = useState('Suggestions de la semaine');
  const [picksItems, setPicksItems] = useState<StaffPickItem[]>([]);
  const [pickSelectedId, setPickSelectedId] = useState('');
  const [pickAnimeFilter, setPickAnimeFilter] = useState('');
  const [pickNote, setPickNote] = useState('');
  const [picksSaving, setPicksSaving] = useState(false);

  // AdGate & Worker state
  const [adEnabled, setAdEnabled] = useState(true);
  const [adDuration, setAdDuration] = useState(15);
  const [adSponsor, setAdSponsor] = useState('');
  const [adHeadline, setAdHeadline] = useState('');
  const [adCta, setAdCta] = useState('');
  const [adUrl, setAdUrl] = useState('');
  const [adSaving, setAdSaving] = useState(false);
  const [workerRunning, setWorkerRunning] = useState(false);
  const [resettingAntiBot, setResettingAntiBot] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clearingMemory, setClearingMemory] = useState(false);
  const [deepScanAnimeId, setDeepScanAnimeId] = useState('');
  const [deepScanAnimeFilter, setDeepScanAnimeFilter] = useState('');
  const [deepScanLang, setDeepScanLang] = useState<'VF' | 'VOSTFR'>('VF');
  const [deepScanSeason, setDeepScanSeason] = useState<string>('1');
  const [deepScanRunning, setDeepScanRunning] = useState(false);
  const [deepScanFilter, setDeepScanFilter] = useState<'all' | 'downloadable' | 'not_downloadable'>('all');
  const [deepScanResult, setDeepScanResult] = useState<{
    animeTitle: string;
    scannedCount: number;
    downloadableCount: number;
    notDownloadableCount: number;
    workingPlayersFound: number;
    episodeResults: Array<{
      seasonNumber?: number;
      episodeNumber: number;
      success: boolean;
      downloadable: boolean;
      playerLabel?: string;
      quality?: string;
      format?: string;
      reason?: string;
    }>;
  } | null>(null);

  // Source health & Analyzed coverage inspector state
  const [testingSources, setTestingSources] = useState(false);
  const [liveSourceDetails, setLiveSourceDetails] = useState<SourceHealthSnapshot | null>(null);
  const [coverageSearch, setCoverageSearch] = useState('');
  const [coverageFilter, setCoverageFilter] = useState<
    'all' | 'downloadable' | 'watch_only' | 'pending'
  >('all');
  const [selectedCoverageAnimeId, setSelectedCoverageAnimeId] = useState<string | null>(null);
  const [coverageDetail, setCoverageDetail] = useState<AnalyzedAnimeDetailResponse | null>(null);
  const [coverageDetailLoading, setCoverageDetailLoading] = useState(false);
  const [expandedCoverageSeasons, setExpandedCoverageSeasons] = useState<Record<number, boolean>>({
    1: true,
  });

  // Supabase & Cloud Backup state
  const [supabaseUrlInput, setSupabaseUrlInput] = useState('');
  const [supabaseKeyInput, setSupabaseKeyInput] = useState('');
  const [supabaseTesting, setSupabaseTesting] = useState(false);
  const [supabaseSyncing, setSupabaseSyncing] = useState(false);
  const [supabaseFeedback, setSupabaseFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [showSqlSetup, setShowSqlSetup] = useState(false);
  const [sqlCopied, setSqlCopied] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);

  // Source routing, balance & cookie config state
  const [sourceConfigDraft, setSourceConfigDraft] = useState<SourceRoutingConfig>(() =>
    createDefaultSourceRoutingConfig()
  );
  const [sourceConfigDirty, setSourceConfigDirty] = useState(false);
  const [savingSourceConfig, setSavingSourceConfig] = useState(false);
  const [showCookieValues, setShowCookieValues] = useState(false);
  const [completingIncomplete, setCompletingIncomplete] = useState(false);
  const [collectingIframes, setCollectingIframes] = useState(false);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  async function refreshStatus() {
    setStatusLoading(true);
    try {
      const headers: Record<string, string> = {};
      if (adminToken) headers.Authorization = `Bearer ${adminToken}`;
      const res = await fetch('/api/admin/status', { headers });
      if (!res.ok) throw new Error('Status failed');
      const data = (await res.json()) as AdminStatusResponse;
      setAuthStatus(data);
      if (adminToken && !data.authenticated) {
        onTokenChange(null);
      }
    } catch {
      setAuthError('Impossible de joindre le module d’administration.');
    } finally {
      setStatusLoading(false);
    }
  }

  async function loadDashboard(tokenToUse: string, silent = false) {
    if (!silent) {
      setDashLoading(true);
      setDashError(null);
    }
    try {
      const res = await fetch('/api/admin/dashboard', {
        headers: { Authorization: `Bearer ${tokenToUse}` },
      });
      if (res.status === 401) {
        onTokenChange(null);
        await refreshStatus();
        return;
      }
      if (!res.ok) throw new Error('Dashboard load failed');
      const data = (await res.json()) as AdminDashboardPayload;
      setDashboard(data);
      setPicksTitle(data.staffPicksTitle || 'Suggestions de la semaine');
      setPicksItems(data.staffPicks || []);
      setAdDuration(data.adConfig.durationSeconds);
      setAdEnabled(data.adConfig.enabled ?? true);
      setAdSponsor(data.adConfig.sponsorName);
      setAdHeadline(data.adConfig.headline);
      setAdCta(data.adConfig.ctaLabel);
      setAdUrl(data.adConfig.targetUrl);
      onAdConfigUpdated(data.adConfig);
      if (data.supabase?.url && !supabaseUrlInput) {
        setSupabaseUrlInput(data.supabase.url);
      }
      if (data.sourceConfig && !sourceConfigDirty) {
        setSourceConfigDraft(data.sourceConfig);
      }
      if (!ovAnimeId && data.catalogOptions.length > 0 && !ovIsCustom) {
        const firstUnavailable =
          data.catalogOptions.find((c) => c.isAvailable === false) || data.catalogOptions[0];
        selectCatalogAnimeForOverride(firstUnavailable.id, data);
      }
    } catch {
      if (!silent) {
        setDashError('Impossible de charger les données administrateur.');
      }
    } finally {
      if (!silent) {
        setDashLoading(false);
      }
    }
  }

  async function handleTestSupabase() {
    if (!adminToken) return;
    setSupabaseTesting(true);
    setSupabaseFeedback(null);
    try {
      const res = await fetch('/api/admin/supabase-test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          url: supabaseUrlInput.trim(),
          key: supabaseKeyInput.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setSupabaseFeedback({ type: 'success', text: data.message });
        await loadDashboard(adminToken);
      } else {
        setSupabaseFeedback({ type: 'error', text: data.message });
      }
    } catch (e: any) {
      setSupabaseFeedback({ type: 'error', text: e.message || 'Erreur réseau de test' });
    } finally {
      setSupabaseTesting(false);
    }
  }

  async function handleSyncSupabase() {
    if (!adminToken) return;
    setSupabaseSyncing(true);
    setSupabaseFeedback(null);
    try {
      const res = await fetch('/api/admin/supabase-sync', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (data.ok) {
        setSupabaseFeedback({ type: 'success', text: data.message });
        await loadDashboard(adminToken);
      } else {
        setSupabaseFeedback({ type: 'error', text: data.message || 'Erreur de synchronisation' });
      }
    } catch (e: any) {
      setSupabaseFeedback({ type: 'error', text: e.message || 'Erreur réseau' });
    } finally {
      setSupabaseSyncing(false);
    }
  }

  async function handleExportBackup() {
    if (!adminToken) return;
    try {
      const res = await fetch('/api/admin/export-memory', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (!res.ok) throw new Error('Échec du téléchargement');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `streamapp-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      setSupabaseFeedback({ type: 'error', text: 'Impossible d’exporter la sauvegarde.' });
    }
  }

  async function handleImportBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !adminToken) return;
    setImportingBackup(true);
    setSupabaseFeedback(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/admin/import-memory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ json: parsed }),
      });
      const data = await res.json();
      if (data.ok) {
        setSupabaseFeedback({
          type: 'success',
          text: `Sauvegarde restaurée avec succès ! (${data.summary?.totalEpisodesScanned || 0} épisodes scannés)`,
        });
        onCatalogUpdated();
        await loadDashboard(adminToken);
      } else {
        setSupabaseFeedback({ type: 'error', text: data.error || 'Erreur de restauration' });
      }
    } catch {
      setSupabaseFeedback({ type: 'error', text: 'Fichier JSON invalide.' });
    } finally {
      setImportingBackup(false);
      if (e.target) e.target.value = '';
    }
  }

  useEffect(() => {
    refreshStatus();
  }, []);

  useEffect(() => {
    if (adminToken) {
      loadDashboard(adminToken);
    }
  }, [adminToken]);

  useEffect(() => {
    if (activeTab !== 'system') return;
    const tickTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    const pollTimer = adminToken
      ? window.setInterval(() => {
          void loadDashboard(adminToken, true);
        }, 10000)
      : null;
    return () => {
      window.clearInterval(tickTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
    };
  }, [activeTab, adminToken]);

  function selectCatalogAnimeForOverride(
    animeId: string,
    sourceDash: AdminDashboardPayload | null = dashboard
  ) {
    setOvIsCustom(false);
    setOvAnimeId(animeId);
    const opt = sourceDash?.catalogOptions.find((c) => c.id === animeId);
    const existingOv = sourceDash?.overrides.find(
      (o) => o.animeId.toLowerCase() === animeId.toLowerCase()
    );
    setOvTitle(existingOv?.title || opt?.title || '');
    setOvSynopsis(existingOv?.synopsis || '');
    setOvPosterUrl(existingOv?.posterUrl || '');
    setOvYear(String(existingOv?.year || opt?.year || new Date().getFullYear()));
    setOvGenresText(
      existingOv?.genres && existingOv.genres.length > 0
        ? existingOv.genres.join(', ')
        : 'Action, Animation'
    );
    setOvVfLinks(existingOv?.vfEpisodes || []);
    setOvVostfrLinks(existingOv?.vostfrEpisodes || []);
    setOvManualSeasons(existingOv?.manualSeasons || []);
    setOvSelectedSeason(1);
    setOvPosterError(false);
    setOvS1VfPath(existingOv?.source1VfPath || '');
    setOvS1VostfrPath(existingOv?.source1VostfrPath || '');
    setOvS2VfPath(existingOv?.source2VfPath || '');
    setOvS2VostfrPath(existingOv?.source2VostfrPath || '');
    setOvS3VfPath(existingOv?.source3VfPath || '');
    setOvS3VostfrPath(existingOv?.source3VostfrPath || '');
    setProbeResultByKey({});
  }

  function loadExistingOverrideForEdit(ov: AdminOverrideRecord) {
    setOvIsCustom(Boolean(ov.isCustomSeries));
    setOvAnimeId(ov.animeId);
    setOvTitle(ov.title);
    setOvSynopsis(ov.synopsis || '');
    setOvPosterUrl(ov.posterUrl || '');
    setOvPosterError(false);
    setOvYear(String(ov.year || new Date().getFullYear()));
    setOvGenresText((ov.genres || ['Action', 'Animation']).join(', '));
    setOvVfLinks(ov.vfEpisodes || []);
    setOvVostfrLinks(ov.vostfrEpisodes || []);
    setOvManualSeasons(ov.manualSeasons || []);
    setOvSelectedSeason(ov.manualSeasons?.[0]?.seasonNumber || 1);
    setOvS1VfPath(ov.source1VfPath || '');
    setOvS1VostfrPath(ov.source1VostfrPath || '');
    setOvS2VfPath(ov.source2VfPath || '');
    setOvS2VostfrPath(ov.source2VostfrPath || '');
    setOvS3VfPath(ov.source3VfPath || '');
    setOvS3VostfrPath(ov.source3VostfrPath || '');
    setProbeResultByKey({});
    setActiveTab('overrides');
  }

  function handleJumpFromReport(report: AnimeReportItem) {
    const matchedCatalog = dashboard?.catalogOptions.find(
      (c) =>
        (report.animeId && c.id === report.animeId) ||
        c.title.toLowerCase() === report.title.toLowerCase()
    );

    if (matchedCatalog) {
      selectCatalogAnimeForOverride(matchedCatalog.id);
    } else {
      setOvIsCustom(true);
      setOvAnimeId(report.animeId || slugifyAnimeId(report.title));
      setOvTitle(report.title);
      setOvSynopsis('');
      setOvPosterUrl('');
      setOvPosterError(false);
      setOvYear(String(new Date().getFullYear()));
      setOvGenresText('Action, Animation');
      const existingOv = dashboard?.overrides.find(
        (o) => o.animeId === (report.animeId || slugifyAnimeId(report.title))
      );
      setOvVfLinks(existingOv?.vfEpisodes || []);
      setOvVostfrLinks(existingOv?.vostfrEpisodes || []);
      setOvManualSeasons(existingOv?.manualSeasons || []);
      setOvSelectedSeason(1);
      setOvS1VfPath(existingOv?.source1VfPath || '');
      setOvS1VostfrPath(existingOv?.source1VostfrPath || '');
      setOvS2VfPath(existingOv?.source2VfPath || '');
      setOvS2VostfrPath(existingOv?.source2VostfrPath || '');
      setOvS3VfPath(existingOv?.source3VfPath || '');
      setOvS3VostfrPath(existingOv?.source3VostfrPath || '');
      setProbeResultByKey({});
    }

    if (report.lang === 'VOSTFR') setBulkLang('VOSTFR');
    else setBulkLang('VF');

    setActiveTab('overrides');
  }

  async function handleClaimSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    if (passwordInput.trim().length < 6) {
      setAuthError('Le code d’accès doit contenir au moins 6 caractères.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Les deux saisies ne correspondent pas.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput.trim() }),
      });
      const payload = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !payload.token) {
        setAuthError(payload.error || 'Configuration refusée.');
        return;
      }
      setPasswordInput('');
      setConfirmPasswordInput('');
      onTokenChange(payload.token);
      setAuthStatus({ configuredViaEnv: false, claimed: true, authenticated: true });
      onNotify('Accès administrateur initialisé.');
    } catch {
      setAuthError('Erreur réseau.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput.trim() }),
      });
      const payload = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !payload.token) {
        setAuthError(payload.error || 'Code d’accès invalide.');
        return;
      }
      setPasswordInput('');
      onTokenChange(payload.token);
      setAuthStatus((prev) =>
        prev ? { ...prev, authenticated: true } : { configuredViaEnv: false, claimed: true, authenticated: true }
      );
    } catch {
      setAuthError('Erreur réseau.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  function mergeEpisodeLinkLists(
    existing: AdminEpisodeLink[],
    incoming: AdminEpisodeLink[]
  ): AdminEpisodeLink[] {
    const map = new Map<string, AdminEpisodeLink>();
    for (const item of existing) {
      const sNum = clampSeasonNumber(item.seasonNumber);
      map.set(`${sNum}:${item.episodeNumber}`, { ...item, seasonNumber: sNum });
    }
    for (const item of incoming) {
      const sNum = clampSeasonNumber(item.seasonNumber);
      map.set(`${sNum}:${item.episodeNumber}`, { ...item, seasonNumber: sNum });
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        clampSeasonNumber(a.seasonNumber) - clampSeasonNumber(b.seasonNumber) ||
        a.episodeNumber - b.episodeNumber
    );
  }

  function mergeManualSeasonsWithParsed(
    prev: AdminSeasonOverride[],
    parsed: AdminEpisodeLink[]
  ): AdminSeasonOverride[] {
    const importedSeasons = new Set(parsed.map((p) => clampSeasonNumber(p.seasonNumber)));
    const existing = new Set(prev.map((m) => m.seasonNumber));
    const next = [...prev];
    for (const sNum of importedSeasons) {
      if (!existing.has(sNum) && !catalogSeasonNumbers.has(sNum)) {
        next.push({ seasonNumber: sNum, label: `Saison ${sNum}` });
      }
    }
    return next.sort((a, b) => a.seasonNumber - b.seasonNumber);
  }

  async function persistOverrideState(params: {
    targetId: string;
    cleanTitle: string;
    vfEpisodes: AdminEpisodeLink[];
    vostfrEpisodes: AdminEpisodeLink[];
    manualSeasons: AdminSeasonOverride[];
  }): Promise<boolean> {
    if (!adminToken) return false;
    const genres = ovGenresText
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    const parsedYear = Number.parseInt(ovYear, 10);

    const res = await fetch('/api/admin/overrides', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        animeId: params.targetId,
        title: params.cleanTitle,
        synopsis: ovSynopsis.trim() || undefined,
        posterUrl: ovPosterUrl.trim() || undefined,
        year: Number.isFinite(parsedYear) ? parsedYear : undefined,
        genres: genres.length > 0 ? genres : undefined,
        isCustomSeries: ovIsCustom,
        source1VfPath: ovS1VfPath.trim() || undefined,
        source1VostfrPath: ovS1VostfrPath.trim() || undefined,
        source2VfPath: ovS2VfPath.trim() || undefined,
        source2VostfrPath: ovS2VostfrPath.trim() || undefined,
        source3VfPath: ovS3VfPath.trim() || undefined,
        source3VostfrPath: ovS3VostfrPath.trim() || undefined,
        manualSeasons: params.manualSeasons.length > 0 ? params.manualSeasons : undefined,
        vfEpisodes: params.vfEpisodes,
        vostfrEpisodes: params.vostfrEpisodes,
      }),
    });
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      onNotify(payload.error || 'Impossible d’enregistrer la surcharge.');
      return false;
    }
    onCatalogUpdated();
    await loadDashboard(adminToken);
    return true;
  }

  async function handleSaveOverride(e: FormEvent) {
    e.preventDefault();
    if (!adminToken) return;
    const cleanTitle = ovTitle.trim();
    const targetId = (ovIsCustom ? slugifyAnimeId(ovAnimeId || cleanTitle) : ovAnimeId).trim();
    if (!cleanTitle || !targetId) {
      onNotify('Titre et identifiant requis.');
      return;
    }

    let nextVfLinks = ovVfLinks;
    let nextVostfrLinks = ovVostfrLinks;
    let nextManualSeasons = ovManualSeasons;
    const pendingBulk = bulkText.trim()
      ? parseBulkEpisodeLines(bulkText, ovSelectedSeason)
      : [];
    if (pendingBulk.length > 0) {
      if (bulkLang === 'VF') {
        nextVfLinks = mergeEpisodeLinkLists(ovVfLinks, pendingBulk);
        setOvVfLinks(nextVfLinks);
      } else {
        nextVostfrLinks = mergeEpisodeLinkLists(ovVostfrLinks, pendingBulk);
        setOvVostfrLinks(nextVostfrLinks);
      }
      nextManualSeasons = mergeManualSeasonsWithParsed(ovManualSeasons, pendingBulk);
      setOvManualSeasons(nextManualSeasons);
      setBulkText('');
    }

    setOvSaving(true);
    try {
      const saved = await persistOverrideState({
        targetId,
        cleanTitle,
        vfEpisodes: nextVfLinks,
        vostfrEpisodes: nextVostfrLinks,
        manualSeasons: nextManualSeasons,
      });
      if (saved) {
        onNotify(`Connexions et liens enregistrés pour « ${cleanTitle} ».`);
      }
    } finally {
      setOvSaving(false);
    }
  }

  async function handleProbeSourcePath(
    fieldKey: string,
    source: 'source1' | 'source2' | 'source3',
    lang: LanguageMode,
    rawValue: string,
    setter: (next: string) => void
  ) {
    if (!adminToken) return;
    const trimmed = rawValue.trim();
    if (!trimmed) {
      setProbeResultByKey((prev) => ({
        ...prev,
        [fieldKey]: 'Saisissez un lien ou chemin avant de tester.',
      }));
      return;
    }

    setProbingKey(fieldKey);
    try {
      const res = await fetch('/api/admin/probe-source-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ source, lang, pathOrUrl: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        configured?: boolean;
        normalizedPath?: string;
        episodesCount?: number;
        antiBotBlocked?: boolean;
        originMismatch?: boolean;
        httpStatus?: number;
      };

      if (!res.ok) {
        setProbeResultByKey((prev) => ({
          ...prev,
          [fieldKey]: data.error || 'Lien ou chemin invalide.',
        }));
        return;
      }

      if (data.normalizedPath) {
        setter(data.normalizedPath);
      }

      let message = '';
      if (!data.configured) {
        message = `Chemin normalisé : ${data.normalizedPath} (source non configurée sur ce serveur)`;
      } else if (data.antiBotBlocked) {
        message = `Chemin normalisé (${data.normalizedPath}) · Protection anti-bot détectée`;
      } else if ((data.episodesCount || 0) > 0) {
        message = `Connecté · ${data.episodesCount} ép. détecté(s) (${data.normalizedPath})`;
      } else {
        message = `Aucun épisode détecté sur ${data.normalizedPath} (HTTP ${data.httpStatus ?? '?'})`;
      }
      if (data.originMismatch) {
        message += ' · Domaine différent de la source configurée';
      }

      setProbeResultByKey((prev) => ({ ...prev, [fieldKey]: message }));
    } catch {
      setProbeResultByKey((prev) => ({
        ...prev,
        [fieldKey]: 'Erreur réseau lors du test de connexion.',
      }));
    } finally {
      setProbingKey(null);
    }
  }

  async function handleProbeEpisodeLink(rawUrl: string): Promise<AdminEpisodeProbeResult | null> {
    if (!adminToken) return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;

    setEpProbeByUrl((prev) => ({
      ...prev,
      [trimmed]: { ...prev[trimmed], loading: true },
    }));

    try {
      const res = await fetch('/api/admin/probe-episode-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<AdminEpisodeProbeResult> & {
        error?: string;
      };

      if (!res.ok) {
        const failResult: AdminEpisodeProbeResult = {
          ok: false,
          detected: false,
          kind: 'unreachable',
          downloadable: false,
          episodesCount: 0,
          reason: data.error || 'URL invalide ou non accessible.',
        };
        setEpProbeByUrl((prev) => ({
          ...prev,
          [trimmed]: {
            loading: false,
            result: failResult,
            summary: formatEpisodeProbeSummary(failResult),
          },
        }));
        return failResult;
      }

      const result: AdminEpisodeProbeResult = {
        ok: Boolean(data.ok),
        detected: Boolean(data.detected),
        kind: data.kind || (data.detected ? 'embed' : 'unreachable'),
        format: data.format,
        quality: data.quality,
        durationSec: data.durationSec,
        downloadable: Boolean(data.downloadable),
        episodesCount: typeof data.episodesCount === 'number' ? data.episodesCount : 0,
        sampleEpisodeNumbers: data.sampleEpisodeNumbers,
        httpStatus: data.httpStatus,
        reason: data.reason,
      };
      setEpProbeByUrl((prev) => ({
        ...prev,
        [trimmed]: {
          loading: false,
          result,
          summary: formatEpisodeProbeSummary(result),
        },
      }));
      return result;
    } catch {
      const errResult: AdminEpisodeProbeResult = {
        ok: false,
        detected: false,
        kind: 'unreachable',
        downloadable: false,
        episodesCount: 0,
        reason: 'Erreur réseau lors de la détection.',
      };
      setEpProbeByUrl((prev) => ({
        ...prev,
        [trimmed]: {
          loading: false,
          result: errResult,
          summary: formatEpisodeProbeSummary(errResult),
        },
      }));
      return errResult;
    }
  }

  async function handleProbeAllSeasonLinks(lang: LanguageMode, rows: AdminEpisodeLink[]) {
    if (!adminToken || epBatchProbingLang) return;
    const urls = Array.from(new Set(rows.map((r) => r.url.trim()).filter(Boolean)));
    if (urls.length === 0) return;

    setEpBatchProbingLang(lang);
    let detectedCount = 0;
    try {
      for (const url of urls) {
        const res = await handleProbeEpisodeLink(url);
        if (res?.detected) detectedCount++;
      }
      onNotify(
        `Test ${lang} Saison ${ovSelectedSeason} : ${detectedCount}/${urls.length} lien(s) détecté(s).`
      );
    } finally {
      setEpBatchProbingLang(null);
    }
  }

  async function handleDeleteOverride(animeId: string) {
    if (!adminToken) return;
    const res = await fetch(`/api/admin/overrides/${encodeURIComponent(animeId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (res.ok) {
      onNotify('Surcharge supprimée.');
      onCatalogUpdated();
      await loadDashboard(adminToken);
    }
  }

  async function handleApplyBulkPaste() {
    const parsed = parseBulkEpisodeLines(bulkText, ovSelectedSeason);
    if (parsed.length === 0) {
      onNotify('Aucun lien HTTP/HTTPS valide détecté.');
      return;
    }
    const nextVfLinks =
      bulkLang === 'VF' ? mergeEpisodeLinkLists(ovVfLinks, parsed) : ovVfLinks;
    const nextVostfrLinks =
      bulkLang === 'VOSTFR' ? mergeEpisodeLinkLists(ovVostfrLinks, parsed) : ovVostfrLinks;
    const nextManualSeasons = mergeManualSeasonsWithParsed(ovManualSeasons, parsed);

    if (bulkLang === 'VF') setOvVfLinks(nextVfLinks);
    else setOvVostfrLinks(nextVostfrLinks);
    setOvManualSeasons(nextManualSeasons);
    setBulkText('');

    const cleanTitle = ovTitle.trim();
    const targetId = (ovIsCustom ? slugifyAnimeId(ovAnimeId || cleanTitle) : ovAnimeId).trim();
    if (adminToken && cleanTitle && targetId) {
      setOvSaving(true);
      try {
        const saved = await persistOverrideState({
          targetId,
          cleanTitle,
          vfEpisodes: nextVfLinks,
          vostfrEpisodes: nextVostfrLinks,
          manualSeasons: nextManualSeasons,
        });
        if (saved) {
          onNotify(
            `${parsed.length} lien(s) ${bulkLang} importé(s) et publié(s) pour « ${cleanTitle} ».`
          );
          return;
        }
      } finally {
        setOvSaving(false);
      }
    }

    onNotify(
      `${parsed.length} lien(s) ${bulkLang} importé(s) (Saison ${ovSelectedSeason}). Renseignez le titre et enregistrez.`
    );
  }

  function addEmptyLinkRow(lang: LanguageMode, targetSeason = ovSelectedSeason) {
    const setter = lang === 'VF' ? setOvVfLinks : setOvVostfrLinks;
    const sNum = clampSeasonNumber(targetSeason);
    setter((prev) => {
      const maxEp = prev
        .filter((item) => clampSeasonNumber(item.seasonNumber) === sNum)
        .reduce((m, item) => Math.max(m, item.episodeNumber), 0);
      return [...prev, { seasonNumber: sNum, episodeNumber: maxEp + 1, url: '', label: '' }];
    });
  }

  function handleAddManualSeason() {
    const nextNum = Math.min(
      20,
      Math.max(1, ...configuredSeasons.map((s) => s.seasonNumber)) + 1
    );
    setOvManualSeasons((prev) => {
      if (prev.some((s) => s.seasonNumber === nextNum)) return prev;
      return [...prev, { seasonNumber: nextNum, label: `Saison ${nextNum}` }].sort(
        (a, b) => a.seasonNumber - b.seasonNumber
      );
    });
    setOvSelectedSeason(nextNum);
    onNotify(`Saison ${nextNum} ajoutée. Vous pouvez maintenant y ajouter ses épisodes ou liens sources.`);
  }

  function handleRemoveManualSeason(seasonNumber: number) {
    setOvManualSeasons((prev) => prev.filter((s) => s.seasonNumber !== seasonNumber));
    setOvVfLinks((prev) =>
      prev.filter((ep) => clampSeasonNumber(ep.seasonNumber) !== seasonNumber)
    );
    setOvVostfrLinks((prev) =>
      prev.filter((ep) => clampSeasonNumber(ep.seasonNumber) !== seasonNumber)
    );
    if (ovSelectedSeason === seasonNumber) {
      setOvSelectedSeason(1);
    }
  }

  function updateManualSeasonField(
    seasonNumber: number,
    patch: Partial<AdminSeasonOverride>
  ) {
    setOvManualSeasons((prev) => {
      const idx = prev.findIndex((s) => s.seasonNumber === seasonNumber);
      if (idx >= 0) {
        return prev.map((s, i) => (i === idx ? { ...s, ...patch } : s));
      }
      return [
        ...prev,
        { seasonNumber, label: `Saison ${seasonNumber}`, ...patch },
      ].sort((a, b) => a.seasonNumber - b.seasonNumber);
    });
  }

  async function handleUpdateReportStatus(id: string, status: 'resolved' | 'dismissed' | 'pending') {
    if (!adminToken) return;
    const res = await fetch(`/api/admin/reports/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      await loadDashboard(adminToken);
    }
  }

  async function handleDeleteReport(id: string) {
    if (!adminToken) return;
    const res = await fetch(`/api/admin/reports/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (res.ok) {
      await loadDashboard(adminToken);
    }
  }

  async function handleCreateAnnouncement(e: FormEvent) {
    e.preventDefault();
    if (!adminToken || !annMessage.trim()) return;
    setAnnSaving(true);
    try {
      const matched = dashboard?.catalogOptions.find((c) => c.id === annAnimeId);
      const res = await fetch('/api/admin/announcements', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          message: annMessage.trim(),
          variant: annVariant,
          animeId: matched?.id || undefined,
          animeTitle: matched?.title || undefined,
          active: true,
        }),
      });
      if (res.ok) {
        setAnnMessage('');
        setAnnAnimeId('');
        onNotify('Annonce publiée.');
        onCatalogUpdated();
        await loadDashboard(adminToken);
      }
    } finally {
      setAnnSaving(false);
    }
  }

  async function handleToggleAnnouncement(item: SiteAnnouncement) {
    if (!adminToken) return;
    const res = await fetch('/api/admin/announcements', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ ...item, active: !item.active }),
    });
    if (res.ok) {
      onCatalogUpdated();
      await loadDashboard(adminToken);
    }
  }

  async function handleDeleteAnnouncement(id: string) {
    if (!adminToken) return;
    const res = await fetch(`/api/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (res.ok) {
      onCatalogUpdated();
      await loadDashboard(adminToken);
    }
  }

  function handleAddPick() {
    if (!pickSelectedId || !dashboard) return;
    const opt = dashboard.catalogOptions.find((c) => c.id === pickSelectedId);
    if (!opt) return;
    if (picksItems.some((p) => p.animeId === opt.id)) {
      onNotify('Cet animé est déjà dans les suggestions.');
      return;
    }
    setPicksItems((prev) => [
      ...prev,
      {
        animeId: opt.id,
        title: opt.title,
        note: pickNote.trim() || undefined,
        order: prev.length,
        addedAt: new Date().toISOString(),
      },
    ]);
    setPickNote('');
    setPickSelectedId('');
  }

  function movePick(index: number, delta: -1 | 1) {
    setPicksItems((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy.map((item, idx) => ({ ...item, order: idx }));
    });
  }

  async function handleSavePicks() {
    if (!adminToken) return;
    setPicksSaving(true);
    try {
      const res = await fetch('/api/admin/staff-picks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          title: picksTitle.trim() || 'Suggestions de la semaine',
          items: picksItems.map((item, idx) => ({ ...item, order: idx })),
        }),
      });
      if (res.ok) {
        onNotify('Suggestions mises à jour.');
        onCatalogUpdated();
        await loadDashboard(adminToken);
      }
    } finally {
      setPicksSaving(false);
    }
  }

  async function saveAdConfigPayload(overrides?: { enabled?: boolean; durationSeconds?: number }) {
    if (!adminToken) return;
    const nextEnabled = overrides?.enabled ?? adEnabled;
    const nextDuration = overrides?.durationSeconds ?? adDuration;
    setAdSaving(true);
    try {
      const res = await fetch('/api/ads/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          enabled: nextEnabled,
          durationSeconds: nextDuration,
          sponsorName: adSponsor,
          headline: adHeadline,
          ctaLabel: adCta,
          targetUrl: adUrl,
        }),
      });
      if (res.ok) {
        const saved = (await res.json()) as AdSlotConfig;
        setAdEnabled(saved.enabled ?? true);
        setAdDuration(saved.durationSeconds);
        onAdConfigUpdated(saved);
        onNotify('Réglages publicitaires enregistrés dans la base de données.');
      }
    } finally {
      setAdSaving(false);
    }
  }

  async function handleSaveAdConfig(e: FormEvent) {
    e.preventDefault();
    await saveAdConfigPayload();
  }

  async function handleTriggerWorker() {
    if (!adminToken) return;
    setWorkerRunning(true);
    try {
      const res = await fetch('/api/admin/worker/trigger', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        onNotify('Cycle de vérification robot déclenché.');
        await loadDashboard(adminToken);
      }
    } finally {
      setWorkerRunning(false);
    }
  }

  async function handleResetAntiBotPauses() {
    if (!adminToken) return;
    setResettingAntiBot(true);
    try {
      const res = await fetch('/api/admin/worker/reset-antibot', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { cleared?: number };
        onNotify(
          data.cleared && data.cleared > 0
            ? `${data.cleared} pause(s) anti-bot réinitialisée(s). Les robots reprennent immédiatement.`
            : 'Pauses anti-bot réinitialisées.'
        );
        await loadDashboard(adminToken, true);
      }
    } finally {
      setResettingAntiBot(false);
    }
  }

  async function handleCompleteIncomplete() {
    if (!adminToken || completingIncomplete) return;
    setCompletingIncomplete(true);
    try {
      const res = await fetch('/api/admin/worker/complete-incomplete', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        queuedCount?: number;
        botsStarted?: number;
        error?: string;
      };
      if (res.ok && data.ok) {
        onNotify(
          data.queuedCount && data.queuedCount > 0
            ? `${data.queuedCount} animé(s) inachevé(s) remis en file prioritaire (${data.botsStarted ?? 0} robot(s) actif(s)).`
            : 'Aucun animé inachevé à relancer pour le moment.'
        );
        await loadDashboard(adminToken, true);
      } else {
        onNotify(data.error || 'Impossible de relancer les animés inachevés.');
      }
    } catch {
      onNotify('Erreur réseau lors de la relance des animés inachevés.');
    } finally {
      setCompletingIncomplete(false);
    }
  }

  async function handleCollectMissingIframes() {
    if (!adminToken || collectingIframes) return;
    setCollectingIframes(true);
    try {
      const res = await fetch('/api/admin/worker/collect-iframes', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        queuedCount?: number;
        botsStarted?: number;
        error?: string;
      };
      if (res.ok && data.ok) {
        onNotify(
          data.queuedCount && data.queuedCount > 0
            ? `${data.queuedCount} animé(s) sans liens iframes remis en collecte (${data.botsStarted ?? 0} robot(s) actif(s)).`
            : 'Tous les épisodes analysés possèdent déjà leurs liens iframes stockés.'
        );
        await loadDashboard(adminToken, true);
      } else {
        onNotify(data.error || 'Impossible de lancer la collecte des iframes.');
      }
    } catch {
      onNotify('Erreur réseau lors de la collecte des iframes.');
    } finally {
      setCollectingIframes(false);
    }
  }

  function updateSourceSlotDraft(
    slotKey: SourceKey,
    patch: Partial<SourceRoutingConfig['slots']['source1']>
  ) {
    setSourceConfigDirty(true);
    setSourceConfigDraft((prev) => ({
      ...prev,
      slots: {
        ...prev.slots,
        [slotKey]: {
          ...prev.slots[slotKey],
          ...patch,
        },
      },
    }));
  }

  function handleApplyAllSource1Preset() {
    setSourceConfigDirty(true);
    setSourceConfigDraft((prev) => ({
      ...prev,
      slots: {
        source1: { ...prev.slots.source1, enabled: true, engine: 'source1' },
        source2: { ...prev.slots.source2, enabled: true, engine: 'source1' },
        source3: { ...prev.slots.source3, enabled: true, engine: 'source1' },
      },
    }));
    onNotify('Preset appliqué : Source 1 assignée aux 3 emplacements. Cliquez sur Enregistrer pour valider.');
  }

  function handleResetNativeSources() {
    setSourceConfigDirty(true);
    setSourceConfigDraft((prev) => ({
      ...createDefaultSourceRoutingConfig(),
      globalCookie: prev.globalCookie,
      globalUserAgent: prev.globalUserAgent,
    }));
    onNotify('Réglages remis en mode Natif (1, 2, 3) à égalité. Pensez à enregistrer.');
  }

  function handleMovePriority(key: SourceKey, delta: -1 | 1) {
    setSourceConfigDirty(true);
    setSourceConfigDraft((prev) => {
      const order = [...prev.priorityOrder];
      const idx = order.indexOf(key);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= order.length) return prev;
      const [moved] = order.splice(idx, 1);
      order.splice(target, 0, moved);
      return { ...prev, priorityOrder: order };
    });
  }

  async function handleSaveSourceConfig(e?: FormEvent) {
    e?.preventDefault();
    if (!adminToken || savingSourceConfig) return;
    setSavingSourceConfig(true);
    try {
      const res = await fetch('/api/admin/source-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(sourceConfigDraft),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sourceConfig?: SourceRoutingConfig;
        sourceDetails?: SourceHealthSnapshot;
        error?: string;
      };
      if (res.ok && data.ok && data.sourceConfig) {
        setSourceConfigDraft(data.sourceConfig);
        setSourceConfigDirty(false);
        if (data.sourceDetails) setLiveSourceDetails(data.sourceDetails);
        onNotify('Réglages des 3 sources, égalité et cookie enregistrés.');
        onCatalogUpdated();
        await loadDashboard(adminToken, true);
      } else {
        onNotify(data.error || 'Échec de l’enregistrement des réglages sources.');
      }
    } catch {
      onNotify('Erreur réseau lors de la sauvegarde des réglages sources.');
    } finally {
      setSavingSourceConfig(false);
    }
  }

  async function handleRunDeepScan() {
    if (!adminToken || !deepScanAnimeId) return;
    setDeepScanRunning(true);
    setDeepScanResult(null);
    try {
      const seasonPayload =
        deepScanSeason === 'all' ? 'all' : Math.max(1, Number.parseInt(deepScanSeason, 10) || 1);
      const res = await fetch('/api/admin/deep-scan-anime', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          animeId: deepScanAnimeId,
          lang: deepScanLang,
          seasonNumber: seasonPayload,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        animeTitle?: string;
        scannedCount?: number;
        downloadableCount?: number;
        notDownloadableCount?: number;
        workingPlayersFound?: number;
        episodeResults?: Array<{
          seasonNumber?: number;
          episodeNumber: number;
          success: boolean;
          downloadable: boolean;
          playerLabel?: string;
          quality?: string;
          format?: string;
          reason?: string;
        }>;
      };
      if (!res.ok) {
        onNotify(data.error || 'Échec du traitement robot de l’animé.');
        return;
      }
      const rawEpisodes = data.episodeResults || [];
      const dlCount =
        data.downloadableCount ?? rawEpisodes.filter((e) => e.downloadable).length;
      const notDlCount =
        data.notDownloadableCount ?? (rawEpisodes.length - dlCount);

      setDeepScanResult({
        animeTitle: data.animeTitle || deepScanAnimeId,
        scannedCount: data.scannedCount || rawEpisodes.length,
        downloadableCount: dlCount,
        notDownloadableCount: notDlCount,
        workingPlayersFound: data.workingPlayersFound || dlCount,
        episodeResults: rawEpisodes,
      });
      onNotify(
        `Analyse robot terminée pour "${data.animeTitle || deepScanAnimeId}" : ${dlCount} téléchargeables validés (Vert), ${notDlCount} non téléchargeables (Rouge).`
      );
      await loadDashboard(adminToken);
    } catch {
      onNotify('Impossible de contacter le serveur pour le traitement robot.');
    } finally {
      setDeepScanRunning(false);
    }
  }

  async function handleTriggerBackgroundBotForAnime() {
    if (!adminToken || !deepScanAnimeId) return;
    try {
      const res = await fetch('/api/admin/background-bot-anime', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ animeId: deepScanAnimeId }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        onNotify(data.message || 'Bot d’arrière-plan lancé avec succès.');
      } else {
        onNotify(data.error || 'Erreur lors du lancement du bot.');
      }
    } catch {
      onNotify('Erreur réseau lors du lancement du bot d’arrière-plan.');
    }
  }

  async function handleTestSources() {
    if (!adminToken || testingSources) return;
    setTestingSources(true);
    try {
      const res = await fetch('/api/admin/test-sources', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = await res.json();
      if (res.ok && data.sourceDetails) {
        setLiveSourceDetails(data.sourceDetails as SourceHealthSnapshot);
        const s2 = (data.sourceDetails as SourceHealthSnapshot).source2;
        const s2Msg =
          s2.status === 'active'
            ? `Source 2 active (${s2.latencyMs ?? 0} ms)`
            : s2.status === 'antibot'
            ? 'Source 2 en pause anti-bot'
            : s2.status === 'unconfigured'
            ? 'Source 2 non configurée'
            : `Source 2 en erreur (${s2.lastError || s2.lastHttpStatus || 'injoignable'})`;
        const s3 = (data.sourceDetails as SourceHealthSnapshot).source3;
        const s3Msg =
          s3?.status === 'active'
            ? `Source 3 active (${s3.latencyMs ?? 0} ms)`
            : s3?.status === 'antibot'
            ? 'Source 3 en pause anti-bot'
            : s3?.status === 'unconfigured'
            ? 'Source 3 non configurée'
            : `Source 3 en erreur (${s3?.lastError || s3?.lastHttpStatus || 'injoignable'})`;
        onNotify(`Test des sources terminé · ${s2Msg} · ${s3Msg}.`);
        await loadDashboard(adminToken, true);
      } else {
        onNotify(data.error || 'Échec du test des sources.');
      }
    } catch {
      onNotify('Impossible de joindre le serveur pour tester les sources.');
    } finally {
      setTestingSources(false);
    }
  }

  async function handleInspectCoverageAnime(animeId: string, discover = false) {
    if (!adminToken) return;
    if (selectedCoverageAnimeId === animeId && !discover) {
      setSelectedCoverageAnimeId(null);
      setCoverageDetail(null);
      return;
    }
    setSelectedCoverageAnimeId(animeId);
    setCoverageDetailLoading(true);
    try {
      const url = `/api/admin/analyzed-anime/${encodeURIComponent(animeId)}${
        discover ? '?discover=1' : ''
      }`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        const detail = (await res.json()) as AnalyzedAnimeDetailResponse;
        setCoverageDetail(detail);
        const initialExpanded: Record<number, boolean> = {};
        for (const s of detail.seasons) {
          initialExpanded[s.seasonNumber] = s.seasonNumber === detail.seasons[0]?.seasonNumber;
        }
        setExpandedCoverageSeasons(initialExpanded);
      } else {
        onNotify('Impossible de charger le détail des épisodes analysés.');
      }
    } catch {
      onNotify('Erreur réseau lors du chargement du détail des épisodes.');
    } finally {
      setCoverageDetailLoading(false);
    }
  }

  async function handleClearMemory() {
    if (!adminToken) return;
    setClearingMemory(true);
    try {
      const res = await fetch('/api/memory', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        onNotify('Cache de lecture réinitialisé.');
        await loadDashboard(adminToken);
      }
    } finally {
      setClearingMemory(false);
    }
  }

  const pendingReportsCount = useMemo(
    () => (dashboard?.reports || []).filter((r) => r.status === 'pending').length,
    [dashboard?.reports]
  );

  const filterCatalogList = (queryText: string) => {
    const opts = dashboard?.catalogOptions || [];
    const q = queryText.trim().toLowerCase();
    if (!q) return opts;
    return opts.filter(
      (opt) =>
        opt.title.toLowerCase().includes(q) ||
        opt.id.toLowerCase().includes(q) ||
        String(opt.year || '').includes(q)
    );
  };

  const filteredCatalogOptions = useMemo(
    () => filterCatalogList(ovCatalogFilter),
    [dashboard?.catalogOptions, ovCatalogFilter]
  );

  const filteredAnnCatalogOptions = useMemo(
    () => filterCatalogList(annAnimeFilter),
    [dashboard?.catalogOptions, annAnimeFilter]
  );

  const filteredPickCatalogOptions = useMemo(
    () => filterCatalogList(pickAnimeFilter),
    [dashboard?.catalogOptions, pickAnimeFilter]
  );

  const filteredDeepScanCatalogOptions = useMemo(
    () => filterCatalogList(deepScanAnimeFilter),
    [dashboard?.catalogOptions, deepScanAnimeFilter]
  );

  const selectedCatalogOption = useMemo(
    () =>
      !ovIsCustom
        ? dashboard?.catalogOptions.find((c) => c.id === ovAnimeId) || null
        : null,
    [dashboard?.catalogOptions, ovAnimeId, ovIsCustom]
  );

  const catalogSeasonNumbers = useMemo(() => {
    const set = new Set<number>([1]);
    if (selectedCatalogOption) {
      if (selectedCatalogOption.seasons && selectedCatalogOption.seasons.length > 0) {
        for (const s of selectedCatalogOption.seasons) set.add(s.seasonNumber);
      } else {
        const cnt = Math.max(1, selectedCatalogOption.seasonsCount || 1);
        for (let i = 1; i <= cnt; i++) set.add(i);
      }
    }
    return set;
  }, [selectedCatalogOption]);

  const configuredSeasons = useMemo(() => {
    const map = new Map<
      number,
      {
        seasonNumber: number;
        label: string;
        isManualOnly: boolean;
        vfCount: number;
        vostfrCount: number;
        catalogEpCount: number;
      }
    >();

    for (const sNum of catalogSeasonNumbers) {
      const catSeason = selectedCatalogOption?.seasons?.find((s) => s.seasonNumber === sNum);
      const catEp = Math.max(
        catSeason?.vfEpisodesCount || 0,
        catSeason?.vostfrEpisodesCount || 0
      );
      map.set(sNum, {
        seasonNumber: sNum,
        label: catSeason?.label || `Saison ${sNum}`,
        isManualOnly: false,
        vfCount: 0,
        vostfrCount: 0,
        catalogEpCount: catEp,
      });
    }

    for (const ms of ovManualSeasons) {
      const prev = map.get(ms.seasonNumber);
      map.set(ms.seasonNumber, {
        seasonNumber: ms.seasonNumber,
        label: ms.label || prev?.label || `Saison ${ms.seasonNumber}`,
        isManualOnly: !catalogSeasonNumbers.has(ms.seasonNumber),
        vfCount: prev?.vfCount || 0,
        vostfrCount: prev?.vostfrCount || 0,
        catalogEpCount: prev?.catalogEpCount || 0,
      });
    }

    for (const ep of ovVfLinks) {
      const sNum = clampSeasonNumber(ep.seasonNumber);
      const prev = map.get(sNum) || {
        seasonNumber: sNum,
        label: `Saison ${sNum}`,
        isManualOnly: !catalogSeasonNumbers.has(sNum),
        vfCount: 0,
        vostfrCount: 0,
        catalogEpCount: 0,
      };
      prev.vfCount += 1;
      map.set(sNum, prev);
    }

    for (const ep of ovVostfrLinks) {
      const sNum = clampSeasonNumber(ep.seasonNumber);
      const prev = map.get(sNum) || {
        seasonNumber: sNum,
        label: `Saison ${sNum}`,
        isManualOnly: !catalogSeasonNumbers.has(sNum),
        vfCount: 0,
        vostfrCount: 0,
        catalogEpCount: 0,
      };
      prev.vostfrCount += 1;
      map.set(sNum, prev);
    }

    return Array.from(map.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
  }, [catalogSeasonNumbers, selectedCatalogOption, ovManualSeasons, ovVfLinks, ovVostfrLinks]);

  const activeManualSeasonObj = useMemo(
    () => ovManualSeasons.find((ms) => ms.seasonNumber === ovSelectedSeason) || null,
    [ovManualSeasons, ovSelectedSeason]
  );

  const effectivePosterPreviewUrl =
    ovPosterUrl.trim() || selectedCatalogOption?.posterUrl || '';

  const isAuthenticated = Boolean(adminToken && authStatus?.authenticated !== false);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-console-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-sm sm:p-6"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0B0D12]">
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] bg-[#131722] px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className="h-5 w-5 shrink-0 text-[#FB923C]" aria-hidden="true" />
            <div className="min-w-0">
              <h2
                id="admin-console-title"
                className="truncate font-display text-base font-bold text-[#F4F5F7] sm:text-lg"
              >
                Console d’administration
              </h2>
              <p className="text-xs text-[#9CA3AF]">
                Gestion privée du catalogue, signalements, annonces et robots
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAuthenticated && (
              <button
                type="button"
                onClick={() => {
                  onTokenChange(null);
                  setDashboard(null);
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] hover:border-[#F97316] hover:text-white whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Déconnexion</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer la console d’administration"
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#191F2E] text-[#D1D5DB] hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {statusLoading ? (
          <div className="p-10 text-center text-sm text-[#9CA3AF]">
            Vérification de l’accès administrateur…
          </div>
        ) : !isAuthenticated ? (
          <div className="mx-auto w-full max-w-md p-6 sm:p-8">
            <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-6">
              <div className="flex items-center gap-2.5 text-[#FB923C]">
                <KeyRound className="h-5 w-5" aria-hidden="true" />
                <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                  {authStatus && !authStatus.claimed && !authStatus.configuredViaEnv
                    ? 'Initialiser votre mot de passe administrateur'
                    : 'Authentification requise'}
                </h3>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#9CA3AF]">
                {authStatus && !authStatus.claimed && !authStatus.configuredViaEnv
                  ? 'Aucun mot de passe n’est encore défini sur ce serveur. Créez votre code d’accès administrateur privé.'
                  : 'Saisissez votre code d’accès administrateur pour gérer les animés, les annonces et les signalements.'}
              </p>

              <form
                onSubmit={
                  authStatus && !authStatus.claimed && !authStatus.configuredViaEnv
                    ? handleClaimSubmit
                    : handleLoginSubmit
                }
                className="mt-5 space-y-4"
              >
                <div>
                  <label
                    htmlFor="admin-password-input"
                    className="block text-xs font-semibold text-[#D1D5DB]"
                  >
                    Code d’accès administrateur
                  </label>
                  <input
                    id="admin-password-input"
                    type="password"
                    required
                    autoFocus
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Minimum 6 caractères"
                    className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                  />
                </div>

                {authStatus && !authStatus.claimed && !authStatus.configuredViaEnv && (
                  <div>
                    <label
                      htmlFor="admin-password-confirm"
                      className="block text-xs font-semibold text-[#D1D5DB]"
                    >
                      Confirmer le code d’accès
                    </label>
                    <input
                      id="admin-password-confirm"
                      type="password"
                      required
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      placeholder="Répétez le code"
                      className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                    />
                  </div>
                )}

                {authError && <p className="text-xs font-medium text-[#FCA5A5]">{authError}</p>}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-[#F97316] px-4 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                >
                  {authSubmitting
                    ? 'Validation…'
                    : authStatus && !authStatus.claimed && !authStatus.configuredViaEnv
                    ? 'Enregistrer et ouvrir la console'
                    : 'Déverrouiller la console'}
                </button>
              </form>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1 overflow-x-auto border-b border-white/[0.08] bg-[#131722] px-4 py-2.5 sm:px-6">
              {(
                [
                  {
                    id: 'reports',
                    label: `Signalements${pendingReportsCount > 0 ? ` (${pendingReportsCount})` : ''}`,
                  },
                  { id: 'overrides', label: 'Liens Manuels' },
                  { id: 'announcements', label: 'Annonces' },
                  { id: 'picks', label: 'Suggestions' },
                  { id: 'system', label: 'Robots & Réglages' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                    activeTab === tab.id
                      ? 'bg-[#F97316] text-[#0B0D12]'
                      : 'text-[#D1D5DB] hover:bg-[#191F2E] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-5 sm:p-6">
              {dashLoading && !dashboard && (
                <p className="py-12 text-center text-sm text-[#9CA3AF]">
                  Chargement du tableau de bord…
                </p>
              )}

              {dashError && (
                <p className="py-12 text-center text-sm text-[#FCA5A5]">{dashError}</p>
              )}

              {dashboard && activeTab === 'reports' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                        Demandes et signalements utilisateurs
                      </h3>
                      <p className="text-xs text-[#9CA3AF]">
                        Les doublons sont regroupés automatiquement par priorité de demande.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => adminToken && loadDashboard(adminToken)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] hover:border-[#F97316]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Actualiser</span>
                    </button>
                  </div>

                  {dashboard.reports.length === 0 ? (
                    <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-8 text-center text-sm text-[#9CA3AF]">
                      Aucun signalement reçu pour le moment.
                    </div>
                  ) : (
                    <ul className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.08] bg-[#131722] px-4">
                      {dashboard.reports.map((rep) => (
                        <li
                          key={rep.id}
                          className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-[#FB923C]">
                                {rep.kind === 'missing_anime'
                                  ? 'Animé manquant'
                                  : rep.kind === 'unavailable_anime'
                                  ? 'Indisponible'
                                  : 'Lien cassé'}
                              </span>
                              <span className="text-[#6B7280]">·</span>
                              <span className="font-bold text-[#F4F5F7] tabular-nums">
                                {rep.count} demande{rep.count > 1 ? 's' : ''}
                              </span>
                              <span className="text-[#6B7280]">·</span>
                              <span
                                className={
                                  rep.status === 'resolved'
                                    ? 'font-semibold text-[#4ADE80]'
                                    : rep.status === 'dismissed'
                                    ? 'text-[#6B7280]'
                                    : 'font-semibold text-amber-300'
                                }
                              >
                                {rep.status === 'resolved'
                                  ? 'Résolu'
                                  : rep.status === 'dismissed'
                                  ? 'Ignoré'
                                  : 'En attente'}
                              </span>
                            </div>

                            <p className="font-display text-sm font-bold text-[#F4F5F7]">
                              {rep.title}
                              {rep.episodeNumber ? ` · Ép. ${rep.episodeNumber}` : ''}
                              {rep.lang ? ` (${rep.lang})` : ''}
                            </p>

                            {rep.note && (
                              <p className="text-xs text-[#9CA3AF]">« {rep.note} »</p>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleJumpFromReport(rep)}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#F97316] px-3 py-1.5 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C] whitespace-nowrap"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Ajouter des liens</span>
                            </button>

                            {rep.status !== 'resolved' && (
                              <button
                                type="button"
                                onClick={() => handleUpdateReportStatus(rep.id, 'resolved')}
                                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#4ADE80] hover:border-[#4ADE80]/50 whitespace-nowrap"
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Résolu</span>
                              </button>
                            )}

                            {rep.status === 'pending' && (
                              <button
                                type="button"
                                onClick={() => handleUpdateReportStatus(rep.id, 'dismissed')}
                                className="min-h-[36px] rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white whitespace-nowrap"
                              >
                                Ignorer
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => handleDeleteReport(rep.id)}
                              aria-label={`Supprimer le signalement ${rep.title}`}
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#191F2E] text-[#9CA3AF] hover:border-[#EF4444]/60 hover:text-[#FCA5A5]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {dashboard && activeTab === 'overrides' && (
                <div className="space-y-6">
                  <form
                    onSubmit={handleSaveOverride}
                    className="space-y-5 rounded-2xl border border-white/[0.08] bg-[#131722] p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
                      <div>
                        <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                          Rendre un animé disponible / Ajouter des épisodes
                        </h3>
                        <p className="text-xs text-[#9CA3AF]">
                          Collez vos liens MP4, HLS ou embed : ils deviennent prioritaires pour tous les visiteurs.
                        </p>
                      </div>

                      <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#0B0D12] p-1">
                        <button
                          type="button"
                          onClick={() => setOvIsCustom(false)}
                          className={`rounded-md px-3 py-1.5 text-xs font-bold whitespace-nowrap ${
                            !ovIsCustom
                              ? 'bg-[#F97316] text-[#0B0D12]'
                              : 'text-[#9CA3AF] hover:text-white'
                          }`}
                        >
                          Animé du catalogue
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOvIsCustom(true);
                            setOvAnimeId('');
                            setOvTitle('');
                            setOvSynopsis('');
                            setOvPosterUrl('');
                            setOvPosterError(false);
                            setOvVfLinks([]);
                            setOvVostfrLinks([]);
                            setOvManualSeasons([]);
                            setOvSelectedSeason(1);
                            setOvS1VfPath('');
                            setOvS1VostfrPath('');
                            setOvS2VfPath('');
                            setOvS2VostfrPath('');
                            setOvS3VfPath('');
                            setOvS3VostfrPath('');
                            setProbeResultByKey({});
                          }}
                          className={`rounded-md px-3 py-1.5 text-xs font-bold whitespace-nowrap ${
                            ovIsCustom
                              ? 'bg-[#F97316] text-[#0B0D12]'
                              : 'text-[#9CA3AF] hover:text-white'
                          }`}
                        >
                          Nouvel animé
                        </button>
                      </div>
                    </div>

                    {!ovIsCustom ? (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                        <div className="space-y-2 sm:col-span-5">
                          <label
                            htmlFor="ov-select-anime"
                            className="block text-xs font-semibold text-[#D1D5DB]"
                          >
                            Sélectionner un animé existant ({filteredCatalogOptions.length})
                          </label>
                          <div className="relative">
                            <Search
                              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]"
                              aria-hidden="true"
                            />
                            <input
                              id="ov-filter-catalog"
                              type="search"
                              value={ovCatalogFilter}
                              onChange={(e) => setOvCatalogFilter(e.target.value)}
                              placeholder="Rechercher par titre, slug ou année…"
                              className="h-9 w-full rounded-lg border border-white/10 bg-[#0B0D12] pl-8 pr-3 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                            />
                          </div>
                          <select
                            id="ov-select-anime"
                            value={ovAnimeId}
                            onChange={(e) => selectCatalogAnimeForOverride(e.target.value)}
                            className="h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                          >
                            {filteredCatalogOptions.length === 0 ? (
                              <option value="">Aucun animé ne correspond à « {ovCatalogFilter} »</option>
                            ) : (
                              filteredCatalogOptions.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {formatAdminCatalogOptionLabel(opt)}
                                </option>
                              ))
                            )}
                          </select>
                        </div>

                        <div className="space-y-3 sm:col-span-5">
                          <div>
                            <label
                              htmlFor="ov-title-existing"
                              className="block text-xs font-semibold text-[#D1D5DB]"
                            >
                              Titre affiché
                            </label>
                            <input
                              id="ov-title-existing"
                              type="text"
                              required
                              value={ovTitle}
                              onChange={(e) => setOvTitle(e.target.value)}
                              className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="ov-existing-poster"
                              className="block text-xs font-semibold text-[#D1D5DB]"
                            >
                              Lien d’affiche personnalisé (optionnel)
                            </label>
                            <input
                              id="ov-existing-poster"
                              type="text"
                              value={ovPosterUrl}
                              onChange={(e) => {
                                setOvPosterUrl(e.target.value);
                                setOvPosterError(false);
                              }}
                              placeholder="https://... ou /chemin/affiche.jpg"
                              className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-xs text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.08] bg-[#0B0D12] p-2.5 sm:col-span-2">
                          {effectivePosterPreviewUrl && !ovPosterError ? (
                            <img
                              src={effectivePosterPreviewUrl}
                              alt={`Aperçu affiche ${ovTitle || 'animé'}`}
                              onError={() => setOvPosterError(true)}
                              className="h-28 w-20 rounded-lg border border-white/10 object-cover"
                            />
                          ) : (
                            <div className="flex h-28 w-20 items-center justify-center rounded-lg border border-dashed border-white/15 bg-[#131722] p-1 text-center text-[10px] text-[#6B7280]">
                              {ovPosterError ? 'Aperçu invalide' : 'Aucune affiche'}
                            </div>
                          )}
                          <span className="mt-1.5 text-[10px] font-semibold text-[#9CA3AF]">
                            Aperçu affiche
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                        <div className="space-y-4 sm:col-span-9">
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            <div>
                              <label
                                htmlFor="ov-custom-title"
                                className="block text-xs font-semibold text-[#D1D5DB]"
                              >
                                Titre de l’animé
                              </label>
                              <input
                                id="ov-custom-title"
                                type="text"
                                required
                                value={ovTitle}
                                onChange={(e) => setOvTitle(e.target.value)}
                                placeholder="Ex. Hajime no Ippo"
                                className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor="ov-custom-id"
                                className="block text-xs font-semibold text-[#D1D5DB]"
                              >
                                Identifiant URL (slug)
                              </label>
                              <input
                                id="ov-custom-id"
                                type="text"
                                value={ovAnimeId}
                                onChange={(e) => setOvAnimeId(e.target.value)}
                                placeholder={slugifyAnimeId(ovTitle) || 'hajime-no-ippo'}
                                className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor="ov-custom-poster"
                                className="block text-xs font-semibold text-[#D1D5DB]"
                              >
                                Lien preview de l’affiche (optionnel)
                              </label>
                              <input
                                id="ov-custom-poster"
                                type="text"
                                value={ovPosterUrl}
                                onChange={(e) => {
                                  setOvPosterUrl(e.target.value);
                                  setOvPosterError(false);
                                }}
                                placeholder="https://... ou /mon-affiche.jpg"
                                className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label
                                  htmlFor="ov-custom-year"
                                  className="block text-xs font-semibold text-[#D1D5DB]"
                                >
                                  Année
                                </label>
                                <input
                                  id="ov-custom-year"
                                  type="number"
                                  min={1960}
                                  max={2035}
                                  value={ovYear}
                                  onChange={(e) => setOvYear(e.target.value)}
                                  className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] tabular-nums focus:border-[#F97316] focus:outline-none"
                                />
                              </div>
                              <div>
                                <label
                                  htmlFor="ov-custom-genres"
                                  className="block text-xs font-semibold text-[#D1D5DB]"
                                >
                                  Genres
                                </label>
                                <input
                                  id="ov-custom-genres"
                                  type="text"
                                  value={ovGenresText}
                                  onChange={(e) => setOvGenresText(e.target.value)}
                                  className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                                />
                              </div>
                            </div>

                            <div className="sm:col-span-2">
                              <label
                                htmlFor="ov-custom-synopsis"
                                className="block text-xs font-semibold text-[#D1D5DB]"
                              >
                                Synopsis (optionnel)
                              </label>
                              <textarea
                                id="ov-custom-synopsis"
                                rows={2}
                                value={ovSynopsis}
                                onChange={(e) => setOvSynopsis(e.target.value)}
                                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 py-2 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                              />
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3 sm:col-span-3">
                          {ovPosterUrl.trim() && !ovPosterError ? (
                            <img
                              src={ovPosterUrl.trim()}
                              alt={`Aperçu affiche ${ovTitle || 'nouvel animé'}`}
                              onError={() => setOvPosterError(true)}
                              className="h-44 w-32 rounded-lg border border-white/10 object-cover"
                            />
                          ) : (
                            <div className="flex h-44 w-32 flex-col items-center justify-center rounded-lg border border-dashed border-white/15 bg-[#131722] p-2 text-center text-[11px] text-[#6B7280]">
                              <span>
                                {ovPosterError
                                  ? 'Lien image inaccessible'
                                  : 'Collez un lien d’affiche pour voir l’aperçu'}
                              </span>
                            </div>
                          )}
                          <span className="mt-2 text-[11px] font-semibold text-[#9CA3AF]">
                            Aperçu affiche créateur
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Season selector & manual season creation bar */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-bold text-[#F4F5F7]">
                            Gestion des saisons ({configuredSeasons.length})
                          </p>
                          <p className="text-[11px] text-[#9CA3AF]">
                            Choisissez la saison à éditer ou ajoutez une saison manquante (ex. Saison 3 avec 1 épisode).
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleAddManualSeason}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#F97316]/40 bg-[#F97316]/15 px-3 py-1.5 text-xs font-bold text-[#FB923C] hover:bg-[#F97316]/25"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Ajouter une saison</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {configuredSeasons.map((s) => {
                          const totalManual = s.vfCount + s.vostfrCount;
                          const isActive = ovSelectedSeason === s.seasonNumber;
                          const countBadge =
                            s.catalogEpCount > 0 && totalManual > 0
                              ? `${s.catalogEpCount} ép. · +${totalManual}`
                              : s.catalogEpCount > 0
                              ? `${s.catalogEpCount} ép.`
                              : totalManual > 0
                              ? `${totalManual} lien${totalManual > 1 ? 's' : ''}`
                              : '';
                          return (
                            <div key={`ov-season-${s.seasonNumber}`} className="inline-flex items-center">
                              <button
                                type="button"
                                onClick={() => setOvSelectedSeason(s.seasonNumber)}
                                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-bold transition ${
                                  isActive
                                    ? 'border-[#F97316] bg-[#F97316] text-[#0B0D12]'
                                    : 'border-white/10 bg-[#131722] text-[#D1D5DB] hover:border-white/25 hover:text-white'
                                } ${s.isManualOnly ? 'rounded-r-none border-r-0' : ''}`}
                              >
                                <span>{s.label}</span>
                                {countBadge && (
                                  <span
                                    className={`text-[10px] tabular-nums ${
                                      isActive ? 'text-[#0B0D12]/80' : 'text-[#9CA3AF]'
                                    }`}
                                  >
                                    ({countBadge})
                                  </span>
                                )}
                              </button>
                              {s.isManualOnly && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveManualSeason(s.seasonNumber)}
                                  aria-label={`Supprimer ${s.label}`}
                                  className={`flex h-[34px] w-7 items-center justify-center rounded-r-lg border text-xs ${
                                    isActive
                                      ? 'border-[#F97316] bg-[#EA580C] text-[#0B0D12] hover:bg-[#DC2626] hover:text-white'
                                      : 'border-white/10 bg-[#131722] text-[#9CA3AF] hover:border-[#EF4444]/60 hover:text-[#FCA5A5]'
                                  }`}
                                >
                                  <X className="h-3 w-3" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {ovSelectedSeason > 1 && (
                        <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-3 sm:grid-cols-2">
                          <div className="sm:col-span-2">
                            <label
                              htmlFor="ov-season-label"
                              className="block text-[11px] font-semibold text-[#D1D5DB]"
                            >
                              Nom affiché pour Saison {ovSelectedSeason}
                            </label>
                            <input
                              id="ov-season-label"
                              type="text"
                              value={activeManualSeasonObj?.label ?? `Saison ${ovSelectedSeason}`}
                              onChange={(e) =>
                                updateManualSeasonField(ovSelectedSeason, {
                                  label: e.target.value,
                                })
                              }
                              placeholder={`Saison ${ovSelectedSeason}`}
                              className="mt-1 h-9 w-full rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                            />
                          </div>
                          {(
                            [
                              {
                                key: `s${ovSelectedSeason}-s1-vf`,
                                id: 'ov-season-s1-vf',
                                source: 'source1' as const,
                                lang: 'VF' as const,
                                label: `Source 1 · VF (Saison ${ovSelectedSeason})`,
                                placeholder: `/anime/nom-s${ovSelectedSeason}-vf/`,
                                value: activeManualSeasonObj?.source1VfPath || '',
                                patchField: 'source1VfPath' as const,
                              },
                              {
                                key: `s${ovSelectedSeason}-s1-vostfr`,
                                id: 'ov-season-s1-vostfr',
                                source: 'source1' as const,
                                lang: 'VOSTFR' as const,
                                label: `Source 1 · VOSTFR (Saison ${ovSelectedSeason})`,
                                placeholder: `/anime/nom-s${ovSelectedSeason}/`,
                                value: activeManualSeasonObj?.source1VostfrPath || '',
                                patchField: 'source1VostfrPath' as const,
                              },
                              {
                                key: `s${ovSelectedSeason}-s2-vf`,
                                id: 'ov-season-s2-vf',
                                source: 'source2' as const,
                                lang: 'VF' as const,
                                label: `Source 2 · VF (Saison ${ovSelectedSeason})`,
                                placeholder: `/catalogue/nom/saison${ovSelectedSeason}/vf/`,
                                value: activeManualSeasonObj?.source2VfPath || '',
                                patchField: 'source2VfPath' as const,
                              },
                              {
                                key: `s${ovSelectedSeason}-s2-vostfr`,
                                id: 'ov-season-s2-vostfr',
                                source: 'source2' as const,
                                lang: 'VOSTFR' as const,
                                label: `Source 2 · VOSTFR (Saison ${ovSelectedSeason})`,
                                placeholder: `/catalogue/nom/saison${ovSelectedSeason}/vostfr/`,
                                value: activeManualSeasonObj?.source2VostfrPath || '',
                                patchField: 'source2VostfrPath' as const,
                              },
                              {
                                key: `s${ovSelectedSeason}-s3-vf`,
                                id: 'ov-season-s3-vf',
                                source: 'source3' as const,
                                lang: 'VF' as const,
                                label: `Source 3 · VF (Saison ${ovSelectedSeason})`,
                                placeholder: `/anime/nom/`,
                                value: activeManualSeasonObj?.source3VfPath || '',
                                patchField: 'source3VfPath' as const,
                              },
                              {
                                key: `s${ovSelectedSeason}-s3-vostfr`,
                                id: 'ov-season-s3-vostfr',
                                source: 'source3' as const,
                                lang: 'VOSTFR' as const,
                                label: `Source 3 · VOSTFR (Saison ${ovSelectedSeason})`,
                                placeholder: `/anime/nom/`,
                                value: activeManualSeasonObj?.source3VostfrPath || '',
                                patchField: 'source3VostfrPath' as const,
                              },
                            ] as const
                          ).map((field) => (
                            <div key={field.key} className="space-y-1">
                              <label
                                htmlFor={field.id}
                                className="block text-[11px] font-semibold text-[#D1D5DB]"
                              >
                                {field.label}
                              </label>
                              <div className="flex items-center gap-1.5">
                                <input
                                  id={field.id}
                                  type="text"
                                  value={field.value}
                                  onChange={(e) =>
                                    updateManualSeasonField(ovSelectedSeason, {
                                      [field.patchField]: e.target.value,
                                    })
                                  }
                                  placeholder={field.placeholder}
                                  className="h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={probingKey === field.key || !field.value.trim()}
                                  onClick={() =>
                                    handleProbeSourcePath(
                                      field.key,
                                      field.source,
                                      field.lang,
                                      field.value,
                                      (next) =>
                                        updateManualSeasonField(ovSelectedSeason, {
                                          [field.patchField]: next,
                                        })
                                    )
                                  }
                                  className="h-9 shrink-0 rounded-lg border border-white/15 bg-[#191F2E] px-2.5 text-[11px] font-bold text-[#F4F5F7] hover:border-[#F97316] disabled:opacity-40"
                                >
                                  {probingKey === field.key ? 'Test…' : 'Tester'}
                                </button>
                              </div>
                              {probeResultByKey[field.key] && (
                                <p className="text-[11px] font-medium text-[#FB923C]">
                                  {probeResultByKey[field.key]}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {ovSelectedSeason === 1 && (
                    <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Link2 className="h-4 w-4 text-[#FB923C]" aria-hidden="true" />
                          <p className="text-xs font-bold text-[#F4F5F7]">
                            Connexion directe aux pages sources (Saison 1 · Source 1, 2 &amp; 3)
                          </p>
                        </div>
                        <span className="text-[11px] text-[#9CA3AF]">
                          URL complète ou chemin relatif (ex. /anime/slug-vf/)
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {(
                          [
                            {
                              key: 's1-vf',
                              source: 'source1' as const,
                              lang: 'VF' as const,
                              label: 'Source 1 · VF',
                              placeholder: 'https://source1.../anime/nom-vf/ ou /anime/nom-vf/',
                              value: ovS1VfPath,
                              setter: setOvS1VfPath,
                            },
                            {
                              key: 's1-vostfr',
                              source: 'source1' as const,
                              lang: 'VOSTFR' as const,
                              label: 'Source 1 · VOSTFR',
                              placeholder: 'https://source1.../anime/nom/ ou /anime/nom/',
                              value: ovS1VostfrPath,
                              setter: setOvS1VostfrPath,
                            },
                            {
                              key: 's2-vf',
                              source: 'source2' as const,
                              lang: 'VF' as const,
                              label: 'Source 2 · VF',
                              placeholder: '/catalogue/nom/saison1/vf/',
                              value: ovS2VfPath,
                              setter: setOvS2VfPath,
                            },
                            {
                              key: 's2-vostfr',
                              source: 'source2' as const,
                              lang: 'VOSTFR' as const,
                              label: 'Source 2 · VOSTFR',
                              placeholder: '/catalogue/nom/saison1/vostfr/',
                              value: ovS2VostfrPath,
                              setter: setOvS2VostfrPath,
                            },
                            {
                              key: 's3-vf',
                              source: 'source3' as const,
                              lang: 'VF' as const,
                              label: 'Source 3 · VF',
                              placeholder: '/anime/nom/',
                              value: ovS3VfPath,
                              setter: setOvS3VfPath,
                            },
                            {
                              key: 's3-vostfr',
                              source: 'source3' as const,
                              lang: 'VOSTFR' as const,
                              label: 'Source 3 · VOSTFR',
                              placeholder: '/anime/nom/',
                              value: ovS3VostfrPath,
                              setter: setOvS3VostfrPath,
                            },
                          ] as const
                        ).map((field) => (
                          <div key={field.key} className="space-y-1">
                            <label
                              htmlFor={`ov-bind-${field.key}`}
                              className="block text-[11px] font-semibold text-[#D1D5DB]"
                            >
                              {field.label}
                            </label>
                            <div className="flex items-center gap-1.5">
                              <input
                                id={`ov-bind-${field.key}`}
                                type="text"
                                value={field.value}
                                onChange={(e) => field.setter(e.target.value)}
                                placeholder={field.placeholder}
                                className="h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={probingKey === field.key || !field.value.trim()}
                                onClick={() =>
                                  handleProbeSourcePath(
                                    field.key,
                                    field.source,
                                    field.lang,
                                    field.value,
                                    field.setter
                                  )
                                }
                                className="h-9 shrink-0 rounded-lg border border-white/15 bg-[#191F2E] px-2.5 text-[11px] font-bold text-[#F4F5F7] hover:border-[#F97316] disabled:opacity-40"
                              >
                                {probingKey === field.key ? 'Test…' : 'Tester'}
                              </button>
                            </div>
                            {probeResultByKey[field.key] && (
                              <p className="text-[11px] font-medium text-[#FB923C]">
                                {probeResultByKey[field.key]}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    )}

                    <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-bold text-[#F4F5F7]">
                          Import rapide par collage · Saison {ovSelectedSeason} (ex. « 1 | https://... » ou « S2 | 1 | https://... »)
                        </p>
                        <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#131722] p-0.5">
                          {(['VF', 'VOSTFR'] as const).map((l) => (
                            <button
                              key={l}
                              type="button"
                              onClick={() => setBulkLang(l)}
                              className={`rounded-md px-3 py-1 text-xs font-bold ${
                                bulkLang === l
                                  ? 'bg-[#F97316] text-[#0B0D12]'
                                  : 'text-[#9CA3AF] hover:text-white'
                              }`}
                            >
                              {l}
                            </button>
                          ))}
                        </div>
                      </div>

                      <textarea
                        rows={3}
                        value={bulkText}
                        onChange={(e) => setBulkText(e.target.value)}
                        placeholder={`1 | https://cdn.exemple.com/s${ovSelectedSeason}-ep01.mp4\nS2 | 1 | https://cdn.exemple.com/s2-ep01.mp4`}
                        className="w-full rounded-lg border border-white/10 bg-[#131722] px-3 py-2 font-mono text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                      />

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleApplyBulkPaste}
                          className="min-h-[36px] rounded-lg border border-white/15 bg-[#191F2E] px-3.5 py-1.5 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316]"
                        >
                          Importer ces liens en Saison {ovSelectedSeason} ({bulkLang})
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                      {(
                        [
                          { lang: 'VF' as const, list: ovVfLinks, setter: setOvVfLinks },
                          { lang: 'VOSTFR' as const, list: ovVostfrLinks, setter: setOvVostfrLinks },
                        ]
                      ).map(({ lang, list, setter }) => {
                        const seasonRows = list
                          .map((row, realIdx) => ({ row, realIdx }))
                          .filter(
                            ({ row }) => clampSeasonNumber(row.seasonNumber) === ovSelectedSeason
                          );
                        return (
                        <div
                          key={lang}
                          className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h4 className="font-display text-sm font-bold text-[#F4F5F7] tabular-nums">
                                Épisodes {lang} · Saison {ovSelectedSeason} ({seasonRows.length})
                              </h4>
                              {list.length > seasonRows.length && (
                                <p className="text-[10px] text-[#9CA3AF] tabular-nums">
                                  Total toutes saisons : {list.length} lien(s)
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {seasonRows.length > 0 && (
                                <button
                                  type="button"
                                  disabled={epBatchProbingLang !== null}
                                  onClick={() =>
                                    handleProbeAllSeasonLinks(
                                      lang,
                                      seasonRows.map(({ row }) => row)
                                    )
                                  }
                                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-white/15 bg-[#191F2E] px-2.5 py-1 text-[11px] font-bold text-[#F4F5F7] hover:border-[#F97316] disabled:opacity-45"
                                >
                                  <span>
                                    {epBatchProbingLang === lang ? 'Test…' : 'Tester tout'}
                                  </span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => addEmptyLinkRow(lang, ovSelectedSeason)}
                                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-white/15 bg-[#191F2E] px-2.5 py-1 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316]"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Ajouter S{ovSelectedSeason}</span>
                              </button>
                            </div>
                          </div>

                          {seasonRows.length === 0 ? (
                            <p className="py-4 text-center text-xs text-[#6B7280]">
                              Aucun lien {lang} ajouté pour la Saison {ovSelectedSeason}.
                            </p>
                          ) : (
                            <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                              {seasonRows.map(({ row, realIdx }) => {
                                const trimmedUrl = row.url.trim();
                                const probeState = trimmedUrl ? epProbeByUrl[trimmedUrl] : undefined;
                                const probeDetected = probeState?.result?.detected;
                                const probeDownloadable = probeState?.result?.downloadable;
                                return (
                                <div key={`${lang}-row-${realIdx}`} className="space-y-1">
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="number"
                                      min={1}
                                      max={20}
                                      title="Saison"
                                      aria-label={`Saison épisode ${lang}`}
                                      value={clampSeasonNumber(row.seasonNumber)}
                                      onChange={(e) => {
                                        const sVal = clampSeasonNumber(e.target.value);
                                        setter((prev) =>
                                          prev.map((item, i) =>
                                            i === realIdx ? { ...item, seasonNumber: sVal } : item
                                          )
                                        );
                                      }}
                                      className="h-9 w-12 shrink-0 rounded-lg border border-white/10 bg-[#131722] px-1.5 text-center text-xs font-bold text-[#FB923C] tabular-nums focus:border-[#F97316] focus:outline-none"
                                    />
                                    <input
                                      type="number"
                                      min={1}
                                      max={5000}
                                      title="Épisode"
                                      aria-label={`Numéro épisode ${lang}`}
                                      value={row.episodeNumber}
                                      onChange={(e) => {
                                        const val = Number.parseInt(e.target.value, 10) || 1;
                                        setter((prev) =>
                                          prev.map((item, i) =>
                                            i === realIdx ? { ...item, episodeNumber: val } : item
                                          )
                                        );
                                      }}
                                      className="h-9 w-14 shrink-0 rounded-lg border border-white/10 bg-[#131722] px-2 text-xs font-bold text-[#F4F5F7] tabular-nums focus:border-[#F97316] focus:outline-none"
                                    />
                                    <input
                                      type="url"
                                      required
                                      aria-label={`URL saison ${clampSeasonNumber(row.seasonNumber)} épisode ${row.episodeNumber} ${lang}`}
                                      value={row.url}
                                      onChange={(e) => {
                                        const url = e.target.value;
                                        setter((prev) =>
                                          prev.map((item, i) => (i === realIdx ? { ...item, url } : item))
                                        );
                                      }}
                                      placeholder="https://..."
                                      className="h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={!trimmedUrl || Boolean(probeState?.loading)}
                                      onClick={() => handleProbeEpisodeLink(trimmedUrl)}
                                      aria-label={`Tester saison ${clampSeasonNumber(row.seasonNumber)} épisode ${row.episodeNumber} ${lang}`}
                                      className="h-9 shrink-0 rounded-lg border border-white/15 bg-[#191F2E] px-2.5 text-[11px] font-bold text-[#F4F5F7] hover:border-[#F97316] disabled:opacity-40"
                                    >
                                      {probeState?.loading ? 'Test…' : 'Tester'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setter((prev) => prev.filter((_, i) => i !== realIdx))
                                      }
                                      aria-label={`Retirer épisode ${row.episodeNumber} ${lang}`}
                                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#131722] text-[#9CA3AF] hover:border-[#EF4444]/50 hover:text-[#FCA5A5]"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                  {probeState?.summary && (
                                    <p
                                      className={`pl-1 text-[11px] font-medium ${
                                        probeDetected && probeDownloadable
                                          ? 'text-emerald-400'
                                          : probeDetected
                                          ? 'text-[#FB923C]'
                                          : 'text-[#FCA5A5]'
                                      }`}
                                    >
                                      {probeState.summary}
                                    </p>
                                  )}
                                </div>
                              );})}
                            </div>
                          )}
                        </div>
                      );})}
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={ovSaving}
                        className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#F97316] px-5 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                      >
                        <Save className="h-4 w-4" aria-hidden="true" />
                        <span>{ovSaving ? 'Enregistrement…' : 'Enregistrer les liens'}</span>
                      </button>
                    </div>
                  </form>

                  <div className="space-y-3">
                    <h4 className="font-display text-sm font-bold text-[#F4F5F7]">
                      Animés personnalisés &amp; surcharges actives ({dashboard.overrides.length})
                    </h4>
                    {dashboard.overrides.length === 0 ? (
                      <p className="text-xs text-[#9CA3AF]">
                        Aucune surcharge manuelle enregistrée.
                      </p>
                    ) : (
                      <ul className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.08] bg-[#131722] px-4">
                        {dashboard.overrides.map((ov) => (
                          <li
                            key={ov.animeId}
                            className="flex flex-wrap items-center justify-between gap-3 py-3"
                          >
                            <div className="min-w-0">
                              <p className="font-display text-sm font-bold text-[#F4F5F7]">
                                {ov.title}
                              </p>
                              <p className="text-xs text-[#9CA3AF] tabular-nums">
                                {ov.vfEpisodes.length} VF · {ov.vostfrEpisodes.length} VOSTFR
                                {ov.manualSeasons && ov.manualSeasons.length > 0
                                  ? ` · ${ov.manualSeasons.length} saison(s) manuelle(s)`
                                  : ''}
                                {ov.source1VfPath ||
                                ov.source1VostfrPath ||
                                ov.source2VfPath ||
                                ov.source2VostfrPath ||
                                ov.manualSeasons?.some(
                                  (ms) =>
                                    ms.source1VfPath ||
                                    ms.source1VostfrPath ||
                                    ms.source2VfPath ||
                                    ms.source2VostfrPath
                                )
                                  ? ' · Source 1/2 liée'
                                  : ''}
                                {ov.isCustomSeries ? ' · Animé personnalisé' : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => loadExistingOverrideForEdit(ov)}
                                className="min-h-[34px] rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316]"
                              >
                                Modifier
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteOverride(ov.animeId)}
                                className="min-h-[34px] rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1 text-xs font-semibold text-[#FCA5A5] hover:border-[#EF4444]/60"
                              >
                                Supprimer
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {dashboard && activeTab === 'announcements' && (
                <div className="space-y-6">
                  <form
                    onSubmit={handleCreateAnnouncement}
                    className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#131722] p-5"
                  >
                    <div className="flex items-center gap-2">
                      <Megaphone className="h-4 w-4 text-[#FB923C]" aria-hidden="true" />
                      <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                        Publier une annonce globale
                      </h3>
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="ann-message"
                          className="block text-xs font-semibold text-[#D1D5DB]"
                        >
                          Message de l’annonce
                        </label>
                        <span className="text-[11px] text-[#9CA3AF] tabular-nums">
                          {annMessage.length} caractères
                        </span>
                      </div>
                      <textarea
                        id="ann-message"
                        rows={3}
                        required
                        value={annMessage}
                        onChange={(e) => setAnnMessage(e.target.value)}
                        placeholder="Ex. Nouvel ajout : les épisodes de Solo Leveling sont maintenant disponibles !"
                        className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 py-2.5 text-sm leading-relaxed text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="ann-variant"
                          className="block text-xs font-semibold text-[#D1D5DB]"
                        >
                          Type d’annonce
                        </label>
                        <select
                          id="ann-variant"
                          value={annVariant}
                          onChange={(e) => setAnnVariant(e.target.value as AnnouncementVariant)}
                          className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                        >
                          <option value="release">Nouvel ajout / Disponibilité</option>
                          <option value="info">Information générale</option>
                          <option value="warning">Alerte maintenance / source</option>
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="ann-anime-link"
                          className="block text-xs font-semibold text-[#D1D5DB]"
                        >
                          Lien direct vers un animé (optionnel · {filteredAnnCatalogOptions.length})
                        </label>
                        <div className="relative">
                          <Search
                            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]"
                            aria-hidden="true"
                          />
                          <input
                            id="ann-anime-filter"
                            type="search"
                            value={annAnimeFilter}
                            onChange={(e) => setAnnAnimeFilter(e.target.value)}
                            placeholder="Rechercher un animé…"
                            className="h-9 w-full rounded-lg border border-white/10 bg-[#0B0D12] pl-8 pr-3 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                          />
                        </div>
                        <select
                          id="ann-anime-link"
                          value={annAnimeId}
                          onChange={(e) => setAnnAnimeId(e.target.value)}
                          className="h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                        >
                          <option value="">Aucun lien direct</option>
                          {filteredAnnCatalogOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.title} ({opt.year || '202X'})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={annSaving}
                        className="min-h-[40px] rounded-lg bg-[#F97316] px-5 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                      >
                        {annSaving ? 'Publication…' : 'Publier l’annonce'}
                      </button>
                    </div>
                  </form>

                  <div className="space-y-3">
                    <h4 className="font-display text-sm font-bold text-[#F4F5F7]">
                      Annonces enregistrées ({dashboard.announcements.length})
                    </h4>
                    {dashboard.announcements.length === 0 ? (
                      <p className="text-xs text-[#9CA3AF]">Aucune annonce publiée.</p>
                    ) : (
                      <ul className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.08] bg-[#131722] px-4">
                        {dashboard.announcements.map((item) => (
                          <li
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="whitespace-pre-wrap break-words text-sm font-semibold text-[#F4F5F7]">
                                {item.message}
                              </p>
                              <p className="mt-0.5 text-xs text-[#9CA3AF]">
                                {item.active ? 'Visible sur le site' : 'Masquée'}
                                {item.animeTitle ? ` · Bouton vers ${item.animeTitle}` : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleAnnouncement(item)}
                                className="min-h-[34px] rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316]"
                              >
                                {item.active ? 'Masquer' : 'Afficher'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteAnnouncement(item.id)}
                                aria-label="Supprimer cette annonce"
                                className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#191F2E] text-[#9CA3AF] hover:border-[#EF4444]/60 hover:text-[#FCA5A5]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {dashboard && activeTab === 'picks' && (
                <div className="space-y-6">
                  <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#131722] p-5">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-[#FB923C]" aria-hidden="true" />
                      <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                        Suggestions de l’administrateur (page d’accueil)
                      </h3>
                    </div>

                    <div>
                      <label
                        htmlFor="picks-section-title"
                        className="block text-xs font-semibold text-[#D1D5DB]"
                      >
                        Titre de la section
                      </label>
                      <input
                        id="picks-section-title"
                        type="text"
                        value={picksTitle}
                        onChange={(e) => setPicksTitle(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                      <div className="space-y-1.5 sm:col-span-5">
                        <label
                          htmlFor="pick-anime-select"
                          className="block text-xs font-semibold text-[#D1D5DB]"
                        >
                          Animé à mettre en avant ({filteredPickCatalogOptions.length})
                        </label>
                        <div className="relative">
                          <Search
                            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]"
                            aria-hidden="true"
                          />
                          <input
                            id="pick-anime-filter"
                            type="search"
                            value={pickAnimeFilter}
                            onChange={(e) => setPickAnimeFilter(e.target.value)}
                            placeholder="Rechercher un animé…"
                            className="h-9 w-full rounded-lg border border-white/10 bg-[#0B0D12] pl-8 pr-3 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                          />
                        </div>
                        <select
                          id="pick-anime-select"
                          value={pickSelectedId}
                          onChange={(e) => setPickSelectedId(e.target.value)}
                          className="h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                        >
                          <option value="">Choisir un animé…</option>
                          {filteredPickCatalogOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.title} ({opt.year || '202X'})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-5">
                        <label
                          htmlFor="pick-note"
                          className="block text-xs font-semibold text-[#D1D5DB]"
                        >
                          Mot de recommandation (optionnel)
                        </label>
                        <input
                          id="pick-note"
                          type="text"
                          value={pickNote}
                          onChange={(e) => setPickNote(e.target.value)}
                          placeholder="Ex. À ne pas manquer cette semaine"
                          className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                        />
                      </div>

                      <div className="flex items-end sm:col-span-2">
                        <button
                          type="button"
                          onClick={handleAddPick}
                          disabled={!pickSelectedId}
                          className="inline-flex h-11 w-full items-center justify-center gap-1 rounded-lg border border-white/15 bg-[#191F2E] px-3 text-xs font-bold text-[#F4F5F7] hover:border-[#F97316] disabled:opacity-40"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Ajouter</span>
                        </button>
                      </div>
                    </div>

                    {picksItems.length > 0 && (
                      <ul className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.08] bg-[#0B0D12] px-4">
                        {picksItems.map((pick, idx) => (
                          <li
                            key={pick.animeId}
                            className="flex flex-wrap items-center justify-between gap-3 py-3"
                          >
                            <div className="min-w-0">
                              <p className="font-display text-sm font-bold text-[#F4F5F7] tabular-nums">
                                #{idx + 1} · {pick.title}
                              </p>
                              {pick.note && (
                                <p className="text-xs text-[#FB923C]">{pick.note}</p>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => movePick(idx, -1)}
                                aria-label="Monter"
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#131722] text-[#D1D5DB] disabled:opacity-30"
                              >
                                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === picksItems.length - 1}
                                onClick={() => movePick(idx, 1)}
                                aria-label="Descendre"
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#131722] text-[#D1D5DB] disabled:opacity-30"
                              >
                                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPicksItems((prev) =>
                                    prev.filter((p) => p.animeId !== pick.animeId)
                                  )
                                }
                                aria-label="Retirer"
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#131722] text-[#9CA3AF] hover:text-[#FCA5A5]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={picksSaving}
                        onClick={handleSavePicks}
                        className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#F97316] px-5 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                      >
                        <Save className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {picksSaving ? 'Enregistrement…' : 'Enregistrer les suggestions'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {dashboard && activeTab === 'system' && (
                <div className="space-y-6">
                  {/* Statut en direct Source 1, Source 2 & TMDB */}
                  {(() => {
                    const details: SourceHealthSnapshot = liveSourceDetails ||
                      dashboard.sourceDetails || {
                        source1: {
                          configured: dashboard.sourceStatus.source1Configured,
                          status: dashboard.sourceStatus.source1Configured
                            ? 'active'
                            : 'unconfigured',
                          hitsCount: 0,
                          episodesResolvedCount: 0,
                        },
                        source2: {
                          configured: dashboard.sourceStatus.source2Configured,
                          status: dashboard.sourceStatus.source2Configured
                            ? 'active'
                            : 'unconfigured',
                          hitsCount: 0,
                          episodesResolvedCount: 0,
                        },
                        source3: {
                          configured: dashboard.sourceStatus.source3Configured ?? false,
                          status: dashboard.sourceStatus.source3Configured
                            ? 'active'
                            : 'unconfigured',
                          hitsCount: 0,
                          episodesResolvedCount: 0,
                        },
                        tmdb: {
                          configured: dashboard.sourceStatus.tmdbConfigured,
                          status: dashboard.sourceStatus.tmdbConfigured
                            ? 'active'
                            : 'unconfigured',
                          hitsCount: 0,
                          episodesResolvedCount: 0,
                        },
                      };

                    const renderSourceCard = (
                      key: string,
                      label: string,
                      subtitle: string,
                      entry: SourceHealthEntry
                    ) => {
                      const badge =
                        entry.status === 'active'
                          ? {
                              text: 'Active',
                              cls: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
                              dot: 'bg-emerald-400',
                            }
                          : entry.status === 'antibot'
                          ? {
                              text: 'Pause anti-bot',
                              cls: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
                              dot: 'bg-amber-400',
                            }
                          : entry.status === 'error'
                          ? {
                              text: 'Erreur / HS',
                              cls: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
                              dot: 'bg-rose-400',
                            }
                          : {
                              text: 'Non configurée',
                              cls: 'border-white/10 bg-white/5 text-[#9CA3AF]',
                              dot: 'bg-[#6B7280]',
                            };

                      return (
                        <div
                          key={key}
                          className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[#F4F5F7]">{label}</p>
                              <p className="truncate text-[11px] text-[#9CA3AF]">
                                {entry.hostname || subtitle}
                              </p>
                            </div>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
                              {badge.text}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#9CA3AF] tabular-nums">
                            <span>HTTP : {entry.lastHttpStatus ?? '—'}</span>
                            <span>Latence : {entry.latencyMs != null ? `${entry.latencyMs} ms` : '—'}</span>
                            <span>Requêtes : {entry.hitsCount}</span>
                            {key !== 'tmdb' && (
                              <span className="text-emerald-300/90">
                                Ép. résolus : {entry.episodesResolvedCount}
                              </span>
                            )}
                          </div>
                          {entry.lastError && (
                            <p className="truncate text-[11px] text-amber-300/90">
                              Dernier détail : {entry.lastError}
                            </p>
                          )}
                        </div>
                      );
                    };

                    return (
                      <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-5 space-y-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <Wifi className="h-5 w-5 text-[#4ADE80]" aria-hidden="true" />
                            <div>
                              <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                                État en direct des sources (Source 1, Source 2, Source 3 &amp; TMDB)
                              </h3>
                              <p className="text-xs text-[#9CA3AF]">
                                Les 3 sources sont traitées à stricte égalité (MP4 &gt; HLS &gt; EMBED). Si une source est Watch only, les deux autres sont automatiquement sollicitées pour trouver le téléchargement.
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={testingSources}
                            onClick={handleTestSources}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                          >
                            <Activity
                              className={`h-3.5 w-3.5 ${testingSources ? 'animate-pulse' : ''}`}
                              aria-hidden="true"
                            />
                            <span>{testingSources ? 'Test en cours…' : 'Tester les 3 sources'}</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          {renderSourceCard('source1', 'Source 1 (Primaire)', 'Non définie', details.source1)}
                          {renderSourceCard('source2', 'Source 2 (Secondaire)', 'Non définie', details.source2)}
                          {renderSourceCard('source3', 'Source 3 (Multi-genre)', 'Filtre Anime actif', details.source3)}
                          {renderSourceCard('tmdb', 'TMDB (Métadonnées)', 'api.themoviedb.org', details.tmdb)}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Réglages des 3 sources, Égalité & Cookie anti-bot */}
                  <form
                    onSubmit={handleSaveSourceConfig}
                    className="rounded-2xl border border-white/[0.08] bg-[#131722] p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <ShieldCheck className="h-5 w-5 text-[#F97316]" aria-hidden="true" />
                        <div>
                          <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                            Réglages des 3 sources, Égalité &amp; Cookie anti-bot
                          </h3>
                          <p className="text-xs text-[#9CA3AF]">
                            Assignez un moteur à chaque emplacement (ex. Source 1 pour les 3), choisissez entre égalité stricte ou priorité ordonnée, et collez votre Cookie + User-Agent pour contourner les blocages robot.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleApplyAllSource1Preset}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#F97316]/40 bg-[#F97316]/15 px-3 py-1.5 text-xs font-bold text-[#FB923C] hover:bg-[#F97316]/25"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Utiliser Source 1 pour les 3</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleResetNativeSources}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] hover:border-white/30"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Réinitialiser Natif</span>
                        </button>
                      </div>
                    </div>

                    {/* Balance Mode + Priority Order */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-bold text-[#F4F5F7]">
                            Mode de répartition des 3 sources
                          </p>
                          <p className="text-[11px] text-[#9CA3AF]">
                            {sourceConfigDraft.balanceMode === 'equal'
                              ? 'Égalité stricte : les sources actives sont sondées en parallèle et le meilleur flux (MP4 > HLS > EMBED) gagne.'
                              : 'Priorité ordonnée : les sources sont interrogées dans l’ordre ci-dessous avec arrêt dès qu’un flux direct est trouvé.'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {(
                            [
                              { id: 'equal', label: 'Égalité stricte (1 = 2 = 3)' },
                              { id: 'ordered', label: 'Priorité ordonnée' },
                            ] as Array<{ id: SourceBalanceMode; label: string }>
                          ).map((mode) => (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => {
                                setSourceConfigDirty(true);
                                setSourceConfigDraft((prev) => ({
                                  ...prev,
                                  balanceMode: mode.id,
                                }));
                              }}
                              className={`min-h-[34px] rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                                sourceConfigDraft.balanceMode === mode.id
                                  ? 'bg-[#F97316] text-[#0B0D12]'
                                  : 'border border-white/15 bg-[#131722] text-[#D1D5DB] hover:border-white/30'
                              }`}
                            >
                              {mode.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {sourceConfigDraft.balanceMode === 'ordered' && (
                        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-[#9CA3AF]">
                            Ordre de priorité :
                          </span>
                          {sourceConfigDraft.priorityOrder.map((sKey, idx) => (
                            <div
                              key={`prio-${sKey}`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#131722] px-2.5 py-1 text-xs font-bold text-[#F4F5F7]"
                            >
                              <span className="text-[#FB923C] tabular-nums">#{idx + 1}</span>
                              <span>
                                {sKey === 'source1'
                                  ? 'Source 1'
                                  : sKey === 'source2'
                                  ? 'Source 2'
                                  : 'Source 3'}
                              </span>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMovePriority(sKey, -1)}
                                aria-label={`Monter ${sKey} dans la priorité`}
                                className="rounded p-0.5 text-[#9CA3AF] hover:text-white disabled:opacity-30"
                              >
                                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === sourceConfigDraft.priorityOrder.length - 1}
                                onClick={() => handleMovePriority(sKey, 1)}
                                aria-label={`Descendre ${sKey} dans la priorité`}
                                className="rounded p-0.5 text-[#9CA3AF] hover:text-white disabled:opacity-30"
                              >
                                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 3 Slot Routing Cards */}
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                      {(['source1', 'source2', 'source3'] as const).map((slotKey) => {
                        const slot = sourceConfigDraft.slots[slotKey];
                        const slotLabel =
                          slotKey === 'source1'
                            ? 'Emplacement Source 1'
                            : slotKey === 'source2'
                            ? 'Emplacement Source 2'
                            : 'Emplacement Source 3';
                        return (
                          <div
                            key={`slot-cfg-${slotKey}`}
                            className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-[#F4F5F7]">{slotLabel}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSourceSlotDraft(slotKey, { enabled: !slot.enabled })
                                }
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-bold transition ${
                                  slot.enabled
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                    : 'border-white/15 bg-white/5 text-[#9CA3AF]'
                                }`}
                              >
                                {slot.enabled ? 'Activée' : 'Désactivée'}
                              </button>
                            </div>

                            <div>
                              <label
                                htmlFor={`slot-engine-${slotKey}`}
                                className="block text-[11px] font-semibold text-[#9CA3AF] mb-1"
                              >
                                Moteur utilisé
                              </label>
                              <select
                                id={`slot-engine-${slotKey}`}
                                value={slot.engine}
                                onChange={(e) =>
                                  updateSourceSlotDraft(slotKey, {
                                    engine: e.target.value as SourceSlotEngine,
                                  })
                                }
                                className="h-9 w-full rounded-lg border border-white/15 bg-[#131722] px-2.5 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                              >
                                <option value="native">Natif ({slotKey.replace('source', 'Source ')})</option>
                                <option value="source1">Utiliser Source 1</option>
                                <option value="source2">Utiliser Source 2</option>
                                <option value="source3">Utiliser Source 3</option>
                                <option value="disabled">Désactivé</option>
                              </select>
                            </div>

                            <div>
                              <label
                                htmlFor={`slot-url-${slotKey}`}
                                className="block text-[11px] font-semibold text-[#9CA3AF] mb-1"
                              >
                                URL personnalisée (optionnel)
                              </label>
                              <input
                                id={`slot-url-${slotKey}`}
                                type="url"
                                value={slot.customBaseUrl || ''}
                                onChange={(e) =>
                                  updateSourceSlotDraft(slotKey, {
                                    customBaseUrl: e.target.value,
                                  })
                                }
                                placeholder="Laisser vide = URL serveur"
                                className="h-9 w-full rounded-lg border border-white/15 bg-[#131722] px-2.5 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor={`slot-cookie-${slotKey}`}
                                className="block text-[11px] font-semibold text-[#9CA3AF] mb-1"
                              >
                                Cookie spécifique (optionnel)
                              </label>
                              <input
                                id={`slot-cookie-${slotKey}`}
                                type={showCookieValues ? 'text' : 'password'}
                                autoComplete="off"
                                value={slot.customCookie || ''}
                                onChange={(e) =>
                                  updateSourceSlotDraft(slotKey, {
                                    customCookie: e.target.value,
                                  })
                                }
                                placeholder="Surcharge du cookie global…"
                                className="h-9 w-full rounded-lg border border-white/15 bg-[#131722] px-2.5 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Stockage autonome des liens Iframes dans Supabase / DB */}
                    <div className="rounded-xl border border-emerald-500/20 bg-[#0B0D12] p-4 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <Database className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                            <p className="text-xs font-bold text-[#F4F5F7]">
                              Stockage autonome des liens iframes (sans expiration)
                            </p>
                          </div>
                          <p className="text-[11px] text-[#9CA3AF]">
                            Enregistre automatiquement toutes les URLs des lecteurs externes fonctionnels (Sibnet, MyTV, Sendvid, Vidmoly, OkRu…) dans votre base Supabase/PostgreSQL pour rester 100 % indépendant si une source disparaît ou change d’adresse.
                          </p>
                        </div>

                        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-semibold text-[#F4F5F7]">
                          <input
                            type="checkbox"
                            checked={sourceConfigDraft.storeIframesEnabled !== false}
                            onChange={(e) => {
                              setSourceConfigDirty(true);
                              setSourceConfigDraft((prev) => ({
                                ...prev,
                                storeIframesEnabled: e.target.checked,
                              }));
                            }}
                            className="h-3.5 w-3.5 rounded accent-[#F97316]"
                          />
                          <span>Stocker toutes les iframes</span>
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                        <div className="space-y-0.5">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-[#9CA3AF]">
                            Utilisation des iframes stockées
                          </span>
                          <p className="text-[11px] text-[#6B7280]">
                            {(sourceConfigDraft.storedIframesMode || 'fallback') === 'prefer'
                              ? 'Mode autonome prioritaire : lit d’abord les iframes en base sans solliciter les sites sources.'
                              : (sourceConfigDraft.storedIframesMode || 'fallback') === 'off'
                              ? 'Désactivé : résolution uniquement depuis les sources live.'
                              : 'Secours automatique : utilise les sources actives puis bascule vers vos iframes stockées si une source est absente ou bloquée.'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { id: 'fallback', label: 'Secours automatique' },
                              { id: 'prefer', label: '100 % Autonome d’abord' },
                              { id: 'off', label: 'Désactivé' },
                            ] as Array<{ id: StoredIframesMode; label: string }>
                          ).map((mode) => (
                            <button
                              key={`iframe-mode-${mode.id}`}
                              type="button"
                              onClick={() => {
                                setSourceConfigDirty(true);
                                setSourceConfigDraft((prev) => ({
                                  ...prev,
                                  storedIframesMode: mode.id,
                                }));
                              }}
                              className={`min-h-[32px] rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                                (sourceConfigDraft.storedIframesMode || 'fallback') === mode.id
                                  ? 'bg-emerald-500 text-[#0B0D12]'
                                  : 'border border-white/15 bg-[#131722] text-[#D1D5DB] hover:border-white/30'
                              }`}
                            >
                              {mode.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Global Cookie & User-Agent */}
                    <div className="grid grid-cols-1 gap-3 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 sm:grid-cols-2">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label
                            htmlFor="global-source-cookie"
                            className="block text-[11px] font-semibold uppercase text-[#9CA3AF]"
                          >
                            Cookie anti-bot global (cf_clearance, session…)
                          </label>
                          <button
                            type="button"
                            onClick={() => setShowCookieValues((v) => !v)}
                            className="text-[11px] font-semibold text-[#FB923C] hover:underline"
                          >
                            {showCookieValues ? 'Masquer' : 'Afficher'}
                          </button>
                        </div>
                        <input
                          id="global-source-cookie"
                          type={showCookieValues ? 'text' : 'password'}
                          autoComplete="off"
                          value={sourceConfigDraft.globalCookie || ''}
                          onChange={(e) => {
                            setSourceConfigDirty(true);
                            setSourceConfigDraft((prev) => ({
                              ...prev,
                              globalCookie: e.target.value,
                            }));
                          }}
                          placeholder="cf_clearance=...; __cf_bm=..."
                          className="h-9 w-full rounded-lg border border-white/15 bg-[#131722] px-3 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="global-source-ua"
                          className="block text-[11px] font-semibold uppercase text-[#9CA3AF] mb-1"
                        >
                          User-Agent du navigateur (associé au cookie)
                        </label>
                        <input
                          id="global-source-ua"
                          type="text"
                          value={sourceConfigDraft.globalUserAgent || ''}
                          onChange={(e) => {
                            setSourceConfigDirty(true);
                            setSourceConfigDraft((prev) => ({
                              ...prev,
                              globalUserAgent: e.target.value,
                            }));
                          }}
                          placeholder="Mozilla/5.0 (Windows NT 10.0; Win64; x64)..."
                          className="h-9 w-full rounded-lg border border-white/15 bg-[#131722] px-3 text-xs text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 pt-1">
                        <div className="space-y-0.5 text-[11px] text-[#9CA3AF]">
                          <p>
                            Sauvegardé dans votre base Supabase/PostgreSQL (conservé après redéploiement Render) et envoyé uniquement aux sources côté serveur.
                          </p>
                          {dashboard?.hasEnvCookieFallback && (
                            <p className="text-emerald-300 font-semibold">
                              Variable Render SOURCE_COOKIE / SOURCE_USER_AGENT détectée en secours serveur.
                            </p>
                          )}
                        </div>
                        <button
                          type="submit"
                          disabled={savingSourceConfig}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                        >
                          <Save className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {savingSourceConfig
                              ? 'Enregistrement…'
                              : 'Enregistrer sources & cookie'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </form>

                  <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <Bot className="h-5 w-5 text-[#FB923C]" aria-hidden="true" />
                        <div>
                          <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                            Robots d’indexation &amp; vérification des lecteurs
                          </h3>
                          <p className="text-xs text-[#9CA3AF]">
                            Analyse séquentielle : les épisodes déjà téléchargeables sont sautés, mais les Watch only et non analysés sont toujours re-scannés.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={workerRunning}
                          onClick={handleTriggerWorker}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{workerRunning ? 'Vérification…' : 'Lancer un robot maintenant'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={completingIncomplete}
                          onClick={handleCompleteIncomplete}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {completingIncomplete
                              ? 'Relance…'
                              : `Terminer les inachevés (${dashboard.incompleteCount ?? 0})`}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={collectingIframes}
                          onClick={handleCollectMissingIframes}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                        >
                          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {collectingIframes
                              ? 'Collecte…'
                              : `Collecter les iframes manquantes (${dashboard.missingIframesAnimeCount ?? 0})`}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={resettingAntiBot}
                          onClick={handleResetAntiBotPauses}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:border-amber-400 disabled:opacity-50"
                        >
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{resettingAntiBot ? 'Reprise…' : 'Lever pauses anti-bot'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={clearingMemory}
                          onClick={handleClearMemory}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0B0D12] px-3.5 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316] disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{clearingMemory ? 'Reset…' : 'Vider cache lecteurs'}</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Robots actifs</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-[#FB923C] tabular-nums">
                          {dashboard.memory.activeBotsCount ?? 0}/{dashboard.memory.maxBotsCount ?? 6}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Séries disponibles</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-[#F4F5F7] tabular-nums">
                          {dashboard.memory.availableAnimeCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Indisponibles</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-[#F4F5F7] tabular-nums">
                          {dashboard.memory.unavailableAnimeCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Épisodes scannés</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-[#F4F5F7] tabular-nums">
                          {dashboard.memory.totalEpisodesScanned ?? dashboard.memory.rememberedEpisodesCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Téléchargeables</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-[#4ADE80] tabular-nums">
                          {dashboard.memory.downloadableEpisodesCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Watch only</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-amber-300 tabular-nums">
                          {dashboard.memory.watchOnlyEpisodesCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-emerald-500/20 bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Iframes stockées</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-sky-300 tabular-nums">
                          {dashboard.memory.storedIframesMirrorsCount ?? 0}
                        </p>
                        <p className="text-[10px] text-[#6B7280] tabular-nums">
                          {dashboard.memory.storedIframesEpisodesCount ?? 0} ép.
                          {(dashboard.memory.episodesMissingStoredIframesCount ?? 0) > 0
                            ? ` · ${dashboard.memory.episodesMissingStoredIframesCount} sans`
                            : ''}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] font-medium text-[#9CA3AF]">Cycles terminés</p>
                        <p className="mt-1 font-display text-xl font-extrabold text-[#F4F5F7] tabular-nums">
                          {dashboard.memory.workerTasksCompleted ?? 0}
                        </p>
                      </div>
                    </div>

                    {(() => {
                      const maxBots = dashboard.memory.maxBotsCount ?? 6;
                      const botList: BotWorkerStatus[] =
                        dashboard.memory.botStatuses && dashboard.memory.botStatuses.length > 0
                          ? dashboard.memory.botStatuses
                          : Array.from({ length: maxBots }, (_, idx): BotWorkerStatus => {
                              const botId = idx + 1;
                              const active = dashboard.memory.activeBotTasks?.find(
                                (t) => t.botId === botId
                              );
                              return active
                                ? {
                                    botId,
                                    state: 'running',
                                    animeId: active.animeId,
                                    title: active.title,
                                    phase: active.phase,
                                    seasonNumber: active.seasonNumber,
                                    episodeNumber: active.episodeNumber,
                                  }
                                : { botId, state: 'idle' };
                            });

                      const customTasks = (dashboard.memory.activeBotTasks || []).filter(
                        (t) => t.botId > maxBots
                      );

                      return (
                        <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[11px] font-bold uppercase tracking-wide text-[#FB923C]">
                              État &amp; minuteur anti-bot de chaque robot ({botList.length} robots)
                            </p>
                            <span className="text-[11px] text-[#9CA3AF] tabular-nums">
                              Actualisation auto · 1 s
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {botList.map((bot) => {
                              const pauseRemainingMs =
                                bot.antiBotPauseUntil && bot.antiBotPauseUntil > nowMs
                                  ? bot.antiBotPauseUntil - nowMs
                                  : 0;
                              const isPaused = bot.state === 'antibot_pause' && pauseRemainingMs > 0;
                              const isRunning = bot.state === 'running';

                              return (
                                <div
                                  key={`bot-card-${bot.botId}`}
                                  className={`flex flex-col justify-between gap-1.5 rounded-lg border px-3 py-2.5 text-xs ${
                                    isPaused
                                      ? 'border-amber-500/35 bg-amber-500/10'
                                      : isRunning
                                      ? 'border-emerald-500/30 bg-emerald-500/5'
                                      : 'border-white/[0.06] bg-[#131722]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-[#F4F5F7]">
                                      Robot #{bot.botId}
                                    </span>
                                    {isPaused ? (
                                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-bold text-amber-300 tabular-nums">
                                        <Clock className="h-3 w-3" aria-hidden="true" />
                                        Pause anti-bot : {formatAntiBotCountdown(bot.antiBotPauseUntil, nowMs)}
                                      </span>
                                    ) : isRunning ? (
                                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                        En cours
                                      </span>
                                    ) : (
                                      <span className="rounded-md bg-white/5 px-2 py-0.5 text-[11px] font-medium text-[#9CA3AF]">
                                        En veille
                                      </span>
                                    )}
                                  </div>

                                  {isRunning && bot.title ? (
                                    <div className="min-w-0">
                                      <p className="truncate font-semibold text-[#F4F5F7]">
                                        {bot.title}
                                      </p>
                                      <p className="truncate text-[11px] text-[#9CA3AF]">
                                        {bot.phase || 'Analyse…'}
                                        {bot.seasonNumber ? ` · S${bot.seasonNumber}` : ''}
                                        {bot.episodeNumber ? ` Ép. ${bot.episodeNumber}` : ''}
                                      </p>
                                    </div>
                                  ) : isPaused ? (
                                    <p className="truncate text-[11px] text-amber-200/80">
                                      {bot.lastBlockedAnime
                                        ? `Bloqué sur : ${bot.lastBlockedAnime}`
                                        : 'Refroidissement Cloudflare en cours…'}
                                    </p>
                                  ) : (
                                    <p className="truncate text-[11px] text-[#6B7280]">
                                      Prêt pour le prochain cycle
                                    </p>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {customTasks.length > 0 && (
                            <div className="mt-2 space-y-1.5 border-t border-white/[0.06] pt-2">
                              <p className="text-[11px] font-semibold text-[#38BDF8]">
                                Robot dédié lancé manuellement en arrière-plan
                              </p>
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {customTasks.map((task) => (
                                  <div
                                    key={`custom-bot-${task.botId}`}
                                    className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs"
                                  >
                                    <p className="truncate font-bold text-[#F4F5F7]">
                                      Bot dédié #{task.botId} · {task.title}
                                    </p>
                                    <p className="truncate text-[11px] text-sky-200/80">
                                      {task.phase}
                                      {task.seasonNumber ? ` · S${task.seasonNumber}` : ''}
                                      {task.episodeNumber ? ` Ép. ${task.episodeNumber}` : ''}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {dashboard.memory.recentLogs && dashboard.memory.recentLogs.length > 0 && (
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-[#9CA3AF]">
                          Dernières analyses terminées
                        </p>
                        <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1 text-xs">
                          {dashboard.memory.recentLogs.slice(0, 8).map((log, idx) => (
                            <div
                              key={`bot-log-${log.animeId}-${idx}`}
                              className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-[#131722] px-3 py-1.5"
                            >
                              <span className="truncate font-semibold text-[#F4F5F7]">
                                {log.botId ? `#${log.botId} · ` : ''}
                                {log.title}
                              </span>
                              <span className="shrink-0 text-[11px] tabular-nums text-[#9CA3AF]">
                                {log.status === 'available'
                                  ? `${log.downloadableEpisodesCount ?? 0}/${log.scannedEpisodesCount ?? 0} téléch. · ${log.bestPlayerLabel || 'Vérifié'}`
                                  : log.status === 'bot_blocked'
                                  ? 'Pause anti-bot'
                                  : 'Indisponible'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-5 space-y-4">
                    <div className="flex items-center gap-2.5">
                      <Bot className="h-5 w-5 text-[#38BDF8]" aria-hidden="true" />
                      <div>
                        <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                          Traitement robot par animé (Deep Scan)
                        </h3>
                        <p className="text-xs text-[#9CA3AF]">
                          Analyse épisode par épisode avec comportement humain pour identifier et mémoriser les meilleurs lecteurs.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="deepscan-anime-select"
                          className="block text-[11px] font-semibold text-[#9CA3AF] uppercase"
                        >
                          Choisir un animé ({filteredDeepScanCatalogOptions.length})
                        </label>
                        <div className="relative">
                          <Search
                            className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[#6B7280]"
                            aria-hidden="true"
                          />
                          <input
                            id="deepscan-anime-filter"
                            type="search"
                            value={deepScanAnimeFilter}
                            onChange={(e) => setDeepScanAnimeFilter(e.target.value)}
                            placeholder="Rechercher un animé…"
                            className="h-8 w-full rounded-lg border border-white/15 bg-[#0B0D12] pl-7 pr-2.5 text-xs text-white placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                          />
                        </div>
                        <select
                          id="deepscan-anime-select"
                          value={deepScanAnimeId}
                          onChange={(e) => {
                            setDeepScanAnimeId(e.target.value);
                            setDeepScanSeason('1');
                          }}
                          className="w-full rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-2 text-xs text-white focus:border-[#F97316] focus:outline-none"
                        >
                          <option value="">-- Sélectionnez un animé --</option>
                          {filteredDeepScanCatalogOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.title} ({opt.year || '202X'}){(opt.seasonsCount || 1) > 1 ? ` · ${opt.seasonsCount} saisons` : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="deepscan-season-select"
                          className="block text-[11px] font-semibold text-[#9CA3AF] uppercase mb-1"
                        >
                          Saison
                        </label>
                        <select
                          id="deepscan-season-select"
                          value={deepScanSeason}
                          onChange={(e) => setDeepScanSeason(e.target.value)}
                          className="w-full rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-2 text-xs text-white focus:border-[#F97316] focus:outline-none"
                        >
                          {(() => {
                            const selectedOpt = dashboard.catalogOptions.find(
                              (o) => o.id === deepScanAnimeId
                            );
                            const seasonList =
                              selectedOpt?.seasons && selectedOpt.seasons.length > 0
                                ? selectedOpt.seasons.map((s) => ({
                                    num: s.seasonNumber,
                                    label: s.label || `Saison ${s.seasonNumber}`,
                                  }))
                                : Array.from(
                                    { length: Math.max(1, selectedOpt?.seasonsCount || 1) },
                                    (_, i) => ({
                                      num: i + 1,
                                      label: `Saison ${i + 1}`,
                                    })
                                  );
                            return seasonList.map((sItem) => (
                              <option key={`ds-s-${sItem.num}`} value={String(sItem.num)}>
                                {sItem.label}
                              </option>
                            ));
                          })()}
                          <option value="all">Toutes les saisons</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-[#9CA3AF] uppercase mb-1">
                          Langue cible
                        </label>
                        <select
                          value={deepScanLang}
                          onChange={(e) => setDeepScanLang(e.target.value as 'VF' | 'VOSTFR')}
                          className="w-full rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-2 text-xs text-white focus:border-[#F97316] focus:outline-none"
                        >
                          <option value="VF">VF (Français)</option>
                          <option value="VOSTFR">VOSTFR (Sous-titré)</option>
                        </select>
                      </div>

                      <div className="flex items-end gap-2 sm:col-span-2">
                        <button
                          type="button"
                          disabled={deepScanRunning || !deepScanAnimeId}
                          onClick={handleRunDeepScan}
                          className="flex-1 inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[#38BDF8] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#7DD3FC] disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${deepScanRunning ? 'animate-spin' : ''}`} />
                          <span>{deepScanRunning ? 'Analyse épisode par épisode…' : 'Lancer le traitement robot (Manuel)'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={!deepScanAnimeId}
                          onClick={handleTriggerBackgroundBotForAnime}
                          className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[#FB923C] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#F97316] disabled:opacity-50"
                          title="Lancer un bot dédié en arrière-plan sur cet animé précis jusqu'à la fin"
                        >
                          <Bot className="h-3.5 w-3.5" />
                          <span>Envoyer un bot en arrière-plan (Continu)</span>
                        </button>
                      </div>
                    </div>

                    {deepScanResult && (
                      <div className="space-y-3.5 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3 text-[#F4F5F7]">
                          <div>
                            <strong className="font-display text-sm text-[#38BDF8]">
                              Rapport d’analyse robot : {deepScanResult.animeTitle}
                            </strong>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                              <span className="inline-flex items-center gap-1 rounded-md bg-white/5 px-2 py-0.5 text-[#9CA3AF]">
                                {deepScanResult.scannedCount} épisodes scannés
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 font-bold text-emerald-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                {deepScanResult.downloadableCount} Téléchargeable(s) (Vert)
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/20 px-2 py-0.5 font-bold text-rose-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                                {deepScanResult.notDownloadableCount} Non téléchargeable(s) (Rouge)
                              </span>
                            </div>
                          </div>
                          <span className="rounded-full bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-400">
                            Analyse terminée
                          </span>
                        </div>

                        {/* Filter Tabs */}
                        <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.06] pb-2">
                          <button
                            type="button"
                            onClick={() => setDeepScanFilter('all')}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                              deepScanFilter === 'all'
                                ? 'bg-white/15 text-white'
                                : 'text-[#9CA3AF] hover:text-white'
                            }`}
                          >
                            Tous ({deepScanResult.episodeResults.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeepScanFilter('downloadable')}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                              deepScanFilter === 'downloadable'
                                ? 'bg-emerald-500 text-[#0B0D12]'
                                : 'text-emerald-400 hover:bg-emerald-500/10'
                            }`}
                          >
                            <span>✓ Téléchargeables ({deepScanResult.downloadableCount})</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeepScanFilter('not_downloadable')}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                              deepScanFilter === 'not_downloadable'
                                ? 'bg-rose-500 text-white'
                                : 'text-rose-400 hover:bg-rose-500/10'
                            }`}
                          >
                            <span>✕ Non téléchargeables ({deepScanResult.notDownloadableCount})</span>
                          </button>
                        </div>

                        {/* Episodes Breakdown List */}
                        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                          {deepScanResult.episodeResults
                            .filter((ep) => {
                              if (deepScanFilter === 'downloadable') return ep.downloadable;
                              if (deepScanFilter === 'not_downloadable') return !ep.downloadable;
                              return true;
                            })
                            .map((ep) => (
                              <div
                                key={ep.episodeNumber}
                                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 border transition ${
                                  ep.downloadable
                                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                                    : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                                }`}
                              >
                                <div className="flex items-center gap-2.5">
                                  <span
                                    className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-extrabold ${
                                      ep.downloadable
                                        ? 'bg-emerald-500/25 text-emerald-300'
                                        : 'bg-rose-500/25 text-rose-300'
                                    }`}
                                  >
                                    {ep.downloadable ? '✓' : '✕'}
                                  </span>
                                  <span className="font-bold tabular-nums text-white">
                                    {ep.seasonNumber && ep.seasonNumber > 1 ? `S${ep.seasonNumber} · ` : ''}
                                    Épisode {ep.episodeNumber}
                                  </span>
                                  <span
                                    className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${
                                      ep.downloadable
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : 'bg-rose-500/20 text-rose-300'
                                    }`}
                                  >
                                    {ep.downloadable ? 'Téléchargeable' : 'Non téléchargeable'}
                                  </span>
                                </div>

                                <div className="text-right">
                                  {ep.downloadable ? (
                                    <div className="space-y-0.5">
                                      <span className="font-semibold text-emerald-300">
                                        {ep.playerLabel} · {ep.quality || '720p'}
                                      </span>
                                      <p className="text-[10px] text-emerald-400/80">
                                        {ep.reason || 'Flux MP4 validé par le robot'}
                                      </p>
                                    </div>
                                  ) : (
                                    <div className="space-y-0.5">
                                      <span className="font-medium text-rose-300">
                                        {ep.reason || 'Lecteur non téléchargeable'}
                                      </span>
                                      {ep.playerLabel && (
                                        <p className="text-[10px] text-rose-400/80">
                                          Lecteur détecté : {ep.playerLabel}
                                        </p>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Suivi des animés, saisons & épisodes analysés */}
                  <div className="rounded-2xl border border-white/[0.08] bg-[#131722] p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <Eye className="h-5 w-5 text-[#4ADE80]" aria-hidden="true" />
                        <div>
                          <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                            Suivi des animés, saisons &amp; épisodes analysés
                          </h3>
                          <p className="text-xs text-[#9CA3AF]">
                            Cliquez sur un animé pour inspecter chaque saison et chaque épisode (Téléchargeable vs Watch only vs Non analysé), le lecteur mémorisé et la source utilisée.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={completingIncomplete}
                          onClick={handleCompleteIncomplete}
                          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {completingIncomplete
                              ? 'Relance…'
                              : `Terminer les inachevés (${dashboard.incompleteCount ?? 0})`}
                          </span>
                        </button>
                        <div className="relative">
                          <Search
                            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]"
                            aria-hidden="true"
                          />
                          <input
                            type="search"
                            value={coverageSearch}
                            onChange={(e) => setCoverageSearch(e.target.value)}
                            placeholder="Filtrer un animé analysé…"
                            className="h-8 w-48 rounded-lg border border-white/15 bg-[#0B0D12] pl-8 pr-2.5 text-xs text-white placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                          />
                        </div>
                        {(
                          [
                            { id: 'all', label: 'Tous' },
                            { id: 'downloadable', label: 'Téléchargeables' },
                            { id: 'watch_only', label: 'Avec Watch only' },
                            { id: 'pending', label: 'À compléter' },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setCoverageFilter(tab.id)}
                            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
                              coverageFilter === tab.id
                                ? 'bg-[#F97316] text-[#0B0D12]'
                                : 'border border-white/10 bg-[#0B0D12] text-[#9CA3AF] hover:text-white'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {(() => {
                      const items = (dashboard.analyzedCoverage || []).filter((item) => {
                        const q = coverageSearch.trim().toLowerCase();
                        if (
                          q &&
                          !item.title.toLowerCase().includes(q) &&
                          !item.animeId.toLowerCase().includes(q)
                        ) {
                          return false;
                        }
                        if (coverageFilter === 'downloadable') return item.downloadableCount > 0;
                        if (coverageFilter === 'watch_only') return item.watchOnlyCount > 0;
                        if (coverageFilter === 'pending') return !item.scanComplete || item.pendingCount > 0;
                        return true;
                      });

                      if (items.length === 0) {
                        return (
                          <div className="rounded-xl border border-white/[0.06] bg-[#0B0D12] p-5 text-center text-xs text-[#9CA3AF]">
                            Aucun animé analysé ne correspond à ce filtre pour le moment.
                          </div>
                        );
                      }

                      return (
                        <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                          {items.map((item) => {
                            const isSelected = selectedCoverageAnimeId === item.animeId;
                            return (
                              <div
                                key={`cov-${item.animeId}`}
                                className={`rounded-xl border transition-colors ${
                                  isSelected
                                    ? 'border-[#F97316]/50 bg-[#0B0D12]'
                                    : 'border-white/[0.07] bg-[#0B0D12]/90 hover:border-white/20'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleInspectCoverageAnime(item.animeId)}
                                  className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-3 text-left"
                                >
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    {isSelected ? (
                                      <ChevronDown className="h-4 w-4 shrink-0 text-[#FB923C]" />
                                    ) : (
                                      <ChevronRight className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
                                    )}
                                    <div className="min-w-0">
                                      <p className="truncate text-xs font-bold text-[#F4F5F7]">
                                        {item.title}{' '}
                                        {item.year ? (
                                          <span className="font-normal text-[#6B7280]">({item.year})</span>
                                        ) : null}
                                      </p>
                                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                                        {item.seasons.map((s) => (
                                          <span
                                            key={`cov-s-${item.animeId}-${s.seasonNumber}`}
                                            className="rounded border border-white/10 bg-[#131722] px-1.5 py-0.5 text-[#D1D5DB] tabular-nums"
                                          >
                                            S{s.seasonNumber}: {s.downloadableCount} DL
                                            {s.watchOnlyCount > 0 ? ` · ${s.watchOnlyCount} WO` : ''}
                                            {s.totalEpisodesCount > 0 ? ` / ${s.totalEpisodesCount}` : ''}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                                    <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-bold text-emerald-300">
                                      {item.downloadableCount} téléch.
                                    </span>
                                    {(item.storedIframesMirrorsCount ?? 0) > 0 && (
                                      <span className="rounded-md bg-sky-500/15 px-2 py-0.5 font-bold text-sky-300">
                                        {item.storedIframesMirrorsCount} iframes
                                      </span>
                                    )}
                                    {item.watchOnlyCount > 0 && (
                                      <span className="rounded-md bg-amber-500/15 px-2 py-0.5 font-bold text-amber-300">
                                        {item.watchOnlyCount} Watch only
                                      </span>
                                    )}
                                    {item.pendingCount > 0 && (
                                      <span className="rounded-md bg-white/5 px-2 py-0.5 text-[#9CA3AF]">
                                        {item.pendingCount} à analyser
                                      </span>
                                    )}
                                    {item.scanComplete && item.watchOnlyCount === 0 && item.downloadableCount > 0 && (
                                      <span className="rounded-md border border-emerald-500/30 px-2 py-0.5 font-semibold text-emerald-300">
                                        Complet
                                      </span>
                                    )}
                                  </div>
                                </button>

                                {isSelected && (
                                  <div className="border-t border-white/[0.08] px-3.5 py-3 space-y-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[11px] text-[#9CA3AF]">
                                        {coverageDetailLoading
                                          ? 'Chargement de toutes les saisons et épisodes…'
                                          : coverageDetail
                                          ? `${coverageDetail.downloadableCount} téléchargeables · ${coverageDetail.watchOnlyCount} watch only · ${coverageDetail.analyzedCount}/${coverageDetail.totalEpisodesCount} analysés`
                                          : ''}
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          disabled={coverageDetailLoading}
                                          onClick={() => handleInspectCoverageAnime(item.animeId, true)}
                                          className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                                        >
                                          <RefreshCw
                                            className={`h-3 w-3 ${coverageDetailLoading ? 'animate-spin' : ''}`}
                                          />
                                          <span>Charger saisons/épisodes live</span>
                                        </button>
                                      </div>
                                    </div>

                                    {!coverageDetailLoading && coverageDetail && (
                                      <div className="space-y-2">
                                        {coverageDetail.seasons.map((season) => {
                                          const seasonOpen = Boolean(expandedCoverageSeasons[season.seasonNumber]);
                                          return (
                                            <div
                                              key={`cov-detail-s-${season.seasonNumber}`}
                                              className="rounded-lg border border-white/[0.06] bg-[#131722]"
                                            >
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setExpandedCoverageSeasons((prev) => ({
                                                    ...prev,
                                                    [season.seasonNumber]: !prev[season.seasonNumber],
                                                  }))
                                                }
                                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs"
                                              >
                                                <span className="font-bold text-[#F4F5F7]">
                                                  {season.label || `Saison ${season.seasonNumber}`}
                                                </span>
                                                <span className="text-[11px] text-[#9CA3AF] tabular-nums">
                                                  <span className="text-emerald-300 font-semibold">
                                                    {season.downloadableCount} DL
                                                  </span>
                                                  {season.watchOnlyCount > 0 && (
                                                    <span className="text-amber-300 font-semibold">
                                                      {' '}
                                                      · {season.watchOnlyCount} Watch only
                                                    </span>
                                                  )}
                                                  {' · '}
                                                  {season.analyzedCount}/{season.totalEpisodesCount} analysés
                                                </span>
                                              </button>

                                              {seasonOpen && (
                                                <div className="border-t border-white/[0.06] p-3 space-y-3">
                                                  {(['VF', 'VOSTFR'] as const).map((epLang) => {
                                                    const epList = season.episodesByLang[epLang] || [];
                                                    if (epList.length === 0) return null;
                                                    return (
                                                      <div key={`cov-lang-${season.seasonNumber}-${epLang}`} className="space-y-1.5">
                                                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#9CA3AF]">
                                                          {epLang} ({epList.length} ép.)
                                                        </p>
                                                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                                                          {epList.map((ep) => (
                                                            <div
                                                              key={`cov-ep-${season.seasonNumber}-${epLang}-${ep.episodeNumber}`}
                                                              className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                                                                ep.status === 'downloadable'
                                                                  ? 'border-emerald-500/25 bg-emerald-500/10'
                                                                  : ep.status === 'watch_only'
                                                                  ? 'border-amber-500/25 bg-amber-500/10'
                                                                  : 'border-white/[0.05] bg-[#0B0D12]'
                                                              }`}
                                                            >
                                                              <div className="min-w-0">
                                                                <span className="font-bold text-[#F4F5F7] tabular-nums">
                                                                  Ép. {String(ep.episodeNumber).padStart(2, '0')}
                                                                </span>
                                                                {ep.playerLabel && (
                                                                  <span className="ml-1.5 truncate text-[10px] text-[#D1D5DB]">
                                                                    · {ep.playerLabel}
                                                                    {ep.source ? ` (${ep.source})` : ''}
                                                                  </span>
                                                                )}
                                                                {ep.watchOnlyHosts && ep.watchOnlyHosts.length > 0 && (
                                                                  <p className="truncate text-[9px] text-amber-300/80">
                                                                    Exclus : {ep.watchOnlyHosts.join(', ')}
                                                                  </p>
                                                                )}
                                                              </div>
                                                              <div className="flex shrink-0 items-center gap-1">
                                                                {(ep.storedIframesCount ?? 0) > 0 && (
                                                                  <span className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300 tabular-nums">
                                                                    {ep.storedIframesCount} iframe{ep.storedIframesCount === 1 ? '' : 's'}
                                                                  </span>
                                                                )}
                                                                <span
                                                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                                                    ep.status === 'downloadable'
                                                                      ? 'bg-emerald-500/20 text-emerald-300'
                                                                      : ep.status === 'watch_only'
                                                                      ? 'bg-amber-500/20 text-amber-300'
                                                                      : 'bg-white/5 text-[#6B7280]'
                                                                  }`}
                                                                >
                                                                  {ep.status === 'downloadable'
                                                                    ? ep.format || 'MP4'
                                                                    : ep.status === 'watch_only'
                                                                    ? 'Watch only'
                                                                    : 'Non analysé'}
                                                                </span>
                                                              </div>
                                                            </div>
                                                          ))}
                                                        </div>
                                                      </div>
                                                    );
                                                  })}
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Base de données Persistante (Render PostgreSQL & Supabase) */}
                  <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#131722] p-5">
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                      <div>
                        <div className="flex items-center gap-2">
                          <Database className="h-4 w-4 text-[#FB923C]" />
                          <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                            Base de données Persistante (Render PostgreSQL &amp; Supabase)
                          </h3>
                        </div>
                        <p className="mt-0.5 text-xs text-[#9CA3AF]">
                          Sauvegarde automatique sur Render via <code className="text-[#FB923C]">DATABASE_URL</code> (PostgreSQL Render natif) et/ou variables d’environnement <code className="text-[#FB923C]">SUPABASE_URL</code> + <code className="text-[#FB923C]">SUPABASE_SERVICE_ROLE_KEY</code> dans Render — aucune ressaisie nécessaire après redémarrage.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {dashboard.supabase?.postgresConnected ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-bold text-emerald-400">
                            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                            PostgreSQL Render Connecté
                          </span>
                        ) : dashboard.supabase?.postgresConfigured ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-400">
                            <AlertCircle className="h-3 w-3" />
                            PostgreSQL Render (Sync…)
                          </span>
                        ) : null}

                        {dashboard.supabase?.configured && dashboard.supabase?.connected ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-bold text-emerald-400">
                            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                            Supabase Connecté
                          </span>
                        ) : dashboard.supabase?.configured ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-400">
                            <AlertCircle className="h-3 w-3" />
                            Supabase (Vérification…)
                          </span>
                        ) : !dashboard.supabase?.postgresConfigured ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-[#9CA3AF]">
                            Stockage local uniquement
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {supabaseFeedback && (
                      <div
                        className={`flex items-center gap-2 rounded-xl p-3 text-xs font-medium ${
                          supabaseFeedback.type === 'success'
                            ? 'border border-emerald-500/20 bg-emerald-500/10 text-emerald-300'
                            : supabaseFeedback.type === 'error'
                            ? 'border border-rose-500/20 bg-rose-500/10 text-rose-300'
                            : 'border border-sky-500/20 bg-sky-500/10 text-sky-300'
                        }`}
                      >
                        {supabaseFeedback.type === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />}
                        {supabaseFeedback.type === 'error' && <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />}
                        <span>{supabaseFeedback.text}</span>
                      </div>
                    )}

                    {/* Stats de synchronisation cloud & Render */}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      <div className="rounded-xl border border-white/[0.06] bg-[#0B0D12] p-2.5">
                        <p className="text-[10px] text-[#9CA3AF]">PostgreSQL Render</p>
                        <p className={`mt-0.5 text-xs font-bold ${dashboard.supabase?.postgresConnected ? 'text-emerald-400' : dashboard.supabase?.postgresConfigured ? 'text-amber-300' : 'text-[#9CA3AF]'}`}>
                          {dashboard.supabase?.postgresConnected
                            ? 'Connecté ✓'
                            : dashboard.supabase?.postgresConfigured
                            ? 'En cours…'
                            : 'Non lié (DATABASE_URL)'}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.06] bg-[#0B0D12] p-2.5">
                        <p className="text-[10px] text-[#9CA3AF]">Flux sauvegardés</p>
                        <p className="mt-0.5 text-sm font-bold text-emerald-400">
                          {dashboard.supabase?.syncedStreamsCount ?? dashboard.memory.downloadableEpisodesCount ?? 0} flux
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.06] bg-[#0B0D12] p-2.5">
                        <p className="text-[10px] text-[#9CA3AF]">Séries indexées</p>
                        <p className="mt-0.5 text-sm font-bold text-[#F4F5F7]">
                          {dashboard.supabase?.syncedSeriesCount ?? dashboard.memory.availableAnimeCount ?? 0} séries
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.06] bg-[#0B0D12] p-2.5">
                        <p className="text-[10px] text-[#9CA3AF]">Dernière synchro</p>
                        <p className="mt-0.5 text-xs font-semibold text-[#F4F5F7] truncate">
                          {dashboard.supabase?.postgresLastSyncAt || dashboard.supabase?.lastSyncAt
                            ? new Date(
                                dashboard.supabase?.postgresLastSyncAt || dashboard.supabase?.lastSyncAt || ''
                              ).toLocaleTimeString('fr-FR', {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })
                            : 'En attente'}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.06] bg-[#0B0D12] p-2.5">
                        <p className="text-[10px] text-[#9CA3AF]">Statut global</p>
                        <p className="mt-0.5 text-xs font-semibold text-[#FB923C] capitalize">
                          {dashboard.supabase?.syncStatus === 'synced' ||
                          dashboard.supabase?.postgresSyncStatus === 'synced'
                            ? 'Synchronisé ✓'
                            : dashboard.supabase?.syncStatus === 'syncing' ||
                              dashboard.supabase?.postgresSyncStatus === 'syncing'
                            ? 'En cours…'
                            : dashboard.supabase?.syncStatus === 'error' ||
                              dashboard.supabase?.postgresSyncStatus === 'error'
                            ? 'Erreur'
                            : 'Prêt'}
                        </p>
                      </div>
                    </div>

                    {/* Configuration Supabase */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase text-[#9CA3AF] mb-1">
                          URL du projet Supabase
                        </label>
                        <input
                          type="text"
                          value={supabaseUrlInput}
                          onChange={(e) => setSupabaseUrlInput(e.target.value)}
                          placeholder="https://votre-projet.supabase.co"
                          className="h-9 w-full rounded-lg border border-white/15 bg-[#0B0D12] px-3 text-xs text-white placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold uppercase text-[#9CA3AF] mb-1">
                          Clé API Supabase (anon ou service_role)
                        </label>
                        <input
                          type="password"
                          value={supabaseKeyInput}
                          onChange={(e) => setSupabaseKeyInput(e.target.value)}
                          placeholder={dashboard.supabase?.hasKey ? '•••••••••••••••• (enregistrée)' : 'eyJhbGciOi...'}
                          className="h-9 w-full rounded-lg border border-white/15 bg-[#0B0D12] px-3 text-xs text-white placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={supabaseTesting || !supabaseUrlInput}
                          onClick={handleTestSupabase}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-1.5 text-xs font-bold text-white hover:border-[#F97316] disabled:opacity-40"
                        >
                          <Database className="h-3.5 w-3.5 text-[#F97316]" />
                          <span>{supabaseTesting ? 'Test en cours…' : 'Enregistrer & Tester'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={supabaseSyncing || !dashboard.supabase?.configured}
                          onClick={handleSyncSupabase}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#F97316] px-3 py-1.5 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-40"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${supabaseSyncing ? 'animate-spin' : ''}`} />
                          <span>{supabaseSyncing ? 'Synchronisation…' : 'Synchroniser maintenant'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowSqlSetup(!showSqlSetup)}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          <span>{showSqlSetup ? 'Masquer le SQL' : 'Script SQL Supabase'}</span>
                        </button>
                      </div>

                      {/* Export / Import boutons de secours */}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleExportBackup}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/15 bg-[#0B0D12] px-2.5 py-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white"
                          title="Télécharger une copie de sauvegarde JSON complète de vos flux"
                        >
                          <Download className="h-3.5 w-3.5 text-emerald-400" />
                          <span>Export JSON</span>
                        </button>

                        <label
                          className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg border border-white/15 bg-[#0B0D12] px-2.5 py-1.5 text-xs font-semibold text-[#9CA3AF] hover:text-white ${
                            importingBackup ? 'opacity-50' : ''
                          }`}
                          title="Restaurer un fichier de sauvegarde JSON"
                        >
                          <Upload className="h-3.5 w-3.5 text-sky-400" />
                          <span>{importingBackup ? 'Import…' : 'Restaurer JSON'}</span>
                          <input
                            type="file"
                            accept=".json,application/json"
                            onChange={handleImportBackup}
                            disabled={importingBackup}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    {showSqlSetup && (
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-bold text-[#F4F5F7]">
                            Script d'initialisation de la table Supabase :
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(
                                `CREATE TABLE IF NOT EXISTS streamapp_state (\n  key TEXT PRIMARY KEY,\n  payload JSONB NOT NULL,\n  updated_at TIMESTAMPTZ DEFAULT NOW()\n);\n\nALTER TABLE streamapp_state ENABLE ROW LEVEL SECURITY;\nDROP POLICY IF EXISTS "Accès global streamapp" ON streamapp_state;\nCREATE POLICY "Accès global streamapp" ON streamapp_state FOR ALL USING (true) WITH CHECK (true);`
                              );
                              setSqlCopied(true);
                              setTimeout(() => setSqlCopied(false), 2000);
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
                          >
                            <Copy className="h-3 w-3" />
                            <span>{sqlCopied ? 'Copié !' : 'Copier le code'}</span>
                          </button>
                        </div>
                        <pre className="overflow-x-auto rounded-lg bg-black/50 p-2.5 text-[11px] font-mono text-[#4ADE80]">
{`CREATE TABLE IF NOT EXISTS streamapp_state (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE streamapp_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Accès global streamapp" ON streamapp_state;
CREATE POLICY "Accès global streamapp" ON streamapp_state FOR ALL USING (true) WITH CHECK (true);`}
                        </pre>
                        <p className="text-[11px] text-[#9CA3AF]">
                          👉 Rendez-vous sur votre tableau de bord Supabase, cliquez sur <strong>SQL Editor</strong>, collez ce texte et cliquez sur <strong>Run</strong>. Votre table est prête !
                        </p>
                      </div>
                    )}
                  </div>

                  <form
                    onSubmit={handleSaveAdConfig}
                    className="grid grid-cols-1 gap-4 rounded-2xl border border-white/[0.08] bg-[#131722] p-5 sm:grid-cols-2"
                  >
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center sm:col-span-2">
                      <div>
                        <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                          Configuration de l’écran publicitaire (0 s ou 15–30 s)
                        </h3>
                        <p className="mt-0.5 text-xs text-[#9CA3AF]">
                          Affiché avant le lancement d’un épisode ou d’un téléchargement (enregistré automatiquement dans la base).
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={adSaving}
                        onClick={() => {
                          const next = !adEnabled;
                          setAdEnabled(next);
                          void saveAdConfigPayload({ enabled: next });
                        }}
                        className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition disabled:opacity-50 ${
                          adEnabled
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : 'border-white/15 bg-white/5 text-[#9CA3AF]'
                        }`}
                      >
                        <span className={`h-2.5 w-2.5 rounded-full ${adEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-gray-500'}`} />
                        <span>{adEnabled ? 'Publicités Activées ✓' : 'Publicités Désactivées (Dev)'}</span>
                      </button>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[#D1D5DB]">
                        Durée du compte à rebours
                      </label>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {[0, 15, 20, 30].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            disabled={adSaving}
                            onClick={() => {
                              setAdDuration(sec);
                              void saveAdConfigPayload({ durationSeconds: sec });
                            }}
                            className={`min-h-[38px] rounded-lg px-4 py-1.5 text-xs font-bold tabular-nums disabled:opacity-50 ${
                              adDuration === sec
                                ? 'bg-[#F97316] text-[#0B0D12]'
                                : 'border border-white/10 bg-[#0B0D12] text-[#D1D5DB]'
                            }`}
                          >
                            {sec} s
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="adm-ad-sponsor"
                        className="block text-xs font-semibold text-[#D1D5DB]"
                      >
                        Nom du sponsor
                      </label>
                      <input
                        id="adm-ad-sponsor"
                        type="text"
                        value={adSponsor}
                        onChange={(e) => setAdSponsor(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor="adm-ad-headline"
                        className="block text-xs font-semibold text-[#D1D5DB]"
                      >
                        Message sponsor
                      </label>
                      <input
                        id="adm-ad-headline"
                        type="text"
                        value={adHeadline}
                        onChange={(e) => setAdHeadline(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="adm-ad-cta"
                        className="block text-xs font-semibold text-[#D1D5DB]"
                      >
                        Bouton sponsor
                      </label>
                      <input
                        id="adm-ad-cta"
                        type="text"
                        value={adCta}
                        onChange={(e) => setAdCta(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="adm-ad-url"
                        className="block text-xs font-semibold text-[#D1D5DB]"
                      >
                        Lien sponsor (https://)
                      </label>
                      <input
                        id="adm-ad-url"
                        type="url"
                        value={adUrl}
                        onChange={(e) => setAdUrl(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                      />
                    </div>

                    <div className="flex justify-end sm:col-span-2">
                      <button
                        type="submit"
                        disabled={adSaving}
                        className="min-h-[42px] rounded-lg bg-[#F97316] px-5 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
                      >
                        {adSaving ? 'Enregistrement…' : 'Enregistrer la pub'}
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
