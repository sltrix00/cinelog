import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { resolveMonthlyLegendYears, toggleMonthlyComparisonYear } from '../lib/analytics';
import { getYearColor } from '../lib/demoData';

export type ChartYearSelectorVariant = 'centered' | 'compact';

interface ChartYearSelectorProps {
  activeYears: number[];
  onChangeActiveYears: (next: number[]) => void;
  journalYears?: number[];
  maxActiveYears?: number;
  maxVisibleYears?: number;
  variant?: ChartYearSelectorVariant;
  className?: string;
}

/**
 * Shared year-chip selector with an overflow archive picker for multi-year comparison charts.
 */
export function ChartYearSelector({
  activeYears,
  onChangeActiveYears,
  journalYears,
  maxActiveYears = 4,
  maxVisibleYears = 5,
  variant = 'centered',
  className = '',
}: ChartYearSelectorProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [pickerOpen]);

  const sortedActiveYears = useMemo(
    () => Array.from(new Set(activeYears)).sort((a, b) => a - b),
    [activeYears]
  );

  const poolYears = useMemo(
    () =>
      journalYears && journalYears.length > 0
        ? Array.from(new Set(journalYears)).sort((a, b) => a - b)
        : sortedActiveYears,
    [journalYears, sortedActiveYears]
  );

  const { visibleYears, overflowYears } = useMemo(
    () => resolveMonthlyLegendYears(poolYears, sortedActiveYears, maxVisibleYears),
    [poolYears, sortedActiveYears, maxVisibleYears]
  );

  const handleToggleYear = (year: number) => {
    onChangeActiveYears(toggleMonthlyComparisonYear(sortedActiveYears, year, maxActiveYears));
  };

  const handleAddOverflowYear = (year: number) => {
    onChangeActiveYears(toggleMonthlyComparisonYear(sortedActiveYears, year, maxActiveYears));
    setPickerOpen(false);
  };

  const isCentered = variant === 'centered';

  return (
    <div
      className={`flex flex-wrap items-center tabular-nums text-xs ${
        isCentered ? 'justify-center gap-2.5' : 'gap-1.5'
      } ${className}`.trim()}
    >
      {visibleYears.map((yr) => {
        const isActive = sortedActiveYears.includes(yr);
        const isOnlyActive = isActive && sortedActiveYears.length === 1;
        const color = getYearColor(yr);
        return (
          <button
            key={yr}
            type="button"
            aria-pressed={isActive}
            onClick={() => handleToggleYear(yr)}
            title={
              isOnlyActive
                ? 'На графике должен остаться хотя бы один год'
                : isActive
                  ? `Убрать ${yr} из графика`
                  : `Добавить ${yr} в график`
            }
            className={`inline-flex items-center border transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6] ${
              isCentered ? 'gap-2 min-h-9 px-3 py-1.5 rounded-xl' : 'gap-1.5 min-h-8 px-2.5 py-1 rounded-lg'
            } ${
              isActive
                ? 'bg-canvas/70 border-lineStrong text-slate-100 hover:border-slate-500'
                : `${
                    isCentered ? 'bg-canvas/30 opacity-50' : 'bg-transparent opacity-55'
                  } border-line/70 text-slate-400 hover:opacity-90 hover:text-slate-200 hover:border-lineStrong`
            }`}
          >
            {isCentered ? (
              <span
                className="w-7 h-3 rounded-[2px] border-2 bg-transparent inline-block"
                style={{ borderColor: color }}
                aria-hidden="true"
              />
            ) : (
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0 transition-opacity"
                style={{
                  backgroundColor: isActive ? color : 'transparent',
                  border: `2px solid ${color}`,
                }}
                aria-hidden="true"
              />
            )}
            <span>{yr}</span>
          </button>
        );
      })}

      {overflowYears.length > 0 && (
        <div ref={pickerRef} className="relative">
          <button
            type="button"
            onClick={() => setPickerOpen((prev) => !prev)}
            aria-label="Выбрать более ранний год"
            aria-expanded={pickerOpen}
            aria-haspopup="listbox"
            title="Добавить год из архива"
            className={`inline-flex items-center justify-center border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6] ${
              isCentered ? 'w-9 h-9 rounded-xl' : 'w-8 h-8 rounded-lg'
            } ${
              pickerOpen
                ? 'bg-cardElevated border-lineStrong text-white'
                : 'bg-canvas/60 border-line text-slate-300 hover:text-white hover:border-lineStrong'
            }`}
          >
            <Plus className={isCentered ? 'w-4 h-4' : 'w-3.5 h-3.5'} aria-hidden="true" />
          </button>

          {pickerOpen && (
            <div
              role="listbox"
              aria-label="Доступные годы"
              className={`absolute right-0 top-full mt-2 z-30 ${
                isCentered ? 'min-w-[128px]' : 'min-w-[124px]'
              } max-h-56 overflow-y-auto rounded-xl bg-cardElevated border border-lineStrong shadow-xl p-1.5 space-y-0.5`}
            >
              {overflowYears.map((yr) => (
                <button
                  key={yr}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => handleAddOverflowYear(yr)}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs tabular-nums text-slate-200 hover:bg-canvas/80 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#45d1c6]"
                >
                  {isCentered ? (
                    <span
                      className="w-5 h-2.5 rounded-[2px] border-2 bg-transparent shrink-0"
                      style={{ borderColor: getYearColor(yr) }}
                      aria-hidden="true"
                    />
                  ) : (
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: getYearColor(yr) }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{yr}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
