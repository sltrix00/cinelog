import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw } from 'lucide-react';
import type { AddWatchPayload } from './components/AddWatchModal';
import { Header } from './components/Header';
import { JournalSection } from './components/JournalSection';
import { LandingPage } from './components/LandingPage';
import type { LegalTab } from './components/LegalModal';
import { SectionDotNav } from './components/SectionDotNav';
import { Tier1KpiSection } from './components/Tier1KpiSection';

const AddWatchModal = lazy(() =>
  import('./components/AddWatchModal').then((m) => ({ default: m.AddWatchModal }))
);
const AuthModal = lazy(() =>
  import('./components/AuthModal').then((m) => ({ default: m.AuthModal }))
);
const DuplicateCleanupModal = lazy(() =>
  import('./components/DuplicateCleanupModal').then((m) => ({ default: m.DuplicateCleanupModal }))
);
const LegalModal = lazy(() =>
  import('./components/LegalModal').then((m) => ({ default: m.LegalModal }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const Tier2DynamicsSection = lazy(() =>
  import('./components/Tier2DynamicsSection').then((m) => ({ default: m.Tier2DynamicsSection }))
);
const Tier3RhythmSection = lazy(() =>
  import('./components/Tier3RhythmSection').then((m) => ({ default: m.Tier3RhythmSection }))
);
const Tier4DeepAnalyticsSection = lazy(() =>
  import('./components/Tier4DeepAnalyticsSection').then((m) => ({
    default: m.Tier4DeepAnalyticsSection,
  }))
);
import {
  computeActivityHeatmap,
  computeCumulativeComparison365,
  computeDayOfWeekDistribution,
  computeMonthlyByYear,
  computeRatingsAnalytics,
  computeReleaseEras,
  computeRuntimeAnalytics,
  computeTasteAccents,
  computeTier1KPIs,
  computeTimeOfDayDistribution,
  computeViewingIndexTrajectory,
  DEFAULT_REFERENCE_DATE,
  extractAvailableYears,
  extractJournalYears,
  getDaysInYear,
  getReferenceDateForToday,
  resolveComparisonYears,
} from './lib/analytics';
import {
  clearPendingSignupNickname,
  parseAuthCallbackError,
  peekPendingSignupNickname,
  resolveAuthSyncAction,
} from './lib/authHelpers';
import { DEMO_ENTRIES, SIM_DAY_OF_YEAR, SIM_YEAR } from './lib/demoData';
import { exportWatchEntriesAsCsv, exportWatchEntriesAsJson } from './lib/exportData';
import { formatDashboardSubtitle, resolveProfileNickname } from './lib/headerHelpers';
import {
  applyThemeToDocument,
  loadUserSettings,
  sanitizeUserSettings,
  saveUserSettings,
  type UserSettings,
} from './lib/settings';
import {
  hasPendingAuthSessionHint,
  isSupabaseConfigured,
  loadSupabase,
} from './lib/supabaseConfig';
import type {
  ApplyImportPlanResult,
  ImportCommitPlan,
  MovieRecord,
  ReenrichSummary,
  TmdbBatchStats,
  WatchEntry,
  YearFilter,
} from './types/cinelog';

function DashboardSkeleton() {
  return (
    <div className="dashboard-shell py-8 space-y-8 animate-pulse">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-36 rounded-2xl bg-card border border-line" />
        ))}
      </div>
      <div className="h-32 rounded-2xl bg-card border border-line" />
      <div className="h-96 rounded-2xl bg-card border border-line" />
    </div>
  );
}

export function App() {
  const [selectedYear, setSelectedYear] = useState<YearFilter>(SIM_YEAR);
  const [entries, setEntries] = useState<WatchEntry[]>(DEMO_ENTRIES);
  const [isDemoMode, setIsDemoMode] = useState(true);
  const [demoWasModified, setDemoWasModified] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userNickname, setUserNickname] = useState<string | null>(null);
  const [userTimezone, setUserTimezone] = useState<string | null>(null);
  const [shouldInitAuth, setShouldInitAuth] = useState(
    () => isSupabaseConfigured && hasPendingAuthSessionHint()
  );
  const [authChecked, setAuthChecked] = useState(
    () => !(isSupabaseConfigured && hasPendingAuthSessionHint())
  );
  const [showDemoDashboard, setShowDemoDashboard] = useState(false);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addModalInitialTab, setAddModalInitialTab] = useState<'manual' | 'import'>('manual');
  const [editingEntry, setEditingEntry] = useState<WatchEntry | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [duplicateCleanupOpen, setDuplicateCleanupOpen] = useState(false);
  const [userSettings, setUserSettings] = useState<UserSettings>(() => loadUserSettings());
  const [authModalInitialMode, setAuthModalInitialMode] = useState<'login' | 'register'>('login');
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [authNotice, setAuthNotice] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [legalTab, setLegalTab] = useState<LegalTab | null>(() => {
    if (typeof window === 'undefined') return null;
    if (window.location.hash === '#privacy') return 'privacy';
    if (window.location.hash === '#terms') return 'terms';
    return null;
  });
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const initialHadAuthCodeRef = useRef(
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('code')
  );
  const handledInitialCodeRef = useRef(false);
  const passwordRecoveryTriggeredRef = useRef(false);
  const activeUserIdRef = useRef<string | null>(null);
  const hasLoadedCloudRef = useRef(false);
  const userChangedYearRef = useRef(false);
  const userTimezoneRef = useRef<string | null>(null);
  const [reenriching, setReenriching] = useState(false);
  const [reenrichProgress, setReenrichProgress] = useState<{ done: number; total: number } | null>(null);
  const [reenrichReport, setReenrichReport] = useState<ReenrichSummary | null>(null);

  const showToast = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ msg, type });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const loadUserProfile = useCallback(
    async (user: {
      id: string;
      email?: string | null;
      user_metadata?: Record<string, unknown> | null;
    }) => {
      activeUserIdRef.current = user.id;
      try {
        const { fetchUserProfile } = await loadSupabase();
        const profile = await fetchUserProfile(user.id);
        if (activeUserIdRef.current !== user.id) return;

        const tz =
          typeof profile?.timezone === 'string' && profile.timezone.trim()
            ? profile.timezone.trim()
            : null;
        userTimezoneRef.current = tz;
        setUserTimezone(tz);

        if (
          profile?.preferences &&
          typeof profile.preferences === 'object' &&
          !Array.isArray(profile.preferences) &&
          Object.keys(profile.preferences).length > 0
        ) {
          const syncedSettings = sanitizeUserSettings(profile.preferences);
          setUserSettings(syncedSettings);
          saveUserSettings(syncedSettings);
        }

        const existingNickname = resolveProfileNickname(profile, user.user_metadata);
        if (existingNickname) {
          clearPendingSignupNickname();
          setUserNickname(existingNickname);
          return;
        }

        const pendingNickname = peekPendingSignupNickname(user.email);
        if (pendingNickname) {
          try {
            const { updateUserNickname } = await import('./lib/profileService');
            const saved = await updateUserNickname(pendingNickname);
            clearPendingSignupNickname();
            if (activeUserIdRef.current !== user.id) return;
            setUserNickname(saved);
            return;
          } catch (err) {
            clearPendingSignupNickname();
            if (activeUserIdRef.current !== user.id) return;
            setUserNickname(null);
            if (err instanceof Error && err.message) {
              showToast(err.message, 'error');
            }
            return;
          }
        }

        setUserNickname(null);
      } catch {
        if (activeUserIdRef.current !== user.id) return;
        setUserNickname(resolveProfileNickname(null, user.user_metadata));
      }
    },
    [showToast]
  );

  const loadCloudEntries = useCallback(
    async (options?: { showSkeleton?: boolean }) => {
      const shouldShowSkeleton = options?.showSkeleton ?? false;
      if (shouldShowSkeleton) {
        setLoadingCloud(true);
      }
      try {
        const { fetchWatchEntries } = await loadSupabase();
        const cloudRows = await fetchWatchEntries();
        setEntries(cloudRows);
        setIsDemoMode(false);
        hasLoadedCloudRef.current = true;
        if (!userChangedYearRef.current) {
          const refYr = getReferenceDateForToday(userTimezoneRef.current).year;
          const rowYears = cloudRows
            .map((r) => Number.parseInt(r.watched_date.slice(0, 4), 10))
            .filter((y) => Number.isInteger(y) && y >= 1888 && y <= 2100);
          const defaultCloudYear = rowYears.includes(refYr)
            ? refYr
            : rowYears.length > 0
              ? Math.max(...rowYears)
              : refYr;
          setSelectedYear(defaultCloudYear);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Ошибка загрузки данных из Supabase.', 'error');
      } finally {
        if (shouldShowSkeleton) {
          setLoadingCloud(false);
        }
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!isSupabaseConfigured || shouldInitAuth) return;
    const onStorage = (event: StorageEvent) => {
      if (!event.key || /^sb-.*-auth-token/.test(event.key)) {
        setShouldInitAuth(true);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [shouldInitAuth]);

  useEffect(() => {
    if (!isSupabaseConfigured || !shouldInitAuth) return;

    let active = true;
    let unsubscribe: (() => void) | null = null;
    const hadAuthCode =
      initialHadAuthCodeRef.current || new URLSearchParams(window.location.search).has('code');
    initialHadAuthCodeRef.current = hadAuthCode;

    const cleanAuthCodeFromUrl = () => {
      const url = new URL(window.location.href);
      if (url.searchParams.has('code')) {
        url.searchParams.delete('code');
        window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
      }
    };

    const callbackError = parseAuthCallbackError(window.location);
    if (callbackError) {
      handledInitialCodeRef.current = true;
      showToast(callbackError, 'error');
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    const syncAuthUser = (
      user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> | null } | null,
      event?: string
    ) => {
      setUserEmail(user?.email ?? null);
      const action = resolveAuthSyncAction(activeUserIdRef.current, user?.id ?? null, event);

      if (action === 'password_recovery') {
        passwordRecoveryTriggeredRef.current = true;
        setIsPasswordRecovery(true);
        setAuthModalOpen(true);
        return;
      }

      if (action === 'ignore') {
        return;
      }

      if (action === 'refresh_profile' && user) {
        void loadUserProfile(user);
        return;
      }

      if (action === 'load_user' && user) {
        activeUserIdRef.current = user.id;
        void loadCloudEntries({ showSkeleton: !hasLoadedCloudRef.current });
        void loadUserProfile(user);
        return;
      }

      activeUserIdRef.current = null;
      hasLoadedCloudRef.current = false;
      userChangedYearRef.current = false;
      userTimezoneRef.current = null;
      setLoadingCloud(false);
      setUserNickname(null);
      setUserTimezone(null);
      setIsPasswordRecovery(false);
      setIsDemoMode(true);
      setShowDemoDashboard(false);
      setEntries(DEMO_ENTRIES);
      setSelectedYear(SIM_YEAR);
      setDemoWasModified(false);
      setReenrichReport(null);
      setReenrichProgress(null);
      setReenriching(false);
    };

    void loadSupabase()
      .then(async ({ getVerifiedUser, onAuthChanged }) => {
        if (!active) return;
        const unsub = onAuthChanged((user, event) => {
          syncAuthUser(user, event);
        });
        unsubscribe = unsub;

        const user = await getVerifiedUser();
        if (!active) return;
        if (user) {
          syncAuthUser(user);
          if (
            hadAuthCode &&
            !handledInitialCodeRef.current &&
            !callbackError &&
            !passwordRecoveryTriggeredRef.current
          ) {
            handledInitialCodeRef.current = true;
            cleanAuthCodeFromUrl();
            showToast('Почта подтверждена! Вы вошли в аккаунт.');
          }
        } else if (hadAuthCode && !handledInitialCodeRef.current && !callbackError) {
          handledInitialCodeRef.current = true;
          cleanAuthCodeFromUrl();
          setAuthNotice({
            type: 'success',
            text: 'Email подтверждён! Чтобы завершить вход в этом браузере, войдите по email и паролю.',
          });
          setAuthModalInitialMode('login');
          setAuthModalOpen(true);
        }
      })
      .finally(() => {
        if (active) setAuthChecked(true);
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [shouldInitAuth, loadCloudEntries, loadUserProfile, showToast]);

  useEffect(() => {
    const syncLegalFromHash = () => {
      if (window.location.hash === '#privacy') setLegalTab('privacy');
      else if (window.location.hash === '#terms') setLegalTab('terms');
    };
    window.addEventListener('hashchange', syncLegalFromHash);
    return () => window.removeEventListener('hashchange', syncLegalFromHash);
  }, []);

  const openLegalModal = useCallback((tab: LegalTab) => {
    setLegalTab(tab);
    if (typeof window !== 'undefined' && window.location.hash !== `#${tab}`) {
      window.history.replaceState(
        {},
        document.title,
        `${window.location.pathname}${window.location.search}#${tab}`
      );
    }
  }, []);

  const closeLegalModal = useCallback(() => {
    setLegalTab(null);
    if (
      typeof window !== 'undefined' &&
      (window.location.hash === '#privacy' || window.location.hash === '#terms')
    ) {
      window.history.replaceState(
        {},
        document.title,
        `${window.location.pathname}${window.location.search}`
      );
    }
  }, []);

  const availableYears = useMemo(
    () => extractAvailableYears(entries, [2024, 2025, 2026, new Date().getFullYear()]),
    [entries]
  );
  const journalYears = useMemo(() => {
    const years = extractJournalYears(entries, availableYears);
    if (selectedYear !== 'all' && !years.includes(selectedYear)) {
      return [...years, selectedYear].sort((a, b) => a - b);
    }
    return years;
  }, [entries, availableYears, selectedYear]);
  const comparisonYears = useMemo(
    () => resolveComparisonYears(entries, selectedYear, availableYears),
    [entries, selectedYear, availableYears]
  );

  const refDate = useMemo(
    () => (isDemoMode ? DEFAULT_REFERENCE_DATE : getReferenceDateForToday(userTimezone)),
    [isDemoMode, userTimezone]
  );

  // Pure analytics calculations (Tier 1 -> Tier 4)
  const kpis = useMemo(
    () => computeTier1KPIs(entries, selectedYear, refDate),
    [entries, selectedYear, refDate]
  );
  const cumulativeData = useMemo(
    () => computeCumulativeComparison365(entries, journalYears),
    [entries, journalYears]
  );
  const indexTrajectory = useMemo(
    () => computeViewingIndexTrajectory(entries, selectedYear, refDate),
    [entries, selectedYear, refDate]
  );
  const monthlyData = useMemo(
    () => computeMonthlyByYear(entries, journalYears),
    [entries, journalYears]
  );
  const dayOfWeek = useMemo(
    () => computeDayOfWeekDistribution(entries, selectedYear),
    [entries, selectedYear]
  );
  const timeOfDay = useMemo(
    () => computeTimeOfDayDistribution(entries, selectedYear),
    [entries, selectedYear]
  );
  const heatmap = useMemo(
    () => computeActivityHeatmap(entries, selectedYear, refDate),
    [entries, selectedYear, refDate]
  );
  const ratings = useMemo(() => computeRatingsAnalytics(entries, selectedYear), [entries, selectedYear]);
  const releaseEras = useMemo(() => computeReleaseEras(entries, selectedYear), [entries, selectedYear]);
  const runtime = useMemo(() => computeRuntimeAnalytics(entries, selectedYear), [entries, selectedYear]);
  const tasteDirectors = useMemo(
    () => computeTasteAccents(entries, selectedYear, 'directors'),
    [entries, selectedYear]
  );
  const tasteCountries = useMemo(
    () => computeTasteAccents(entries, selectedYear, 'countries'),
    [entries, selectedYear]
  );
  const tasteGenres = useMemo(
    () => computeTasteAccents(entries, selectedYear, 'genres'),
    [entries, selectedYear]
  );

  const { pendingEnrichMovieIds, unmatchedMovieCount } = useMemo(() => {
    if (isDemoMode || !isSupabaseConfigured || !userEmail) {
      return { pendingEnrichMovieIds: [] as string[], unmatchedMovieCount: 0 };
    }
    const unmatched = new Set<string>();
    const needsRefresh = new Set<string>();
    for (const entry of entries) {
      if (!entry.movie_id) continue;
      if (entry.tmdb_id === null) {
        unmatched.add(entry.movie_id);
      } else if (entry.original_title === null) {
        needsRefresh.add(entry.movie_id);
      }
    }
    return {
      pendingEnrichMovieIds: [...unmatched, ...needsRefresh],
      unmatchedMovieCount: unmatched.size,
    };
  }, [entries, isDemoMode, userEmail]);

  const handleSaveWatch = async (payload: AddWatchPayload) => {
    const yr = Number.parseInt(payload.watchedDate.slice(0, 4), 10);
    const isValidYear = Number.isInteger(yr) && yr >= 1888 && yr <= 2100;

    if (editingEntry) {
      if (!isDemoMode && isSupabaseConfigured && userEmail) {
        const { updateWatchLogById } = await loadSupabase();
        const updated = await updateWatchLogById(editingEntry.id, editingEntry, payload);
        setEntries((prev) => prev.map((e) => (e.id === editingEntry.id ? updated : e)));
        if (isValidYear && selectedYear !== 'all') {
          setSelectedYear(yr);
        }
        showToast(
          `«${updated.title}» (${updated.rating !== null ? `${updated.rating.toFixed(1)}★` : 'без оценки'}${
            updated.is_rewatch ? ' · ↺ пересмотр' : ''
          }) обновлён в Supabase!`
        );
        return;
      }

      const updatedLocal: WatchEntry = {
        ...editingEntry,
        tmdb_id: payload.tmdbId,
        title: payload.title,
        release_year: payload.releaseYear,
        watched_date: payload.watchedDate,
        watched_time: payload.watchedTime,
        rating: payload.rating,
        is_rewatch: payload.isRewatch,
        runtime_minutes: payload.runtimeMinutes,
        runtime_override_minutes: null,
        genres: payload.genres,
        directors: payload.directors,
        countries: payload.countries,
      };
      setEntries((prev) => prev.map((e) => (e.id === editingEntry.id ? updatedLocal : e)));
      setDemoWasModified(true);
      if (isValidYear && selectedYear !== 'all') {
        setSelectedYear(yr);
      }
      showToast(
        `«${payload.title}» (${payload.rating !== null ? `${payload.rating.toFixed(1)}★` : 'без оценки'}${
          payload.isRewatch ? ' · ↺ пересмотр' : ''
        }) обновлён!`
      );
      return;
    }

    if (!isDemoMode && isSupabaseConfigured && userEmail) {
      const { insertManualWatchLog } = await loadSupabase();
      const saved = await insertManualWatchLog(payload);
      setEntries((prev) => [saved, ...prev]);
      if (isValidYear && selectedYear !== 'all') {
        setSelectedYear(yr);
      }
      showToast(
        `«${saved.title}» (${saved.rating !== null ? `${saved.rating.toFixed(1)}★` : 'без оценки'}${
          saved.is_rewatch ? ' · ↺ пересмотр' : ''
        }) сохранён в Supabase!`
      );
      return;
    }

    // Demo Mode in-memory add
    const demoUid =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : String(Date.now());
    const newEntry: WatchEntry = {
      id: `demo-added-${demoUid}`,
      movie_id: `demo-custom-${demoUid}`,
      tmdb_id: payload.tmdbId,
      imdb_id: null,
      title: payload.title,
      original_title: null,
      release_year: payload.releaseYear,
      watched_date: payload.watchedDate,
      watched_time: payload.watchedTime,
      rating: payload.rating,
      is_rewatch: payload.isRewatch,
      source: 'manual',
      runtime_minutes: payload.runtimeMinutes,
      runtime_override_minutes: null,
      genres: payload.genres,
      directors: payload.directors,
      countries: payload.countries,
      poster_url: null,
      import_key: null,
      created_at: new Date().toISOString(),
      unique_key: payload.isRewatch ? payload.title : `${payload.title}__new_${demoUid}`,
    };

    setEntries((prev) => [newEntry, ...prev]);
    setDemoWasModified(true);
    if (isValidYear && selectedYear !== 'all') {
      setSelectedYear(yr);
    }
    showToast(
      `«${payload.title}» (${payload.rating !== null ? `${payload.rating.toFixed(1)}★` : 'без оценки'}${
        payload.isRewatch ? ' · ↺ пересмотр' : ''
      }) добавлен!`
    );
  };

  const handleApplyImportPlan = async (
    plan: ImportCommitPlan,
    moviesById: Map<string, MovieRecord>,
    options?: {
      replaceDemo?: boolean;
      tmdbStats?: TmdbBatchStats;
      onProgress?: (done: number, total: number) => void;
    }
  ): Promise<ApplyImportPlanResult> => {
    if (!isDemoMode && isSupabaseConfigured && userEmail) {
      const { applyImportPlanToSupabase } = await loadSupabase();
      const result = await applyImportPlanToSupabase(plan, options?.onProgress);
      await loadCloudEntries();
      const stats = options?.tmdbStats;
      if (stats && (!stats.tmdbConfigured || stats.errorCode)) {
        showToast(
          `Применено: +${result.inserted}, обновлено ${result.updated}, удалено ${result.deleted}, но TMDB недоступен: ${
            stats.errorMessage ?? stats.errorCode ?? 'проверьте токен TMDB'
          }`,
          'error'
        );
      } else {
        showToast(
          `Готово: добавлено ${result.inserted}, обновлено ${result.updated}${
            result.deleted > 0 ? `, удалено дублей ${result.deleted}` : ''
          }.`
        );
      }
      return result;
    }

    const replaceDemo = Boolean(options?.replaceDemo);
    const { applyImportPlanLocally } = await import('./lib/importReconciler');
    const nextEntries = applyImportPlanLocally(entries, plan, moviesById, replaceDemo);
    setEntries(nextEntries);
    setDemoWasModified(true);

    if (replaceDemo && plan.inserts.length > 0) {
      const latestYear = plan.inserts
        .map((ins) => Number.parseInt(ins.watched_date.slice(0, 4), 10))
        .find((y) => Number.isInteger(y) && y >= 1888 && y <= 2100);
      if (latestYear && selectedYear !== 'all') setSelectedYear(latestYear);
    }

    const localResult: ApplyImportPlanResult = {
      inserted: plan.inserts.length,
      updated: plan.updates.length,
      deleted: plan.deletes.length,
    };
    showToast(
      `Готово: добавлено ${localResult.inserted}, обновлено ${localResult.updated}${
        localResult.deleted > 0 ? `, удалено дублей ${localResult.deleted}` : ''
      }.`
    );
    return localResult;
  };

  const handleDeleteEntry = async (id: string) => {
    if (!isDemoMode && isSupabaseConfigured && userEmail) {
      try {
        const { deleteWatchLogById } = await loadSupabase();
        await deleteWatchLogById(id);
        setEntries((prev) => prev.filter((e) => e.id !== id));
        showToast('Запись удалена.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Ошибка удаления.', 'error');
      }
      return;
    }

    setEntries((prev) => prev.filter((e) => e.id !== id));
    setDemoWasModified(true);
    showToast('Запись удалена из демо-журнала.');
  };

  const handleDeleteSelectedEntries = async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);

    if (!isDemoMode && isSupabaseConfigured && userEmail) {
      try {
        const { deleteWatchLogsByIds } = await loadSupabase();
        const deletedCount = await deleteWatchLogsByIds(ids);
        setEntries((prev) => prev.filter((e) => !idSet.has(e.id)));
        showToast(`Удалено записей: ${deletedCount}.`);
      } catch (err) {
        const partialIds =
          err &&
          typeof err === 'object' &&
          'deletedIds' in err &&
          Array.isArray(err.deletedIds)
            ? (err.deletedIds as string[])
            : [];
        if (partialIds.length > 0) {
          const partialSet = new Set(partialIds);
          setEntries((prev) => prev.filter((e) => !partialSet.has(e.id)));
          void loadCloudEntries();
        }
        const msg = err instanceof Error ? err.message : 'Ошибка удаления выбранных записей.';
        showToast(msg, 'error');
        throw err;
      }
      return;
    }

    setEntries((prev) => prev.filter((e) => !idSet.has(e.id)));
    setDemoWasModified(true);
    showToast(`Удалено записей из демо-журнала: ${ids.length}.`);
  };

  const handleDeleteAllEntries = async () => {
    if (!isDemoMode && isSupabaseConfigured && userEmail) {
      try {
        const { deleteAllWatchLogs } = await loadSupabase();
        await deleteAllWatchLogs();
        setEntries([]);
        showToast('Весь журнал просмотров удалён.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Ошибка очистки журнала.';
        showToast(msg, 'error');
        throw err;
      }
      return;
    }

    setEntries([]);
    setDemoWasModified(true);
    showToast('Демо-журнал полностью очищен.');
  };

  const handleReenrichMovies = async () => {
    if (reenriching || pendingEnrichMovieIds.length === 0) return;
    setReenriching(true);
    setReenrichProgress({ done: 0, total: pendingEnrichMovieIds.length });
    setReenrichReport(null);

    try {
      const { reenrichUserMovies } = await loadSupabase();
      const report = await reenrichUserMovies(pendingEnrichMovieIds, (done, total) => {
        setReenrichProgress({ done, total });
      });
      await loadCloudEntries();
      setReenrichReport(report);

      if (!report.tmdbConfigured || report.errorCode === 'TMDB_AUTH_ERROR') {
        showToast(report.errorMessage ?? 'TMDB не настроен или вернул ошибку авторизации.', 'error');
      } else {
        const enrichedTotal = report.matchedCount + report.mergedCount + report.refreshedCount;
        showToast(
          `TMDB обработал ${report.totalProcessed}: обновлено ${enrichedTotal}, не найдено ${report.unmatchedCount}.`
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Ошибка дообогащения фильмов через TMDB.', 'error');
    } finally {
      setReenriching(false);
      setReenrichProgress(null);
    }
  };

  const handleUpdateSettings = useCallback(
    (next: UserSettings) => {
      setUserSettings(next);
      saveUserSettings(next);
      applyThemeToDocument(next.theme, next.accent);
      if (!isDemoMode && isSupabaseConfigured && userEmail) {
        void import('./lib/profileService')
          .then((m) => m.updateUserPreferences(next))
          .catch(() => undefined);
      }
    },
    [isDemoMode, userEmail]
  );

  const handleSignOut = useCallback(async () => {
    try {
      const { signOutAccount } = await loadSupabase();
      await signOutAccount();
      showToast('Вы вышли из аккаунта.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Не удалось выйти из аккаунта.', 'error');
    }
  }, [showToast]);

  const handleResetDemo = () => {
    setIsDemoMode(true);
    setEntries(DEMO_ENTRIES);
    setDemoWasModified(false);
    setSelectedYear(SIM_YEAR);
    showToast('Демо-данные 2024–2026 восстановлены.');
  };

  const archiveSpan =
    availableYears.length > 1
      ? `${availableYears[0]}–${availableYears[availableYears.length - 1]}`
      : String(availableYears[0] ?? SIM_YEAR);

  const statusBadgeText =
    isDemoMode && selectedYear === SIM_YEAR
      ? `20 ноя ${SIM_YEAR} · День ${SIM_DAY_OF_YEAR} / ${getDaysInYear(SIM_YEAR)}`
      : selectedYear === 'all'
        ? `Архив ${archiveSpan} · ${entries.length} записей`
        : selectedYear === refDate.year
          ? `День ${refDate.dayOfYear} / ${getDaysInYear(refDate.year)}`
          : `Архив ${selectedYear} года · ${getDaysInYear(selectedYear)} / ${getDaysInYear(selectedYear)} дней`;

  const openAuthModal = useCallback((mode: 'login' | 'register' = 'login') => {
    if (isSupabaseConfigured) {
      setShouldInitAuth(true);
    }
    setAuthModalInitialMode(mode);
    setAuthModalOpen(true);
  }, []);

  const openDemoDashboard = useCallback(() => {
    setShowDemoDashboard(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const showLanding = authChecked && !userEmail && !showDemoDashboard;

  useEffect(() => {
    if (showLanding) {
      applyThemeToDocument('obsidian', 'theme');
    } else if (authChecked) {
      applyThemeToDocument(userSettings.theme, userSettings.accent);
    }
  }, [showLanding, authChecked, userSettings.theme, userSettings.accent]);

  return (
    <div className="min-h-screen text-slate-100">
      {!authChecked ? (
        <div
          role="status"
          aria-label="Загрузка"
          className="min-h-screen flex items-center justify-center"
        >
          <Loader2 className="w-7 h-7 text-[#45d1c6] animate-spin" aria-hidden="true" />
        </div>
      ) : showLanding ? (
        <LandingPage
          onOpenRegister={() => openAuthModal('register')}
          onOpenLogin={() => openAuthModal('login')}
          onOpenDemo={openDemoDashboard}
          onOpenLegal={openLegalModal}
        />
      ) : (
        <>
          <Header
            selectedYear={selectedYear}
            availableYears={availableYears}
            onSelectYear={(yr) => {
              userChangedYearRef.current = true;
              setSelectedYear(yr);
            }}
            onOpenAddModal={() => {
              setEditingEntry(null);
              setAddModalInitialTab('manual');
              setAddModalOpen(true);
            }}
            onOpenAuthModal={() => openAuthModal('login')}
            onOpenSettingsModal={() => setSettingsModalOpen(true)}
            onSignOut={handleSignOut}
            onLogoClick={isDemoMode ? () => setShowDemoDashboard(false) : undefined}
            isDemoMode={isDemoMode}
            userEmail={userEmail}
            userNickname={userNickname}
          />

          {loadingCloud ? (
            <DashboardSkeleton />
          ) : (
            <>
              <SectionDotNav />
              <main className="dashboard-shell py-8 space-y-12">
              {/* Status Bar */}
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                  <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                    Дашборд просмотров
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-400 mt-1">
                    {formatDashboardSubtitle(isDemoMode, userNickname)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                  {isDemoMode && demoWasModified && (
                    <button
                      type="button"
                      onClick={handleResetDemo}
                      className="inline-flex items-center gap-1.5 min-h-9 text-xs text-[#d6b85a] bg-[#d6b85a]/10 border border-[#d6b85a]/30 px-3 py-2 rounded-xl hover:bg-[#d6b85a]/20 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Сбросить демо</span>
                    </button>
                  )}
                  <div className="inline-flex items-center gap-2 min-h-9 text-xs text-slate-300 bg-card border border-line px-3.5 py-2 rounded-xl">
                    <span className="w-2 h-2 rounded-full bg-[#45d1c6] animate-pulse" aria-hidden="true" />
                    <span className="tabular-nums text-xs text-slate-300">{statusBadgeText}</span>
                  </div>
                </div>
              </div>

              <Tier1KpiSection kpis={kpis} selectedYear={selectedYear} />
              <Suspense fallback={null}>
                <Tier2DynamicsSection
                  cumulativeData={cumulativeData}
                  indexTrajectory={indexTrajectory}
                  selectedYear={selectedYear}
                  comparisonYears={comparisonYears}
                  journalYears={journalYears}
                />
                <Tier3RhythmSection
                  monthlyData={monthlyData}
                  dayOfWeek={dayOfWeek}
                  timeOfDay={timeOfDay}
                  selectedYear={selectedYear}
                  comparisonYears={comparisonYears}
                  journalYears={journalYears}
                />
                <Tier4DeepAnalyticsSection
                  heatmap={heatmap}
                  ratings={ratings}
                  releaseEras={releaseEras}
                  runtime={runtime}
                  tasteDirectors={tasteDirectors}
                  tasteCountries={tasteCountries}
                  tasteGenres={tasteGenres}
                  selectedYear={selectedYear}
                  ratingFormat={userSettings.ratingFormat}
                />
              </Suspense>
              <JournalSection
                entries={entries}
                selectedYear={selectedYear}
                ratingFormat={userSettings.ratingFormat}
                userEmail={userEmail}
                userNickname={userNickname}
                isDemoMode={isDemoMode}
                onEditEntry={(entry) => {
                  setEditingEntry(entry);
                  setAddModalInitialTab('manual');
                  setAddModalOpen(true);
                }}
                onDeleteEntry={(id) => void handleDeleteEntry(id)}
                onDeleteSelected={(ids) => handleDeleteSelectedEntries(ids)}
                onDeleteAll={() => handleDeleteAllEntries()}
                pendingEnrichCount={pendingEnrichMovieIds.length}
                unmatchedCount={unmatchedMovieCount}
                reenriching={reenriching}
                reenrichProgress={reenrichProgress}
                reenrichReport={reenrichReport}
                onReenrichMovies={() => void handleReenrichMovies()}
                onDismissReenrichReport={() => setReenrichReport(null)}
              />

              <footer className="pt-6 pb-10 border-t border-line flex flex-col gap-3 text-xs text-slate-400">
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="font-bold tracking-wider text-slate-200">CINELOG</span>
                    <span aria-hidden="true">·</span>
                    <span>Персональная аналитика кино (React + Supabase + TMDB)</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-4 text-xs">
                    <button
                      type="button"
                      onClick={() => openLegalModal('privacy')}
                      className="min-h-9 px-1 text-slate-300 hover:text-white transition-colors cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6]"
                    >
                      Политика конфиденциальности
                    </button>
                    <button
                      type="button"
                      onClick={() => openLegalModal('terms')}
                      className="min-h-9 px-1 text-slate-300 hover:text-white transition-colors cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6]"
                    >
                      Условия и TMDB
                    </button>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-400">
                  <span>
                    This product uses the{' '}
                    <a
                      href="https://www.themoviedb.org/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#45d1c6] hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6]"
                    >
                      TMDB API
                    </a>{' '}
                    but is not endorsed or certified by TMDB.
                  </span>
                  <span className="tabular-nums">
                    {isDemoMode ? 'Симуляция данных на 20.11.2026' : 'Supabase PostgreSQL RLS Sync'}
                  </span>
                </div>
              </footer>
            </main>
            </>
          )}
        </>
      )}

      {/* Semantic Toast Notification */}
      {toast && (
        <div
          role={toast.type === 'error' ? 'alert' : 'status'}
          aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
          className={`ui-toast fixed bottom-5 right-5 z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl bg-cardElevated shadow-2xl text-xs max-w-sm ${
            toast.type === 'error'
              ? 'border border-[#f06292]/45 text-[#f8d7e3]'
              : 'border border-[#45d1c6]/45 text-slate-100'
          }`}
        >
          {toast.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-[#f06292] shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-[#45d1c6] shrink-0" aria-hidden="true" />
          )}
          <span>{toast.msg}</span>
        </div>
      )}

      {addModalOpen && (
        <Suspense fallback={null}>
          <AddWatchModal
            open={addModalOpen}
            onClose={() => {
              setAddModalOpen(false);
              setEditingEntry(null);
              setAddModalInitialTab('manual');
            }}
            onSave={handleSaveWatch}
            isDemoMode={isDemoMode}
            initialEntry={editingEntry}
            initialTab={addModalInitialTab}
            ratingFormat={userSettings.ratingFormat}
            existingEntries={entries}
            onApplyImportPlan={handleApplyImportPlan}
          />
        </Suspense>
      )}
      {duplicateCleanupOpen && (
        <Suspense fallback={null}>
          <DuplicateCleanupModal
            open={duplicateCleanupOpen}
            onClose={() => setDuplicateCleanupOpen(false)}
            entries={entries}
            ratingFormat={userSettings.ratingFormat}
            onApplyImportPlan={handleApplyImportPlan}
          />
        </Suspense>
      )}
      {settingsModalOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsModalOpen}
            onClose={() => setSettingsModalOpen(false)}
            settings={userSettings}
            onUpdateSettings={handleUpdateSettings}
            isDemoMode={isDemoMode}
            demoWasModified={demoWasModified}
            userEmail={userEmail}
            userNickname={userNickname}
            entriesCount={entries.length}
            pendingEnrichCount={pendingEnrichMovieIds.length}
            unmatchedCount={unmatchedMovieCount}
            reenriching={reenriching}
            reenrichProgress={reenrichProgress}
            reenrichReport={reenrichReport}
            onExportJson={() => {
              exportWatchEntriesAsJson(entries);
              showToast('Журнал экспортирован в JSON.');
            }}
            onExportCsv={() => {
              exportWatchEntriesAsCsv(entries);
              showToast('Журнал экспортирован в CSV.');
            }}
            onOpenImportModal={() => {
              setEditingEntry(null);
              setAddModalInitialTab('import');
              setAddModalOpen(true);
            }}
            onOpenDuplicateCleanup={() => setDuplicateCleanupOpen(true)}
            onReenrichMovies={() => void handleReenrichMovies()}
            onDeleteAllEntries={handleDeleteAllEntries}
            onResetDemo={handleResetDemo}
          />
        </Suspense>
      )}
      {legalTab !== null && (
        <Suspense fallback={null}>
          <LegalModal tab={legalTab} onChangeTab={openLegalModal} onClose={closeLegalModal} />
        </Suspense>
      )}
      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            open={authModalOpen}
            onClose={() => {
              setAuthModalOpen(false);
              setAuthNotice(null);
            }}
            userEmail={userEmail}
            userNickname={userNickname}
            watchCount={entries.length}
            uniqueFilmsCount={kpis.allTimeUnique}
            isPasswordRecovery={isPasswordRecovery}
            initialMode={authModalInitialMode}
            initialNotice={authNotice}
            onNicknameUpdated={(next) => {
              setUserNickname(next);
              showToast(next ? `Никнейм «${next}» сохранён.` : 'Никнейм удалён.');
            }}
            onAuthSuccess={() => {
              setAuthNotice(null);
              void loadCloudEntries();
            }}
            onPasswordRecoveryComplete={() => {
              setIsPasswordRecovery(false);
              setAuthModalOpen(false);
              setAuthNotice(null);
              void loadCloudEntries();
            }}
            onCancelPasswordRecovery={() => {
              void loadSupabase().then((m) => m.signOutAccount());
              setIsPasswordRecovery(false);
              setAuthModalOpen(false);
              setAuthNotice(null);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;
