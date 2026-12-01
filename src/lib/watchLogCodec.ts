import type { WatchSource } from '../types/cinelog';

/**
 * Compact encoding/decoding helpers for `public.watch_logs` storage types:
 * - `watched_time_min`: smallint `0..1439` (minutes since midnight) <-> `'HH:MM:00'`
 * - `rating_x2`: smallint `1..10` (half-star units) <-> `0.5..5.0`
 * - `sources_mask`: smallint `0..32767` bitmask of merged watch sources
 * - `id`: sequential `bigint` serialized as decimal string
 */

export const WATCH_SOURCE_MASKS: Readonly<Record<WatchSource, number>> = {
  manual: 1,
  csv_letterboxd: 2,
  csv_imdb: 4,
  extension: 8,
  txt_diary: 16,
};

export const WATCH_SOURCE_ORDER: readonly WatchSource[] = [
  'manual',
  'extension',
  'txt_diary',
  'csv_letterboxd',
  'csv_imdb',
];

const SOURCE_LABELS_RU: Readonly<Record<WatchSource, string>> = {
  manual: 'Ручной ввод',
  extension: 'Расширение браузера',
  txt_diary: 'TXT-дневник',
  csv_letterboxd: 'Letterboxd CSV',
  csv_imdb: 'IMDb CSV',
};

const SOURCE_SHORT_LABELS_RU: Readonly<Record<WatchSource, string>> = {
  manual: 'Ручн.',
  extension: 'Расш.',
  txt_diary: 'TXT',
  csv_letterboxd: 'LB',
  csv_imdb: 'IMDb',
};

export function sourceToMask(source: WatchSource): number {
  return WATCH_SOURCE_MASKS[source] ?? 0;
}

export function mergeSourceMasks(...masks: Array<number | null | undefined>): number {
  let acc = 0;
  for (const m of masks) {
    if (typeof m === 'number' && Number.isInteger(m) && m > 0) {
      acc |= m & 0x7fff;
    }
  }
  return acc;
}

export function maskToSources(
  mask: number | null | undefined,
  fallbackSource?: WatchSource
): WatchSource[] {
  const validMask = typeof mask === 'number' && Number.isInteger(mask) && mask > 0 ? mask & 0x7fff : 0;
  const out: WatchSource[] = [];
  for (const src of WATCH_SOURCE_ORDER) {
    if ((validMask & WATCH_SOURCE_MASKS[src]) !== 0) {
      out.push(src);
    }
  }
  if (out.length === 0 && fallbackSource) {
    out.push(fallbackSource);
  }
  return out;
}

export function getEffectiveWatchSources(
  sourcesMask: number | null | undefined,
  source?: WatchSource | null
): WatchSource[] {
  const validFallback = source && source in WATCH_SOURCE_MASKS ? source : undefined;
  const sources = maskToSources(sourcesMask, validFallback);
  return sources.length > 0 ? sources : ['manual'];
}

export function matchesWatchSourceFilter(
  entry: { sources_mask?: number | null; source?: WatchSource | null },
  selectedSources: ReadonlySet<WatchSource>
): boolean {
  if (selectedSources.size === 0) return true;
  const entrySources = getEffectiveWatchSources(entry.sources_mask, entry.source);
  return entrySources.some((src) => selectedSources.has(src));
}

export function formatWatchSourceLabel(source: WatchSource): string {
  return SOURCE_LABELS_RU[source] ?? source;
}

export function formatWatchSourceShortLabel(source: WatchSource): string {
  return SOURCE_SHORT_LABELS_RU[source] ?? source;
}

export function timeStringToMinutes(time: string | null | undefined): number | null {
  if (typeof time !== 'string') return null;
  const trimmed = time.trim();
  if (!trimmed) return null;

  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;

  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  const seconds = match[3] ? Number.parseInt(match[3], 10) : 0;

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    return null;
  }

  return hours * 60 + minutes;
}

export function minutesToTimeString(minutes: number | null | undefined): string | null {
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > 1439) {
    return null;
  }

  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

export function ratingToHalfStars(rating: number | null | undefined): number | null {
  if (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 0.5 || rating > 5.0) {
    return null;
  }

  const scaled = Math.round(rating * 2);
  if (scaled < 1 || scaled > 10 || Math.abs(rating * 2 - scaled) >= 1e-6) {
    return null;
  }

  return scaled;
}

export function halfStarsToRating(ratingX2: number | null | undefined): number | null {
  if (typeof ratingX2 !== 'number' || !Number.isInteger(ratingX2) || ratingX2 < 1 || ratingX2 > 10) {
    return null;
  }

  return ratingX2 / 2;
}

export function isValidWatchLogId(id: string): boolean {
  return typeof id === 'string' && /^\d+$/.test(id.trim());
}
