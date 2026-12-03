import { describe, expect, it } from 'vitest';
import type { WatchEntry } from '../types/cinelog';
import { parseCsvContent } from './csvImport';
import {
  escapeCsvCell,
  formatLocalIsoDate,
  serializeWatchEntriesToCsv,
  serializeWatchEntriesToJson,
} from './exportData';

function makeEntry(overrides: Partial<WatchEntry> = {}): WatchEntry {
  return {
    id: 'log-1',
    movie_id: 'movie-1',
    tmdb_id: 27205,
    imdb_id: 'tt1375666',
    title: 'Начало',
    original_title: 'Inception',
    release_year: 2010,
    watched_date: '2026-03-14',
    watched_time: '21:45:00',
    rating: 4.5,
    is_rewatch: true,
    source: 'csv_letterboxd',
    sources_mask: 2,
    runtime_minutes: 148,
    runtime_override_minutes: null,
    genres: ['Фантастика', 'Боевик'],
    directors: ['Кристофер Нолан'],
    countries: ['США', 'Великобритания'],
    poster_url: null,
    import_key: 'canon:movie-1:2026-03-14:0',
    created_at: '2026-03-14T21:45:00Z',
    ...overrides,
  };
}

describe('exportData', () => {
  it('neutralizes CSV formula prefixes on dangerous leading characters', () => {
    expect(escapeCsvCell('=cmd|"/c calc"!A0')).toBe('"\'=cmd|""/c calc""!A0"');
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('-2+3')).toBe("'-2+3");
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(escapeCsvCell('\t=1')).toBe("'\t=1");
    expect(escapeCsvCell('\r=1')).toBe('"\'\r=1"');
    expect(escapeCsvCell('Normal "Movie", Part 1')).toBe('"Normal ""Movie"", Part 1"');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
  });

  it('preserves extended metadata columns and round-trips through parseCsvContent', () => {
    const entry = makeEntry();
    const csv = serializeWatchEntriesToCsv([entry]);
    const headerLine = csv.split('\r\n')[0];
    expect(headerLine).toContain('OriginalTitle');
    expect(headerLine).toContain('Source');
    expect(headerLine).toContain('TmdbId');
    expect(headerLine).toContain('ImdbId');

    const parsed = parseCsvContent(csv, { fileName: 'cinelog-export.csv' });
    expect(parsed.fileSubtype).toBe('cinelog_csv');
    expect(parsed.warnings).toHaveLength(0);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].title).toBe('Начало');
    expect(parsed.rows[0].originalTitleHint).toBe('Inception');
    expect(parsed.rows[0].source).toBe('csv_letterboxd');
    expect(parsed.rows[0].tmdbId).toBe(27205);
    expect(parsed.rows[0].imdbId).toBe('tt1375666');
    expect(parsed.rows[0].rating).toBe(4.5);
    expect(parsed.rows[0].explicitRewatch).toBe(true);
  });

  it('formats local ISO dates using local calendar components', () => {
    const localMidnight = new Date(2026, 0, 5, 0, 15, 0);
    expect(formatLocalIsoDate(localMidnight)).toBe('2026-01-05');
  });

  it('normalizes sources_mask in JSON export when missing or zero', () => {
    const json = serializeWatchEntriesToJson([makeEntry({ source: 'csv_imdb', sources_mask: 0 })]);
    const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
    expect(parsed[0].sources_mask).toBe(4);
  });
});
