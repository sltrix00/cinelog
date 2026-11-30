import type { WatchEntry } from '../types/cinelog';

/**
 * Normalizes a film title for cross-source and cross-language matching:
 * lowercases, maps ё -> е, strips punctuation/symbols, collapses spaces,
 * and drops Russian ordinal suffixes (e.g. "13-й район" -> "13 район").
 */
export function normalizeTitleForComparison(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\d+)\s+(?:й|я|е|ой|ый|ая|ое)(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildFallbackFilmKey(title: string, releaseYear?: number | null): string {
  const norm = normalizeTitleForComparison(title) || title.trim().toLowerCase();
  return `fallback:${norm}:${releaseYear ?? 0}`;
}

export function getCanonicalFilmKey(movie: {
  id?: string | null;
  tmdb_id?: number | null;
  imdb_id?: string | null;
  title: string;
  release_year?: number | null;
}): string {
  if (typeof movie.tmdb_id === 'number' && Number.isInteger(movie.tmdb_id) && movie.tmdb_id > 0) {
    return `tmdb:${movie.tmdb_id}`;
  }
  if (typeof movie.imdb_id === 'string' && /^tt\d{5,10}$/.test(movie.imdb_id.trim())) {
    return `imdb:${movie.imdb_id.trim()}`;
  }
  if (typeof movie.id === 'string' && movie.id.trim().length > 0) {
    return `movie:${movie.id.trim()}`;
  }
  return buildFallbackFilmKey(movie.title, movie.release_year);
}

export function getCanonicalFilmKeyForEntry(entry: WatchEntry): string {
  return getCanonicalFilmKey({
    id: entry.movie_id,
    tmdb_id: entry.tmdb_id,
    imdb_id: entry.imdb_id,
    title: entry.title,
    release_year: entry.release_year,
  });
}
