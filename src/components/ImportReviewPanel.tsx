import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  GitMerge,
  PlusCircle,
  Split,
  Trash2,
} from 'lucide-react';
import { formatRatingShort, type RatingFormat } from '../lib/settings';
import {
  formatWatchSourceLabel,
  formatWatchSourceShortLabel,
  maskToSources,
} from '../lib/watchLogCodec';
import type {
  FieldConflict,
  GroupUserDecision,
  ImportCommitPlan,
  ImportWarningRow,
  ProbableMatchReason,
  ReconcileGroup,
  ReconcileResult,
  UserDecisionMap,
  WatchSource,
} from '../types/cinelog';

type ReviewTab = 'decisions' | 'auto_merge' | 'new' | 'duplicates';

interface ImportReviewPanelProps {
  mode: 'import' | 'cleanup';
  result: ReconcileResult;
  decisions: UserDecisionMap;
  plan: ImportCommitPlan;
  warnings?: ImportWarningRow[];
  ratingFormat?: RatingFormat;
  onChangeDecision: (groupId: string, next: GroupUserDecision) => void;
  onBulkProbableAction?: (action: 'merge' | 'keep_separate') => void;
  onResolveWarning?: (tempId: string, dateStr: string) => void;
  onDismissWarning?: (tempId: string) => void;
}

const PROBABLE_REASON_LABELS: Readonly<Record<ProbableMatchReason, string>> = {
  midnight_crossover: 'Полночный просмотр (±1д)',
  imdb_or_rated_delay: 'Задержка оценки IMDb / LB',
  adjacent_day_same_rating: 'Соседний день, та же оценка',
  adjacent_day_diff_source: 'Соседний день, разные источники',
};

function renderSourcesPills(mask: number, fallbackSource: WatchSource) {
  const sources = maskToSources(mask, fallbackSource);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {sources.map((src) => (
        <span
          key={src}
          title={formatWatchSourceLabel(src)}
          className="px-1.5 py-0.5 rounded-md bg-cardElevated border border-line text-[10px] font-mono text-slate-300"
        >
          {formatWatchSourceShortLabel(src)}
        </span>
      ))}
    </span>
  );
}

function ConflictSelector({
  conflict,
  selectedOptionId,
  onSelect,
}: {
  conflict: FieldConflict;
  selectedOptionId: string;
  onSelect: (optionId: string) => void;
}) {
  return (
    <div className="space-y-1.5 pt-2 border-t border-line/60">
      <div className="text-[11px] font-medium text-slate-300">{conflict.fieldLabel}:</div>
      <div className="flex flex-wrap gap-1.5">
        {conflict.options.map((opt) => {
          const active = opt.optionId === selectedOptionId;
          return (
            <button
              key={opt.optionId}
              type="button"
              onClick={() => onSelect(opt.optionId)}
              aria-pressed={active}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6] ${
                active
                  ? 'bg-[#45d1c6]/15 border-[#45d1c6] text-white'
                  : 'bg-canvas border-line text-slate-300 hover:border-lineStrong'
              }`}
            >
              {active && <Check className="w-3 h-3 text-[#45d1c6]" aria-hidden="true" />}
              <span className="font-mono">{opt.label}</span>
              <span className="text-slate-400">· {opt.sourceLabel}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function WarningFixRow({
  warning,
  onResolve,
  onDismiss,
}: {
  warning: ImportWarningRow;
  onResolve?: (tempId: string, dateStr: string) => void;
  onDismiss?: (tempId: string) => void;
}) {
  const [dateInput, setDateInput] = useState('');

  return (
    <div className="rounded-xl bg-canvas/70 border border-[#d6b85a]/35 p-3 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white">
            {warning.title}{' '}
            {warning.releaseYear && (
              <span className="font-mono text-slate-400">({warning.releaseYear})</span>
            )}
          </div>
          <div className="text-[11px] text-[#d6b85a] mt-0.5">
            {warning.message} · {warning.fileName} (строка {warning.rowIndex})
          </div>
        </div>

        <span className="px-1.5 py-0.5 rounded-md bg-cardElevated border border-line text-[10px] font-mono text-slate-300">
          {formatWatchSourceShortLabel(warning.source)}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="date"
          value={dateInput}
          onChange={(e) => setDateInput(e.target.value)}
          aria-label={`Дата просмотра для «${warning.title}»`}
          className="min-h-8 px-2.5 py-1 rounded-lg bg-card border border-line text-xs font-mono text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6]"
        />
        {onResolve && (
          <button
            type="button"
            disabled={!dateInput}
            onClick={() => {
              if (dateInput) onResolve(warning.tempId, dateInput);
            }}
            className="inline-flex items-center gap-1 min-h-8 px-3 py-1 rounded-lg bg-[#45d1c6]/15 hover:bg-[#45d1c6]/25 disabled:opacity-45 border border-[#45d1c6]/40 text-xs font-medium text-[#45d1c6] transition-colors cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Добавить</span>
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={() => onDismiss(warning.tempId)}
            className="inline-flex items-center gap-1 min-h-8 px-2.5 py-1 rounded-lg text-xs text-slate-400 hover:text-[#f06292] hover:bg-cardElevated transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Пропустить</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function ImportReviewPanel({
  mode,
  result,
  decisions,
  plan,
  warnings = [],
  ratingFormat = 'stars-5',
  onChangeDecision,
  onBulkProbableAction,
  onResolveWarning,
  onDismissWarning,
}: ImportReviewPanelProps) {
  const { probableGroups, conflictedGroups, autoMergeGroups, newGroups } = useMemo(() => {
    const probable: ReconcileGroup[] = [];
    const conflicted: ReconcileGroup[] = [];
    const autoMerge: ReconcileGroup[] = [];
    const fresh: ReconcileGroup[] = [];

    for (const grp of result.groups) {
      if (grp.kind === 'probable_match') probable.push(grp);
      else if (grp.kind === 'conflicted') conflicted.push(grp);
      else if (grp.kind === 'auto_merge') autoMerge.push(grp);
      else if (grp.kind === 'new') fresh.push(grp);
    }

    return {
      probableGroups: probable,
      conflictedGroups: conflicted,
      autoMergeGroups: autoMerge,
      newGroups: fresh,
    };
  }, [result.groups]);

  const decisionsCount = probableGroups.length + conflictedGroups.length + warnings.length;
  const duplicatesCount = result.duplicates.length;

  const [activeTab, setActiveTab] = useState<ReviewTab>(() => {
    if (decisionsCount > 0) return 'decisions';
    if (autoMergeGroups.length > 0) return 'auto_merge';
    if (newGroups.length > 0) return 'new';
    return 'duplicates';
  });

  const [newLimit, setNewLimit] = useState(25);
  const [dupLimit, setDupLimit] = useState(25);

  const showNewTab = mode === 'import' || newGroups.length > 0;

  return (
    <div className="space-y-3">
      {/* Live Plan Summary */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono">
        {mode === 'import' && (
          <span className="px-2.5 py-1 rounded-lg bg-[#45d1c6]/10 border border-[#45d1c6]/30 text-[#45d1c6]">
            Новых: {plan.summary.newCount}
          </span>
        )}
        <span className="px-2.5 py-1 rounded-lg bg-[#818cf8]/10 border border-[#818cf8]/30 text-slate-200">
          Слияний: {plan.summary.mergedCount}
        </span>
        <span className="px-2.5 py-1 rounded-lg bg-cardElevated border border-line text-slate-200">
          Обновится: {plan.summary.updatedCount}
        </span>
        {plan.summary.deletedCount > 0 && (
          <span className="px-2.5 py-1 rounded-lg bg-[#f06292]/10 border border-[#f06292]/30 text-[#f06292]">
            Удалится дублей: {plan.summary.deletedCount}
          </span>
        )}
        {plan.summary.duplicateCount > 0 && (
          <span className="px-2.5 py-1 rounded-lg bg-cardElevated border border-line text-slate-400">
            Пропущено дублей: {plan.summary.duplicateCount}
          </span>
        )}
      </div>

      {/* Review Sub-tabs */}
      <div
        role="tablist"
        aria-label="Категории сверки"
        className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-canvas border border-line"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'decisions'}
          onClick={() => setActiveTab('decisions')}
          className={`inline-flex items-center gap-1.5 min-h-8 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'decisions'
              ? 'bg-cardElevated text-white border border-lineStrong'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 text-[#d6b85a]" aria-hidden="true" />
          <span>Требуют решения</span>
          <span className="px-1.5 py-0.2 rounded-md bg-canvas text-[11px] font-mono tabular-nums">
            {decisionsCount}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'auto_merge'}
          onClick={() => setActiveTab('auto_merge')}
          className={`inline-flex items-center gap-1.5 min-h-8 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'auto_merge'
              ? 'bg-cardElevated text-white border border-lineStrong'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <GitMerge className="w-3.5 h-3.5 text-[#45d1c6]" aria-hidden="true" />
          <span>Авто-слияния</span>
          <span className="px-1.5 py-0.2 rounded-md bg-canvas text-[11px] font-mono tabular-nums">
            {autoMergeGroups.length}
          </span>
        </button>

        {showNewTab && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'new'}
            onClick={() => setActiveTab('new')}
            className={`inline-flex items-center gap-1.5 min-h-8 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'new'
                ? 'bg-cardElevated text-white border border-lineStrong'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <PlusCircle className="w-3.5 h-3.5 text-[#45d1c6]" aria-hidden="true" />
            <span>Новые</span>
            <span className="px-1.5 py-0.2 rounded-md bg-canvas text-[11px] font-mono tabular-nums">
              {newGroups.length}
            </span>
          </button>
        )}

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'duplicates'}
          onClick={() => setActiveTab('duplicates')}
          className={`inline-flex items-center gap-1.5 min-h-8 px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'duplicates'
              ? 'bg-cardElevated text-white border border-lineStrong'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Copy className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
          <span>Дубликаты</span>
          <span className="px-1.5 py-0.2 rounded-md bg-canvas text-[11px] font-mono tabular-nums">
            {duplicatesCount}
          </span>
        </button>
      </div>

      {/* Tab Body */}
      <div className="max-h-[46vh] overflow-y-auto pr-0.5 space-y-2.5">
        {activeTab === 'decisions' && (
          <div className="space-y-3">
            {decisionsCount === 0 ? (
              <div className="rounded-xl bg-canvas/50 border border-line p-5 text-center text-xs text-slate-400">
                Спорных совпадений, конфликтов и строк без даты нет.
              </div>
            ) : (
              <>
                {probableGroups.length > 0 && onBulkProbableAction && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas/60 border border-line px-3 py-2">
                    <span className="text-xs text-slate-300">
                      Совпадения ±1 день ({probableGroups.length}):
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onBulkProbableAction('merge')}
                        className="min-h-8 px-2.5 py-1 rounded-lg bg-[#45d1c6]/15 hover:bg-[#45d1c6]/25 border border-[#45d1c6]/35 text-[11px] font-medium text-[#45d1c6] transition-colors cursor-pointer"
                      >
                        Объединить все (±1д)
                      </button>
                      <button
                        type="button"
                        onClick={() => onBulkProbableAction('keep_separate')}
                        className="min-h-8 px-2.5 py-1 rounded-lg bg-cardElevated hover:bg-white/10 border border-line text-[11px] text-slate-300 transition-colors cursor-pointer"
                      >
                        Оставить все раздельно
                      </button>
                    </div>
                  </div>
                )}

                {probableGroups.map((grp) => {
                  const decision = decisions[grp.groupId] ?? {
                    action: 'keep_separate',
                    fieldOverrides: {},
                  };
                  const isMerged = decision.action === 'merge';
                  const reasonText = grp.probableMatchReason
                    ? PROBABLE_REASON_LABELS[grp.probableMatchReason]
                    : 'Совпадение ±1 день';

                  const sideEntries = [
                    ...(grp.existingEntry
                      ? [
                          {
                            key: `ex-${grp.existingEntry.id}`,
                            label: `В журнале (${formatWatchSourceShortLabel(grp.existingEntry.source)})`,
                            date: grp.existingEntry.watched_date,
                            time: grp.existingEntry.watched_time?.slice(0, 5) ?? null,
                            rating: grp.existingEntry.rating,
                          },
                        ]
                      : []),
                    ...grp.absorbedExistingEntries.map((ab) => ({
                      key: `ab-${ab.id}`,
                      label: `В журнале (${formatWatchSourceShortLabel(ab.source)})`,
                      date: ab.watched_date,
                      time: ab.watched_time?.slice(0, 5) ?? null,
                      rating: ab.rating,
                    })),
                    ...grp.incomingRows.map((row) => ({
                      key: row.tempId,
                      label: `${formatWatchSourceShortLabel(row.source)} · ${row.fileName}`,
                      date: row.watchedDate,
                      time: row.watchedTime?.slice(0, 5) ?? null,
                      rating: row.rating,
                    })),
                  ];

                  return (
                    <div
                      key={grp.groupId}
                      className="rounded-xl bg-canvas/70 border border-lineStrong p-3 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-white">
                            {grp.movie.title}{' '}
                            {grp.movie.release_year && (
                              <span className="font-mono text-slate-400">
                                ({grp.movie.release_year})
                              </span>
                            )}
                          </div>
                          <span className="inline-flex items-center mt-1 px-2 py-0.5 rounded-md bg-[#d6b85a]/10 border border-[#d6b85a]/30 text-[11px] text-[#d6b85a]">
                            {reasonText}
                          </span>
                        </div>

                        <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-card border border-line">
                          <button
                            type="button"
                            onClick={() =>
                              onChangeDecision(grp.groupId, {
                                ...decision,
                                action: 'merge',
                              })
                            }
                            aria-pressed={isMerged}
                            className={`min-h-7 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                              isMerged
                                ? 'bg-[#45d1c6] text-[#0b0e17]'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            Объединить
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onChangeDecision(grp.groupId, {
                                ...decision,
                                action: 'keep_separate',
                              })
                            }
                            aria-pressed={!isMerged}
                            className={`min-h-7 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                              !isMerged
                                ? 'bg-cardElevated text-white border border-lineStrong'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            Раздельно
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {sideEntries.map((side) => (
                          <div
                            key={side.key}
                            className="rounded-lg bg-card border border-line px-2.5 py-2 text-[11px] space-y-0.5"
                          >
                            <div className="text-slate-400 truncate">{side.label}</div>
                            <div className="font-mono text-slate-200 flex items-center gap-2">
                              <span>{side.date}</span>
                              {side.time && <span className="text-slate-400">{side.time}</span>}
                              {side.rating !== null && (
                                <span className="text-[#d6b85a]">
                                  {formatRatingShort(side.rating, ratingFormat)}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {isMerged &&
                        grp.conflicts.map((conflict) => (
                          <ConflictSelector
                            key={conflict.field}
                            conflict={conflict}
                            selectedOptionId={
                              decision.fieldOverrides[conflict.field] ?? conflict.defaultOptionId
                            }
                            onSelect={(optionId) =>
                              onChangeDecision(grp.groupId, {
                                ...decision,
                                fieldOverrides: {
                                  ...decision.fieldOverrides,
                                  [conflict.field]: optionId,
                                },
                              })
                            }
                          />
                        ))}
                    </div>
                  );
                })}

                {conflictedGroups.map((grp) => {
                  const decision = decisions[grp.groupId] ?? {
                    action: 'apply',
                    fieldOverrides: {},
                  };
                  const isSplit = decision.action === 'split';
                  return (
                    <div
                      key={grp.groupId}
                      className="rounded-xl bg-canvas/70 border border-[#f06292]/35 p-3 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-white">
                            {grp.movie.title}{' '}
                            {grp.movie.release_year && (
                              <span className="font-mono text-slate-400">
                                ({grp.movie.release_year})
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-[#f06292]">
                              Конфликт полей ({grp.conflicts.length})
                            </span>
                            {renderSourcesPills(grp.merged.sourcesMask, grp.merged.source)}
                          </div>
                        </div>

                        {mode === 'import' && (
                          <button
                            type="button"
                            onClick={() =>
                              onChangeDecision(grp.groupId, {
                                ...decision,
                                action: isSplit ? 'apply' : 'split',
                              })
                            }
                            className="inline-flex items-center gap-1 min-h-8 px-2.5 py-1 rounded-lg bg-cardElevated hover:bg-white/10 border border-line text-[11px] text-slate-200 transition-colors cursor-pointer"
                          >
                            <Split className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{isSplit ? 'Отменить разъединение' : 'Разъединить'}</span>
                          </button>
                        )}
                      </div>

                      {!isSplit &&
                        grp.conflicts.map((conflict) => (
                          <ConflictSelector
                            key={conflict.field}
                            conflict={conflict}
                            selectedOptionId={
                              decision.fieldOverrides[conflict.field] ?? conflict.defaultOptionId
                            }
                            onSelect={(optionId) =>
                              onChangeDecision(grp.groupId, {
                                ...decision,
                                fieldOverrides: {
                                  ...decision.fieldOverrides,
                                  [conflict.field]: optionId,
                                },
                              })
                            }
                          />
                        ))}
                    </div>
                  );
                })}

                {warnings.map((warn) => (
                  <WarningFixRow
                    key={warn.tempId}
                    warning={warn}
                    onResolve={onResolveWarning}
                    onDismiss={onDismissWarning}
                  />
                ))}
              </>
            )}
          </div>
        )}

        {activeTab === 'auto_merge' && (
          <div className="space-y-2.5">
            {autoMergeGroups.length === 0 ? (
              <div className="rounded-xl bg-canvas/50 border border-line p-5 text-center text-xs text-slate-400">
                Автоматических слияний нет.
              </div>
            ) : (
              autoMergeGroups.map((grp) => {
                const decision = decisions[grp.groupId] ?? {
                  action: 'apply',
                  fieldOverrides: {},
                };
                const isSplit = decision.action === 'split';
                const beforeText = grp.before
                  ? `${grp.before.watchedDate}${grp.before.watchedTime ? ` ${grp.before.watchedTime.slice(0, 5)}` : ''} · ${
                      grp.before.rating !== null
                        ? formatRatingShort(grp.before.rating, ratingFormat)
                        : 'без оценки'
                    }`
                  : `${grp.incomingRows.length} источников`;
                const afterText = `${grp.merged.watchedDate}${
                  grp.merged.watchedTime ? ` ${grp.merged.watchedTime.slice(0, 5)}` : ''
                } · ${
                  grp.merged.rating !== null
                    ? formatRatingShort(grp.merged.rating, ratingFormat)
                    : 'без оценки'
                }${grp.merged.isRewatch ? ' · ↺' : ''}`;

                return (
                  <div
                    key={grp.groupId}
                    className={`rounded-xl bg-canvas/70 border p-3 space-y-2 ${
                      isSplit ? 'border-line opacity-65' : 'border-[#45d1c6]/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          {grp.movie.title}{' '}
                          {grp.movie.release_year && (
                            <span className="font-mono text-slate-400">
                              ({grp.movie.release_year})
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {renderSourcesPills(grp.merged.sourcesMask, grp.merged.source)}
                          {grp.absorbedExistingEntries.length > 0 && (
                            <span className="text-[11px] text-[#f06292]">
                              −{grp.absorbedExistingEntries.length} дубль
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          onChangeDecision(grp.groupId, {
                            ...decision,
                            action: isSplit ? 'apply' : 'split',
                          })
                        }
                        className="inline-flex items-center gap-1 min-h-8 px-2.5 py-1 rounded-lg bg-cardElevated hover:bg-white/10 border border-line text-[11px] text-slate-200 transition-colors cursor-pointer"
                      >
                        <Split className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isSplit ? 'Объединить обратно' : 'Разъединить'}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-lg bg-card border border-line px-2.5 py-1.5">
                        <span className="text-slate-400">Было: </span>
                        <span className="font-mono text-slate-300">{beforeText}</span>
                      </div>
                      <div className="rounded-lg bg-card border border-[#45d1c6]/25 px-2.5 py-1.5">
                        <span className="text-[#45d1c6]">Станет: </span>
                        <span className="font-mono text-white">{afterText}</span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'new' && showNewTab && (
          <div className="space-y-2">
            {newGroups.length === 0 ? (
              <div className="rounded-xl bg-canvas/50 border border-line p-5 text-center text-xs text-slate-400">
                Новых записей нет.
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-line bg-canvas/50 overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-cardElevated text-[11px] font-mono uppercase text-slate-300 sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Фильм</th>
                        <th className="py-2 px-3">Дата</th>
                        <th className="py-2 px-3">Оценка</th>
                        <th className="py-2 px-3">Источник</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60">
                      {newGroups.slice(0, newLimit).map((grp) => (
                        <tr key={grp.groupId}>
                          <td className="py-2 px-3 text-slate-200">
                            {grp.movie.title}{' '}
                            {grp.movie.release_year && (
                              <span className="font-mono text-slate-400">
                                ({grp.movie.release_year})
                              </span>
                            )}
                            {grp.merged.isRewatch && (
                              <span className="ml-1.5 text-[11px] text-[#d6b85a]">↺</span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-300 whitespace-nowrap">
                            {grp.merged.watchedDate}
                            {grp.merged.watchedTime && (
                              <span className="ml-1.5 text-slate-400">
                                {grp.merged.watchedTime.slice(0, 5)}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-[#d6b85a] whitespace-nowrap">
                            {grp.merged.rating !== null
                              ? formatRatingShort(grp.merged.rating, ratingFormat)
                              : '—'}
                          </td>
                          <td className="py-2 px-3">
                            {renderSourcesPills(grp.merged.sourcesMask, grp.merged.source)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {newGroups.length > newLimit && (
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => setNewLimit((n) => n + 25)}
                      className="min-h-8 px-3 py-1.5 rounded-lg bg-cardElevated hover:bg-white/10 border border-line text-xs text-slate-200 transition-colors cursor-pointer"
                    >
                      Показать ещё ({newGroups.length - newLimit})
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'duplicates' && (
          <div className="space-y-2">
            {duplicatesCount === 0 ? (
              <div className="rounded-xl bg-canvas/50 border border-line p-5 text-center text-xs text-slate-400">
                Пропущенных дубликатов нет.
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-line bg-canvas/50 overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-cardElevated text-[11px] font-mono uppercase text-slate-300 sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Фильм</th>
                        <th className="py-2 px-3">Дата</th>
                        <th className="py-2 px-3">Причина</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60">
                      {result.duplicates.slice(0, dupLimit).map((dup) => (
                        <tr key={dup.tempId} className="opacity-75">
                          <td className="py-2 px-3 text-slate-200">
                            {dup.title}{' '}
                            {dup.releaseYear && (
                              <span className="font-mono text-slate-400">({dup.releaseYear})</span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-300 whitespace-nowrap">
                            {dup.watchedDate}
                          </td>
                          <td className="py-2 px-3 text-slate-400">
                            {dup.reason === 'intra_file_duplicate'
                              ? 'Повтор в одном файле'
                              : 'Уже есть в журнале'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {result.duplicates.length > dupLimit && (
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => setDupLimit((n) => n + 25)}
                      className="min-h-8 px-3 py-1.5 rounded-lg bg-cardElevated hover:bg-white/10 border border-line text-xs text-slate-200 transition-colors cursor-pointer"
                    >
                      Показать ещё ({result.duplicates.length - dupLimit})
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
