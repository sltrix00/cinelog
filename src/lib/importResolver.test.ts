import { describe, expect, it, vi } from 'vitest';
import type { MovieRecord, RawImportRow, WatchEntry } from '../types/cinelog';
import { resolveImportRows, type ResolveBatchFn, type ResolveProgressInfo } from './importResolver';

function makeRawRow(overrides: Partial<RawImportRow> = {}): RawImportRow {
  return {
    tempId: 'raw-1',
    fileId: 'file-1',
    fileName: 'diary.csv',
    rowIndex: 1,
    fileSubtype: 'letterboxd_diary',
    datePrecision: 'exact_watch_date',
    source: 'csv_letterboxd',
    sourcesMask: 2,
    title: 'Inception',
    originalTitleHint: null,
    releaseYear: 2010,
    watchedDate: '2026-03-14',
    loggedDate: '2026-03-14',
    watchedTime: null,
    rating: 4.5,
    explicitRewatch: false,
    imdbId: null,
    tmdbId: null,
    runtimeMinutes: null,
    genres: [],
    directors: [],
    countries: [],
    ...overrides,
  };
}

function makeExistingEntry(overrides: Partial<WatchEntry> = {}): WatchEntry {
  return {
    id: 'entry-1',
    movie_id: 'movie-cached-1',
    tmdb_id: 27205,
    imdb_id: 'tt1375666',
    title: 'Начало',
    original_title: 'Inception',
    release_year: 2010,
    watched_date: '2025-01-10',
    watched_time: null,
    rating: 5.0,
    is_rewatch: false,
    source: 'manual',
    runtime_minutes: 148,
    runtime_override_minutes: null,
    genres: ['Фантастика'],
    directors: ['Кристофер Нолан'],
    countries: ['США'],
    poster_url: null,
    import_key: null,
    created_at: '2025-01-10T10:00:00Z',
    ...overrides,
  };
}

function makeResolvedMovie(id: string, title: string, tmdbId: number | null, year = 2020): MovieRecord {
  return {
    id,
    tmdb_id: tmdbId,
    imdb_id: null,
    title,
    original_title: title,
    release_year: year,
    runtime_minutes: 120,
    genres: ['Драма'],
    directors: ['Режиссёр'],
    countries: ['США'],
    poster_url: null,
  };
}

describe('importResolver', () => {
  it('matches rows against local TMDB cache by tmdbId, imdbId, and normalized title+year without network', async () => {
    const existing = [
      makeExistingEntry(),
      makeExistingEntry({
        id: 'entry-2',
        movie_id: 'movie-cached-2',
        tmdb_id: 157336,
        imdb_id: 'tt0816692',
        title: 'Интерстеллар',
        original_title: 'Interstellar',
        release_year: 2014,
      }),
    ];

    const rows = [
      makeRawRow({ tempId: 'r1', title: 'Anything', tmdbId: 27205, releaseYear: null }),
      makeRawRow({ tempId: 'r2', title: 'Interstellar (other)', imdbId: 'tt0816692', releaseYear: 2014 }),
      makeRawRow({ tempId: 'r3', title: 'Начало', releaseYear: 2010 }),
    ];

    const resolveBatchFn = vi.fn();
    const res = await resolveImportRows(rows, existing, {
      isDemoMode: false,
      resolveBatchFn,
    });

    expect(resolveBatchFn).not.toHaveBeenCalled();
    expect(res.cancelled).toBe(false);
    expect(res.resolvedRows).toHaveLength(3);
    expect(res.resolvedRows.every((r) => r.matchSource === 'existing_cache')).toBe(true);
    expect(res.resolvedRows[0].resolvedMovie.id).toBe('movie-cached-1');
    expect(res.resolvedRows[1].resolvedMovie.id).toBe('movie-cached-2');
    expect(res.resolvedRows[2].resolvedMovie.id).toBe('movie-cached-1');
  });

  it('uses local demo catalog and fallback records in Demo Mode without calling proxy', async () => {
    const resolveBatchFn = vi.fn();
    const rows = [
      makeRawRow({ tempId: 'r1', title: 'Анора', releaseYear: 2024 }),
      makeRawRow({ tempId: 'r2', title: 'Unknown Indie Film', releaseYear: 2021 }),
    ];

    const res = await resolveImportRows(rows, [], {
      isDemoMode: true,
      resolveBatchFn,
    });

    expect(resolveBatchFn).not.toHaveBeenCalled();
    expect(res.cancelled).toBe(false);
    expect(res.resolvedRows).toHaveLength(2);
    expect(res.resolvedRows[0].matchSource).toBe('demo_catalog');
    expect(res.resolvedRows[0].resolvedMovie.tmdb_id).toBeTruthy();
    expect(res.resolvedRows[1].matchSource).toBe('fallback');
    expect(res.resolvedRows[1].resolvedMovie.id).toMatch(/^demo-fallback-/);
  });

  it('deduplicates repeated films in a batch and splits requests according to chunkSize', async () => {
    const rows = [
      makeRawRow({ tempId: 'r1', title: 'Film A', releaseYear: 2020, watchedDate: '2026-01-01' }),
      makeRawRow({ tempId: 'r2', title: 'film a', releaseYear: 2020, watchedDate: '2026-01-02' }),
      makeRawRow({ tempId: 'r3', title: 'Film B', releaseYear: 2021 }),
      makeRawRow({ tempId: 'r4', title: 'Film C', releaseYear: 2022 }),
    ];

    const calls: number[] = [];
    const resolveBatchFn = vi.fn<ResolveBatchFn>(async (items) => {
      calls.push(items.length);
      return {
        movies: items.map((item, idx) =>
          makeResolvedMovie(
            `m-${calls.length}-${idx}`,
            item.title,
            item.title === 'Film C' ? null : 1000 + calls.length * 10 + idx,
            item.year ?? 2020
          )
        ),
        stats: {
          total: items.length,
          matched: items.filter((i) => i.title !== 'Film C').length,
          unmatched: items.filter((i) => i.title === 'Film C').length,
          tmdbConfigured: true,
          errorCode: null,
          errorMessage: null,
          unmatchedTitles: items.some((i) => i.title === 'Film C') ? ['Film C'] : [],
        },
      };
    });

    const res = await resolveImportRows(rows, [], {
      isDemoMode: false,
      chunkSize: 2,
      resolveBatchFn,
    });

    expect(calls).toEqual([2, 1]);
    expect(res.resolvedRows).toHaveLength(4);
    expect(res.resolvedRows[0].resolvedMovie.id).toBe(res.resolvedRows[1].resolvedMovie.id);
    expect(res.resolvedRows[0].matchSource).toBe('tmdb_proxy');
    expect(res.resolvedRows[3].matchSource).toBe('fallback');
    expect(res.stats.matched).toBe(2);
    expect(res.stats.unmatched).toBe(1);
    expect(res.stats.unmatchedTitles).toEqual(['Film C']);
  });

  it('throttles when exceeding window budget and retries HTTP 429 responses', async () => {
    const rows = [
      makeRawRow({ tempId: 'r1', title: 'Film 1', releaseYear: 2020 }),
      makeRawRow({ tempId: 'r2', title: 'Film 2', releaseYear: 2021 }),
    ];

    let nowMs = 10_000;
    const sleepCalls: number[] = [];
    const progressEvents: ResolveProgressInfo['phase'][] = [];

    let attempt = 0;
    const resolveBatchFn = vi.fn<ResolveBatchFn>(async (items) => {
      attempt += 1;
      if (attempt === 2) {
        const err = new Error('Too many requests') as Error & { status?: number };
        err.status = 429;
        throw err;
      }
      return {
        movies: items.map((item, idx) =>
          makeResolvedMovie(`m-${attempt}-${idx}`, item.title, 500 + attempt)
        ),
      };
    });

    const res = await resolveImportRows(rows, [], {
      isDemoMode: false,
      chunkSize: 1,
      throttleMaxRequests: 1,
      throttleWindowMs: 5_000,
      nowFn: () => nowMs,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
        nowMs += ms;
      },
      onProgress: (info) => progressEvents.push(info.phase),
      resolveBatchFn,
    });

    expect(res.cancelled).toBe(false);
    expect(attempt).toBe(3); // chunk 1 ok, chunk 2 -> 429 -> retry ok
    expect(sleepCalls).toContain(5000);
    expect(progressEvents).toContain('throttling');
    expect(res.resolvedRows).toHaveLength(2);
  });

  it('returns cancelled=true promptly when AbortSignal aborts before remote chunks', async () => {
    const controller = new AbortController();
    const resolveBatchFn = vi.fn<ResolveBatchFn>(async (items) => {
      controller.abort();
      return {
        movies: items.map((item) => makeResolvedMovie('m-1', item.title, 777)),
      };
    });

    const rows = [
      makeRawRow({ tempId: 'r1', title: 'Film 1', releaseYear: 2020 }),
      makeRawRow({ tempId: 'r2', title: 'Film 2', releaseYear: 2021 }),
    ];

    const res = await resolveImportRows(rows, [], {
      isDemoMode: false,
      chunkSize: 1,
      signal: controller.signal,
      resolveBatchFn,
    });

    expect(res.cancelled).toBe(true);
    expect(res.resolvedRows).toEqual([]);
    expect(resolveBatchFn).toHaveBeenCalledTimes(1);
  });
});
