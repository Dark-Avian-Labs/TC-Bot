import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearAllSheetCache,
  computeProactiveRefreshDelayMs,
  getCacheStats,
  getSheetRowsCached,
  invalidateSheetCache,
  registerSheetTitle,
} from '../src/helper/sheetsCache.js';
import { createFakeSheetsClient, silenceConsole } from './fakes.js';

const SHEET_ID = '7';
const HEADERS = ['troopName', 'troopTier'];

function sheetOf(values: unknown[][], title = 'Troops') {
  return createFakeSheetsClient({ sheetId: Number(SHEET_ID), title, values });
}

describe('computeProactiveRefreshDelayMs', () => {
  it('refreshes before expiry using a proportional lead time', () => {
    expect(computeProactiveRefreshDelayMs(300_000)).toBe(255_000);
  });

  it('uses at least the minimum refresh delay for short TTLs', () => {
    expect(computeProactiveRefreshDelayMs(60_000)).toBe(30_000);
  });

  it('handles the exact minimum lead-time boundary', () => {
    expect(computeProactiveRefreshDelayMs(200_000)).toBe(170_000);
  });

  it('caps the lead time for long TTLs', () => {
    expect(computeProactiveRefreshDelayMs(3_600_000)).toBe(3_480_000);
  });

  it('never schedules a refresh sooner than five seconds', () => {
    expect(computeProactiveRefreshDelayMs(1_000)).toBe(5_000);
  });
});

describe('getSheetRowsCached', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    silenceConsole();
    vi.stubEnv('GOOGLE_SHEET_NAME', '');
  });

  afterEach(() => {
    clearAllSheetCache();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('reads the tab through its resolved title and maps each row onto the header row', async () => {
    const { client, get, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12], ['Sniper', 11]]);

    const rows = await getSheetRowsCached(client, SHEET_ID);

    expect(rows.map((row) => [row.get('troopName'), row.get('troopTier')])).toEqual([
      ['Rifleman', 12],
      ['Sniper', 11],
    ]);
    expect(get).toHaveBeenCalledWith({ spreadsheetId: client.spreadsheetId, includeGridData: false });
    expect(valuesGet).toHaveBeenCalledWith({
      spreadsheetId: client.spreadsheetId,
      range: "'Troops'",
      valueRenderOption: 'UNFORMATTED_VALUE',
    });
  });

  it('escapes single quotes in the tab title', async () => {
    const { client, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]], "Bob's Troops");

    await getSheetRowsCached(client, SHEET_ID);

    expect(valuesGet).toHaveBeenCalledWith(expect.objectContaining({ range: "'Bob''s Troops'" }));
  });

  it('pads short rows with empty strings and returns no rows for an empty tab', async () => {
    const short = sheetOf([HEADERS, ['Rifleman']]);
    const [row] = await getSheetRowsCached(short.client, SHEET_ID);
    expect(row.get('troopTier')).toBe('');

    const empty = sheetOf([]);
    expect(await getSheetRowsCached(empty.client, SHEET_ID)).toEqual([]);
  });

  it('serves fresh data from the cache without touching the API again', async () => {
    const { client, get, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]]);

    const first = await getSheetRowsCached(client, SHEET_ID, 60_000);
    vi.advanceTimersByTime(29_000); // proactive refresh is due at 30s
    const second = await getSheetRowsCached(client, SHEET_ID, 60_000);

    expect(second).toBe(first);
    expect(valuesGet).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('keeps separate entries per spreadsheet and tab', async () => {
    const a = sheetOf([HEADERS, ['A', 1]]);
    const b = sheetOf([HEADERS, ['B', 2]]);

    const [rowA] = await getSheetRowsCached(a.client, SHEET_ID);
    const [rowB] = await getSheetRowsCached(b.client, SHEET_ID);

    expect(rowA.get('troopName')).toBe('A');
    expect(rowB.get('troopName')).toBe('B');
    expect(getCacheStats().size).toBe(2);
  });

  it('shares one in-flight load between concurrent cold callers', async () => {
    const { client, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]]);

    const [first, second] = await Promise.all([
      getSheetRowsCached(client, SHEET_ID),
      getSheetRowsCached(client, SHEET_ID),
    ]);

    expect(second).toBe(first);
    expect(valuesGet).toHaveBeenCalledTimes(1);
  });

  it('returns stale rows right away after expiry and swaps in fresh data in the background', async () => {
    const { client, valuesGet } = sheetOf([HEADERS, ['Old', 1]]);
    const stale = await getSheetRowsCached(client, SHEET_ID, 1_000);

    valuesGet.mockResolvedValue({ data: { values: [HEADERS, ['New', 2]] } });
    vi.advanceTimersByTime(1_500);

    const during = await getSheetRowsCached(client, SHEET_ID, 1_000);
    expect(during).toBe(stale);

    await vi.advanceTimersByTimeAsync(0);
    const [fresh] = await getSheetRowsCached(client, SHEET_ID, 1_000);
    expect(fresh.get('troopName')).toBe('New');
    expect(valuesGet).toHaveBeenCalledTimes(2);
  });

  it('keeps serving stale rows when a background refresh fails, then retries on the next read', async () => {
    const consoleSpies = silenceConsole();
    const { client, valuesGet } = sheetOf([HEADERS, ['Old', 1]]);
    const stale = await getSheetRowsCached(client, SHEET_ID, 1_000);

    valuesGet.mockRejectedValueOnce(new Error('quota exceeded'));
    vi.advanceTimersByTime(1_500);

    expect(await getSheetRowsCached(client, SHEET_ID, 1_000)).toBe(stale);
    await vi.advanceTimersByTimeAsync(0);
    expect(consoleSpies.error).toHaveBeenCalledWith('[SHEETS:CACHE] Background refresh failed:', expect.any(Error));

    expect(await getSheetRowsCached(client, SHEET_ID, 1_000)).toBe(stale);
    await vi.advanceTimersByTimeAsync(0);
    expect(valuesGet).toHaveBeenCalledTimes(3);

    const [fresh] = await getSheetRowsCached(client, SHEET_ID, 1_000);
    expect(fresh.get('troopName')).toBe('Old');
    expect(fresh).not.toBe(stale[0]);
  });

  it('rejects a cold load error without caching it, so the next call retries', async () => {
    const { client, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]]);
    valuesGet.mockRejectedValueOnce(new Error('503'));

    await expect(getSheetRowsCached(client, SHEET_ID)).rejects.toThrow('503');
    expect(getCacheStats().size).toBe(0);

    const rows = await getSheetRowsCached(client, SHEET_ID);
    expect(rows).toHaveLength(1);
  });

  it('refreshes proactively before the entry expires', async () => {
    const { client, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]]);
    await getSheetRowsCached(client, SHEET_ID, 300_000);
    expect(valuesGet).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(computeProactiveRefreshDelayMs(300_000) + 1);

    expect(valuesGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a negative value', -5, 300_000],
    ['NaN', Number.NaN, 300_000],
    ['zero', 0, 300_000],
    ['more than a day', 999 * 24 * 60 * 60 * 1000, 24 * 60 * 60 * 1000],
  ])('normalizes %s as the TTL', async (_label, ttl, expectedMs) => {
    const { client } = sheetOf([HEADERS, ['Rifleman', 12]]);

    await getSheetRowsCached(client, SHEET_ID, ttl);

    const [entry] = getCacheStats().expirations;
    expect(Date.parse(entry.expiresAt) - Date.now()).toBe(expectedMs);
    expect(entry.hasRows).toBe(true);
  });

  describe('tab title resolution', () => {
    it('uses a registered title without asking the API', async () => {
      const { client, get, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]]);
      registerSheetTitle(client, SHEET_ID, 'Registered');

      await getSheetRowsCached(client, SHEET_ID);

      expect(get).not.toHaveBeenCalled();
      expect(valuesGet).toHaveBeenCalledWith(expect.objectContaining({ range: "'Registered'" }));
    });

    it('prefers GOOGLE_SHEET_NAME over a metadata lookup', async () => {
      vi.stubEnv('GOOGLE_SHEET_NAME', '  From Env  ');
      const { client, get, valuesGet } = sheetOf([HEADERS, ['Rifleman', 12]]);

      await getSheetRowsCached(client, SHEET_ID);

      expect(get).not.toHaveBeenCalled();
      expect(valuesGet).toHaveBeenCalledWith(expect.objectContaining({ range: "'From Env'" }));
    });

    it('fails clearly when the configured tab id is not in the spreadsheet', async () => {
      const { client } = sheetOf([HEADERS, ['Rifleman', 12]]);

      await expect(getSheetRowsCached(client, '999')).rejects.toThrow('Sheet not found: 999');
    });

    it('looks the title up again after the cache entry is invalidated', async () => {
      const { client, get } = sheetOf([HEADERS, ['Rifleman', 12]]);
      await getSheetRowsCached(client, SHEET_ID);

      invalidateSheetCache(SHEET_ID, client);
      expect(getCacheStats().size).toBe(0);
      await getSheetRowsCached(client, SHEET_ID);

      expect(get).toHaveBeenCalledTimes(2);
    });
  });

  describe('invalidateSheetCache', () => {
    it('drops the tab from every spreadsheet when no client is given', async () => {
      const a = sheetOf([HEADERS, ['A', 1]]);
      const b = sheetOf([HEADERS, ['B', 2]]);
      await getSheetRowsCached(a.client, SHEET_ID);
      await getSheetRowsCached(b.client, SHEET_ID);

      invalidateSheetCache(SHEET_ID);

      expect(getCacheStats().keys).toEqual([]);
    });

    it('only drops the given client when one is passed', async () => {
      const a = sheetOf([HEADERS, ['A', 1]]);
      const b = sheetOf([HEADERS, ['B', 2]]);
      await getSheetRowsCached(a.client, SHEET_ID);
      await getSheetRowsCached(b.client, SHEET_ID);

      invalidateSheetCache(SHEET_ID, a.client);

      expect(getCacheStats().keys).toEqual([`${b.client.spreadsheetId}:${SHEET_ID}`]);
    });
  });
});

describe('GOOGLE_SHEET_CACHE', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('sets the default TTL from the environment', async () => {
    vi.stubEnv('GOOGLE_SHEET_CACHE', '60000');
    const fresh = await import('../src/helper/sheetsCache.js');
    const { client } = sheetOf([HEADERS, ['Rifleman', 12]]);

    await fresh.getSheetRowsCached(client, SHEET_ID);

    const [entry] = fresh.getCacheStats().expirations;
    expect(Date.parse(entry.expiresAt) - Date.now()).toBe(60_000);
    fresh.clearAllSheetCache();
  });

  it('warns and falls back to five minutes for an invalid value', async () => {
    const consoleSpies = silenceConsole();
    vi.stubEnv('GOOGLE_SHEET_CACHE', 'soon');
    const fresh = await import('../src/helper/sheetsCache.js');
    const { client } = sheetOf([HEADERS, ['Rifleman', 12]]);

    await fresh.getSheetRowsCached(client, SHEET_ID);

    expect(consoleSpies.warn).toHaveBeenCalledWith(expect.stringContaining('Invalid GOOGLE_SHEET_CACHE="soon"'));
    const [entry] = fresh.getCacheStats().expirations;
    expect(Date.parse(entry.expiresAt) - Date.now()).toBe(300_000);
    fresh.clearAllSheetCache();
  });
});
