export type WatchSource =
  | 'manual'
  | 'csv_letterboxd'
  | 'csv_imdb'
  | 'extension'
  | 'txt_diary';

export type TimeOfDayBucket = 0 | 1 | 2 | 3 | null;

export type YearFilter = number | 'all';

export type TasteCategory = 'directors' | 'countries' | 'genres';

export interface MovieRecord {
  id: string;
  tmdb_id: number | null;
  imdb_id: string | null;
  title: string;
  original_title: string | null;
  release_year: number | null;
  runtime_minutes: number | null;
  genres: string[];
  directors: string[];
  countries: string[];
  poster_url: string | null;
}

export interface WatchEntry {
  id: string;
  movie_id: string;
  tmdb_id: number | null;
  imdb_id: string | null;
  title: string;
  original_title: string | null;
  release_year: number | null;
  watched_date: string; // YYYY-MM-DD
  watched_time: string | null; // HH:MM:SS or null (for CSV imports)
  rating: number | null; // 0.5 - 5.0 scale
  is_rewatch: boolean;
  source: WatchSource;
  sources_mask?: number;
  runtime_minutes: number | null;
  runtime_override_minutes: number | null;
  genres: string[];
  directors: string[];
  countries: string[];
  poster_url: string | null;
  import_key: string | null;
  created_at: string;
  /** Optional explicit unique key used by the deterministic demo generator */
  unique_key?: string;
}

export interface ProfileRecord {
  id: string;
  username: string | null;
  timezone: string;
  preferences: Record<string, unknown>;
}

export interface TmdbSearchResult {
  tmdbId: number;
  title: string;
  originalTitle: string | null;
  releaseYear: number | null;
  posterUrl: string | null;
  overview: string;
}

export interface RewatchSummaryItem {
  id: string;
  title: string;
  watchedDate: string;
  dateLabel: string;
}

export interface Tier1KPIResult {
  allTimeTotal: number;
  allTimeUnique: number;
  allTimeRewatches: number;
  allTimeNewCount: number;
  yearTotal: number;
  yearNewCount: number;
  yearRewatches: number;
  yearRewatchPct: string;
  recentRewatches: RewatchSummaryItem[];
  activeMonthLabel: string;
  activeMonthSubtitle: string;
  monthTotal: number;
  monthRewatches: number;
  weekTotal: number;
  weekRewatches: number;
  yearIndex: number;
  daysElapsedYear: number;
  yearProjection: number | null;
  monthIndex: number;
  monthDaysElapsed: number;
  isMonthAboveYearPace: boolean;
}

export interface CumulativePoint365 {
  doy: number;
  dateLabel: string;
  monthTick: string;
  y2024: number;
  y2025: number;
  y2026: number;
  yoyDelta26vs25: number;
  byYear: Record<number, number>;
  yoyDelta: number | null;
  latestYear: number | null;
  prevYear: number | null;
}

export interface IndexTrajectoryPoint {
  doy: number;
  label: string;
  tooltipTitle: string;
  index: number;
  films: number;
}

export interface MonthlyYearPoint {
  month: string;
  monthIndex: number;
  y2024: number;
  y2025: number;
  y2026: number;
  byYear: Record<number, number>;
}

export interface DayOfWeekPoint {
  dowIndex: number;
  label: string;
  count: number;
  isPeak: boolean;
}

export interface DayOfWeekSummary {
  points: DayOfWeekPoint[];
  peakLabel: string;
  peakCount: number;
}

export interface TimeOfDayPoint {
  bucket: 0 | 1 | 2 | 3;
  label: string;
  count: number;
  percentage: number;
  color: string;
}

export interface TimeOfDaySummary {
  hasTimeData: boolean;
  totalWithTime: number;
  points: TimeOfDayPoint[];
}

export interface HeatmapCell {
  doy: number;
  dateStr: string;
  dateLabel: string;
  count: number;
  intensity: 0 | 1 | 2 | 3 | 4;
  isFuture: boolean;
  titles: string[];
}

export interface HeatmapSummary {
  year: number | 'all';
  cells: HeatmapCell[];
  activeDays: number;
  maxStreak: number;
  maxCount: number;
  foldedActiveDays?: number;
}

export interface RatingDistPoint {
  bucket: string;
  ratingValue: number;
  count: number;
}

export interface RatingTrendPoint {
  month: string;
  avgRating: number | null;
  count: number;
}

export interface RatingsSummary {
  averageRating: number;
  ratedCount: number;
  distribution: RatingDistPoint[];
  monthlyTrend: RatingTrendPoint[];
}

export interface ReleaseEraPoint {
  label: string;
  count: number;
  color: string;
}

export interface ReleaseErasSummary {
  points: ReleaseEraPoint[];
  classicCount: number;
  classicSharePct: number;
}

export interface RuntimeMonthPoint {
  month: string;
  hours: number;
  minutes: number;
}

export interface RuntimeSummary {
  points: RuntimeMonthPoint[];
  totalMinutes: number;
  totalHours: number;
  totalDays: string;
}

export interface TasteAccentItem {
  rank: number;
  name: string;
  count: number;
  pct: number;
  barPct: number;
  shareOfTotalPct: number;
  avgRating: string;
}

export type ImportFileSubtype =
  | 'letterboxd_diary'
  | 'letterboxd_ratings'
  | 'letterboxd_watched'
  | 'imdb_ratings'
  | 'cinelog_csv'
  | 'txt_diary'
  | 'cinelog_json';

export type DatePrecision =
  | 'exact_watch_time'
  | 'exact_watch_date'
  | 'logged_date'
  | 'rated_date'
  | 'approximate';

export interface RawImportRow {
  tempId: string;
  fileId: string;
  fileName: string;
  rowIndex: number;
  fileSubtype: ImportFileSubtype;
  datePrecision: DatePrecision;
  source: WatchSource;
  sourcesMask: number;
  title: string;
  originalTitleHint: string | null;
  releaseYear: number | null;
  watchedDate: string; // YYYY-MM-DD
  loggedDate: string | null; // Letterboxd diary "Date" (when logged)
  watchedTime: string | null; // HH:MM:SS
  rating: number | null; // 0.5 - 5.0
  explicitRewatch: boolean;
  imdbId: string | null;
  tmdbId: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  directors: string[];
  countries: string[];
}

export interface ImportWarningRow {
  tempId: string;
  fileId: string;
  fileName: string;
  rowIndex: number;
  fileSubtype: ImportFileSubtype;
  source: WatchSource;
  title: string;
  originalTitleHint: string | null;
  releaseYear: number | null;
  rawDate: string;
  watchedTime: string | null;
  rating: number | null;
  explicitRewatch: boolean;
  imdbId: string | null;
  tmdbId: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  directors: string[];
  countries: string[];
  reason: 'missing_date' | 'invalid_date';
  message: string;
}

export interface ParseImportResult {
  rows: RawImportRow[];
  warnings: ImportWarningRow[];
  skippedNonMoviesCount: number;
  fileId: string;
  fileName: string;
  fileSubtype: ImportFileSubtype;
}

export interface ResolvedImportRow extends RawImportRow {
  resolvedMovie: MovieRecord;
  canonicalFilmKey: string;
  matchSource: 'existing_cache' | 'tmdb_proxy' | 'demo_catalog' | 'fallback';
}

export type ProbableMatchReason =
  | 'midnight_crossover'
  | 'imdb_or_rated_delay'
  | 'adjacent_day_same_rating'
  | 'adjacent_day_diff_source';

export type FieldConflictField =
  | 'watched_date'
  | 'watched_time'
  | 'rating'
  | 'is_rewatch'
  | 'runtime_override_minutes';

export interface FieldConflictOption<T = string | number | boolean | null> {
  optionId: string;
  value: T;
  label: string;
  sourceLabel: string;
  isDefault: boolean;
}

export interface FieldConflict {
  field: FieldConflictField;
  fieldLabel: string;
  options: FieldConflictOption[];
  defaultOptionId: string;
}

export type ReconciledGroupKind =
  | 'new'
  | 'auto_merge'
  | 'conflicted'
  | 'probable_match'
  | 'exact_duplicate';

export interface ReconciledSnapshot {
  movieId: string;
  tmdbId: number | null;
  imdbId: string | null;
  title: string;
  originalTitle: string | null;
  releaseYear: number | null;
  watchedDate: string;
  watchedTime: string | null;
  rating: number | null;
  isRewatch: boolean;
  source: WatchSource;
  sourcesMask: number;
  runtimeOverrideMinutes: number | null;
}

export interface ReconciledDuplicateNote {
  tempId: string;
  fileId: string;
  fileName: string;
  rowIndex: number;
  title: string;
  releaseYear: number | null;
  watchedDate: string;
  watchedTime: string | null;
  rating: number | null;
  source: WatchSource;
  reason: 'intra_file_duplicate' | 'exact_existing_duplicate';
}

export interface ReconcileGroup {
  groupId: string;
  kind: ReconciledGroupKind;
  canonicalFilmKey: string;
  movie: MovieRecord;
  existingEntry: WatchEntry | null;
  absorbedExistingEntries: WatchEntry[];
  incomingRows: ResolvedImportRow[];
  intraFileDuplicates: ReconciledDuplicateNote[];
  before: ReconciledSnapshot | null;
  merged: ReconciledSnapshot;
  conflicts: FieldConflict[];
  probableMatchReason: ProbableMatchReason | null;
  dayDelta: number | null;
}

export interface ReconcileResult {
  groups: ReconcileGroup[];
  duplicates: ReconciledDuplicateNote[];
}

export interface GroupUserDecision {
  action: 'apply' | 'merge' | 'keep_separate' | 'split' | 'skip';
  fieldOverrides: Partial<Record<FieldConflictField, string>>; // field -> optionId
}

export type UserDecisionMap = Record<string, GroupUserDecision>;

export interface ImportPlanInsert {
  movie_id: string;
  watched_date: string;
  watched_time_min: number | null;
  rating_x2: number | null;
  is_rewatch: boolean;
  source: WatchSource;
  sources_mask: number;
  runtime_override_minutes: number | null;
  import_key: string;
}

export interface ImportPlanUpdate {
  id: string;
  movie_id?: string;
  watched_date?: string;
  watched_time_min?: number | null;
  rating_x2?: number | null;
  is_rewatch?: boolean;
  source?: WatchSource;
  sources_mask?: number;
  runtime_override_minutes?: number | null;
  import_key?: string;
}

export interface ImportCommitPlan {
  inserts: ImportPlanInsert[];
  updates: ImportPlanUpdate[];
  deletes: string[];
  summary: {
    newCount: number;
    mergedCount: number;
    updatedCount: number;
    deletedCount: number;
    duplicateCount: number;
    unresolvedConflictsCount: number;
    probablePendingCount: number;
  };
}

export interface ApplyImportPlanResult {
  inserted: number;
  updated: number;
  deleted: number;
}

export interface ReferenceDateContext {
  year: number;
  monthIndex: number; // 0-11
  day: number;
  dayOfYear: number;
}

export interface TmdbBatchStats {
  total: number;
  matched: number;
  unmatched: number;
  tmdbConfigured: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  unmatchedTitles: string[];
}

export interface ReenrichSummary {
  totalProcessed: number;
  matchedCount: number;
  mergedCount: number;
  refreshedCount: number;
  unmatchedCount: number;
  tmdbConfigured: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  unmatchedTitles: string[];
}
