import { describe, expect, it, vi } from 'vitest';
import { parseCsvContent, parseRussianTxtDiary } from './csvImport';
import {
  applyImportPlanLocally,
  buildImportCommitPlan,
  createDefaultDecisions,
  reconcileExistingEntries,
  reconcileImportBatch,
} from './importReconciler';
import { resolveImportRows, type ResolveBatchFn } from './importResolver';
import { getCanonicalFilmKey, normalizeTitleForComparison } from './titleNormalization';
import type { MovieRecord, RawImportRow, ResolvedImportRow, WatchEntry } from '../types/cinelog';

function makeMovie(overrides: Partial<MovieRecord> = {}): MovieRecord {
  return {
    id: 'movie-poor-things',
    tmdb_id: 792307,
    imdb_id: 'tt14230458',
    title: 'Бедные-несчастные',
    original_title: 'Poor Things',
    release_year: 2023,
    runtime_minutes: 141,
    genres: ['Комедия', 'Драма'],
    directors: ['Yorgos Lanthimos'],
    countries: ['Великобритания'],
    poster_url: null,
    ...overrides,
  };
}

function makeExistingEntry(overrides: Partial<WatchEntry> = {}): WatchEntry {
  return {
    id: '101',
    movie_id: 'movie-poor-things',
    tmdb_id: 792307,
    imdb_id: 'tt14230458',
    title: 'Бедные-несчастные',
    original_title: 'Poor Things',
    release_year: 2023,
    watched_date: '2024-03-10',
    watched_time: '21:00:00',
    rating: 4.5,
    is_rewatch: false,
    source: 'manual',
    sources_mask: 1,
    runtime_minutes: 141,
    runtime_override_minutes: null,
    genres: ['Комедия', 'Драма'],
    directors: ['Yorgos Lanthimos'],
    countries: ['Великобритания'],
    poster_url: null,
    import_key: null,
    created_at: '2024-03-10T21:00:00Z',
    ...overrides,
  };
}

function attachMovie(rows: RawImportRow[], movie: MovieRecord): ResolvedImportRow[] {
  const key = getCanonicalFilmKey(movie);
  return rows.map((r) => ({
    ...r,
    resolvedMovie: movie,
    canonicalFilmKey: key,
    matchSource: 'tmdb_proxy',
  }));
}

describe('titleNormalization & importResolver', () => {
  it('normalizes yo/ye and punctuation consistently and enforces canonical key hierarchy', () => {
    expect(normalizeTitleForComparison('Чёрный лебедь')).toBe(
      normalizeTitleForComparison('Черный лебедь')
    );
    expect(getCanonicalFilmKey({ id: 'm1', tmdb_id: 10, imdb_id: 'tt0000010', title: 'X' })).toBe(
      'tmdb:10'
    );
    expect(getCanonicalFilmKey({ id: 'm1', tmdb_id: null, imdb_id: 'tt0000010', title: 'X' })).toBe(
      'imdb:tt0000010'
    );
    expect(getCanonicalFilmKey({ id: 'm1', tmdb_id: null, imdb_id: null, title: 'X' })).toBe(
      'movie:m1'
    );
  });

  it('pre-matches locally against existing TMDB-resolved entries without calling tmdb-proxy', async () => {
    const existing = [makeExistingEntry()];
    const raw = parseRussianTxtDiary(
      'Просмотренные фильмы 2024\n1. Poor things (2023) - 21:00 10 марта (9/10)'
    ).rows;

    const resolveBatchFn = vi.fn();
    const res = await resolveImportRows(raw, existing, {
      isDemoMode: false,
      resolveBatchFn,
    });

    expect(resolveBatchFn).not.toHaveBeenCalled();
    expect(res.cancelled).toBe(false);
    expect(res.resolvedRows).toHaveLength(1);
    expect(res.resolvedRows[0].matchSource).toBe('existing_cache');
    expect(res.resolvedRows[0].canonicalFilmKey).toBe('tmdb:792307');
    expect(res.stats.localMatched).toBe(1);
  });

  it('supports Demo Mode matching against DEMO_MOVIE_CATALOG and deterministic fallback', async () => {
    const csv = [
      'Name,Year,Watched Date,Rating',
      'Интерстеллар,2014,2026-03-10,5',
      'Неизвестный инди-фильм,2025,2026-03-11,4',
    ].join('\n');
    const raw = parseCsvContent(csv).rows;
    const res = await resolveImportRows(raw, [], { isDemoMode: true });

    expect(res.resolvedRows[0].matchSource).toBe('demo_catalog');
    expect(res.resolvedRows[0].resolvedMovie.tmdb_id).toBe(157336);
    expect(res.resolvedRows[1].matchSource).toBe('fallback');
    expect(res.resolvedRows[1].resolvedMovie.tmdb_id).toBeNull();
  });

  it('throttles when exceeding window budget and supports AbortSignal cancellation', async () => {
    const raw: RawImportRow[] = Array.from({ length: 5 }, (_, i) => ({
      tempId: `r-${i}`,
      fileId: 'f1',
      fileName: 'a.csv',
      rowIndex: i + 1,
      fileSubtype: 'letterboxd_diary',
      datePrecision: 'exact_watch_date',
      source: 'csv_letterboxd',
      sourcesMask: 2,
      title: `Film ${i}`,
      originalTitleHint: null,
      releaseYear: 2020,
      watchedDate: '2026-01-01',
      loggedDate: '2026-01-01',
      watchedTime: null,
      rating: 4,
      explicitRewatch: false,
      imdbId: null,
      tmdbId: null,
      runtimeMinutes: null,
      genres: [],
      directors: [],
      countries: [],
    }));

    let clock = 100_000;
    const sleepCalls: number[] = [];
    const resolveBatchFn = vi.fn<ResolveBatchFn>(async (items) => ({
      movies: items.map((item, idx) =>
        makeMovie({ id: `m-${clock}-${idx}`, tmdb_id: 5000 + ((Math.random() * 10000) | 0), title: item.title })
      ),
    }));

    const res = await resolveImportRows(raw, [], {
      isDemoMode: false,
      chunkSize: 1,
      throttleMaxRequests: 2,
      throttleWindowMs: 10_000,
      nowFn: () => clock,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
        clock += ms;
      },
      resolveBatchFn,
    });

    expect(res.cancelled).toBe(false);
    expect(resolveBatchFn).toHaveBeenCalledTimes(5);
    expect(sleepCalls.length).toBeGreaterThanOrEqual(2);

    const controller = new AbortController();
    controller.abort();
    const cancelled = await resolveImportRows(raw, [], {
      isDemoMode: false,
      signal: controller.signal,
      resolveBatchFn,
    });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.resolvedRows).toHaveLength(0);
  });
});

describe('importReconciler', () => {
  it('merges cross-language TXT + Letterboxd + IMDb on the same day into one insert with combined sources_mask and no spurious runtime_override', () => {
    const movie = makeMovie({ runtime_minutes: 141 });
    const txtRows = parseRussianTxtDiary(
      'Просмотренные фильмы 2024\n1. Бедные-несчастные (2023) - 21:00 10 марта (9/10)',
      { fileId: 'f-txt', fileName: '2024.txt' }
    ).rows;
    const lbRows = parseCsvContent(
      'Date,Name,Year,Rating,Rewatch,Watched Date\n2024-03-11,Poor Things,2023,4.5,,2024-03-10',
      { fileId: 'f-lb', fileName: 'diary.csv' }
    ).rows;
    const imdbRows = parseCsvContent(
      'Const,Your Rating,Date Rated,Title,Original Title,Title Type,Runtime (mins),Year\ntt14230458,9,2024-03-10,Бедные-несчастные,Poor Things,Movie,142,2023',
      { fileId: 'f-imdb', fileName: 'imdb.csv' }
    ).rows;

    const resolved = attachMovie([...txtRows, ...lbRows, ...imdbRows], movie);
    const result = reconcileImportBatch(resolved, []);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].kind).toBe('auto_merge');
    expect(result.groups[0].merged.sourcesMask).toBe(16 | 2 | 4); // 22
    expect(result.groups[0].merged.watchedTime).toBe('21:00:00');
    expect(result.groups[0].merged.rating).toBe(4.5);
    expect(result.groups[0].merged.runtimeOverrideMinutes).toBeNull();

    const plan = buildImportCommitPlan(result, createDefaultDecisions(result), []);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].sources_mask).toBe(22);
    expect(plan.inserts[0].runtime_override_minutes).toBeNull();
    expect(plan.inserts[0].import_key).toBe(`canon:${movie.id}:2024-03-10:0`);
  });

  it('links Letterboxd ratings.csv / watched.csv to diary.csv via Date == loggedDate keeping Watched Date', () => {
    const movie = makeMovie();
    const diaryRows = parseCsvContent(
      'Date,Name,Year,Rating,Rewatch,Watched Date\n2024-03-15,Poor Things,2023,,No,2024-03-10',
      { fileId: 'f-diary', fileName: 'diary.csv' }
    ).rows;
    const ratingsRows = parseCsvContent(
      'Date,Name,Year,Rating\n2024-03-15,Poor Things,2023,4.5',
      { fileId: 'f-ratings', fileName: 'ratings.csv' }
    ).rows;

    const resolved = attachMovie([...diaryRows, ...ratingsRows], movie);
    const result = reconcileImportBatch(resolved, []);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].conflicts).toHaveLength(0);
    expect(result.groups[0].merged.watchedDate).toBe('2024-03-10');
    expect(result.groups[0].merged.rating).toBe(4.5);
  });

  it('handles 1-to-1 same-day slots (>15 min vs <=15 min intra-file duplicate)', () => {
    const movie = makeMovie();
    const txtRows = parseRussianTxtDiary(
      [
        'Просмотренные фильмы 2024',
        '1. Poor Things (2023) - 14:00 10 марта (8/10)',
        '2. Poor Things (2023) - 14:10 10 марта (8/10)', // <= 15 min -> intra-file duplicate
        '3. Poor Things (2023) - 21:00 10 марта (9/10)', // > 15 min -> slot 1
      ].join('\n'),
      { fileId: 'f-txt', fileName: '2024.txt' }
    ).rows;

    const resolved = attachMovie(txtRows, movie);
    const result = reconcileImportBatch(resolved, []);
    expect(result.groups).toHaveLength(2);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].reason).toBe('intra_file_duplicate');

    const plan = buildImportCommitPlan(result, createDefaultDecisions(result), []);
    expect(plan.inserts).toHaveLength(2);
    expect(plan.inserts[0].import_key).toBe(`canon:${movie.id}:2024-03-10:0`);
    expect(plan.inserts[1].import_key).toBe(`canon:${movie.id}:2024-03-10:1`);
    expect(plan.inserts[0].is_rewatch).toBe(false);
    expect(plan.inserts[1].is_rewatch).toBe(true);
  });

  it('detects ±1 day probable matches with proper reasons and lets user confirm merge or keep separate', () => {
    const movie = makeMovie();
    const txtRows = parseRussianTxtDiary(
      'Просмотренные фильмы 2024\n1. Poor Things (2023) - 23:45 10 марта (9/10)',
      { fileId: 'f-txt', fileName: '2024.txt' }
    ).rows;
    const lbRows = parseCsvContent(
      'Date,Name,Year,Rating,Rewatch,Watched Date\n2024-03-11,Poor Things,2023,4.5,,2024-03-11',
      { fileId: 'f-lb', fileName: 'diary.csv' }
    ).rows;

    const resolved = attachMovie([...txtRows, ...lbRows], movie);
    const result = reconcileImportBatch(resolved, []);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].kind).toBe('probable_match');
    expect(result.groups[0].probableMatchReason).toBe('midnight_crossover');

    // Default keeps separate -> 2 inserts
    const defaultDecs = createDefaultDecisions(result);
    const separatePlan = buildImportCommitPlan(result, defaultDecs, []);
    expect(separatePlan.inserts).toHaveLength(2);

    // User confirms merge -> 1 insert with combined sources_mask
    const mergedDecs = {
      ...defaultDecs,
      [result.groups[0].groupId]: {
        ...defaultDecs[result.groups[0].groupId],
        action: 'merge' as const,
      },
    };
    const mergedPlan = buildImportCommitPlan(result, mergedDecs, []);
    expect(mergedPlan.inserts).toHaveLength(1);
    expect(mergedPlan.inserts[0].sources_mask).toBe(16 | 2);
  });

  it('treats <=5 min watched_time diff as non-conflict and surfaces rating conflicts with user override', () => {
    const movie = makeMovie();
    const existing = [
      makeExistingEntry({
        id: '50',
        watched_date: '2024-03-10',
        watched_time: '21:00:00',
        rating: 4.0,
        source: 'manual',
        sources_mask: 1,
      }),
    ];
    const txtRows = parseRussianTxtDiary(
      'Просмотренные фильмы 2024\n1. Poor Things (2023) - 21:04 10 марта (9/10)',
      { fileId: 'f-txt', fileName: '2024.txt' }
    ).rows;

    const resolved = attachMovie(txtRows, movie);
    const result = reconcileImportBatch(resolved, existing);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].kind).toBe('conflicted');
    expect(result.groups[0].conflicts.map((c) => c.field)).toEqual(['rating']); // time diff 4m is NOT a conflict
    expect(result.groups[0].merged.rating).toBe(4.0); // existing manual rating wins by default

    const decs = createDefaultDecisions(result);
    const txtOption = result.groups[0].conflicts[0].options.find((o) => o.value === 4.5)!;
    decs[result.groups[0].groupId].fieldOverrides.rating = txtOption.optionId;

    const plan = buildImportCommitPlan(result, decs, existing);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].rating_x2).toBe(9);
    expect(plan.updates[0].sources_mask).toBe(1 | 16);
  });

  it('recalculates is_rewatch retroactively when importing an older watch while preserving explicit rewatch on earliest', () => {
    const movie = makeMovie();
    const existing = [
      makeExistingEntry({
        id: '200',
        watched_date: '2025-05-01',
        watched_time: '20:00:00',
        is_rewatch: false,
        source: 'manual',
        sources_mask: 1,
      }),
    ];
    const olderTxt = parseRussianTxtDiary(
      'Просмотренные фильмы 2024\n1. Poor Things (2023) - 19:00 10 марта (9/10) 🔁',
      { fileId: 'f-txt', fileName: '2024.txt' }
    ).rows;

    const resolved = attachMovie(olderTxt, movie);
    const result = reconcileImportBatch(resolved, existing);
    const plan = buildImportCommitPlan(result, createDefaultDecisions(result), existing);

    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].watched_date).toBe('2024-03-10');
    expect(plan.inserts[0].is_rewatch).toBe(true); // explicit rewatch on earliest preserved!

    // Existing newer entry in 2025 gets retroactively updated to is_rewatch = true
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]).toEqual({ id: '200', is_rewatch: true });
  });

  it('is strictly idempotent on re-import (0 inserts, 0 updates, 0 deletes)', () => {
    const movie = makeMovie();
    const txtRows = parseRussianTxtDiary(
      'Просмотренные фильмы 2024\n1. Poor Things (2023) - 21:00 10 марта (9/10)',
      { fileId: 'f-txt', fileName: '2024.txt' }
    ).rows;
    const resolved = attachMovie(txtRows, movie);

    // First import into empty DB
    const firstResult = reconcileImportBatch(resolved, []);
    const firstPlan = buildImportCommitPlan(firstResult, createDefaultDecisions(firstResult), []);
    const dbAfterFirst = applyImportPlanLocally(
      [],
      firstPlan,
      new Map([[movie.id, movie]])
    );
    expect(dbAfterFirst).toHaveLength(1);
    expect(dbAfterFirst[0].sources_mask).toBe(16);

    // Re-import exact same file against dbAfterFirst
    const secondResult = reconcileImportBatch(resolved, dbAfterFirst);
    expect(secondResult.groups).toHaveLength(1);
    expect(secondResult.groups[0].kind).toBe('exact_duplicate');

    const secondPlan = buildImportCommitPlan(
      secondResult,
      createDefaultDecisions(secondResult),
      dbAfterFirst
    );
    expect(secondPlan.inserts).toHaveLength(0);
    expect(secondPlan.updates).toHaveLength(0);
    expect(secondPlan.deletes).toHaveLength(0);
  });

  it('reconcileExistingEntries merges same-day duplicates, supports reversible split, and deletes absorbed rows', () => {
    const entries: WatchEntry[] = [
      makeExistingEntry({
        id: '1',
        source: 'manual',
        sources_mask: 1,
        watched_date: '2024-03-10',
        watched_time: '21:00:00',
        rating: 4.5,
      }),
      makeExistingEntry({
        id: '2',
        source: 'csv_letterboxd',
        sources_mask: 2,
        watched_date: '2024-03-10',
        watched_time: null,
        rating: 4.5,
      }),
    ];

    const cleanupRes = reconcileExistingEntries(entries);
    expect(cleanupRes.groups).toHaveLength(1);
    expect(cleanupRes.groups[0].kind).toBe('auto_merge');

    const decs = createDefaultDecisions(cleanupRes);
    const mergePlan = buildImportCommitPlan(cleanupRes, decs, entries);
    expect(mergePlan.updates).toHaveLength(1);
    expect(mergePlan.updates[0].id).toBe('1');
    expect(mergePlan.updates[0].sources_mask).toBe(3);
    expect(mergePlan.deletes).toEqual(['2']);

    // Reversible split cancels deletion/merge (second surviving row is marked rewatch chronologically)
    decs[cleanupRes.groups[0].groupId].action = 'split';
    const splitPlan = buildImportCommitPlan(cleanupRes, decs, entries);
    expect(splitPlan.deletes).toHaveLength(0);
    expect(splitPlan.updates).toEqual([{ id: '2', is_rewatch: true }]);
  });
});
