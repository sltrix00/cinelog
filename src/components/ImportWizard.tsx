import { useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  FileText,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  MAX_IMPORT_FILES,
  MAX_IMPORT_ROWS,
  parseImportFile,
  promoteWarningToRawRow,
} from '../lib/csvImport';
import {
  buildImportCommitPlan,
  createDefaultDecisions,
  reconcileImportBatch,
} from '../lib/importReconciler';
import { resolveImportRows, type ResolveProgressInfo } from '../lib/importResolver';
import type { RatingFormat } from '../lib/settings';
import type {
  ApplyImportPlanResult,
  GroupUserDecision,
  ImportCommitPlan,
  ImportFileSubtype,
  ImportWarningRow,
  MovieRecord,
  RawImportRow,
  ReconcileResult,
  ResolvedImportRow,
  TmdbBatchStats,
  UserDecisionMap,
  WatchEntry,
} from '../types/cinelog';
import { ImportReviewPanel } from './ImportReviewPanel';

interface LoadedImportFile {
  fileId: string;
  fileName: string;
  fileSubtype: ImportFileSubtype;
  rows: RawImportRow[];
  warnings: ImportWarningRow[];
  skippedNonMoviesCount: number;
}

export interface ImportWizardProps {
  isDemoMode: boolean;
  existingEntries: WatchEntry[];
  ratingFormat: RatingFormat;
  busy: boolean;
  onBusyChange?: (busy: boolean) => void;
  onClose: () => void;
  onApplyImportPlan: (
    plan: ImportCommitPlan,
    moviesById: Map<string, MovieRecord>,
    options?: {
      replaceDemo?: boolean;
      tmdbStats?: TmdbBatchStats;
      onProgress?: (done: number, total: number) => void;
    }
  ) => Promise<ApplyImportPlanResult>;
}

const SUBTYPE_LABELS: Readonly<Record<ImportFileSubtype, string>> = {
  letterboxd_diary: 'Letterboxd Diary',
  letterboxd_ratings: 'Letterboxd Ratings',
  letterboxd_watched: 'Letterboxd Watched',
  imdb_ratings: 'IMDb Ratings',
  cinelog_csv: 'Cinelog CSV',
  txt_diary: 'TXT-дневник',
  cinelog_json: 'Cinelog JSON',
};

export function ImportWizard({
  isDemoMode,
  existingEntries,
  ratingFormat,
  busy,
  onBusyChange,
  onClose,
  onApplyImportPlan,
}: ImportWizardProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [loadedFiles, setLoadedFiles] = useState<LoadedImportFile[]>([]);
  const [replaceDemo, setReplaceDemo] = useState(true);
  const [resolveProgress, setResolveProgress] = useState<ResolveProgressInfo | null>(null);
  const [commitProgress, setCommitProgress] = useState<{ done: number; total: number } | null>(null);

  const [resolvedRows, setResolvedRows] = useState<ResolvedImportRow[]>([]);
  const [warnings, setWarnings] = useState<ImportWarningRow[]>([]);
  const [moviesById, setMoviesById] = useState<Map<string, MovieRecord>>(() => new Map());
  const [tmdbStats, setTmdbStats] = useState<(TmdbBatchStats & { localMatched: number; totalUniqueFilms: number }) | null>(null);

  const [reconcileResult, setReconcileResult] = useState<ReconcileResult | null>(null);
  const [decisions, setDecisions] = useState<UserDecisionMap>({});
  const [applyResult, setApplyResult] = useState<ApplyImportPlanResult | null>(null);

  const baselineEntries = useMemo(
    () => (isDemoMode && replaceDemo ? [] : existingEntries),
    [isDemoMode, replaceDemo, existingEntries]
  );

  const totalRawRows = useMemo(
    () => loadedFiles.reduce((acc, f) => acc + f.rows.length, 0),
    [loadedFiles]
  );
  const totalWarnings = useMemo(
    () => loadedFiles.reduce((acc, f) => acc + f.warnings.length, 0),
    [loadedFiles]
  );
  const totalSkippedNonMovies = useMemo(
    () => loadedFiles.reduce((acc, f) => acc + f.skippedNonMoviesCount, 0),
    [loadedFiles]
  );

  const commitPlan = useMemo(() => {
    if (!reconcileResult) return null;
    return buildImportCommitPlan(reconcileResult, decisions, baselineEntries);
  }, [reconcileResult, decisions, baselineEntries]);

  const setBusyState = (nextBusy: boolean) => {
    onBusyChange?.(nextBusy);
  };

  const processFiles = async (files: File[]) => {
    if (!files.length) return;
    if (loadedFiles.length + files.length > MAX_IMPORT_FILES) {
      setErrorMsg(`Слишком много файлов за раз (максимум ${MAX_IMPORT_FILES}).`);
      return;
    }

    setParsing(true);
    setErrorMsg(null);
    try {
      const nextLoaded: LoadedImportFile[] = [...loadedFiles];
      let runningRows = totalRawRows;

      for (const file of files) {
        const parsed = await parseImportFile(file);
        runningRows += parsed.rows.length;
        if (runningRows > MAX_IMPORT_ROWS) {
          throw new Error(`Слишком много записей в импорте (максимум ${MAX_IMPORT_ROWS} строк).`);
        }
        if (parsed.rows.length > 0 || parsed.warnings.length > 0) {
          nextLoaded.push({
            fileId: parsed.fileId,
            fileName: parsed.fileName,
            fileSubtype: parsed.fileSubtype,
            rows: parsed.rows,
            warnings: parsed.warnings,
            skippedNonMoviesCount: parsed.skippedNonMoviesCount,
          });
        }
      }

      if (nextLoaded.length === loadedFiles.length) {
        setErrorMsg(
          'Не удалось распознать фильмы в выбранных файлах. Поддерживаются CSV (Letterboxd / IMDb / Cinelog), .txt и .json.'
        );
        return;
      }

      setLoadedFiles(nextLoaded);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Ошибка чтения файла.');
    } finally {
      setParsing(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (busy || parsing || resolving) return;
    void processFiles(Array.from(e.dataTransfer.files));
  };

  const handleRemoveFile = (fileId: string) => {
    setLoadedFiles((prev) => prev.filter((f) => f.fileId !== fileId));
    setErrorMsg(null);
  };

  const handleStartResolve = async () => {
    if (loadedFiles.length === 0 || (totalRawRows === 0 && totalWarnings === 0)) return;

    const allRawRows = loadedFiles.flatMap((f) => f.rows);
    const allWarnings = loadedFiles.flatMap((f) => f.warnings);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setErrorMsg(null);
    setResolving(true);
    setBusyState(true);
    setResolveProgress({
      phase: 'local',
      processed: 0,
      total: allRawRows.length,
      localMatched: 0,
      completedChunks: 0,
      totalChunks: 0,
    });

    try {
      const res = await resolveImportRows(allRawRows, baselineEntries, {
        isDemoMode,
        signal: controller.signal,
        onProgress: (info) => setResolveProgress(info),
      });

      if (res.cancelled) {
        setResolveProgress(null);
        return;
      }

      const reconciled = reconcileImportBatch(res.resolvedRows, baselineEntries);
      const defaultDecs = createDefaultDecisions(reconciled);

      setResolvedRows(res.resolvedRows);
      setWarnings(allWarnings);
      setMoviesById(res.moviesById);
      setTmdbStats(res.stats);
      setReconcileResult(reconciled);
      setDecisions(defaultDecs);
      setStep(2);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Не удалось распознать метаданные фильмов.'
      );
    } finally {
      abortControllerRef.current = null;
      setResolving(false);
      setBusyState(false);
      setResolveProgress(null);
    }
  };

  const handleCancelResolve = () => {
    abortControllerRef.current?.abort();
  };

  const handleChangeDecision = (groupId: string, next: GroupUserDecision) => {
    setDecisions((prev) => ({
      ...prev,
      [groupId]: next,
    }));
  };

  const handleBulkProbableAction = (action: 'merge' | 'keep_separate') => {
    if (!reconcileResult) return;
    setDecisions((prev) => {
      const next = { ...prev };
      for (const grp of reconcileResult.groups) {
        if (grp.kind === 'probable_match') {
          const curr = next[grp.groupId] ?? { action: 'keep_separate', fieldOverrides: {} };
          next[grp.groupId] = { ...curr, action };
        }
      }
      return next;
    });
  };

  const handleResolveWarning = async (tempId: string, dateStr: string) => {
    const warn = warnings.find((w) => w.tempId === tempId);
    if (!warn) return;
    const raw = promoteWarningToRawRow(warn, dateStr);
    if (!raw) return;

    setErrorMsg(null);
    setResolving(true);
    setBusyState(true);
    try {
      const res = await resolveImportRows([raw], baselineEntries, {
        isDemoMode,
      });
      if (res.cancelled || res.resolvedRows.length === 0) return;

      const nextResolved = [...resolvedRows, ...res.resolvedRows];
      const nextMoviesById = new Map(moviesById);
      for (const [id, movie] of res.moviesById.entries()) {
        nextMoviesById.set(id, movie);
      }

      const nextReconciled = reconcileImportBatch(nextResolved, baselineEntries);
      const nextDefaults = createDefaultDecisions(nextReconciled);
      for (const [gid, dec] of Object.entries(decisions)) {
        if (nextDefaults[gid]) {
          nextDefaults[gid] = dec;
        }
      }

      setResolvedRows(nextResolved);
      setWarnings((prev) => prev.filter((w) => w.tempId !== tempId));
      setMoviesById(nextMoviesById);
      setReconcileResult(nextReconciled);
      setDecisions(nextDefaults);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Не удалось добавить строку.');
    } finally {
      setResolving(false);
      setBusyState(false);
    }
  };

  const handleDismissWarning = (tempId: string) => {
    setWarnings((prev) => prev.filter((w) => w.tempId !== tempId));
  };

  const handleApplyPlan = async () => {
    if (!commitPlan) return;
    setErrorMsg(null);
    setCommitting(true);
    setBusyState(true);
    setStep(3);
    setCommitProgress({ done: 0, total: commitPlan.inserts.length + commitPlan.updates.length + commitPlan.deletes.length });

    try {
      const res = await onApplyImportPlan(commitPlan, moviesById, {
        replaceDemo: isDemoMode && replaceDemo,
        tmdbStats: tmdbStats ?? undefined,
        onProgress: (done, total) => setCommitProgress({ done, total }),
      });
      setApplyResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Не удалось применить план импорта.');
      setStep(2);
    } finally {
      setCommitting(false);
      setBusyState(false);
      setCommitProgress(null);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Stepper Header */}
      <div className="px-5 py-2.5 border-b border-line bg-canvas/30 flex items-center gap-2 text-[11px] font-medium shrink-0">
        {[
          { num: 1, label: '1. Файлы и TMDB' },
          { num: 2, label: '2. Сверка и слияние' },
          { num: 3, label: '3. Готово' },
        ].map((s) => (
          <span
            key={s.num}
            className={`px-2.5 py-1 rounded-lg border ${
              step === s.num
                ? 'bg-[#45d1c6]/15 border-[#45d1c6]/45 text-[#45d1c6]'
                : step > s.num
                  ? 'bg-cardElevated border-line text-slate-200'
                  : 'border-transparent text-slate-500'
            }`}
          >
            {s.label}
          </span>
        ))}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
        {step === 1 && (
          <div className="space-y-3">
            <div
              role="button"
              tabIndex={0}
              aria-label="Загрузить файлы CSV, TXT или JSON для импорта"
              onDragOver={(e) => {
                e.preventDefault();
                if (!busy && !parsing && !resolving) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => {
                if (!busy && !parsing && !resolving) fileInputRef.current?.click();
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !busy && !parsing && !resolving) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`rounded-xl border-2 border-dashed p-5 text-center cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6] ${
                dragging
                  ? 'border-[#45d1c6] bg-[#45d1c6]/10'
                  : 'border-lineStrong bg-canvas/60 hover:border-[#45d1c6]/60'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt,.json"
                multiple
                tabIndex={-1}
                className="hidden"
                onChange={(e) => {
                  void processFiles(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
              <div className="w-10 h-10 rounded-xl bg-cardElevated border border-line flex items-center justify-center mx-auto mb-2.5">
                {parsing ? (
                  <Loader2 className="w-5 h-5 text-[#45d1c6] animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="w-5 h-5 text-[#45d1c6]" aria-hidden="true" />
                )}
              </div>
              <p className="text-xs font-medium text-white">
                Импорт CSV (Letterboxd / IMDb / Cinelog), .txt или .json
              </p>
              <p className="text-xs text-slate-400 mt-1">
                Можно выбрать несколько файлов сразу для автоматического слияния
              </p>
            </div>

            {loadedFiles.length > 0 && (
              <div className="space-y-2">
                {isDemoMode && (
                  <label className="flex items-center justify-between p-3 rounded-xl bg-canvas border border-line cursor-pointer text-xs focus-within:ring-2 focus-within:ring-[#45d1c6]">
                    <div>
                      <span className="font-medium text-slate-200 block">
                        Заменить демо-данные на импортированный архив
                      </span>
                      <span className="text-xs text-slate-400">
                        Скрывает учебные данные 2024–2026 и показывает только ваш архив
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={replaceDemo}
                      disabled={resolving}
                      onChange={(e) => setReplaceDemo(e.target.checked)}
                      className="w-4 h-4 accent-[#45d1c6] cursor-pointer focus:outline-none"
                    />
                  </label>
                )}

                <div className="space-y-1.5">
                  {loadedFiles.map((f) => (
                    <div
                      key={f.fileId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas/70 border border-line px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <FileText className="w-4 h-4 text-[#45d1c6] shrink-0" aria-hidden="true" />
                        <span className="font-medium text-white truncate max-w-[200px]">
                          {f.fileName}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-cardElevated border border-line text-[11px] font-mono text-[#45d1c6]">
                          {SUBTYPE_LABELS[f.fileSubtype]}
                        </span>
                        <span className="font-mono text-slate-300 tabular-nums">
                          {f.rows.length} строк
                        </span>
                        {f.warnings.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-[#d6b85a]/10 border border-[#d6b85a]/30 text-[11px] text-[#d6b85a] tabular-nums">
                            Без даты: {f.warnings.length}
                          </span>
                        )}
                        {f.skippedNonMoviesCount > 0 && (
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            Пропущено не-фильмов: {f.skippedNonMoviesCount}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={resolving}
                        onClick={() => handleRemoveFile(f.fileId)}
                        aria-label={`Удалить файл ${f.fileName}`}
                        className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-[#f06292] hover:bg-cardElevated disabled:opacity-40 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>

                {totalSkippedNonMovies > 0 && (
                  <p className="text-[11px] text-slate-400">
                    IMDb фильтр: пропущено сериалов, эпизодов и короткометражек —{' '}
                    <span className="font-mono text-slate-300">{totalSkippedNonMovies}</span>.
                  </p>
                )}
              </div>
            )}

            {resolving && resolveProgress && (
              <div className="rounded-xl bg-canvas/80 border border-[#45d1c6]/35 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-slate-200">
                    <Loader2 className="w-4 h-4 text-[#45d1c6] animate-spin" aria-hidden="true" />
                    <span>
                      {resolveProgress.phase === 'throttling'
                        ? `Пауза перед следующим батчем TMDB (~${resolveProgress.waitSeconds ?? 1} сек)...`
                        : `Распознавание фильмов (${resolveProgress.processed} / ${Math.max(resolveProgress.total, 1)})`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelResolve}
                    className="px-2.5 py-1 rounded-lg bg-cardElevated hover:bg-[#f06292]/15 border border-line text-[11px] text-slate-200 hover:text-[#f06292] transition-colors cursor-pointer"
                  >
                    Отменить
                  </button>
                </div>
                <div className="h-1.5 rounded-full bg-card border border-line overflow-hidden">
                  <div
                    className="h-full bg-[#45d1c6] transition-all"
                    style={{
                      width: `${Math.round(
                        (resolveProgress.processed / Math.max(1, resolveProgress.total)) * 100
                      )}%`,
                    }}
                  />
                </div>
                {resolveProgress.localMatched > 0 && (
                  <div className="text-[11px] text-slate-400 tabular-nums">
                    Найдено в локальном кэше без запросов к TMDB: {resolveProgress.localMatched}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 2 && reconcileResult && commitPlan && (
          <ImportReviewPanel
            mode="import"
            result={reconcileResult}
            decisions={decisions}
            plan={commitPlan}
            warnings={warnings}
            ratingFormat={ratingFormat}
            onChangeDecision={handleChangeDecision}
            onBulkProbableAction={handleBulkProbableAction}
            onResolveWarning={(id, dateStr) => void handleResolveWarning(id, dateStr)}
            onDismissWarning={handleDismissWarning}
          />
        )}

        {step === 3 && (
          <div className="py-4 space-y-4">
            {committing ? (
              <div className="rounded-xl bg-canvas/70 border border-line p-6 text-center space-y-3">
                <Loader2 className="w-6 h-6 text-[#45d1c6] animate-spin mx-auto" aria-hidden="true" />
                <div className="text-xs font-medium text-white">
                  Сохранение изменений в журнал...
                </div>
                {commitProgress && commitProgress.total > 0 && (
                  <div className="text-xs font-mono text-slate-400 tabular-nums">
                    {commitProgress.done} / {commitProgress.total}
                  </div>
                )}
              </div>
            ) : applyResult ? (
              <div className="rounded-xl bg-canvas/70 border border-[#45d1c6]/35 p-5 space-y-3">
                <div className="flex items-center gap-2.5 text-sm font-semibold text-white">
                  <CheckCircle2 className="w-5 h-5 text-[#45d1c6]" aria-hidden="true" />
                  <span>Импорт успешно завершён</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-lg bg-card border border-line p-2.5">
                    <div className="text-slate-400 text-[11px]">Добавлено</div>
                    <div className="text-base font-bold font-mono text-[#45d1c6] tabular-nums">
                      {applyResult.inserted}
                    </div>
                  </div>
                  <div className="rounded-lg bg-card border border-line p-2.5">
                    <div className="text-slate-400 text-[11px]">Обновлено</div>
                    <div className="text-base font-bold font-mono text-white tabular-nums">
                      {applyResult.updated}
                    </div>
                  </div>
                  <div className="rounded-lg bg-card border border-line p-2.5">
                    <div className="text-slate-400 text-[11px]">Удалено дублей</div>
                    <div className="text-base font-bold font-mono text-[#f06292] tabular-nums">
                      {applyResult.deleted}
                    </div>
                  </div>
                  <div className="rounded-lg bg-card border border-line p-2.5">
                    <div className="text-slate-400 text-[11px]">Дубликатов пропущено</div>
                    <div className="text-base font-bold font-mono text-slate-300 tabular-nums">
                      {commitPlan?.summary.duplicateCount ?? 0}
                    </div>
                  </div>
                </div>
                {tmdbStats && (
                  <div className="text-xs text-slate-300 space-y-1">
                    <div>
                      TMDB распознал {tmdbStats.matched} из {tmdbStats.totalUniqueFilms} фильмов
                      {tmdbStats.localMatched > 0
                        ? ` (${tmdbStats.localMatched} из кэша)`
                        : ''}
                      .
                    </div>
                    {(!tmdbStats.tmdbConfigured || tmdbStats.errorCode) && (
                      <div className="text-[#d6b85a]">
                        Предупреждение TMDB:{' '}
                        {tmdbStats.errorMessage ?? tmdbStats.errorCode ?? 'проверьте токен TMDB'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 rounded-xl bg-[#f06292]/10 border border-[#f06292]/30 text-xs text-[#f06292]"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="px-5 py-3.5 border-t border-line flex items-center justify-between gap-2.5 bg-card shrink-0">
        {step === 1 && (
          <>
            <div className="text-xs text-slate-400 tabular-nums">
              {loadedFiles.length > 0 ? `Файлов: ${loadedFiles.length} · Строк: ${totalRawRows}` : ''}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={resolving}
                onClick={onClose}
                className="min-h-10 px-4 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-cardElevated disabled:opacity-40 transition-colors cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={
                  parsing ||
                  resolving ||
                  loadedFiles.length === 0 ||
                  (totalRawRows === 0 && totalWarnings === 0)
                }
                onClick={() => void handleStartResolve()}
                className="inline-flex items-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-semibold bg-[#45d1c6] hover:bg-[#5ce0d5] disabled:opacity-45 text-[#0b0e17] transition-colors cursor-pointer"
              >
                {resolving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                <span>Далее: проверка</span>
              </button>
            </div>
          </>
        )}

        {step === 2 && commitPlan && (
          <>
            <button
              type="button"
              disabled={resolving || committing}
              onClick={() => setStep(1)}
              className="inline-flex items-center gap-1.5 min-h-10 px-3.5 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-cardElevated disabled:opacity-40 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Назад</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={resolving || committing}
                onClick={onClose}
                className="min-h-10 px-4 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-cardElevated disabled:opacity-40 transition-colors cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={
                  resolving ||
                  committing ||
                  (commitPlan.inserts.length === 0 &&
                    commitPlan.updates.length === 0 &&
                    commitPlan.deletes.length === 0)
                }
                onClick={() => void handleApplyPlan()}
                className="inline-flex items-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-semibold bg-[#f06292] hover:bg-[#f47ba4] disabled:opacity-45 text-[#0b0e17] transition-colors cursor-pointer"
              >
                <span>
                  Применить (
                  {commitPlan.inserts.length +
                    commitPlan.updates.length +
                    commitPlan.deletes.length}
                  )
                </span>
              </button>
            </div>
          </>
        )}

        {step === 3 && (
          <div className="ml-auto">
            <button
              type="button"
              disabled={committing}
              onClick={onClose}
              className="min-h-10 px-5 py-2 rounded-xl text-xs font-semibold bg-[#45d1c6] hover:bg-[#5ce0d5] disabled:opacity-45 text-[#0b0e17] transition-colors cursor-pointer"
            >
              Готово
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
