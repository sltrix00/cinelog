import type {
  DatePrecision,
  ImportFileSubtype,
  ImportWarningRow,
  ParseImportResult,
  RawImportRow,
  WatchSource,
} from '../types/cinelog';
import { mergeSourceMasks, sourceToMask } from './watchLogCodec';

const MONTHS_RU_GEN: Record<string, number> = {
  'января': 0,
  'февраля': 1,
  'марта': 2,
  'апреля': 3,
  'мая': 4,
  'июня': 5,
  'июля': 6,
  'августа': 7,
  'сентября': 8,
  'октября': 9,
  'ноября': 10,
  'декабря': 11,
};

export const MAX_IMPORT_ROWS = 10_000;
export const MAX_IMPORT_FILES = 20;
const MAX_IMPORT_FILE_BYTES = 15 * 1024 * 1024;

const VALID_WATCH_SOURCES = new Set<WatchSource>([
  'manual',
  'csv_letterboxd',
  'csv_imdb',
  'extension',
  'txt_diary',
]);

export interface ParseMeta {
  fileId?: string;
  fileName?: string;
}

function makeTempId(prefix = 'imp'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${prefix}-${hex}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toIsoDate(year: number, monthIndex: number, day: number): string {
  const m = String(monthIndex + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1888 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function normalizeTimeString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const h = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  const s = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function stripFormulaPrefix(value: string): string {
  return value.replace(/^(?:[=@\t\r]+|[+-]+(?=[A-Za-z=@\t\r/\\]))+/, '').trim();
}

function sanitizeMetaArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const val of raw) {
    if (typeof val !== 'string') continue;
    const clean = stripFormulaPrefix(val).slice(0, 100);
    if (clean) out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

export function normalizeDateString(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const iso = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const y = Number.parseInt(iso[1], 10);
    const m = Number.parseInt(iso[2], 10);
    const d = Number.parseInt(iso[3], 10);
    if (isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // DD.MM.YYYY
  const dmy = trimmed.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (dmy) {
    const d = Number.parseInt(dmy[1], 10);
    const m = Number.parseInt(dmy[2], 10);
    const y = Number.parseInt(dmy[3], 10);
    if (isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  return null;
}

export function normalizeFiveStarRating(
  raw: string | number | null | undefined,
  scaleHint: '5' | '10' | 'auto' = 'auto'
): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw).replace(',', '.').trim());
  if (Number.isNaN(num) || num <= 0) return null;

  let fiveStar = num;
  if (scaleHint === '10' || (scaleHint === 'auto' && num > 5)) {
    fiveStar = num / 2;
  }
  const clamped = Math.min(5, Math.max(0.5, fiveStar));
  return Math.round(clamped * 2) / 2;
}

function parseValidYear(raw: unknown): number | null {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n >= 1870 && n <= 2100 ? n : null;
}

function parseValidRuntime(raw: unknown): number | null {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n >= 1 && n <= 1500 ? n : null;
}

function parseValidTmdbId(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function parseValidImdbId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^tt\d{5,10}$/.test(trimmed) ? trimmed : null;
}

/**
 * RFC 4180 CSV parser supporting quoted commas, escaped quotes (""), and multi-line cells.
 */
export function parseCSVRecords(content: string): string[][] {
  const clean = content.replace(/^\uFEFF/, ''); // Strip UTF-8 BOM if present
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      row.push(field.trim());
      field = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell !== '')) {
    rows.push(row);
  }

  return rows;
}

function splitMultiValue(raw?: string, preferSemicolon = false): string[] {
  if (!raw) return [];
  const delimiter = preferSemicolon || raw.includes(';') ? ';' : ',';
  return raw
    .split(delimiter)
    .map((s) => stripFormulaPrefix(s))
    .filter(Boolean)
    .slice(0, 10);
}

export function detectCsvSource(headers: string[]): 'csv_letterboxd' | 'csv_imdb' {
  const set = new Set(headers.map((h) => h.toLowerCase()));
  if (set.has('const') || set.has('your rating') || set.has('date rated') || set.has('title type')) {
    return 'csv_imdb';
  }
  return 'csv_letterboxd';
}

export function detectCsvSubtype(headers: string[]): ImportFileSubtype {
  const set = new Set(headers.map((h) => h.toLowerCase().trim()));
  if (set.has('const') || set.has('your rating') || set.has('date rated') || set.has('title type')) {
    return 'imdb_ratings';
  }
  if (
    set.has('watcheddate') ||
    set.has('watchedtime') ||
    set.has('runtimeminutes') ||
    (set.has('watched_date') && (set.has('watched_time') || set.has('runtime_minutes')))
  ) {
    return 'cinelog_csv';
  }
  if (set.has('watched date')) {
    return 'letterboxd_diary';
  }
  if (set.has('rating')) {
    return 'letterboxd_ratings';
  }
  return 'letterboxd_watched';
}

function buildDateWarning(params: {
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
}): ImportWarningRow {
  const hasRaw = params.rawDate.trim().length > 0;
  return {
    tempId: makeTempId('warn'),
    ...params,
    reason: hasRaw ? 'invalid_date' : 'missing_date',
    message: hasRaw
      ? `Некорректная дата «${params.rawDate.trim()}»`
      : 'Отсутствует дата просмотра',
  };
}

export function parseCsvContent(content: string, meta?: ParseMeta): ParseImportResult {
  const fileId = meta?.fileId ?? makeTempId('file');
  const fileName = meta?.fileName ?? 'import.csv';
  const matrix = parseCSVRecords(content);
  if (matrix.length < 2) {
    return {
      rows: [],
      warnings: [],
      skippedNonMoviesCount: 0,
      fileId,
      fileName,
      fileSubtype: 'letterboxd_diary',
    };
  }
  if (matrix.length - 1 > MAX_IMPORT_ROWS) {
    throw new Error('Слишком много записей в файле (максимум 10 000 строк).');
  }

  const rawHeaders = matrix[0];
  const headers = rawHeaders.map((h) => h.toLowerCase().trim());
  const detectedSource = detectCsvSource(headers);
  const fileSubtype = detectCsvSubtype(headers);
  const hasTitleTypeColumn = headers.includes('title type');
  const rows: RawImportRow[] = [];
  const warnings: ImportWarningRow[] = [];
  let skippedNonMoviesCount = 0;

  for (let r = 1; r < matrix.length; r++) {
    const cols = matrix[r];
    const row: Record<string, string> = Object.create(null);
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? '';
    });

    if (detectedSource === 'csv_imdb') {
      if (hasTitleTypeColumn) {
        const titleType = (row['title type'] ?? '').trim().toLowerCase();
        if (titleType !== 'movie') {
          skippedNonMoviesCount += 1;
          continue;
        }
      }

      const title = stripFormulaPrefix(row['title'] || row['original title'] || '').slice(0, 500);
      if (!title) continue;

      const originalRaw = stripFormulaPrefix(row['original title'] || '').slice(0, 500);
      const originalTitleHint = originalRaw && originalRaw !== title ? originalRaw : originalRaw || null;
      const imdbId = parseValidImdbId(row['const']);
      const releaseYear = parseValidYear(row['year']);
      const rawDate = row['date rated'] || row['created'] || row['modified'] || '';
      const watchedDate =
        normalizeDateString(row['date rated']) ||
        normalizeDateString(row['created']) ||
        normalizeDateString(row['modified']);
      const rating = normalizeFiveStarRating(row['your rating'], '10');
      const runtimeMinutes = parseValidRuntime(row['runtime (mins)']);
      const genres = splitMultiValue(row['genres']);
      const directors = splitMultiValue(row['directors']);

      if (!watchedDate) {
        warnings.push(
          buildDateWarning({
            fileId,
            fileName,
            rowIndex: r,
            fileSubtype,
            source: 'csv_imdb',
            title,
            originalTitleHint,
            releaseYear,
            rawDate,
            watchedTime: null,
            rating,
            explicitRewatch: false,
            imdbId,
            tmdbId: null,
            runtimeMinutes,
            genres,
            directors,
            countries: [],
          })
        );
        continue;
      }

      rows.push({
        tempId: makeTempId(),
        fileId,
        fileName,
        rowIndex: r,
        fileSubtype,
        datePrecision: 'rated_date',
        source: 'csv_imdb',
        sourcesMask: sourceToMask('csv_imdb'),
        title,
        originalTitleHint,
        releaseYear,
        watchedDate,
        loggedDate: watchedDate,
        watchedTime: null,
        rating,
        explicitRewatch: false,
        imdbId,
        tmdbId: null,
        runtimeMinutes,
        genres,
        directors,
        countries: [],
      });
      continue;
    }

    if (fileSubtype === 'cinelog_csv') {
      const title = stripFormulaPrefix(row['title'] || row['name'] || row['movie'] || '').slice(0, 500);
      if (!title) continue;

      const releaseYear = parseValidYear(row['year'] || row['release_year'] || row['movieyear']);
      const rawDate = row['watcheddate'] || row['watched_date'] || row['watched date'] || row['date'] || '';
      const watchedDate = normalizeDateString(rawDate);
      const watchedTime = normalizeTimeString(row['watchedtime'] || row['watched_time'] || row['time'] || '');
      const rating = normalizeFiveStarRating(row['rating'], 'auto');
      const rwRaw = (row['rewatch'] || row['rewatched'] || row['is_rewatch'] || '').trim().toLowerCase();
      const explicitRewatch = rwRaw === 'yes' || rwRaw === 'true' || rwRaw === '1';
      const rawSource = (row['source'] || '').trim() as WatchSource;
      const source: WatchSource = VALID_WATCH_SOURCES.has(rawSource) ? rawSource : 'manual';
      const runtimeMinutes = parseValidRuntime(
        row['runtimeminutes'] || row['runtime_minutes'] || row['runtime']
      );
      const directors = splitMultiValue(row['directors'], true);
      const countries = splitMultiValue(row['countries'], true);
      const genres = splitMultiValue(row['genres'], true);
      const imdbId = parseValidImdbId(row['imdb_id'] || row['imdbid']);
      const tmdbId = parseValidTmdbId(row['tmdb_id'] || row['tmdbid']);
      const originalTitleHint = stripFormulaPrefix(row['original_title'] || row['originaltitle'] || '').slice(0, 500) || null;

      if (!watchedDate) {
        warnings.push(
          buildDateWarning({
            fileId,
            fileName,
            rowIndex: r,
            fileSubtype,
            source,
            title,
            originalTitleHint,
            releaseYear,
            rawDate,
            watchedTime,
            rating,
            explicitRewatch,
            imdbId,
            tmdbId,
            runtimeMinutes,
            genres,
            directors,
            countries,
          })
        );
        continue;
      }

      const datePrecision: DatePrecision = watchedTime ? 'exact_watch_time' : 'exact_watch_date';
      rows.push({
        tempId: makeTempId(),
        fileId,
        fileName,
        rowIndex: r,
        fileSubtype,
        datePrecision,
        source,
        sourcesMask: sourceToMask(source),
        title,
        originalTitleHint,
        releaseYear,
        watchedDate,
        loggedDate: null,
        watchedTime,
        rating,
        explicitRewatch,
        imdbId,
        tmdbId,
        runtimeMinutes,
        genres,
        directors,
        countries,
      });
      continue;
    }

    // Letterboxd (diary / ratings / watched) or generic CSV
    const title = stripFormulaPrefix(row['name'] || row['title'] || row['movie'] || '').slice(0, 500);
    if (!title) continue;

    const releaseYear = parseValidYear(row['year'] || row['movieyear'] || row['release_year']);
    const loggedDate = normalizeDateString(row['date']);
    const explicitWatchedDate =
      normalizeDateString(row['watched date']) ||
      normalizeDateString(row['watched']) ||
      normalizeDateString(row['watchedat']);
    const watchedDate = explicitWatchedDate || loggedDate;
    const rawDate = row['watched date'] || row['date'] || row['watched'] || row['watchedat'] || '';
    const watchedTime = normalizeTimeString(row['watched_time'] || row['time'] || '');
    const rating = normalizeFiveStarRating(row['rating'], 'auto');
    const rwRaw = (row['rewatch'] || row['rewatched'] || '').trim().toLowerCase();
    const explicitRewatch = rwRaw === 'yes' || rwRaw === 'true' || rwRaw === '1';
    const runtimeMinutes = parseValidRuntime(row['runtime'] || row['runtime_minutes']);
    const genres = splitMultiValue(row['genres']);
    const directors = splitMultiValue(row['directors']);
    const countries = splitMultiValue(row['countries']);

    if (!watchedDate) {
      warnings.push(
        buildDateWarning({
          fileId,
          fileName,
          rowIndex: r,
          fileSubtype,
          source: 'csv_letterboxd',
          title,
          originalTitleHint: null,
          releaseYear,
          rawDate,
          watchedTime,
          rating,
          explicitRewatch,
          imdbId: null,
          tmdbId: null,
          runtimeMinutes,
          genres,
          directors,
          countries,
        })
      );
      continue;
    }

    let datePrecision: DatePrecision;
    if (watchedTime) {
      datePrecision = 'exact_watch_time';
    } else if (explicitWatchedDate) {
      datePrecision = 'exact_watch_date';
    } else if (fileSubtype === 'letterboxd_ratings') {
      datePrecision = 'rated_date';
    } else {
      datePrecision = 'logged_date';
    }

    rows.push({
      tempId: makeTempId(),
      fileId,
      fileName,
      rowIndex: r,
      fileSubtype,
      datePrecision,
      source: 'csv_letterboxd',
      sourcesMask: sourceToMask('csv_letterboxd'),
      title,
      originalTitleHint: null,
      releaseYear,
      watchedDate,
      loggedDate: loggedDate ?? (fileSubtype !== 'letterboxd_diary' ? watchedDate : null),
      watchedTime,
      rating,
      explicitRewatch,
      imdbId: null,
      tmdbId: null,
      runtimeMinutes,
      genres,
      directors,
      countries,
    });
  }

  return {
    rows,
    warnings,
    skippedNonMoviesCount,
    fileId,
    fileName,
    fileSubtype,
  };
}

function findTxtSeparator(text: string): number {
  const pattern = /\(\d{4}\)\s*[-–]/g;
  let match: RegExpExecArray | null;
  let lastMatch: RegExpExecArray | null = null;
  while ((match = pattern.exec(text)) !== null) {
    lastMatch = match;
  }
  if (lastMatch) return lastMatch.index + lastMatch[0].indexOf(')') + 1;
  return text.indexOf(' - ');
}

function parseTxtDate(text: string, year: number): string | null {
  for (const [monthName, monthIndex] of Object.entries(MONTHS_RU_GEN)) {
    const match = text.match(new RegExp(`(\\d{1,2})(?:[-–]\\d{1,2})?\\s+${monthName}`, 'i'));
    if (match) {
      const day = Number.parseInt(match[1], 10);
      if (isValidCalendarDate(year, monthIndex + 1, day)) {
        return toIsoDate(year, monthIndex, day);
      }
    }
  }
  return null;
}

function parseTxtTime(text: string): string | null {
  const match = text.match(/\b(\d{1,2}):(\d{2})\b/);
  if (!match) return null;
  const h = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

function parseTxtRating(text: string): number | null {
  const match = text.match(/\(([~\d.]+(?:[-–][\d.]+)?)\s*\/\s*10\)/);
  if (!match) return null;
  const raw = match[1].replace('~', '');
  if (!raw || raw === '-') return null;
  let score10: number;
  if (raw.search(/[-–]/) > 0) {
    const parts = raw.split(/[-–]/).map((p) => Number.parseFloat(p));
    score10 = (parts[0] + parts[1]) / 2;
  } else {
    score10 = Number.parseFloat(raw);
  }
  return normalizeFiveStarRating(score10, '10');
}

export function parseRussianTxtDiary(content: string, meta?: ParseMeta): ParseImportResult {
  const fileId = meta?.fileId ?? makeTempId('file');
  const fileName = meta?.fileName ?? 'diary.txt';
  const lines = content.split(/\r?\n/);
  let currentYear = new Date().getFullYear();
  const rows: RawImportRow[] = [];
  const warnings: ImportWarningRow[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) continue;

    const yearHeader = line.match(/просмотренные фильмы\s+(\d{4})/i);
    if (yearHeader) {
      const parsedHeaderYear = parseValidYear(yearHeader[1]);
      if (parsedHeaderYear) currentYear = parsedHeaderYear;
      continue;
    }

    if (!/^\d/.test(line)) continue;
    const stripped = line.replace(/^\d+[.\s\t]+/, '').trim();
    if (!stripped) continue;

    const sepIdx = findTxtSeparator(stripped);
    if (sepIdx < 0) continue;

    const titlePart = stripped.substring(0, sepIdx).trim();
    const infoPart = stripped.substring(sepIdx).replace(/^\s*[-–]\s*/, '').trim();
    const titleMatch = titlePart.match(/^(.+?)\s*\((\d{4})\)\s*$/);
    if (!titleMatch) continue;

    const title = stripFormulaPrefix(titleMatch[1]).slice(0, 500);
    if (!title) continue;
    const releaseYear = parseValidYear(titleMatch[2]);
    const watchedDate = parseTxtDate(infoPart, currentYear);
    const watchedTime = parseTxtTime(infoPart);
    const rating = parseTxtRating(infoPart);
    const explicitRewatch = /🔁|Пересмотрел/i.test(rawLine);

    if (!watchedDate) {
      warnings.push(
        buildDateWarning({
          fileId,
          fileName,
          rowIndex: i + 1,
          fileSubtype: 'txt_diary',
          source: 'txt_diary',
          title,
          originalTitleHint: null,
          releaseYear,
          rawDate: infoPart,
          watchedTime,
          rating,
          explicitRewatch,
          imdbId: null,
          tmdbId: null,
          runtimeMinutes: null,
          genres: [],
          directors: [],
          countries: [],
        })
      );
      continue;
    }

    rows.push({
      tempId: makeTempId(),
      fileId,
      fileName,
      rowIndex: i + 1,
      fileSubtype: 'txt_diary',
      datePrecision: watchedTime ? 'exact_watch_time' : 'exact_watch_date',
      source: 'txt_diary',
      sourcesMask: sourceToMask('txt_diary'),
      title,
      originalTitleHint: null,
      releaseYear,
      watchedDate,
      loggedDate: null,
      watchedTime,
      rating,
      explicitRewatch,
      imdbId: null,
      tmdbId: null,
      runtimeMinutes: null,
      genres: [],
      directors: [],
      countries: [],
    });

    if (rows.length + warnings.length > MAX_IMPORT_ROWS) {
      throw new Error('Слишком много записей в файле (максимум 10 000 строк).');
    }
  }

  return {
    rows,
    warnings,
    skippedNonMoviesCount: 0,
    fileId,
    fileName,
    fileSubtype: 'txt_diary',
  };
}

export function parseJsonImport(content: string, meta?: ParseMeta): ParseImportResult {
  const fileId = meta?.fileId ?? makeTempId('file');
  const fileName = meta?.fileName ?? 'export.json';
  const data = JSON.parse(content) as unknown;
  const rawItems: unknown[] = Array.isArray(data)
    ? data
    : typeof data === 'object' &&
        data !== null &&
        Array.isArray((data as { movies?: unknown }).movies)
      ? (data as { movies: unknown[] }).movies
      : [];

  if (rawItems.length > MAX_IMPORT_ROWS) {
    throw new Error('Слишком много записей в файле (максимум 10 000 строк).');
  }

  const rows: RawImportRow[] = [];
  const warnings: ImportWarningRow[] = [];

  rawItems.forEach((raw, idx) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return;
    }
    const item = raw as Record<string, unknown>;
    const rawTitle =
      typeof item.title === 'string'
        ? item.title
        : typeof item.name === 'string'
          ? item.name
          : '';
    const title = stripFormulaPrefix(rawTitle).slice(0, 500);
    if (!title) return;

    const originalTitleHint =
      typeof item.original_title === 'string'
        ? stripFormulaPrefix(item.original_title).slice(0, 500) || null
        : null;
    const releaseYear = parseValidYear(item.release_year ?? item.movieYear ?? item.year);

    let rawDate = '';
    let watchedDate: string | null = null;
    if (typeof item.watched_date === 'string') {
      rawDate = item.watched_date;
      watchedDate = normalizeDateString(item.watched_date);
    } else if (typeof item.watchedAt === 'number' && Number.isFinite(item.watchedAt)) {
      rawDate = String(item.watchedAt);
      const d = new Date(item.watchedAt);
      if (!Number.isNaN(d.getTime()) && d.getFullYear() >= 1888 && d.getFullYear() <= 2100) {
        watchedDate = toIsoDate(d.getFullYear(), d.getMonth(), d.getDate());
      }
    } else if (typeof item.watchedAt === 'string') {
      rawDate = item.watchedAt;
      watchedDate = normalizeDateString(item.watchedAt);
    }

    const rawRating = item.rating as string | number | null | undefined;
    const rating = normalizeFiveStarRating(rawRating, 'auto');
    const explicitRewatch = Boolean(item.is_rewatch ?? item.rewatched);
    const watchedTime = normalizeTimeString(item.watched_time);

    const rawSource = typeof item.source === 'string' ? (item.source as WatchSource) : null;
    const source: WatchSource =
      rawSource && VALID_WATCH_SOURCES.has(rawSource) ? rawSource : 'csv_letterboxd';

    const rawMask =
      typeof item.sources_mask === 'number' &&
      Number.isInteger(item.sources_mask) &&
      item.sources_mask > 0 &&
      item.sources_mask <= 32767
        ? item.sources_mask
        : 0;
    const sourcesMask = mergeSourceMasks(rawMask, sourceToMask(source));

    const imdbId = parseValidImdbId(item.imdb_id);
    const tmdbId = parseValidTmdbId(item.tmdb_id);
    const runtimeMinutes = parseValidRuntime(item.runtime_override_minutes ?? item.runtime_minutes);
    const genres = sanitizeMetaArray(item.genres);
    const directors = sanitizeMetaArray(item.directors);
    const countries = sanitizeMetaArray(item.countries);

    if (!watchedDate) {
      warnings.push(
        buildDateWarning({
          fileId,
          fileName,
          rowIndex: idx + 1,
          fileSubtype: 'cinelog_json',
          source,
          title,
          originalTitleHint,
          releaseYear,
          rawDate,
          watchedTime,
          rating,
          explicitRewatch,
          imdbId,
          tmdbId,
          runtimeMinutes,
          genres,
          directors,
          countries,
        })
      );
      return;
    }

    rows.push({
      tempId: makeTempId(),
      fileId,
      fileName,
      rowIndex: idx + 1,
      fileSubtype: 'cinelog_json',
      datePrecision: watchedTime ? 'exact_watch_time' : 'exact_watch_date',
      source,
      sourcesMask,
      title,
      originalTitleHint,
      releaseYear,
      watchedDate,
      loggedDate: null,
      watchedTime,
      rating,
      explicitRewatch,
      imdbId,
      tmdbId,
      runtimeMinutes,
      genres,
      directors,
      countries,
    });
  });

  return {
    rows,
    warnings,
    skippedNonMoviesCount: 0,
    fileId,
    fileName,
    fileSubtype: 'cinelog_json',
  };
}

export async function parseImportFile(file: File, meta?: ParseMeta): Promise<ParseImportResult> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error('Файл слишком большой (максимум 15 МБ).');
  }
  const content = await file.text();
  const resolvedMeta: ParseMeta = {
    fileId: meta?.fileId ?? makeTempId('file'),
    fileName: meta?.fileName ?? file.name,
  };
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'csv') return parseCsvContent(content, resolvedMeta);
  if (ext === 'txt') return parseRussianTxtDiary(content, resolvedMeta);
  if (ext === 'json') return parseJsonImport(content, resolvedMeta);
  throw new Error(`Неподдерживаемый формат файла: .${ext}`);
}

export function promoteWarningToRawRow(
  warning: ImportWarningRow,
  rawDateInput: string
): RawImportRow | null {
  const watchedDate = normalizeDateString(rawDateInput);
  if (!watchedDate) return null;

  return {
    tempId: warning.tempId,
    fileId: warning.fileId,
    fileName: warning.fileName,
    rowIndex: warning.rowIndex,
    fileSubtype: warning.fileSubtype,
    datePrecision: warning.watchedTime ? 'exact_watch_time' : 'exact_watch_date',
    source: warning.source,
    sourcesMask: sourceToMask(warning.source),
    title: warning.title,
    originalTitleHint: warning.originalTitleHint,
    releaseYear: warning.releaseYear,
    watchedDate,
    loggedDate: null,
    watchedTime: warning.watchedTime,
    rating: warning.rating,
    explicitRewatch: warning.explicitRewatch,
    imdbId: warning.imdbId,
    tmdbId: warning.tmdbId,
    runtimeMinutes: warning.runtimeMinutes,
    genres: warning.genres,
    directors: warning.directors,
    countries: warning.countries,
  };
}
