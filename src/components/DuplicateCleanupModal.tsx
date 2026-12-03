import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, CopyCheck, Loader2, X } from 'lucide-react';
import {
  buildImportCommitPlan,
  createDefaultDecisions,
  reconcileExistingEntries,
} from '../lib/importReconciler';
import type { RatingFormat } from '../lib/settings';
import type {
  ApplyImportPlanResult,
  GroupUserDecision,
  ImportCommitPlan,
  MovieRecord,
  TmdbBatchStats,
  UserDecisionMap,
  WatchEntry,
} from '../types/cinelog';
import { ImportReviewPanel } from './ImportReviewPanel';
import { useModalA11y } from './useModalA11y';

interface DuplicateCleanupModalProps {
  open: boolean;
  onClose: () => void;
  entries: WatchEntry[];
  ratingFormat?: RatingFormat;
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

export function DuplicateCleanupModal({
  open,
  onClose,
  entries,
  ratingFormat = 'stars-5',
  onApplyImportPlan,
}: DuplicateCleanupModalProps) {
  const [decisions, setDecisions] = useState<UserDecisionMap>({});
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneResult, setDoneResult] = useState<ApplyImportPlanResult | null>(null);

  const modalRef = useModalA11y<HTMLDivElement>({
    open,
    onClose,
    disabled: applying,
  });

  const reconcileResult = useMemo(
    () => (open ? reconcileExistingEntries(entries) : { groups: [], duplicates: [] }),
    [open, entries]
  );

  const moviesById = useMemo(() => {
    const map = new Map<string, MovieRecord>();
    for (const e of entries) {
      if (!e.movie_id || map.has(e.movie_id)) continue;
      map.set(e.movie_id, {
        id: e.movie_id,
        tmdb_id: e.tmdb_id,
        imdb_id: e.imdb_id,
        title: e.title,
        original_title: e.original_title,
        release_year: e.release_year,
        runtime_minutes: e.runtime_minutes,
        genres: e.genres,
        directors: e.directors,
        countries: e.countries,
        poster_url: e.poster_url,
      });
    }
    return map;
  }, [entries]);

  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setDecisions(createDefaultDecisions(reconcileResult));
    setErrorMsg(null);
    setDoneResult(null);
    setApplying(false);
  }, [open, reconcileResult]);

  const commitPlan = useMemo(
    () => buildImportCommitPlan(reconcileResult, decisions, entries),
    [reconcileResult, decisions, entries]
  );

  if (!open) return null;

  const hasCandidates = reconcileResult.groups.length > 0;
  const pendingMutations =
    commitPlan.inserts.length + commitPlan.updates.length + commitPlan.deletes.length;

  const handleChangeDecision = (groupId: string, next: GroupUserDecision) => {
    setDecisions((prev) => ({
      ...prev,
      [groupId]: next,
    }));
  };

  const handleBulkProbableAction = (action: 'merge' | 'keep_separate') => {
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

  const handleApply = async () => {
    if (applying || pendingMutations === 0) return;
    setApplying(true);
    setErrorMsg(null);
    try {
      const res = await onApplyImportPlan(commitPlan, moviesById);
      setDoneResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Не удалось применить очистку дубликатов.');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="ui-modal-backdrop fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !applying) onClose();
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="duplicate-cleanup-title"
        tabIndex={-1}
        className="ui-modal-panel w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-card border border-lineStrong shadow-2xl overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line shrink-0">
          <div className="flex items-center gap-2">
            <CopyCheck className="w-4 h-4 text-[#45d1c6]" aria-hidden="true" />
            <h2 id="duplicate-cleanup-title" className="text-sm font-semibold text-white">
              Проверка и склейка дубликатов в журнале
            </h2>
          </div>
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            aria-label="Закрыть"
            className="w-9 h-9 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-cardElevated disabled:opacity-40 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {doneResult ? (
            <div className="rounded-xl bg-canvas/70 border border-[#45d1c6]/35 p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <CheckCircle2 className="w-5 h-5 text-[#45d1c6]" aria-hidden="true" />
                <span>Очистка выполнена</span>
              </div>
              <p className="text-xs text-slate-300 tabular-nums">
                Обновлено записей: {doneResult.updated} · Удалено дублей: {doneResult.deleted}
              </p>
            </div>
          ) : !hasCandidates ? (
            <div className="rounded-xl bg-canvas/60 border border-line p-8 text-center space-y-2">
              <CheckCircle2 className="w-7 h-7 text-[#45d1c6] mx-auto" aria-hidden="true" />
              <div className="text-sm font-medium text-white">Дубликатов не найдено</div>
              <p className="text-xs text-slate-400">
                Все {entries.length} записей в вашем журнале уже уникальны или разнесены по времени.
              </p>
            </div>
          ) : (
            <ImportReviewPanel
              mode="cleanup"
              result={reconcileResult}
              decisions={decisions}
              plan={commitPlan}
              ratingFormat={ratingFormat}
              onChangeDecision={handleChangeDecision}
              onBulkProbableAction={handleBulkProbableAction}
            />
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-[#f06292]/10 border border-[#f06292]/30 p-3 text-xs text-[#f06292]"
            >
              {errorMsg}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-line flex items-center justify-end gap-2.5 bg-card shrink-0">
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            className="min-h-10 px-4 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-cardElevated disabled:opacity-40 transition-colors cursor-pointer"
          >
            {doneResult || !hasCandidates ? 'Закрыть' : 'Отмена'}
          </button>

          {!doneResult && hasCandidates && (
            <button
              type="button"
              disabled={applying || pendingMutations === 0}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-semibold bg-[#f06292] hover:bg-[#f47ba4] disabled:opacity-45 text-[#0b0e17] transition-colors cursor-pointer"
            >
              {applying && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>Применить очистку ({pendingMutations})</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
