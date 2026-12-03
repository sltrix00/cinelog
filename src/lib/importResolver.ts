import type {
  MovieRecord,
  RawImportRow,
  ResolvedImportRow,
  TmdbBatchStats,
  WatchEntry,
} from '../types/cinelog';
import { DEMO_MOVIE_CATALOG } from './demoData';
import type { ResolveBatchMovieDescriptor } from './supabase';
import { loadSupabase } from './supabaseConfig';
import {
  buildFallbackFilmKey,
  getCanonicalFilmKey,
  normalizeTitleForComparison,
} from './titleNormalization';

export interface ResolveProgressInfo {
  phase: 'local' | 'resolving' | 'throttling' | 'done';
  processed: number;
  total: number;
  localMatched: number;
  completedChunks: number;
  totalChunks: number;
  waitSeconds?: number;
}

export type ResolveBatchFn = (
  items: ResolveBatchMovieDescriptor[]
) => Promise<{ movies: MovieRecord[]; stats?: TmdbBatchStats }>;

export interface ResolveImportOptions {
  isDemoMode: boolean;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (info: ResolveProgressInfo) => void;
  resolveBatchFn?: ResolveBatchFn;
  chunkSize?: number;
  throttleMaxRequests?: number;
  throttleWindowMs?: number;
  nowFn?: () => number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ResolveImportResult {
  resolvedRows: ResolvedImportRow[];
  cancelled: boolean;
  moviesById: Map<string, MovieRecord>;
  stats: TmdbBatchStats & {
    localMatched: number;
    totalUniqueFilms: number;
  };
}

interface MovieLookupIndex {
  byTmdbId: Map<number, MovieRecord>;
  byImdbId: Map<string, MovieRecord>;
  byNormTitle: Map<string, MovieRecord[]>;
}

function hashShort(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function defaultCancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildMovieLookupIndex(movies: Iterable<MovieRecord>): MovieLookupIndex {
  const byTmdbId = new Map<number, MovieRecord>();
  const byImdbId = new Map<string, MovieRecord>();
  const byNormTitle = new Map<string, MovieRecord[]>();

  const addTitleKey = (rawTitle: string | null | undefined, movie: MovieRecord) => {
    if (!rawTitle) return;
    const norm = normalizeTitleForComparison(rawTitle);
    if (!norm) return;
    const list = byNormTitle.get(norm) ?? [];
    if (!list.some((m) => m.id === movie.id)) {
      list.push(movie);
      byNormTitle.set(norm, list);
    }
  };

  for (const movie of movies) {
    if (movie.tmdb_id !== null && !byTmdbId.has(movie.tmdb_id)) {
      byTmdbId.set(movie.tmdb_id, movie);
    }
    if (movie.imdb_id && !byImdbId.has(movie.imdb_id)) {
      byImdbId.set(movie.imdb_id, movie);
    }
    addTitleKey(movie.title, movie);
    addTitleKey(movie.original_title, movie);
  }

  return { byTmdbId, byImdbId, byNormTitle };
}

function buildExistingTmdbMovies(existingEntries: WatchEntry[]): MovieRecord[] {
  const map = new Map<string, { movie: MovieRecord; hasCleanRuntime: boolean }>();

  for (const entry of existingEntries) {
    if (entry.tmdb_id === null || !entry.movie_id) continue;
    const hasCleanRuntime = entry.runtime_override_minutes === null;
    const existing = map.get(entry.movie_id);

    if (!existing || (!existing.hasCleanRuntime && hasCleanRuntime)) {
      map.set(entry.movie_id, {
        hasCleanRuntime,
        movie: {
          id: entry.movie_id,
          tmdb_id: entry.tmdb_id,
          imdb_id: entry.imdb_id,
          title: entry.title,
          original_title: entry.original_title,
          release_year: entry.release_year,
          runtime_minutes: hasCleanRuntime
            ? entry.runtime_minutes
            : existing?.movie.runtime_minutes ?? entry.runtime_minutes,
          genres: entry.genres,
          directors: entry.directors,
          countries: entry.countries,
          poster_url: entry.poster_url,
        },
      });
    }
  }

  return Array.from(map.values(), (v) => v.movie);
}

function findMovieInIndex(row: RawImportRow, index: MovieLookupIndex): MovieRecord | null {
  if (row.tmdbId !== null) {
    const byTmdb = index.byTmdbId.get(row.tmdbId);
    if (byTmdb) return byTmdb;
  }

  if (row.imdbId) {
    const byImdb = index.byImdbId.get(row.imdbId);
    if (byImdb) return byImdb;
  }

  const candidateTitles = [row.title, row.originalTitleHint].filter(
    (t): t is string => typeof t === 'string' && t.trim().length > 0
  );

  for (const rawTitle of candidateTitles) {
    const norm = normalizeTitleForComparison(rawTitle);
    if (!norm) continue;
    const candidates = index.byNormTitle.get(norm);
    if (!candidates || candidates.length === 0) continue;

    if (row.releaseYear !== null) {
      const exactYear = candidates.filter((c) => c.release_year === row.releaseYear);
      if (exactYear.length === 1) return exactYear[0];
      if (exactYear.length > 1) return exactYear[0];

      const nearYear = candidates.filter(
        (c) => c.release_year !== null && Math.abs(c.release_year - row.releaseYear!) <= 1
      );
      if (nearYear.length === 1) return nearYear[0];
    } else if (candidates.length === 1) {
      return candidates[0];
    }
  }

  return null;
}

function makeDescriptorKey(row: RawImportRow): string {
  if (row.tmdbId !== null) return `tmdb:${row.tmdbId}`;
  if (row.imdbId) return `imdb:${row.imdbId}`;
  const norm = normalizeTitleForComparison(row.title) || row.title.trim().toLowerCase();
  return `ty:${norm}:${row.releaseYear ?? 0}`;
}

function buildDemoFallbackMovie(row: RawImportRow): MovieRecord {
  const key = buildFallbackFilmKey(row.title, row.releaseYear);
  return {
    id: `demo-fallback-${hashShort(key)}`,
    tmdb_id: null,
    imdb_id: row.imdbId,
    title: row.title,
    original_title: row.originalTitleHint,
    release_year: row.releaseYear,
    runtime_minutes: row.runtimeMinutes,
    genres: row.genres,
    directors: row.directors,
    countries: row.countries,
    poster_url: null,
  };
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: number }).status;
  if (status === 429) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|too many/i.test(msg);
}

/**
 * Resolves raw parsed import rows into movie metadata WITHOUT writing to `public.watch_logs`.
 * Performs local cache pre-matching against already loaded TMDB-matched entries first,
 * then resolves remaining unique films via `DEMO_MOVIE_CATALOG` (Demo Mode) or `tmdb-proxy`.
 */
export async function resolveImportRows(
  rawRows: RawImportRow[],
  existingEntries: WatchEntry[],
  options: ResolveImportOptions
): Promise<ResolveImportResult> {
  const chunkSize = Math.min(50, Math.max(1, options.chunkSize ?? 40));
  const throttleMaxRequests = options.throttleMaxRequests ?? 32;
  const throttleWindowMs = options.throttleWindowMs ?? 60_500;
  const nowFn = options.nowFn ?? (() => Date.now());
  const sleepFn = options.sleepFn ?? defaultCancellableSleep;
  const resolveBatchFn: ResolveBatchFn =
    options.resolveBatchFn ??
    (async (items) => (await loadSupabase()).resolveMoviesBatchViaProxy(items));

  const isCancelled = () => Boolean(options.signal?.aborted || options.shouldCancel?.());

  const moviesById = new Map<string, MovieRecord>();
  const existingTmdbMovies = buildExistingTmdbMovies(existingEntries);
  for (const m of existingTmdbMovies) {
    moviesById.set(m.id, m);
  }
  const localIndex = buildMovieLookupIndex(existingTmdbMovies);

  if (rawRows.length === 0) {
    return {
      resolvedRows: [],
      cancelled: false,
      moviesById,
      stats: {
        total: 0,
        matched: 0,
        unmatched: 0,
        tmdbConfigured: true,
        errorCode: null,
        errorMessage: null,
        unmatchedTitles: [],
        localMatched: 0,
        totalUniqueFilms: 0,
      },
    };
  }

  // Phase 1: Local pre-matching against existing TMDB-resolved entries
  const localMatchedByRow = new Map<string, MovieRecord>();
  const unresolvedRows: RawImportRow[] = [];
  const localUniqueFilmKeys = new Set<string>();

  for (const row of rawRows) {
    const localHit = findMovieInIndex(row, localIndex);
    if (localHit) {
      localMatchedByRow.set(row.tempId, localHit);
      localUniqueFilmKeys.add(getCanonicalFilmKey(localHit));
    } else {
      unresolvedRows.push(row);
    }
  }

  if (isCancelled()) {
    return {
      resolvedRows: [],
      cancelled: true,
      moviesById,
      stats: {
        total: 0,
        matched: 0,
        unmatched: 0,
        tmdbConfigured: true,
        errorCode: null,
        errorMessage: null,
        unmatchedTitles: [],
        localMatched: localUniqueFilmKeys.size,
        totalUniqueFilms: localUniqueFilmKeys.size,
      },
    };
  }

  const resolvedRemoteByDescriptor = new Map<
    string,
    { movie: MovieRecord; matchSource: 'demo_catalog' | 'tmdb_proxy' | 'fallback' }
  >();

  let tmdbConfigured = true;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  const unmatchedTitles: string[] = [];

  if (options.isDemoMode) {
    const demoIndex = buildMovieLookupIndex(DEMO_MOVIE_CATALOG);
    const demoFallbackMap = new Map<string, MovieRecord>();

    for (const row of unresolvedRows) {
      const descKey = makeDescriptorKey(row);
      if (resolvedRemoteByDescriptor.has(descKey)) continue;

      const demoHit = findMovieInIndex(row, demoIndex);
      if (demoHit) {
        moviesById.set(demoHit.id, demoHit);
        resolvedRemoteByDescriptor.set(descKey, { movie: demoHit, matchSource: 'demo_catalog' });
      } else {
        const fbKey = buildFallbackFilmKey(row.title, row.releaseYear);
        let fallbackMovie = demoFallbackMap.get(fbKey);
        if (!fallbackMovie) {
          fallbackMovie = buildDemoFallbackMovie(row);
          demoFallbackMap.set(fbKey, fallbackMovie);
        }
        moviesById.set(fallbackMovie.id, fallbackMovie);
        resolvedRemoteByDescriptor.set(descKey, { movie: fallbackMovie, matchSource: 'fallback' });
        unmatchedTitles.push(
          row.releaseYear ? `${row.title} (${row.releaseYear})` : row.title
        );
      }
    }

    const totalUnique = localUniqueFilmKeys.size + resolvedRemoteByDescriptor.size;
    options.onProgress?.({
      phase: 'done',
      processed: totalUnique,
      total: totalUnique,
      localMatched: localUniqueFilmKeys.size,
      completedChunks: 0,
      totalChunks: 0,
    });
  } else {
    // Phase 2: Deduplicate unique movie lookup descriptors for tmdb-proxy resolve_batch
    const descriptorMap = new Map<string, ResolveBatchMovieDescriptor>();
    for (const row of unresolvedRows) {
      const key = makeDescriptorKey(row);
      const existing = descriptorMap.get(key);
      if (!existing) {
        descriptorMap.set(key, {
          title: row.title,
          year: row.releaseYear,
          tmdbId: row.tmdbId,
          imdbId: row.imdbId,
          fallbackRuntimeMinutes: row.runtimeMinutes,
          fallbackGenres: row.genres,
          fallbackDirectors: row.directors,
          fallbackCountries: row.countries,
        });
      } else {
        if (!existing.tmdbId && row.tmdbId) existing.tmdbId = row.tmdbId;
        if (!existing.imdbId && row.imdbId) existing.imdbId = row.imdbId;
        if (!existing.fallbackRuntimeMinutes && row.runtimeMinutes) {
          existing.fallbackRuntimeMinutes = row.runtimeMinutes;
        }
        if (existing.fallbackGenres.length === 0 && row.genres.length > 0) {
          existing.fallbackGenres = row.genres;
        }
        if (existing.fallbackDirectors.length === 0 && row.directors.length > 0) {
          existing.fallbackDirectors = row.directors;
        }
        if (existing.fallbackCountries.length === 0 && row.countries.length > 0) {
          existing.fallbackCountries = row.countries;
        }
      }
    }

    const descriptorKeys = Array.from(descriptorMap.keys());
    const descriptorItems = Array.from(descriptorMap.values());
    const totalChunks = Math.ceil(descriptorItems.length / chunkSize);
    const totalUnique = localUniqueFilmKeys.size + descriptorItems.length;

    options.onProgress?.({
      phase: descriptorItems.length > 0 ? 'resolving' : 'done',
      processed: localUniqueFilmKeys.size,
      total: totalUnique,
      localMatched: localUniqueFilmKeys.size,
      completedChunks: 0,
      totalChunks,
    });

    const chunkTimestamps: number[] = [];

    for (let i = 0; i < descriptorItems.length; i += chunkSize) {
      if (isCancelled()) {
        return {
          resolvedRows: [],
          cancelled: true,
          moviesById,
          stats: {
            total: totalUnique,
            matched: 0,
            unmatched: 0,
            tmdbConfigured,
            errorCode,
            errorMessage,
            unmatchedTitles,
            localMatched: localUniqueFilmKeys.size,
            totalUniqueFilms: totalUnique,
          },
        };
      }

      const completedChunks = Math.floor(i / chunkSize);

      // Soft throttling when approaching the 35/min Edge Function rate limit
      if (totalChunks >= 30 || chunkTimestamps.length >= throttleMaxRequests) {
        const now = nowFn();
        while (chunkTimestamps.length > 0 && now - chunkTimestamps[0] >= throttleWindowMs) {
          chunkTimestamps.shift();
        }
        if (chunkTimestamps.length >= throttleMaxRequests) {
          const waitMs = Math.max(500, throttleWindowMs - (now - chunkTimestamps[0]) + 150);
          options.onProgress?.({
            phase: 'throttling',
            processed: localUniqueFilmKeys.size + i,
            total: totalUnique,
            localMatched: localUniqueFilmKeys.size,
            completedChunks,
            totalChunks,
            waitSeconds: Math.ceil(waitMs / 1000),
          });
          await sleepFn(waitMs, options.signal);
          if (isCancelled()) {
            return {
              resolvedRows: [],
              cancelled: true,
              moviesById,
              stats: {
                total: totalUnique,
                matched: 0,
                unmatched: 0,
                tmdbConfigured,
                errorCode,
                errorMessage,
                unmatchedTitles,
                localMatched: localUniqueFilmKeys.size,
                totalUniqueFilms: totalUnique,
              },
            };
          }
          const afterWait = nowFn();
          while (chunkTimestamps.length > 0 && afterWait - chunkTimestamps[0] >= throttleWindowMs) {
            chunkTimestamps.shift();
          }
        }
      }

      const chunkItems = descriptorItems.slice(i, i + chunkSize);
      const chunkKeys = descriptorKeys.slice(i, i + chunkSize);

      let data: { movies: MovieRecord[]; stats?: TmdbBatchStats };
      try {
        chunkTimestamps.push(nowFn());
        data = await resolveBatchFn(chunkItems);
      } catch (err) {
        if (isRateLimitError(err) && !isCancelled()) {
          options.onProgress?.({
            phase: 'throttling',
            processed: localUniqueFilmKeys.size + i,
            total: totalUnique,
            localMatched: localUniqueFilmKeys.size,
            completedChunks,
            totalChunks,
            waitSeconds: 5,
          });
          await sleepFn(5000, options.signal);
          if (isCancelled()) {
            return {
              resolvedRows: [],
              cancelled: true,
              moviesById,
              stats: {
                total: totalUnique,
                matched: 0,
                unmatched: 0,
                tmdbConfigured,
                errorCode,
                errorMessage,
                unmatchedTitles,
                localMatched: localUniqueFilmKeys.size,
                totalUniqueFilms: totalUnique,
              },
            };
          }
          chunkTimestamps.push(nowFn());
          data = await resolveBatchFn(chunkItems);
        } else {
          throw err;
        }
      }

      data.movies.forEach((movie, idx) => {
        moviesById.set(movie.id, movie);
        resolvedRemoteByDescriptor.set(chunkKeys[idx], {
          movie,
          matchSource: movie.tmdb_id !== null ? 'tmdb_proxy' : 'fallback',
        });
      });

      if (data.stats) {
        if (!data.stats.tmdbConfigured) tmdbConfigured = false;
        if (!errorCode && data.stats.errorCode) {
          errorCode = data.stats.errorCode;
          errorMessage = data.stats.errorMessage;
        }
        if (Array.isArray(data.stats.unmatchedTitles)) {
          unmatchedTitles.push(...data.stats.unmatchedTitles);
        }
      }

      options.onProgress?.({
        phase: i + chunkItems.length >= descriptorItems.length ? 'done' : 'resolving',
        processed: localUniqueFilmKeys.size + Math.min(i + chunkItems.length, descriptorItems.length),
        total: totalUnique,
        localMatched: localUniqueFilmKeys.size,
        completedChunks: completedChunks + 1,
        totalChunks,
      });
    }
  }

  const resolvedRows: ResolvedImportRow[] = rawRows.map((row) => {
    const localHit = localMatchedByRow.get(row.tempId);
    if (localHit) {
      return {
        ...row,
        resolvedMovie: localHit,
        canonicalFilmKey: getCanonicalFilmKey(localHit),
        matchSource: 'existing_cache',
      };
    }

    const remoteHit = resolvedRemoteByDescriptor.get(makeDescriptorKey(row));
    if (!remoteHit) {
      throw new Error(`Не удалось разрешить метаданные фильма «${row.title}».`);
    }
    return {
      ...row,
      resolvedMovie: remoteHit.movie,
      canonicalFilmKey: getCanonicalFilmKey(remoteHit.movie),
      matchSource: remoteHit.matchSource,
    };
  });

  const uniqueMatchedKeys = new Set<string>();
  const uniqueUnmatchedKeys = new Set<string>();
  for (const r of resolvedRows) {
    if (r.resolvedMovie.tmdb_id !== null) uniqueMatchedKeys.add(r.canonicalFilmKey);
    else uniqueUnmatchedKeys.add(r.canonicalFilmKey);
  }

  return {
    resolvedRows,
    cancelled: false,
    moviesById,
    stats: {
      total: uniqueMatchedKeys.size + uniqueUnmatchedKeys.size,
      matched: uniqueMatchedKeys.size,
      unmatched: uniqueUnmatchedKeys.size,
      tmdbConfigured,
      errorCode,
      errorMessage,
      unmatchedTitles,
      localMatched: localUniqueFilmKeys.size,
      totalUniqueFilms: uniqueMatchedKeys.size + uniqueUnmatchedKeys.size,
    },
  };
}
