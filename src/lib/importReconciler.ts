import type {
  DatePrecision,
  FieldConflict,
  FieldConflictField,
  FieldConflictOption,
  GroupUserDecision,
  ImportCommitPlan,
  ImportFileSubtype,
  ImportPlanInsert,
  ImportPlanUpdate,
  MovieRecord,
  ProbableMatchReason,
  ReconciledDuplicateNote,
  ReconciledGroupKind,
  ReconciledSnapshot,
  ReconcileGroup,
  ReconcileResult,
  ResolvedImportRow,
  UserDecisionMap,
  WatchEntry,
  WatchSource,
} from '../types/cinelog';
import { getCanonicalFilmKey, getCanonicalFilmKeyForEntry } from './titleNormalization';
import {
  formatWatchSourceLabel,
  halfStarsToRating,
  mergeSourceMasks,
  minutesToTimeString,
  ratingToHalfStars,
  sourceToMask,
  timeStringToMinutes,
} from './watchLogCodec';

const SOURCE_PRIORITY: Readonly<Record<WatchSource, number>> = {
  manual: 5,
  extension: 4,
  txt_diary: 3,
  csv_letterboxd: 2,
  csv_imdb: 1,
};

const DATE_PRECISION_PRIORITY: Readonly<Record<DatePrecision, number>> = {
  exact_watch_time: 6,
  exact_watch_date: 5,
  logged_date: 3,
  rated_date: 2,
  approximate: 1,
};
const EXISTING_DATE_PRIORITY = 4;

interface InternalSlot {
  slotId: string;
  fileId: string;
  fileName: string;
  primaryRow: ResolvedImportRow;
  linkedRows: ResolvedImportRow[];
  extraDuplicates: ReconciledDuplicateNote[];
}

interface InternalCluster {
  clusterId: string;
  canonicalFilmKey: string;
  movie: MovieRecord;
  existingEntries: WatchEntry[];
  incomingRows: ResolvedImportRow[];
  linkedLoggedRows: ResolvedImportRow[];
  intraFileDuplicates: ReconciledDuplicateNote[];
  fileIds: Set<string>;
  anchorDate: string;
  anchorTimeMin: number | null;
}

function entryToMovieRecord(entry: WatchEntry): MovieRecord {
  return {
    id: entry.movie_id,
    tmdb_id: entry.tmdb_id,
    imdb_id: entry.imdb_id,
    title: entry.title,
    original_title: entry.original_title,
    release_year: entry.release_year,
    runtime_minutes: entry.runtime_minutes,
    genres: entry.genres,
    directors: entry.directors,
    countries: entry.countries,
    poster_url: entry.poster_url,
  };
}

function parseDateUtcMs(isoDate: string): number {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 0;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function dateDiffDays(a: string, b: string): number {
  return Math.round((parseDateUtcMs(b) - parseDateUtcMs(a)) / 86_400_000);
}

function getDatePriorityForRow(row: ResolvedImportRow): number {
  return DATE_PRECISION_PRIORITY[row.datePrecision] ?? 1;
}

function getTimePriorityForRow(row: ResolvedImportRow): number {
  if (row.source === 'extension') return 5;
  if (row.source === 'manual') return 4;
  if (row.source === 'txt_diary') return 2;
  return 1;
}

function getTimePriorityForExisting(entry: WatchEntry): number {
  if (entry.source === 'extension') return 5;
  if (entry.source === 'manual') return 4;
  return 3;
}

function getRatingPriorityForRow(row: ResolvedImportRow): number {
  if (row.source === 'manual') return 5;
  if (row.fileSubtype === 'letterboxd_diary') return 4;
  if (row.fileSubtype === 'letterboxd_ratings') return 3;
  if (row.source === 'txt_diary') return 2;
  if (row.source === 'csv_imdb') return 1;
  return 3;
}

function getRatingPriorityForExisting(entry: WatchEntry): number {
  if (entry.source === 'manual' || entry.source === 'extension') return 6;
  return 5.5;
}

function getSubtypeLabel(subtype: ImportFileSubtype, fileName: string): string {
  switch (subtype) {
    case 'letterboxd_diary':
      return `Letterboxd Diary (${fileName})`;
    case 'letterboxd_ratings':
      return `Letterboxd Ratings (${fileName})`;
    case 'letterboxd_watched':
      return `Letterboxd Watched (${fileName})`;
    case 'imdb_ratings':
      return `IMDb (${fileName})`;
    case 'txt_diary':
      return `TXT-дневник (${fileName})`;
    case 'cinelog_csv':
      return `Cinelog CSV (${fileName})`;
    case 'cinelog_json':
      return `Cinelog JSON (${fileName})`;
  }
}

function pickHigherSource(sources: WatchSource[]): WatchSource {
  let best: WatchSource = sources[0] ?? 'csv_letterboxd';
  for (const s of sources) {
    if ((SOURCE_PRIORITY[s] ?? 0) > (SOURCE_PRIORITY[best] ?? 0)) {
      best = s;
    }
  }
  return best;
}

function makeDuplicateNote(
  row: ResolvedImportRow,
  reason: 'intra_file_duplicate' | 'exact_existing_duplicate'
): ReconciledDuplicateNote {
  return {
    tempId: row.tempId,
    fileId: row.fileId,
    fileName: row.fileName,
    rowIndex: row.rowIndex,
    title: row.title,
    releaseYear: row.releaseYear,
    watchedDate: row.watchedDate,
    watchedTime: row.watchedTime,
    rating: row.rating,
    source: row.source,
    reason,
  };
}

function splitIntraFileSlots(rows: ResolvedImportRow[]): InternalSlot[] {
  const byGroup = new Map<string, ResolvedImportRow[]>();
  for (const row of rows) {
    const key = `${row.canonicalFilmKey}::${row.fileId}::${row.watchedDate}`;
    const list = byGroup.get(key) ?? [];
    list.push(row);
    byGroup.set(key, list);
  }

  const allSlots: InternalSlot[] = [];

  for (const groupRows of byGroup.values()) {
    const sorted = [...groupRows].sort((a, b) => {
      const ta = timeStringToMinutes(a.watchedTime) ?? 9999;
      const tb = timeStringToMinutes(b.watchedTime) ?? 9999;
      if (ta !== tb) return ta - tb;
      return a.rowIndex - b.rowIndex;
    });

    const slots: InternalSlot[] = [];
    for (const row of sorted) {
      if (slots.length === 0) {
        slots.push({
          slotId: `slot:${row.tempId}`,
          fileId: row.fileId,
          fileName: row.fileName,
          primaryRow: row,
          linkedRows: [],
          extraDuplicates: [],
        });
        continue;
      }

      const prevSlot = slots[slots.length - 1];
      const prevTime = timeStringToMinutes(prevSlot.primaryRow.watchedTime);
      const currTime = timeStringToMinutes(row.watchedTime);
      const isDistinctTimeSlot =
        prevTime !== null && currTime !== null && Math.abs(currTime - prevTime) > 15;

      if (row.explicitRewatch || isDistinctTimeSlot) {
        slots.push({
          slotId: `slot:${row.tempId}`,
          fileId: row.fileId,
          fileName: row.fileName,
          primaryRow: row,
          linkedRows: [],
          extraDuplicates: [],
        });
      } else {
        prevSlot.extraDuplicates.push(makeDuplicateNote(row, 'intra_file_duplicate'));
      }
    }

    allSlots.push(...slots);
  }

  return allSlots;
}

function linkLetterboxdLoggedDateSlots(slots: InternalSlot[]): InternalSlot[] {
  const byFilm = new Map<string, InternalSlot[]>();
  for (const slot of slots) {
    const list = byFilm.get(slot.primaryRow.canonicalFilmKey) ?? [];
    list.push(slot);
    byFilm.set(slot.primaryRow.canonicalFilmKey, list);
  }

  const absorbedSlotIds = new Set<string>();

  for (const filmSlots of byFilm.values()) {
    const diarySlots = filmSlots.filter(
      (s) => s.primaryRow.fileSubtype === 'letterboxd_diary' && s.primaryRow.loggedDate !== null
    );
    if (diarySlots.length === 0) continue;

    const companionSlots = filmSlots.filter(
      (s) =>
        s.primaryRow.fileSubtype === 'letterboxd_ratings' ||
        s.primaryRow.fileSubtype === 'letterboxd_watched'
    );

    const usedDiaryForFile = new Set<string>();
    for (const comp of companionSlots) {
      const target = diarySlots.find(
        (d) =>
          d.fileId !== comp.fileId &&
          !usedDiaryForFile.has(`${d.slotId}::${comp.fileId}`) &&
          (d.primaryRow.loggedDate === comp.primaryRow.watchedDate ||
            d.primaryRow.watchedDate === comp.primaryRow.watchedDate)
      );
      if (target) {
        usedDiaryForFile.add(`${target.slotId}::${comp.fileId}`);
        target.linkedRows.push(comp.primaryRow, ...comp.linkedRows);
        target.extraDuplicates.push(...comp.extraDuplicates);
        absorbedSlotIds.add(comp.slotId);
      }
    }
  }

  return slots.filter((s) => !absorbedSlotIds.has(s.slotId));
}

function clusterExistingEntriesSameDay(
  entries: WatchEntry[],
  groupDuplicates: boolean
): InternalCluster[] {
  const byFilmDate = new Map<string, WatchEntry[]>();
  for (const entry of entries) {
    const key = `${getCanonicalFilmKeyForEntry(entry)}::${entry.watched_date}`;
    const list = byFilmDate.get(key) ?? [];
    list.push(entry);
    byFilmDate.set(key, list);
  }

  const clusters: InternalCluster[] = [];

  for (const dayEntries of byFilmDate.values()) {
    const sorted = [...dayEntries].sort((a, b) => {
      const ta = timeStringToMinutes(a.watched_time) ?? 9999;
      const tb = timeStringToMinutes(b.watched_time) ?? 9999;
      if (ta !== tb) return ta - tb;
      const pa = SOURCE_PRIORITY[a.source] ?? 0;
      const pb = SOURCE_PRIORITY[b.source] ?? 0;
      if (pa !== pb) return pb - pa;
      return a.id.localeCompare(b.id, undefined, { numeric: true });
    });

    if (!groupDuplicates) {
      for (const entry of sorted) {
        clusters.push({
          clusterId: `ex:${entry.id}`,
          canonicalFilmKey: getCanonicalFilmKeyForEntry(entry),
          movie: entryToMovieRecord(entry),
          existingEntries: [entry],
          incomingRows: [],
          linkedLoggedRows: [],
          intraFileDuplicates: [],
          fileIds: new Set<string>(),
          anchorDate: entry.watched_date,
          anchorTimeMin: timeStringToMinutes(entry.watched_time),
        });
      }
      continue;
    }

    const dayClusters: InternalCluster[] = [];
    for (const entry of sorted) {
      const tEntry = timeStringToMinutes(entry.watched_time);
      const match = dayClusters.find((c) => {
        if (c.anchorTimeMin !== null && tEntry !== null) {
          return Math.abs(c.anchorTimeMin - tEntry) <= 15;
        }
        return true;
      });
      if (match) {
        match.existingEntries.push(entry);
        if (match.anchorTimeMin === null && tEntry !== null) {
          match.anchorTimeMin = tEntry;
        }
      } else {
        dayClusters.push({
          clusterId: `ex:${entry.id}`,
          canonicalFilmKey: getCanonicalFilmKeyForEntry(entry),
          movie: entryToMovieRecord(entry),
          existingEntries: [entry],
          incomingRows: [],
          linkedLoggedRows: [],
          intraFileDuplicates: [],
          fileIds: new Set<string>(),
          anchorDate: entry.watched_date,
          anchorTimeMin: tEntry,
        });
      }
    }
    clusters.push(...dayClusters);
  }

  return clusters;
}

function mergeFieldsAndDetectConflicts(
  cluster: InternalCluster,
  options?: { isProbableMerged?: boolean }
): {
  before: ReconciledSnapshot | null;
  merged: ReconciledSnapshot;
  conflicts: FieldConflict[];
  survivor: WatchEntry | null;
  absorbed: WatchEntry[];
} {
  // Choose primary existing survivor if multiple existing entries are merged
  const sortedExisting = [...cluster.existingEntries].sort((a, b) => {
    const pa = SOURCE_PRIORITY[a.source] ?? 0;
    const pb = SOURCE_PRIORITY[b.source] ?? 0;
    if (pa !== pb) return pb - pa;
    const ta = a.watched_time ? 1 : 0;
    const tb = b.watched_time ? 1 : 0;
    if (ta !== tb) return tb - ta;
    const ra = a.rating !== null ? 1 : 0;
    const rb = b.rating !== null ? 1 : 0;
    if (ra !== rb) return rb - ra;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  const survivor = sortedExisting[0] ?? null;
  const absorbed = sortedExisting.slice(1);
  const allIncoming = [...cluster.incomingRows, ...cluster.linkedLoggedRows];

  const before: ReconciledSnapshot | null = survivor
    ? {
        movieId: survivor.movie_id,
        tmdbId: survivor.tmdb_id,
        imdbId: survivor.imdb_id,
        title: survivor.title,
        originalTitle: survivor.original_title,
        releaseYear: survivor.release_year,
        watchedDate: survivor.watched_date,
        watchedTime: survivor.watched_time,
        rating: survivor.rating,
        isRewatch: survivor.is_rewatch,
        source: survivor.source,
        sourcesMask:
          typeof survivor.sources_mask === 'number' && survivor.sources_mask > 0
            ? survivor.sources_mask
            : sourceToMask(survivor.source),
        runtimeOverrideMinutes: survivor.runtime_override_minutes,
      }
    : null;

  const conflicts: FieldConflict[] = [];

  // 1. watched_date (linkedLoggedRows from Letterboxd ratings/watched matched via loggedDate do not introduce date conflicts)
  interface Candidate<T> {
    value: T;
    priority: number;
    sourceLabel: string;
  }

  const dateCandidates: Candidate<string>[] = [];
  for (const ex of sortedExisting) {
    dateCandidates.push({
      value: ex.watched_date,
      priority: EXISTING_DATE_PRIORITY + (ex.watched_time ? 0.5 : 0),
      sourceLabel: `В журнале (${formatWatchSourceLabel(ex.source)})`,
    });
  }
  for (const row of cluster.incomingRows) {
    dateCandidates.push({
      value: row.watchedDate,
      priority: getDatePriorityForRow(row),
      sourceLabel: getSubtypeLabel(row.fileSubtype, row.fileName),
    });
  }
  dateCandidates.sort((a, b) => b.priority - a.priority);
  const defaultDate = dateCandidates[0]?.value ?? cluster.anchorDate;

  const distinctDateOptions = new Map<string, FieldConflictOption<string>>();
  for (const c of dateCandidates) {
    if (!distinctDateOptions.has(c.value)) {
      distinctDateOptions.set(c.value, {
        optionId: `date:${c.value}`,
        value: c.value,
        label: c.value,
        sourceLabel: c.sourceLabel,
        isDefault: c.value === defaultDate,
      });
    }
  }
  if (distinctDateOptions.size > 1) {
    const opts = Array.from(distinctDateOptions.values());
    conflicts.push({
      field: 'watched_date',
      fieldLabel: 'Дата просмотра',
      options: opts,
      defaultOptionId: `date:${defaultDate}`,
    });
  }

  // 2. watched_time (<= 5 min difference is NOT a conflict)
  const timeCandidates: Candidate<string>[] = [];
  for (const ex of sortedExisting) {
    if (ex.watched_time) {
      timeCandidates.push({
        value: ex.watched_time,
        priority: getTimePriorityForExisting(ex),
        sourceLabel: `В журнале (${formatWatchSourceLabel(ex.source)})`,
      });
    }
  }
  for (const row of allIncoming) {
    if (row.watchedTime) {
      timeCandidates.push({
        value: row.watchedTime,
        priority: getTimePriorityForRow(row),
        sourceLabel: getSubtypeLabel(row.fileSubtype, row.fileName),
      });
    }
  }
  timeCandidates.sort((a, b) => b.priority - a.priority);
  const defaultTime = timeCandidates[0]?.value ?? null;

  if (timeCandidates.length > 1) {
    const mins = timeCandidates
      .map((t) => timeStringToMinutes(t.value))
      .filter((m): m is number => m !== null);
    const minT = Math.min(...mins);
    const maxT = Math.max(...mins);
    if (maxT - minT > 5) {
      const distinctTimeOptions = new Map<string, FieldConflictOption<string>>();
      for (const c of timeCandidates) {
        const key = c.value.slice(0, 5);
        if (!distinctTimeOptions.has(key)) {
          distinctTimeOptions.set(key, {
            optionId: `time:${c.value}`,
            value: c.value,
            label: key,
            sourceLabel: c.sourceLabel,
            isDefault: c.value === defaultTime,
          });
        }
      }
      if (distinctTimeOptions.size > 1) {
        const opts = Array.from(distinctTimeOptions.values());
        conflicts.push({
          field: 'watched_time',
          fieldLabel: 'Время просмотра',
          options: opts,
          defaultOptionId: `time:${defaultTime}`,
        });
      }
    }
  }

  // 3. rating
  const ratingCandidates: Candidate<number>[] = [];
  for (const ex of sortedExisting) {
    if (ex.rating !== null) {
      ratingCandidates.push({
        value: ex.rating,
        priority: getRatingPriorityForExisting(ex),
        sourceLabel: `В журнале (${formatWatchSourceLabel(ex.source)})`,
      });
    }
  }
  for (const row of allIncoming) {
    if (row.rating !== null) {
      ratingCandidates.push({
        value: row.rating,
        priority: getRatingPriorityForRow(row),
        sourceLabel: getSubtypeLabel(row.fileSubtype, row.fileName),
      });
    }
  }
  ratingCandidates.sort((a, b) => b.priority - a.priority);
  const defaultRating = ratingCandidates[0]?.value ?? null;

  const distinctRatingOptions = new Map<number, FieldConflictOption<number>>();
  for (const c of ratingCandidates) {
    if (!distinctRatingOptions.has(c.value)) {
      distinctRatingOptions.set(c.value, {
        optionId: `rating:${c.value}`,
        value: c.value,
        label: `${c.value.toFixed(1)} ★`,
        sourceLabel: c.sourceLabel,
        isDefault: c.value === defaultRating,
      });
    }
  }
  if (distinctRatingOptions.size > 1) {
    const opts = Array.from(distinctRatingOptions.values());
    conflicts.push({
      field: 'rating',
      fieldLabel: 'Оценка',
      options: opts,
      defaultOptionId: `rating:${defaultRating}`,
    });
  }

  // 4. is_rewatch (OR across existing + incoming; retroactive chronology runs in buildImportCommitPlan)
  const isRewatch =
    sortedExisting.some((e) => e.is_rewatch) ||
    allIncoming.some((r) => r.explicitRewatch);

  // 5. source & sources_mask
  const allSources: WatchSource[] = [
    ...sortedExisting.map((e) => e.source),
    ...allIncoming.map((r) => r.source),
  ];
  const mergedSource = pickHigherSource(allSources);
  const sourcesMask = mergeSourceMasks(
    ...sortedExisting.map((e) => mergeSourceMasks(e.sources_mask, sourceToMask(e.source))),
    ...allIncoming.map((r) => mergeSourceMasks(r.sourcesMask, sourceToMask(r.source)))
  );

  // 6. runtime_override_minutes (never fabricate an override from IMDb/CSV when TMDB runtime exists)
  let runtimeOverrideMinutes: number | null = survivor?.runtime_override_minutes ?? null;
  if (cluster.movie.tmdb_id === null || cluster.movie.runtime_minutes === null) {
    if (runtimeOverrideMinutes === null) {
      const fallbackRuntime = allIncoming.find(
        (r) =>
          r.runtimeMinutes !== null &&
          r.runtimeMinutes !== cluster.movie.runtime_minutes
      )?.runtimeMinutes;
      runtimeOverrideMinutes = fallbackRuntime ?? null;
    }
  }

  // Avoid unused flag lint while documenting intent
  void options?.isProbableMerged;

  return {
    before,
    merged: {
      movieId: cluster.movie.id,
      tmdbId: cluster.movie.tmdb_id,
      imdbId: cluster.movie.imdb_id,
      title: cluster.movie.title,
      originalTitle: cluster.movie.original_title,
      releaseYear: cluster.movie.release_year,
      watchedDate: defaultDate,
      watchedTime: defaultTime,
      rating: defaultRating,
      isRewatch,
      source: mergedSource,
      sourcesMask,
      runtimeOverrideMinutes,
    },
    conflicts,
    survivor,
    absorbed,
  };
}

function snapshotsEqual(a: ReconciledSnapshot, b: ReconciledSnapshot): boolean {
  return (
    a.movieId === b.movieId &&
    a.watchedDate === b.watchedDate &&
    (a.watchedTime ?? null) === (b.watchedTime ?? null) &&
    a.rating === b.rating &&
    a.isRewatch === b.isRewatch &&
    a.source === b.source &&
    a.sourcesMask === b.sourcesMask &&
    (a.runtimeOverrideMinutes ?? null) === (b.runtimeOverrideMinutes ?? null)
  );
}

function classifyProbableMatchReason(
  earlier: InternalCluster,
  later: InternalCluster
): ProbableMatchReason {
  const earlierMin = earlier.anchorTimeMin;
  const laterMin = later.anchorTimeMin;

  if ((earlierMin !== null && earlierMin >= 22 * 60) || (laterMin !== null && laterMin <= 4 * 60)) {
    return 'midnight_crossover';
  }

  const laterHasDelayedDate =
    later.incomingRows.some(
      (r) =>
        r.datePrecision === 'rated_date' ||
        r.datePrecision === 'logged_date' ||
        r.source === 'csv_imdb'
    ) ||
    (later.existingEntries.length > 0 &&
      later.existingEntries.some((e) => e.source === 'csv_imdb'));

  const earlierHasActualDate =
    earlier.existingEntries.some((e) => e.source !== 'csv_imdb') ||
    earlier.incomingRows.some(
      (r) => r.datePrecision === 'exact_watch_time' || r.datePrecision === 'exact_watch_date'
    );

  if (laterHasDelayedDate && earlierHasActualDate) {
    return 'imdb_or_rated_delay';
  }

  const earlierRating =
    earlier.existingEntries[0]?.rating ?? earlier.incomingRows.find((r) => r.rating !== null)?.rating ?? null;
  const laterRating =
    later.existingEntries[0]?.rating ?? later.incomingRows.find((r) => r.rating !== null)?.rating ?? null;

  if (earlierRating !== null && laterRating !== null && earlierRating === laterRating) {
    return 'adjacent_day_same_rating';
  }

  return 'adjacent_day_diff_source';
}

function clustersCanProbablePair(a: InternalCluster, b: InternalCluster): boolean {
  if (Math.abs(dateDiffDays(a.anchorDate, b.anchorDate)) !== 1) return false;
  for (const fid of a.fileIds) {
    if (b.fileIds.has(fid)) return false;
  }
  const aSources = new Set<WatchSource>([
    ...a.existingEntries.map((e) => e.source),
    ...a.incomingRows.map((r) => r.source),
  ]);
  const bSources = new Set<WatchSource>([
    ...b.existingEntries.map((e) => e.source),
    ...b.incomingRows.map((r) => r.source),
  ]);
  // If both come from the exact same source without existing DB involvement, still allow if different files
  if (a.existingEntries.length > 0 && b.existingEntries.length > 0 && a.incomingRows.length === 0 && b.incomingRows.length === 0) {
    // Cleanup mode: adjacent existing entries from distinct sources or same source without conflicting times
    const allSameSource =
      aSources.size === 1 &&
      bSources.size === 1 &&
      Array.from(aSources)[0] === Array.from(bSources)[0];
    if (allSameSource && a.anchorTimeMin !== null && b.anchorTimeMin !== null) {
      return a.anchorTimeMin >= 22 * 60 || b.anchorTimeMin <= 4 * 60;
    }
    return true;
  }
  return a.incomingRows.length > 0 || b.incomingRows.length > 0;
}

function buildReconcileGroupFromCluster(
  cluster: InternalCluster,
  indexHint: number
): ReconcileGroup {
  const { before, merged, conflicts, survivor, absorbed } = mergeFieldsAndDetectConflicts(cluster);
  const uniqueSourcesCount = new Set<WatchSource>([
    ...cluster.existingEntries.map((e) => e.source),
    ...cluster.incomingRows.map((r) => r.source),
    ...cluster.linkedLoggedRows.map((r) => r.source),
  ]).size;
  const multiIncomingFiles =
    new Set([...cluster.incomingRows, ...cluster.linkedLoggedRows].map((r) => r.fileId)).size > 1;

  let kind: ReconciledGroupKind;
  if (survivor && absorbed.length === 0 && cluster.incomingRows.length + cluster.linkedLoggedRows.length > 0) {
    if (before && snapshotsEqual(before, merged) && conflicts.length === 0) {
      kind = 'exact_duplicate';
    } else if (conflicts.length > 0) {
      kind = 'conflicted';
    } else {
      kind = 'auto_merge';
    }
  } else if (survivor && absorbed.length > 0) {
    kind = conflicts.length > 0 ? 'conflicted' : 'auto_merge';
  } else if (!survivor && (multiIncomingFiles || uniqueSourcesCount > 1 || cluster.linkedLoggedRows.length > 0)) {
    kind = conflicts.length > 0 ? 'conflicted' : 'auto_merge';
  } else {
    kind = 'new';
  }

  return {
    groupId: `grp:${cluster.clusterId}:${indexHint}`,
    kind,
    canonicalFilmKey: cluster.canonicalFilmKey,
    movie: cluster.movie,
    existingEntry: survivor,
    absorbedExistingEntries: absorbed,
    incomingRows: [...cluster.incomingRows, ...cluster.linkedLoggedRows],
    intraFileDuplicates: cluster.intraFileDuplicates,
    before,
    merged,
    conflicts,
    probableMatchReason: null,
    dayDelta: null,
  };
}

function pairProbableMatchesInFilm(
  clusters: InternalCluster[],
  options?: { cleanupMode?: boolean }
): { groups: ReconcileGroup[]; duplicates: ReconciledDuplicateNote[] } {
  const sorted = [...clusters].sort((a, b) => {
    const dc = a.anchorDate.localeCompare(b.anchorDate);
    if (dc !== 0) return dc;
    return (a.anchorTimeMin ?? 9999) - (b.anchorTimeMin ?? 9999);
  });

  const used = new Set<string>();
  const groups: ReconcileGroup[] = [];
  const duplicates: ReconciledDuplicateNote[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (used.has(a.clusterId)) continue;

    // Only attempt ±1 day probable matching when at least one side hasn't already merged multiple files,
    // or in cleanup mode between two distinct existing clusters.
    const aEligible = options?.cleanupMode
      ? a.existingEntries.length === 1
      : a.existingEntries.length === 0 || a.incomingRows.length === 0;

    if (aEligible) {
      let bestIdx = -1;
      let bestScore = -1;

      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (used.has(b.clusterId)) continue;
        const diff = dateDiffDays(a.anchorDate, b.anchorDate);
        if (diff > 1) break;
        if (diff !== 1) continue;

        const bEligible = options?.cleanupMode
          ? b.existingEntries.length === 1
          : b.existingEntries.length === 0 || b.incomingRows.length === 0;
        if (!bEligible) continue;
        if (!clustersCanProbablePair(a, b)) continue;
        // Never pair two pure existing entries during import batch (that belongs to cleanup)
        if (!options?.cleanupMode && a.incomingRows.length === 0 && b.incomingRows.length === 0) {
          continue;
        }

        const reason = classifyProbableMatchReason(a, b);
        const score =
          reason === 'midnight_crossover'
            ? 4
            : reason === 'imdb_or_rated_delay'
              ? 3
              : reason === 'adjacent_day_same_rating'
                ? 2
                : 1;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = j;
        }
      }

      if (bestIdx >= 0) {
        const b = sorted[bestIdx];
        used.add(a.clusterId);
        used.add(b.clusterId);

        const reason = classifyProbableMatchReason(a, b);
        const combined: InternalCluster = {
          clusterId: `prob:${a.clusterId}+${b.clusterId}`,
          canonicalFilmKey: a.canonicalFilmKey,
          movie: a.movie.tmdb_id !== null ? a.movie : b.movie,
          existingEntries: [...a.existingEntries, ...b.existingEntries],
          incomingRows: [...a.incomingRows, ...b.incomingRows],
          linkedLoggedRows: [...a.linkedLoggedRows, ...b.linkedLoggedRows],
          intraFileDuplicates: [...a.intraFileDuplicates, ...b.intraFileDuplicates],
          fileIds: new Set([...a.fileIds, ...b.fileIds]),
          anchorDate: a.anchorDate,
          anchorTimeMin: a.anchorTimeMin ?? b.anchorTimeMin,
        };

        const { before, merged, conflicts, survivor, absorbed } = mergeFieldsAndDetectConflicts(
          combined,
          { isProbableMerged: true }
        );

        groups.push({
          groupId: `prob:${a.clusterId}::${b.clusterId}`,
          kind: 'probable_match',
          canonicalFilmKey: combined.canonicalFilmKey,
          movie: combined.movie,
          existingEntry: survivor,
          absorbedExistingEntries: absorbed,
          incomingRows: [...combined.incomingRows, ...combined.linkedLoggedRows],
          intraFileDuplicates: combined.intraFileDuplicates,
          before,
          merged,
          conflicts,
          probableMatchReason: reason,
          dayDelta: 1,
        });
        duplicates.push(...combined.intraFileDuplicates);
        continue;
      }
    }

    used.add(a.clusterId);
    // Untouched single existing entries without incoming rows or duplicates don't need review groups
    if (
      a.existingEntries.length <= 1 &&
      a.incomingRows.length === 0 &&
      a.linkedLoggedRows.length === 0
    ) {
      continue;
    }
    const grp = buildReconcileGroupFromCluster(a, groups.length);
    groups.push(grp);
    duplicates.push(...a.intraFileDuplicates);
    if (grp.kind === 'exact_duplicate') {
      for (const row of grp.incomingRows) {
        duplicates.push(makeDuplicateNote(row, 'exact_existing_duplicate'));
      }
    }
  }

  return { groups, duplicates };
}

/**
 * Pure deterministic reconciliation of resolved import rows against existing journal entries.
 */
export function reconcileImportBatch(
  resolvedRows: ResolvedImportRow[],
  existingEntries: WatchEntry[]
): ReconcileResult {
  const initialSlots = linkLetterboxdLoggedDateSlots(splitIntraFileSlots(resolvedRows));
  const existingClusters = clusterExistingEntriesSameDay(existingEntries, false);

  // Group existing clusters and incoming slots by canonicalFilmKey -> watchedDate
  const filmMap = new Map<
    string,
    {
      existingByDate: Map<string, InternalCluster[]>;
      slotsByDate: Map<string, InternalSlot[]>;
    }
  >();

  const ensureFilmBucket = (filmKey: string) => {
    let bucket = filmMap.get(filmKey);
    if (!bucket) {
      bucket = {
        existingByDate: new Map(),
        slotsByDate: new Map(),
      };
      filmMap.set(filmKey, bucket);
    }
    return bucket;
  };

  for (const exCluster of existingClusters) {
    const bucket = ensureFilmBucket(exCluster.canonicalFilmKey);
    const list = bucket.existingByDate.get(exCluster.anchorDate) ?? [];
    list.push(exCluster);
    bucket.existingByDate.set(exCluster.anchorDate, list);
  }

  for (const slot of initialSlots) {
    const bucket = ensureFilmBucket(slot.primaryRow.canonicalFilmKey);
    const list = bucket.slotsByDate.get(slot.primaryRow.watchedDate) ?? [];
    list.push(slot);
    bucket.slotsByDate.set(slot.primaryRow.watchedDate, list);
  }

  const allGroups: ReconcileGroup[] = [];
  const allDuplicates: ReconciledDuplicateNote[] = [];

  for (const [filmKey, bucket] of filmMap.entries()) {
    if (bucket.slotsByDate.size === 0) continue;

    const allDates = new Set<string>([
      ...bucket.existingByDate.keys(),
      ...bucket.slotsByDate.keys(),
    ]);
    const filmClusters: InternalCluster[] = [];

    for (const date of Array.from(allDates).sort()) {
      const dayClusters: InternalCluster[] = [...(bucket.existingByDate.get(date) ?? [])];
      const daySlots = bucket.slotsByDate.get(date) ?? [];

      // Group incoming slots by fileId so slots from the same file never merge across each other
      const byFile = new Map<string, InternalSlot[]>();
      for (const slot of daySlots) {
        const list = byFile.get(slot.fileId) ?? [];
        list.push(slot);
        byFile.set(slot.fileId, list);
      }

      const sortedFileIds = Array.from(byFile.keys()).sort();
      for (const fileId of sortedFileIds) {
        const fileSlots = byFile.get(fileId)!;
        const pairedClusterIndices = new Set<number>();

        for (const slot of fileSlots) {
          const slotMin = timeStringToMinutes(slot.primaryRow.watchedTime);
          let bestClusterIdx = -1;
          let bestDiff = Number.POSITIVE_INFINITY;

          for (let idx = 0; idx < dayClusters.length; idx++) {
            if (pairedClusterIndices.has(idx)) continue;
            const c = dayClusters[idx];
            if (c.fileIds.has(fileId)) continue;

            if (c.anchorTimeMin !== null && slotMin !== null) {
              const diff = Math.abs(c.anchorTimeMin - slotMin);
              if (diff < bestDiff) {
                bestDiff = diff;
                bestClusterIdx = idx;
              }
            } else if (bestClusterIdx === -1) {
              bestClusterIdx = idx;
            }
          }

          if (bestClusterIdx >= 0) {
            pairedClusterIndices.add(bestClusterIdx);
            const target = dayClusters[bestClusterIdx];
            target.incomingRows.push(slot.primaryRow);
            target.linkedLoggedRows.push(...slot.linkedRows);
            target.intraFileDuplicates.push(...slot.extraDuplicates);
            target.fileIds.add(fileId);
            for (const lr of slot.linkedRows) target.fileIds.add(lr.fileId);
            if (target.movie.tmdb_id === null && slot.primaryRow.resolvedMovie.tmdb_id !== null) {
              target.movie = slot.primaryRow.resolvedMovie;
            }
            if (target.anchorTimeMin === null && slotMin !== null) {
              target.anchorTimeMin = slotMin;
            }
          } else {
            const newFileIds = new Set<string>([fileId]);
            for (const lr of slot.linkedRows) newFileIds.add(lr.fileId);
            dayClusters.push({
              clusterId: slot.slotId,
              canonicalFilmKey: filmKey,
              movie: slot.primaryRow.resolvedMovie,
              existingEntries: [],
              incomingRows: [slot.primaryRow],
              linkedLoggedRows: [...slot.linkedRows],
              intraFileDuplicates: [...slot.extraDuplicates],
              fileIds: newFileIds,
              anchorDate: date,
              anchorTimeMin: slotMin,
            });
          }
        }
      }

      // Only carry over clusters that actually involve incoming rows OR are adjacent (±1d) to an incoming date
      for (const c of dayClusters) {
        const hasIncoming = c.incomingRows.length > 0 || c.linkedLoggedRows.length > 0;
        const nearIncoming = Array.from(bucket.slotsByDate.keys()).some(
          (incDate) => Math.abs(dateDiffDays(incDate, c.anchorDate)) <= 1
        );
        if (hasIncoming || nearIncoming) {
          filmClusters.push(c);
        }
      }
    }

    const { groups, duplicates } = pairProbableMatchesInFilm(filmClusters, { cleanupMode: false });
    allGroups.push(...groups);
    allDuplicates.push(...duplicates);
  }

  return {
    groups: allGroups,
    duplicates: allDuplicates,
  };
}

/**
 * Finds same-day duplicates and ±1-day probable duplicates among already saved journal entries.
 */
export function reconcileExistingEntries(existingEntries: WatchEntry[]): ReconcileResult {
  const clusters = clusterExistingEntriesSameDay(existingEntries, true);
  const byFilm = new Map<string, InternalCluster[]>();
  for (const c of clusters) {
    const list = byFilm.get(c.canonicalFilmKey) ?? [];
    list.push(c);
    byFilm.set(c.canonicalFilmKey, list);
  }

  const allGroups: ReconcileGroup[] = [];
  for (const filmClusters of byFilm.values()) {
    const { groups } = pairProbableMatchesInFilm(filmClusters, { cleanupMode: true });
    allGroups.push(...groups);
  }

  return {
    groups: allGroups,
    duplicates: [],
  };
}

export function createDefaultDecisions(result: ReconcileResult): UserDecisionMap {
  const map: UserDecisionMap = {};
  for (const group of result.groups) {
    const fieldOverrides: Partial<Record<FieldConflictField, string>> = {};
    for (const conflict of group.conflicts) {
      fieldOverrides[conflict.field] = conflict.defaultOptionId;
    }

    let action: GroupUserDecision['action'] = 'apply';
    if (group.kind === 'probable_match') {
      action = 'keep_separate';
    } else if (group.kind === 'exact_duplicate') {
      action = 'skip';
    }

    map[group.groupId] = { action, fieldOverrides };
  }
  return map;
}

function resolveSnapshotWithOverrides(
  group: ReconcileGroup,
  decision: GroupUserDecision | undefined
): ReconciledSnapshot {
  const base = { ...group.merged };
  if (!decision) return base;

  for (const conflict of group.conflicts) {
    const chosenId = decision.fieldOverrides[conflict.field] ?? conflict.defaultOptionId;
    const option =
      conflict.options.find((o) => o.optionId === chosenId) ??
      conflict.options.find((o) => o.optionId === conflict.defaultOptionId) ??
      conflict.options[0];
    if (!option) continue;

    switch (conflict.field) {
      case 'watched_date':
        if (typeof option.value === 'string') base.watchedDate = option.value;
        break;
      case 'watched_time':
        if (typeof option.value === 'string' || option.value === null) {
          base.watchedTime = option.value;
        }
        break;
      case 'rating':
        if (typeof option.value === 'number' || option.value === null) {
          base.rating = option.value;
        }
        break;
      case 'is_rewatch':
        if (typeof option.value === 'boolean') base.isRewatch = option.value;
        break;
      case 'runtime_override_minutes':
        if (typeof option.value === 'number' || option.value === null) {
          base.runtimeOverrideMinutes = option.value;
        }
        break;
    }
  }

  return base;
}

interface SurvivalRecord {
  kind: 'existing_untouched' | 'update' | 'insert';
  canonicalFilmKey: string;
  movieId: string;
  watchedDate: string;
  watchedTimeMin: number | null;
  ratingX2: number | null;
  isRewatch: boolean;
  explicitEarliestRewatch: boolean;
  source: WatchSource;
  sourcesMask: number;
  runtimeOverrideMinutes: number | null;
  existingId?: string;
  existingOriginalIsRewatch?: boolean;
  needsCanonicalKey: boolean;
  stableSortKey: string;
}

function makeSnapshotFromSingleRow(row: ResolvedImportRow): Omit<SurvivalRecord, 'stableSortKey'> {
  const runtimeOverrideMinutes =
    row.resolvedMovie.tmdb_id === null || row.resolvedMovie.runtime_minutes === null
      ? row.runtimeMinutes && row.runtimeMinutes !== row.resolvedMovie.runtime_minutes
        ? row.runtimeMinutes
        : null
      : null;

  return {
    kind: 'insert',
    canonicalFilmKey: row.canonicalFilmKey,
    movieId: row.resolvedMovie.id,
    watchedDate: row.watchedDate,
    watchedTimeMin: timeStringToMinutes(row.watchedTime),
    ratingX2: ratingToHalfStars(row.rating),
    isRewatch: row.explicitRewatch,
    explicitEarliestRewatch: row.explicitRewatch,
    source: row.source,
    sourcesMask: mergeSourceMasks(row.sourcesMask, sourceToMask(row.source)),
    runtimeOverrideMinutes,
    needsCanonicalKey: true,
  };
}

/**
 * Builds the transactional commit plan (`inserts`, `updates`, `deletes`) with instant
 * retroactive chronological `is_rewatch` recalculation and deterministic canonical `import_key`s.
 */
export function buildImportCommitPlan(
  result: ReconcileResult,
  decisions: UserDecisionMap,
  existingEntries: WatchEntry[]
): ImportCommitPlan {
  const touchedExistingIds = new Set<string>();
  const deleteIds = new Set<string>();
  const survivals: SurvivalRecord[] = [];

  let newCount = 0;
  let mergedCount = 0;
  let duplicateCount = result.duplicates.filter((d) => d.reason === 'intra_file_duplicate').length;
  let unresolvedConflictsCount = 0;
  let probablePendingCount = 0;

  for (const group of result.groups) {
    const decision = decisions[group.groupId] ?? {
      action:
        group.kind === 'probable_match'
          ? 'keep_separate'
          : group.kind === 'exact_duplicate'
            ? 'skip'
            : 'apply',
      fieldOverrides: {},
    };

    if (group.kind === 'exact_duplicate' && decision.action === 'skip') {
      duplicateCount += group.incomingRows.length;
      continue;
    }

    if (decision.action === 'skip') {
      if (group.existingEntry) touchedExistingIds.add(group.existingEntry.id);
      for (const ab of group.absorbedExistingEntries) touchedExistingIds.add(ab.id);
      continue;
    }

    if (group.kind === 'probable_match' && decision.action === 'keep_separate') {
      probablePendingCount += 1;

      // Keep existing entries untouched and insert incoming rows separately by (fileId, watchedDate, rowIndex)
      if (group.existingEntry) {
        touchedExistingIds.add(group.existingEntry.id);
        survivals.push({
          kind: 'existing_untouched',
          canonicalFilmKey: group.canonicalFilmKey,
          movieId: group.existingEntry.movie_id,
          watchedDate: group.existingEntry.watched_date,
          watchedTimeMin: timeStringToMinutes(group.existingEntry.watched_time),
          ratingX2: ratingToHalfStars(group.existingEntry.rating),
          isRewatch: group.existingEntry.is_rewatch,
          explicitEarliestRewatch: group.existingEntry.is_rewatch,
          source: group.existingEntry.source,
          sourcesMask:
            group.existingEntry.sources_mask ?? sourceToMask(group.existingEntry.source),
          runtimeOverrideMinutes: group.existingEntry.runtime_override_minutes,
          existingId: group.existingEntry.id,
          existingOriginalIsRewatch: group.existingEntry.is_rewatch,
          needsCanonicalKey: false,
          stableSortKey: `ex:${group.existingEntry.id}`,
        });
      }
      for (const ab of group.absorbedExistingEntries) {
        touchedExistingIds.add(ab.id);
        survivals.push({
          kind: 'existing_untouched',
          canonicalFilmKey: group.canonicalFilmKey,
          movieId: ab.movie_id,
          watchedDate: ab.watched_date,
          watchedTimeMin: timeStringToMinutes(ab.watched_time),
          ratingX2: ratingToHalfStars(ab.rating),
          isRewatch: ab.is_rewatch,
          explicitEarliestRewatch: ab.is_rewatch,
          source: ab.source,
          sourcesMask: ab.sources_mask ?? sourceToMask(ab.source),
          runtimeOverrideMinutes: ab.runtime_override_minutes,
          existingId: ab.id,
          existingOriginalIsRewatch: ab.is_rewatch,
          needsCanonicalKey: false,
          stableSortKey: `ex:${ab.id}`,
        });
      }

      // Re-cluster incomingRows per (fileId, watchedDate) preserving Letterboxd loggedDate links if any
      const byFileDate = new Map<string, ResolvedImportRow[]>();
      for (const row of group.incomingRows) {
        const key = `${row.fileId}::${row.watchedDate}`;
        const list = byFileDate.get(key) ?? [];
        list.push(row);
        byFileDate.set(key, list);
      }
      for (const rows of byFileDate.values()) {
        const primary = rows[0];
        newCount += 1;
        survivals.push({
          ...makeSnapshotFromSingleRow(primary),
          sourcesMask: mergeSourceMasks(...rows.map((r) => mergeSourceMasks(r.sourcesMask, sourceToMask(r.source)))),
          stableSortKey: `ins:${primary.tempId}`,
        });
      }
      continue;
    }

    if (decision.action === 'split') {
      if (group.existingEntry) {
        touchedExistingIds.add(group.existingEntry.id);
        survivals.push({
          kind: 'existing_untouched',
          canonicalFilmKey: group.canonicalFilmKey,
          movieId: group.existingEntry.movie_id,
          watchedDate: group.existingEntry.watched_date,
          watchedTimeMin: timeStringToMinutes(group.existingEntry.watched_time),
          ratingX2: ratingToHalfStars(group.existingEntry.rating),
          isRewatch: group.existingEntry.is_rewatch,
          explicitEarliestRewatch: group.existingEntry.is_rewatch,
          source: group.existingEntry.source,
          sourcesMask:
            group.existingEntry.sources_mask ?? sourceToMask(group.existingEntry.source),
          runtimeOverrideMinutes: group.existingEntry.runtime_override_minutes,
          existingId: group.existingEntry.id,
          existingOriginalIsRewatch: group.existingEntry.is_rewatch,
          needsCanonicalKey: false,
          stableSortKey: `ex:${group.existingEntry.id}`,
        });
      }
      for (const ab of group.absorbedExistingEntries) {
        touchedExistingIds.add(ab.id);
        survivals.push({
          kind: 'existing_untouched',
          canonicalFilmKey: group.canonicalFilmKey,
          movieId: ab.movie_id,
          watchedDate: ab.watched_date,
          watchedTimeMin: timeStringToMinutes(ab.watched_time),
          ratingX2: ratingToHalfStars(ab.rating),
          isRewatch: ab.is_rewatch,
          explicitEarliestRewatch: ab.is_rewatch,
          source: ab.source,
          sourcesMask: ab.sources_mask ?? sourceToMask(ab.source),
          runtimeOverrideMinutes: ab.runtime_override_minutes,
          existingId: ab.id,
          existingOriginalIsRewatch: ab.is_rewatch,
          needsCanonicalKey: false,
          stableSortKey: `ex:${ab.id}`,
        });
      }

      const byFile = new Map<string, ResolvedImportRow[]>();
      for (const row of group.incomingRows) {
        const list = byFile.get(row.fileId) ?? [];
        list.push(row);
        byFile.set(row.fileId, list);
      }
      for (const fileRows of byFile.values()) {
        const primary = fileRows[0];
        newCount += 1;
        survivals.push({
          ...makeSnapshotFromSingleRow(primary),
          sourcesMask: mergeSourceMasks(...fileRows.map((r) => mergeSourceMasks(r.sourcesMask, sourceToMask(r.source)))),
          stableSortKey: `split:${primary.tempId}`,
        });
      }
      continue;
    }

    // Active merge / apply / new
    if (group.kind === 'conflicted') {
      for (const c of group.conflicts) {
        if (!decision.fieldOverrides[c.field]) {
          unresolvedConflictsCount += 1;
        }
      }
    }

    const snap = resolveSnapshotWithOverrides(group, decision);

    if (group.existingEntry) {
      touchedExistingIds.add(group.existingEntry.id);
      for (const ab of group.absorbedExistingEntries) {
        touchedExistingIds.add(ab.id);
        deleteIds.add(ab.id);
      }

      mergedCount += 1;
      survivals.push({
        kind: 'update',
        canonicalFilmKey: group.canonicalFilmKey,
        movieId: snap.movieId,
        watchedDate: snap.watchedDate,
        watchedTimeMin: timeStringToMinutes(snap.watchedTime),
        ratingX2: ratingToHalfStars(snap.rating),
        isRewatch: snap.isRewatch,
        explicitEarliestRewatch: snap.isRewatch,
        source: snap.source,
        sourcesMask: snap.sourcesMask,
        runtimeOverrideMinutes: snap.runtimeOverrideMinutes,
        existingId: group.existingEntry.id,
        existingOriginalIsRewatch: group.existingEntry.is_rewatch,
        needsCanonicalKey: true,
        stableSortKey: `upd:${group.existingEntry.id}`,
      });
    } else {
      if (group.kind === 'auto_merge' || group.kind === 'conflicted' || group.kind === 'probable_match') {
        mergedCount += 1;
      } else {
        newCount += 1;
      }

      survivals.push({
        kind: 'insert',
        canonicalFilmKey: group.canonicalFilmKey,
        movieId: snap.movieId,
        watchedDate: snap.watchedDate,
        watchedTimeMin: timeStringToMinutes(snap.watchedTime),
        ratingX2: ratingToHalfStars(snap.rating),
        isRewatch: snap.isRewatch,
        explicitEarliestRewatch: snap.isRewatch,
        source: snap.source,
        sourcesMask: snap.sourcesMask,
        runtimeOverrideMinutes: snap.runtimeOverrideMinutes,
        needsCanonicalKey: true,
        stableSortKey: `ins:${group.groupId}`,
      });
    }
  }

  // Add all untouched existing DB entries so chronological rewatch recalculation and slot numbering are global
  for (const entry of existingEntries) {
    if (touchedExistingIds.has(entry.id) || deleteIds.has(entry.id)) continue;
    survivals.push({
      kind: 'existing_untouched',
      canonicalFilmKey: getCanonicalFilmKeyForEntry(entry),
      movieId: entry.movie_id,
      watchedDate: entry.watched_date,
      watchedTimeMin: timeStringToMinutes(entry.watched_time),
      ratingX2: ratingToHalfStars(entry.rating),
      isRewatch: entry.is_rewatch,
      explicitEarliestRewatch: entry.is_rewatch,
      source: entry.source,
      sourcesMask: entry.sources_mask ?? sourceToMask(entry.source),
      runtimeOverrideMinutes: entry.runtime_override_minutes,
      existingId: entry.id,
      existingOriginalIsRewatch: entry.is_rewatch,
      needsCanonicalKey: false,
      stableSortKey: `ex:${entry.id}`,
    });
  }

  // Retroactive chronological is_rewatch recalculation per canonicalFilmKey
  const byFilm = new Map<string, SurvivalRecord[]>();
  for (const rec of survivals) {
    const list = byFilm.get(rec.canonicalFilmKey) ?? [];
    list.push(rec);
    byFilm.set(rec.canonicalFilmKey, list);
  }

  for (const filmSurvivals of byFilm.values()) {
    filmSurvivals.sort((a, b) => {
      const dc = a.watchedDate.localeCompare(b.watchedDate);
      if (dc !== 0) return dc;
      const ta = a.watchedTimeMin ?? 9999;
      const tb = b.watchedTimeMin ?? 9999;
      if (ta !== tb) return ta - tb;
      const ea = a.kind === 'insert' ? 1 : 0;
      const eb = b.kind === 'insert' ? 1 : 0;
      if (ea !== eb) return ea - eb;
      return a.stableSortKey.localeCompare(b.stableSortKey);
    });

    filmSurvivals.forEach((rec, idx) => {
      if (idx === 0) {
        // Never reset an explicit is_rewatch = true on the earliest entry
        rec.isRewatch = rec.explicitEarliestRewatch || rec.isRewatch;
      } else {
        rec.isRewatch = true;
      }
    });
  }

  // Deterministic canonical slot numbering per (movieId, watchedDate)
  const byMovieDate = new Map<string, SurvivalRecord[]>();
  for (const rec of survivals) {
    const key = `${rec.movieId}::${rec.watchedDate}`;
    const list = byMovieDate.get(key) ?? [];
    list.push(rec);
    byMovieDate.set(key, list);
  }

  const inserts: ImportPlanInsert[] = [];
  const updates: ImportPlanUpdate[] = [];

  for (const slotRecords of byMovieDate.values()) {
    slotRecords.sort((a, b) => {
      const ea = a.kind === 'insert' ? 1 : 0;
      const eb = b.kind === 'insert' ? 1 : 0;
      if (ea !== eb) return ea - eb;
      const ta = a.watchedTimeMin ?? 9999;
      const tb = b.watchedTimeMin ?? 9999;
      if (ta !== tb) return ta - tb;
      return a.stableSortKey.localeCompare(b.stableSortKey);
    });

    slotRecords.forEach((rec, slotIdx) => {
      const canonicalKey = `canon:${rec.movieId}:${rec.watchedDate}:${slotIdx}`.slice(0, 300);

      if (rec.kind === 'insert') {
        inserts.push({
          movie_id: rec.movieId,
          watched_date: rec.watchedDate,
          watched_time_min: rec.watchedTimeMin,
          rating_x2: rec.ratingX2,
          is_rewatch: rec.isRewatch,
          source: rec.source,
          sources_mask: rec.sourcesMask,
          runtime_override_minutes: rec.runtimeOverrideMinutes,
          import_key: canonicalKey,
        });
      } else if (rec.kind === 'update' && rec.existingId) {
        updates.push({
          id: rec.existingId,
          movie_id: rec.movieId,
          watched_date: rec.watchedDate,
          watched_time_min: rec.watchedTimeMin,
          rating_x2: rec.ratingX2,
          is_rewatch: rec.isRewatch,
          source: rec.source,
          sources_mask: rec.sourcesMask,
          runtime_override_minutes: rec.runtimeOverrideMinutes,
          import_key: canonicalKey,
        });
      } else if (
        rec.kind === 'existing_untouched' &&
        rec.existingId &&
        rec.existingOriginalIsRewatch === false &&
        rec.isRewatch === true
      ) {
        // Retroactive rewatch flag update on an existing journal entry
        updates.push({
          id: rec.existingId,
          is_rewatch: true,
        });
      }
    });
  }

  const deletes = Array.from(deleteIds);

  return {
    inserts,
    updates,
    deletes,
    summary: {
      newCount,
      mergedCount,
      updatedCount: updates.length,
      deletedCount: deletes.length,
      duplicateCount,
      unresolvedConflictsCount,
      probablePendingCount,
    },
  };
}

/**
 * Applies an ImportCommitPlan in-memory for Demo Mode parity with `public.apply_import_plan`.
 */
export function applyImportPlanLocally(
  existingEntries: WatchEntry[],
  plan: ImportCommitPlan,
  moviesById: Map<string, MovieRecord>,
  replaceExisting = false
): WatchEntry[] {
  const deleteSet = new Set(plan.deletes);
  const updateMap = new Map<string, ImportPlanUpdate>();
  for (const upd of plan.updates) {
    updateMap.set(upd.id, upd);
  }

  const baseEntries = replaceExisting
    ? []
    : existingEntries.filter((e) => !deleteSet.has(e.id));

  const nextEntries: WatchEntry[] = baseEntries.map((entry) => {
    const upd = updateMap.get(entry.id);
    if (!upd) return entry;

    const targetMovie = upd.movie_id ? moviesById.get(upd.movie_id) : undefined;
    const nextSource = upd.source ?? entry.source;
    const nextMask = mergeSourceMasks(
      entry.sources_mask,
      sourceToMask(entry.source),
      upd.sources_mask,
      sourceToMask(nextSource)
    );
    const nextRuntimeOverride =
      'runtime_override_minutes' in upd
        ? (upd.runtime_override_minutes ?? null)
        : entry.runtime_override_minutes;
    const baseMovieRuntime = targetMovie?.runtime_minutes ?? entry.runtime_minutes;

    return {
      ...entry,
      movie_id: upd.movie_id ?? entry.movie_id,
      tmdb_id: targetMovie?.tmdb_id ?? entry.tmdb_id,
      imdb_id: targetMovie?.imdb_id ?? entry.imdb_id,
      title: targetMovie?.title ?? entry.title,
      original_title: targetMovie?.original_title ?? entry.original_title,
      release_year: targetMovie?.release_year ?? entry.release_year,
      watched_date: upd.watched_date ?? entry.watched_date,
      watched_time:
        'watched_time_min' in upd
          ? minutesToTimeString(upd.watched_time_min)
          : entry.watched_time,
      rating: 'rating_x2' in upd ? halfStarsToRating(upd.rating_x2) : entry.rating,
      is_rewatch: upd.is_rewatch ?? entry.is_rewatch,
      source: nextSource,
      sources_mask: nextMask,
      runtime_override_minutes: nextRuntimeOverride,
      runtime_minutes: nextRuntimeOverride ?? baseMovieRuntime,
      genres: targetMovie?.genres ?? entry.genres,
      directors: targetMovie?.directors ?? entry.directors,
      countries: targetMovie?.countries ?? entry.countries,
      poster_url: targetMovie?.poster_url ?? entry.poster_url,
      import_key: upd.import_key ?? entry.import_key,
    };
  });

  // Also handle inserts with canonical import_key deduplication
  const byImportKey = new Map<string, number>();
  nextEntries.forEach((entry, idx) => {
    if (entry.import_key) byImportKey.set(entry.import_key, idx);
  });

  const stamp = Date.now();
  plan.inserts.forEach((ins, idx) => {
    const movie = moviesById.get(ins.movie_id);
    const watchedTime = minutesToTimeString(ins.watched_time_min);
    const rating = halfStarsToRating(ins.rating_x2);

    const existingIdx = ins.import_key ? byImportKey.get(ins.import_key) : undefined;
    if (existingIdx !== undefined) {
      const prev = nextEntries[existingIdx];
      nextEntries[existingIdx] = {
        ...prev,
        watched_time: prev.watched_time ?? watchedTime,
        rating: prev.rating ?? rating,
        is_rewatch: prev.is_rewatch || ins.is_rewatch,
        sources_mask: mergeSourceMasks(
          prev.sources_mask,
          sourceToMask(prev.source),
          ins.sources_mask,
          sourceToMask(ins.source)
        ),
        runtime_override_minutes:
          prev.runtime_override_minutes ?? ins.runtime_override_minutes,
      };
      return;
    }

    const newEntry: WatchEntry = {
      id: `local-${stamp}-${idx}`,
      movie_id: ins.movie_id,
      tmdb_id: movie?.tmdb_id ?? null,
      imdb_id: movie?.imdb_id ?? null,
      title: movie?.title ?? 'Фильм',
      original_title: movie?.original_title ?? null,
      release_year: movie?.release_year ?? null,
      watched_date: ins.watched_date,
      watched_time: watchedTime,
      rating,
      is_rewatch: ins.is_rewatch,
      source: ins.source,
      sources_mask: mergeSourceMasks(ins.sources_mask, sourceToMask(ins.source)),
      runtime_minutes: ins.runtime_override_minutes ?? movie?.runtime_minutes ?? null,
      runtime_override_minutes: ins.runtime_override_minutes,
      genres: movie?.genres ?? [],
      directors: movie?.directors ?? [],
      countries: movie?.countries ?? [],
      poster_url: movie?.poster_url ?? null,
      import_key: ins.import_key,
      created_at: `${ins.watched_date}T${watchedTime ?? '00:00:00'}Z`,
      unique_key: ins.is_rewatch
        ? movie?.title ?? ins.movie_id
        : `${movie?.title ?? ins.movie_id}__${ins.watched_date}_${idx}`,
    };

    if (ins.import_key) {
      byImportKey.set(ins.import_key, nextEntries.length);
    }
    nextEntries.push(newEntry);
  });

  return nextEntries;
}

export function getCanonicalKeyFromMovie(movie: MovieRecord): string {
  return getCanonicalFilmKey(movie);
}
