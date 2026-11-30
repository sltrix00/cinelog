import { describe, expect, it } from 'vitest';
import {
  normalizeDateString,
  parseCsvContent,
  parseJsonImport,
  parseRussianTxtDiary,
  promoteWarningToRawRow,
  stripFormulaPrefix,
} from './csvImport';
import { serializeWatchEntriesToCsv, serializeWatchEntriesToJson } from './exportData';
import type { WatchEntry } from '../types/cinelog';

describe('Smart CSV & Diary Import Pipeline', () => {
  it('parses Letterboxd diary CSV with quoted commas, half-stars, loggedDate, rewatch flag, and null watched_time', () => {
    const csv = [
      'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date',
      '2026-03-15,"Everything, Everywhere All at Once",2022,https://boxd.it/1,4.5,Yes,,2026-03-14',
      '2026-04-02,Dune: Part Two,2024,https://boxd.it/2,5,,imax,2026-04-02',
    ].join('\n');

    const res = parseCsvContent(csv, { fileId: 'f1', fileName: 'diary.csv' });
    expect(res.fileSubtype).toBe('letterboxd_diary');
    expect(res.warnings).toHaveLength(0);
    expect(res.rows).toHaveLength(2);

    expect(res.rows[0].source).toBe('csv_letterboxd');
    expect(res.rows[0].datePrecision).toBe('exact_watch_date');
    expect(res.rows[0].title).toBe('Everything, Everywhere All at Once');
    expect(res.rows[0].releaseYear).toBe(2022);
    expect(res.rows[0].watchedDate).toBe('2026-03-14');
    expect(res.rows[0].loggedDate).toBe('2026-03-15');
    expect(res.rows[0].watchedTime).toBeNull();
    expect(res.rows[0].rating).toBe(4.5);
    expect(res.rows[0].explicitRewatch).toBe(true);
    expect(res.rows[0].fileId).toBe('f1');
    expect(res.rows[0].fileName).toBe('diary.csv');

    expect(res.rows[1].explicitRewatch).toBe(false);
    expect(res.rows[1].rating).toBe(5);
  });

  it('detects Letterboxd ratings.csv and watched.csv subtypes with proper datePrecision', () => {
    const ratingsCsv = [
      'Date,Name,Year,Letterboxd URI,Rating',
      '2026-03-15,Poor Things,2023,https://boxd.it/1,4.5',
    ].join('\n');
    const ratingsRes = parseCsvContent(ratingsCsv, { fileName: 'ratings.csv' });
    expect(ratingsRes.fileSubtype).toBe('letterboxd_ratings');
    expect(ratingsRes.rows[0].datePrecision).toBe('rated_date');
    expect(ratingsRes.rows[0].loggedDate).toBe('2026-03-15');

    const watchedCsv = [
      'Date,Name,Year,Letterboxd URI',
      '2026-03-15,Poor Things,2023,https://boxd.it/1',
    ].join('\n');
    const watchedRes = parseCsvContent(watchedCsv, { fileName: 'watched.csv' });
    expect(watchedRes.fileSubtype).toBe('letterboxd_watched');
    expect(watchedRes.rows[0].datePrecision).toBe('logged_date');
    expect(watchedRes.rows[0].loggedDate).toBe('2026-03-15');
  });

  it('parses IMDb ratings CSV, scales 10-point scores, extracts originalTitleHint, and counts skipped non-movies', () => {
    const csv = [
      'Const,Your Rating,Date Rated,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors',
      'tt0816692,9,2026-02-11,Интерстеллар,Interstellar,https://www.imdb.com/title/tt0816692/,movie,8.7,169,2014,"Adventure, Drama, Sci-Fi",2000000,2014-11-07,Christopher Nolan',
      'tt6267510,8,2026-11-21,"Silicon Valley: The Keenan Vortex","Silicon Valley: The Keenan Vortex",https://www.imdb.com/title/tt6267510,TV Episode,7.9,28,2017,"Comedy",1647,"2017-06-11","Jamie Babbit"',
      'tt1865718,10,2026-10-10,"Gravity Falls","Gravity Falls",https://www.imdb.com/title/tt1865718,TV Series,8.9,23,2012,"Animation, Comedy",187999,"2012-06-15",',
    ].join('\n');

    const res = parseCsvContent(csv, { fileName: 'ratings-imdb.csv' });
    expect(res.fileSubtype).toBe('imdb_ratings');
    expect(res.skippedNonMoviesCount).toBe(2);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].source).toBe('csv_imdb');
    expect(res.rows[0].datePrecision).toBe('rated_date');
    expect(res.rows[0].imdbId).toBe('tt0816692');
    expect(res.rows[0].title).toBe('Интерстеллар');
    expect(res.rows[0].originalTitleHint).toBe('Interstellar');
    expect(res.rows[0].rating).toBe(4.5);
    expect(res.rows[0].runtimeMinutes).toBe(169);
    expect(res.rows[0].genres).toEqual(['Adventure', 'Drama', 'Sci-Fi']);
    expect(res.rows[0].directors).toEqual(['Christopher Nolan']);
    expect(res.rows[0].watchedTime).toBeNull();
  });

  it('parses Russian .txt film diary with timestamps, range ratings, and rewatch flags', () => {
    const txt = [
      'Просмотренные фильмы 2024',
      '1. Inception (2010) - 23:30 5 января (8.5/10)',
      '2. The Matrix (1999) - 03:00 3 января (7-8/10) 🔁 Пересмотрел.',
    ].join('\n');

    const res = parseRussianTxtDiary(txt, { fileName: '2024.txt' });
    expect(res.fileSubtype).toBe('txt_diary');
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].watchedDate).toBe('2024-01-05');
    expect(res.rows[0].watchedTime).toBe('23:30:00');
    expect(res.rows[0].datePrecision).toBe('exact_watch_time');
    expect(res.rows[0].rating).toBe(4.5);
    expect(res.rows[0].explicitRewatch).toBe(false);

    expect(res.rows[1].watchedDate).toBe('2024-01-03');
    expect(res.rows[1].watchedTime).toBe('03:00:00');
    expect(res.rows[1].rating).toBe(4);
    expect(res.rows[1].explicitRewatch).toBe(true);
  });

  it('sends rows with missing or invalid dates to warnings instead of silently substituting today/Jan-1', () => {
    const csv = [
      'Name,Year,Watched Date,Rating',
      'No Date Movie,2024,,4.0',
      'Bad Date Movie,2024,2026-02-31,4.5',
      'Good Movie,2024,2026-03-01,5.0',
    ].join('\n');
    const csvRes = parseCsvContent(csv, { fileName: 'diary.csv' });
    expect(csvRes.rows).toHaveLength(1);
    expect(csvRes.warnings).toHaveLength(2);
    expect(csvRes.warnings[0].reason).toBe('missing_date');
    expect(csvRes.warnings[1].reason).toBe('invalid_date');

    const fixed = promoteWarningToRawRow(csvRes.warnings[0], '2026-03-02');
    expect(fixed).not.toBeNull();
    expect(fixed?.watchedDate).toBe('2026-03-02');

    const txt = [
      'Просмотренные фильмы 2025',
      '1. Broken Date Film (2024) - без даты (8/10)',
      '2. Invalid Cal Film (2024) - 30 февраля (7/10)',
    ].join('\n');
    const txtRes = parseRussianTxtDiary(txt);
    expect(txtRes.rows).toHaveLength(0);
    expect(txtRes.warnings).toHaveLength(2);

    const jsonRes = parseJsonImport(
      JSON.stringify([{ title: 'Missing Date Json', release_year: 2023 }])
    );
    expect(jsonRes.rows).toHaveLength(0);
    expect(jsonRes.warnings).toHaveLength(1);
    expect(jsonRes.warnings[0].reason).toBe('missing_date');
  });

  it('round-trips Cinelog CSV and Cinelog JSON including WatchedTime, semicolon arrays, and sources_mask', () => {
    const entries: WatchEntry[] = [
      {
        id: '10',
        movie_id: 'm-1',
        tmdb_id: 27205,
        imdb_id: 'tt1375666',
        title: 'Начало',
        original_title: 'Inception',
        release_year: 2010,
        watched_date: '2026-03-14',
        watched_time: '21:45:00',
        rating: 4.5,
        is_rewatch: true,
        source: 'manual',
        sources_mask: 1 | 2 | 16,
        runtime_minutes: 148,
        runtime_override_minutes: null,
        genres: ['Фантастика', 'Боевик'],
        directors: ['Кристофер Нолан'],
        countries: ['США', 'Великобритания'],
        poster_url: null,
        import_key: 'canon:m-1:2026-03-14:0',
        created_at: '2026-03-14T21:45:00Z',
      },
    ];

    const exportedCsv = serializeWatchEntriesToCsv(entries);
    const csvParsed = parseCsvContent(exportedCsv, { fileName: 'cinelog-export.csv' });
    expect(csvParsed.fileSubtype).toBe('cinelog_csv');
    expect(csvParsed.warnings).toHaveLength(0);
    expect(csvParsed.rows).toHaveLength(1);
    expect(csvParsed.rows[0].watchedDate).toBe('2026-03-14');
    expect(csvParsed.rows[0].watchedTime).toBe('21:45:00');
    expect(csvParsed.rows[0].runtimeMinutes).toBe(148);
    expect(csvParsed.rows[0].genres).toEqual(['Фантастика', 'Боевик']);
    expect(csvParsed.rows[0].countries).toEqual(['США', 'Великобритания']);
    expect(csvParsed.rows[0].explicitRewatch).toBe(true);

    const exportedJson = serializeWatchEntriesToJson(entries);
    const jsonParsed = parseJsonImport(exportedJson, { fileName: 'cinelog-export.json' });
    expect(jsonParsed.fileSubtype).toBe('cinelog_json');
    expect(jsonParsed.rows).toHaveLength(1);
    expect(jsonParsed.rows[0].sourcesMask).toBe(19);
    expect(jsonParsed.rows[0].originalTitleHint).toBe('Inception');
    expect(jsonParsed.rows[0].tmdbId).toBe(27205);
  });

  it('handles prototype-like CSV header names safely without Object.prototype pollution', () => {
    const csv = [
      'Name,Year,Watched Date,__proto__,constructor,toString',
      'Inception,2010,2026-05-01,polluted,bad,override',
    ].join('\n');

    const res = parseCsvContent(csv);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].title).toBe('Inception');
    expect(res.rows[0].releaseYear).toBe(2010);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects invalid calendar dates and validates JSON import fields strictly', () => {
    expect(normalizeDateString('2026-02-31')).toBeNull();
    expect(normalizeDateString('2025-02-29')).toBeNull();
    expect(normalizeDateString('2024-02-29')).toBe('2024-02-29');

    const json = JSON.stringify([
      null,
      'not-an-object',
      42,
      {
        title: 'Valid Movie',
        year: 2024,
        watched_date: '2026-04-10',
        watched_time: '99:99',
        source: 'malicious_source',
        tmdb_id: -5,
        imdb_id: 'invalid',
        runtime_minutes: 99999,
      },
      {
        title: 'Good Entry',
        release_year: 1999,
        watched_date: '2026-04-11',
        watched_time: '21:15',
        source: 'extension',
        tmdb_id: 603,
        imdb_id: 'tt0133093',
        runtime_minutes: 136,
      },
    ]);

    const res = parseJsonImport(json);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].title).toBe('Valid Movie');
    expect(res.rows[0].watchedTime).toBeNull();
    expect(res.rows[0].source).toBe('csv_letterboxd');
    expect(res.rows[0].tmdbId).toBeNull();
    expect(res.rows[0].imdbId).toBeNull();
    expect(res.rows[0].runtimeMinutes).toBeNull();

    expect(res.rows[1].title).toBe('Good Entry');
    expect(res.rows[1].watchedTime).toBe('21:15:00');
    expect(res.rows[1].source).toBe('extension');
    expect(res.rows[1].tmdbId).toBe(603);
    expect(res.rows[1].imdbId).toBe('tt0133093');
    expect(res.rows[1].runtimeMinutes).toBe(136);
  });

  it('neutralizes spreadsheet formula injection prefixes while preserving legitimate titles', () => {
    expect(stripFormulaPrefix('=CMD("calc")')).toBe('CMD("calc")');
    expect(stripFormulaPrefix('@SUM(A1:A2)')).toBe('SUM(A1:A2)');
    expect(stripFormulaPrefix('+HYPERLINK("https://evil.example")')).toBe(
      'HYPERLINK("https://evil.example")'
    );
    expect(stripFormulaPrefix('-IMPORTXML("https://evil.example","//a")')).toBe(
      'IMPORTXML("https://evil.example","//a")'
    );
    expect(stripFormulaPrefix('8½')).toBe('8½');
    expect(stripFormulaPrefix('13-й район')).toBe('13-й район');
    expect(stripFormulaPrefix('+1')).toBe('+1');

    const csv = [
      'Name,Year,Watched Date,Directors,Genres',
      '"=CMD(""calc"")",2024,2026-05-01,"@Director","+Drama"',
    ].join('\n');
    const csvRes = parseCsvContent(csv);
    expect(csvRes.rows).toHaveLength(1);
    expect(csvRes.rows[0].title).toBe('CMD("calc")');
    expect(csvRes.rows[0].directors).toEqual(['Director']);
    expect(csvRes.rows[0].genres).toEqual(['Drama']);

    const jsonRes = parseJsonImport(
      JSON.stringify([
        {
          title: '===HYPERLINK("https://evil.example")',
          watched_date: '2026-05-02',
          directors: ['=Author'],
        },
      ])
    );
    expect(jsonRes.rows).toHaveLength(1);
    expect(jsonRes.rows[0].title).toBe('HYPERLINK("https://evil.example")');
    expect(jsonRes.rows[0].directors).toEqual(['Author']);
  });
});
