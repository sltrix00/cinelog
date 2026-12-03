import type { WatchEntry } from '../types/cinelog';
import { sourceToMask } from './watchLogCodec';

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function formatLocalIsoDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const safe = CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeWatchEntriesToCsv(entries: WatchEntry[]): string {
  const headers = [
    'Title',
    'Year',
    'WatchedDate',
    'WatchedTime',
    'Rating',
    'Rewatch',
    'RuntimeMinutes',
    'Directors',
    'Countries',
    'Genres',
    'OriginalTitle',
    'Source',
    'TmdbId',
    'ImdbId',
  ];

  const rows = entries.map((entry) =>
    [
      entry.title,
      entry.release_year ?? '',
      entry.watched_date,
      entry.watched_time ?? '',
      entry.rating !== null ? entry.rating.toFixed(1) : '',
      entry.is_rewatch ? 'Yes' : 'No',
      entry.runtime_override_minutes ?? entry.runtime_minutes ?? '',
      entry.directors.join('; '),
      entry.countries.join('; '),
      entry.genres.join('; '),
      entry.original_title ?? '',
      entry.source,
      entry.tmdb_id ?? '',
      entry.imdb_id ?? '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\r\n');
}

export function serializeWatchEntriesToJson(entries: WatchEntry[]): string {
  const normalized = entries.map((entry) => ({
    ...entry,
    sources_mask:
      typeof entry.sources_mask === 'number' && entry.sources_mask > 0
        ? entry.sources_mask
        : sourceToMask(entry.source),
  }));
  return JSON.stringify(normalized, null, 2);
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}

export function exportWatchEntriesAsJson(entries: WatchEntry[]): void {
  const dateStamp = formatLocalIsoDate();
  const blob = new Blob([serializeWatchEntriesToJson(entries)], { type: 'application/json' });
  triggerBlobDownload(blob, `cinelog-export-${dateStamp}.json`);
}

export function exportWatchEntriesAsCsv(entries: WatchEntry[]): void {
  const dateStamp = formatLocalIsoDate();
  const csv = `\uFEFF${serializeWatchEntriesToCsv(entries)}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerBlobDownload(blob, `cinelog-export-${dateStamp}.csv`);
}
