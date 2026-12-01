import { describe, expect, it } from 'vitest';
import {
  formatWatchSourceLabel,
  formatWatchSourceShortLabel,
  getEffectiveWatchSources,
  halfStarsToRating,
  isValidWatchLogId,
  maskToSources,
  matchesWatchSourceFilter,
  mergeSourceMasks,
  minutesToTimeString,
  ratingToHalfStars,
  sourceToMask,
  timeStringToMinutes,
} from './watchLogCodec';
import type { WatchSource } from '../types/cinelog';

describe('watchLogCodec', () => {
  describe('timeStringToMinutes & minutesToTimeString', () => {
    it('round-trips boundary and standard times cleanly', () => {
      expect(timeStringToMinutes('00:00:00')).toBe(0);
      expect(minutesToTimeString(0)).toBe('00:00:00');

      expect(timeStringToMinutes('03:05:00')).toBe(185);
      expect(minutesToTimeString(185)).toBe('03:05:00');

      expect(timeStringToMinutes('23:59:00')).toBe(1439);
      expect(minutesToTimeString(1439)).toBe('23:59:00');

      expect(timeStringToMinutes('09:30')).toBe(570);
      expect(minutesToTimeString(570)).toBe('09:30:00');
    });

    it('returns null for invalid or out-of-range time values', () => {
      expect(timeStringToMinutes('24:00')).toBeNull();
      expect(timeStringToMinutes('99:99')).toBeNull();
      expect(timeStringToMinutes('')).toBeNull();
      expect(timeStringToMinutes(null)).toBeNull();
      expect(timeStringToMinutes(undefined)).toBeNull();

      expect(minutesToTimeString(-1)).toBeNull();
      expect(minutesToTimeString(1440)).toBeNull();
      expect(minutesToTimeString(12.5)).toBeNull();
      expect(minutesToTimeString(null)).toBeNull();
    });
  });

  describe('ratingToHalfStars & halfStarsToRating', () => {
    it('round-trips all valid 0.5..5.0 half-star steps', () => {
      for (let x2 = 1; x2 <= 10; x2 += 1) {
        const stars = x2 / 2;
        expect(ratingToHalfStars(stars)).toBe(x2);
        expect(halfStarsToRating(x2)).toBe(stars);
      }
    });

    it('rejects out-of-range or non-half-star ratings', () => {
      expect(ratingToHalfStars(0)).toBeNull();
      expect(ratingToHalfStars(5.5)).toBeNull();
      expect(ratingToHalfStars(3.3)).toBeNull();
      expect(ratingToHalfStars(Number.NaN)).toBeNull();
      expect(ratingToHalfStars(null)).toBeNull();

      expect(halfStarsToRating(0)).toBeNull();
      expect(halfStarsToRating(11)).toBeNull();
      expect(halfStarsToRating(4.5)).toBeNull();
      expect(halfStarsToRating(null)).toBeNull();
    });
  });

  describe('isValidWatchLogId', () => {
    it('accepts decimal bigint string IDs and rejects non-numeric IDs', () => {
      expect(isValidWatchLogId('1')).toBe(true);
      expect(isValidWatchLogId('313')).toBe(true);
      expect(isValidWatchLogId('9007199254740991')).toBe(true);

      expect(isValidWatchLogId('')).toBe(false);
      expect(isValidWatchLogId('abc')).toBe(false);
      expect(isValidWatchLogId('-1')).toBe(false);
      expect(isValidWatchLogId('12.3')).toBe(false);
      expect(isValidWatchLogId('550e8400-e29b-41d4-a716-446655440000')).toBe(false);
    });
  });

  describe('sources_mask bitmask helpers', () => {
    it('maps each WatchSource to its exact bitmask and merges cleanly', () => {
      expect(sourceToMask('manual')).toBe(1);
      expect(sourceToMask('csv_letterboxd')).toBe(2);
      expect(sourceToMask('csv_imdb')).toBe(4);
      expect(sourceToMask('extension')).toBe(8);
      expect(sourceToMask('txt_diary')).toBe(16);

      const merged = mergeSourceMasks(
        sourceToMask('txt_diary'),
        sourceToMask('csv_letterboxd'),
        sourceToMask('csv_imdb'),
        null,
        undefined
      );
      expect(merged).toBe(22);
      expect(maskToSources(merged)).toEqual(['txt_diary', 'csv_letterboxd', 'csv_imdb']);
    });

    it('falls back to fallbackSource when mask is 0/null and exposes labels', () => {
      expect(maskToSources(0, 'manual')).toEqual(['manual']);
      expect(maskToSources(null, 'extension')).toEqual(['extension']);
      expect(maskToSources(0)).toEqual([]);

      expect(formatWatchSourceLabel('txt_diary')).toBe('TXT-дневник');
      expect(formatWatchSourceShortLabel('csv_letterboxd')).toBe('LB');
    });
  });

  describe('getEffectiveWatchSources & matchesWatchSourceFilter', () => {
    it('matches merged entries if any selected source is present in sources_mask', () => {
      const mergedEntry = {
        sources_mask: sourceToMask('csv_imdb') | sourceToMask('csv_letterboxd'),
        source: 'csv_letterboxd' as WatchSource,
      };

      expect(matchesWatchSourceFilter(mergedEntry, new Set(['csv_imdb']))).toBe(true);
      expect(matchesWatchSourceFilter(mergedEntry, new Set(['csv_letterboxd']))).toBe(true);
      expect(matchesWatchSourceFilter(mergedEntry, new Set(['csv_imdb', 'txt_diary']))).toBe(true);
      expect(matchesWatchSourceFilter(mergedEntry, new Set(['txt_diary']))).toBe(false);
    });

    it('falls back to manual when entry has no sources or invalid source', () => {
      expect(getEffectiveWatchSources(0, null)).toEqual(['manual']);
      expect(getEffectiveWatchSources(undefined, undefined)).toEqual(['manual']);
      expect(getEffectiveWatchSources(0, 'unknown' as WatchSource)).toEqual(['manual']);

      const noSourceEntry = { sources_mask: 0, source: null };
      expect(matchesWatchSourceFilter(noSourceEntry, new Set(['manual']))).toBe(true);
      expect(matchesWatchSourceFilter(noSourceEntry, new Set(['csv_imdb']))).toBe(false);
    });

    it('matches all entries when selectedSources is empty and uses valid fallback source', () => {
      const fallbackEntry = { sources_mask: 0, source: 'csv_imdb' as WatchSource };
      expect(getEffectiveWatchSources(fallbackEntry.sources_mask, fallbackEntry.source)).toEqual([
        'csv_imdb',
      ]);
      expect(matchesWatchSourceFilter(fallbackEntry, new Set())).toBe(true);
      expect(matchesWatchSourceFilter({ sources_mask: 0, source: null }, new Set())).toBe(true);
    });
  });
});
