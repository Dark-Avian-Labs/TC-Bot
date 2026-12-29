import { CacheEntry, GoogleSheetsClient, TroopRow } from '../types/index.js';
import { cachedSheetRows, googleSheetCacheHits, googleSheetCacheMisses } from './metrics.js';

const FALLBACK_TTL_MS = 300000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_REFRESH_LEAD_MS = 30_000;
const MAX_REFRESH_LEAD_MS = 120_000;
const MIN_REFRESH_DELAY_MS = 5_000;
const SHEET_REQUEST_TIMEOUT_MS = 20_000;
const RETRY_BASE_DELAY_MS = 30_000;
const RETRY_MAX_DELAY_MS = 5 * 60_000;
const cache = new Map<string, CacheEntry>();
const sheetTitleByKey = new Map<string, string>();
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
const refreshFailureCounts = new Map<string, number>();

export interface SheetSnapshotStore {
  load(key: string): { headers: string[]; rows: unknown[][]; updatedAtMs: number } | null;
  save(key: string, headers: string[], rows: unknown[][], updatedAtMs?: number): boolean;
}

let snapshotStore: SheetSnapshotStore | null = null;

function configureSheetSnapshotStore(store: SheetSnapshotStore | null): void {
  snapshotStore = store;
}

function updateCachedRowMetric(): void {
  let total = 0;
  for (const entry of cache.values()) {
    total += entry.rows?.length ?? 0;
  }
  cachedSheetRows.set(total);
}

function resolveTtlMs(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return FALLBACK_TTL_MS;
  return Math.min(Math.floor(parsed), MAX_TTL_MS);
}

const DEFAULT_TTL_MS = resolveTtlMs(process.env.GOOGLE_SHEET_CACHE);
if (
  process.env.GOOGLE_SHEET_CACHE !== undefined &&
  DEFAULT_TTL_MS === FALLBACK_TTL_MS &&
  Number(process.env.GOOGLE_SHEET_CACHE) !== FALLBACK_TTL_MS
) {
  console.warn(
    `[SHEETS:CACHE] Invalid GOOGLE_SHEET_CACHE="${process.env.GOOGLE_SHEET_CACHE}", using fallback ${FALLBACK_TTL_MS}ms`,
  );
}

function keyFor(client: GoogleSheetsClient, sheetId: string): string {
  return `${client.spreadsheetId}:${sheetId}`;
}

function computeProactiveRefreshDelayMs(ttl: number): number {
  const lead = Math.min(MAX_REFRESH_LEAD_MS, Math.max(MIN_REFRESH_LEAD_MS, Math.floor(ttl * 0.15)));
  return Math.max(MIN_REFRESH_DELAY_MS, ttl - lead);
}

function clearProactiveRefresh(key: string): void {
  const timer = refreshTimers.get(key);
  if (!timer) {
    return;
  }
  clearTimeout(timer);
  refreshTimers.delete(key);
}

function scheduleProactiveRefresh(
  client: GoogleSheetsClient,
  sheetId: string,
  ttl: number,
  overrideDelayMs?: number,
): void {
  const key = keyFor(client, sheetId);
  clearProactiveRefresh(key);

  const delayMs = overrideDelayMs ?? computeProactiveRefreshDelayMs(ttl);
  const timer = setTimeout(() => {
    refreshTimers.delete(key);
    if (!cache.get(key)?.rows) {
      return;
    }
    scheduleBackgroundRefresh(client, sheetId, ttl);
  }, delayMs);

  refreshTimers.set(key, timer);
  timer.unref();
}

function registerSheetTitle(client: GoogleSheetsClient, sheetId: string, title: string): void {
  sheetTitleByKey.set(keyFor(client, sheetId), title);
}

async function resolveSheetTitle(client: GoogleSheetsClient, sheetId: string): Promise<string> {
  const key = keyFor(client, sheetId);
  const cachedTitle = sheetTitleByKey.get(key);
  if (cachedTitle) {
    return cachedTitle;
  }

  const envTitle = process.env.GOOGLE_SHEET_NAME?.trim();
  if (envTitle) {
    sheetTitleByKey.set(key, envTitle);
    return envTitle;
  }

  const response = await client.sheetsApi.spreadsheets.get(
    {
      spreadsheetId: client.spreadsheetId,
      includeGridData: false,
      fields: 'properties.title,sheets(properties(sheetId,title))',
    },
    { timeout: SHEET_REQUEST_TIMEOUT_MS },
  );

  const sheets = response.data.sheets || [];
  const sheet = sheets.find((s) => String(s.properties?.sheetId) === sheetId);

  if (!sheet?.properties?.title) {
    throw new Error(`Sheet not found: ${sheetId}`);
  }

  const title = sheet.properties.title;
  sheetTitleByKey.set(key, title);
  return title;
}

interface FetchedSheetData {
  headers: string[];
  dataRows: unknown[][];
  rows: TroopRow[];
}

async function fetchSheetRows(
  client: GoogleSheetsClient,
  sheetId: string,
): Promise<FetchedSheetData> {
  const sheetTitle = await resolveSheetTitle(client, sheetId);
  const escapedTitle = sheetTitle.replace(/'/g, "''");
  const range = `'${escapedTitle}'`;

  const valuesResponse = await client.sheetsApi.spreadsheets.values.get(
    {
      spreadsheetId: client.spreadsheetId,
      range,
      valueRenderOption: 'UNFORMATTED_VALUE',
    },
    { timeout: SHEET_REQUEST_TIMEOUT_MS },
  );

  const values = valuesResponse.data.values || [];

  if (values.length === 0) {
    return { headers: [], dataRows: [], rows: [] };
  }

  const headers = values[0].map(String);
  const dataRows = values.slice(1);
  const rows = dataRows.map((row) => new TroopRow(headers, row));

  return { headers, dataRows, rows };
}

async function loadSheetRows(
  client: GoogleSheetsClient,
  sheetId: string,
  ttl: number,
): Promise<TroopRow[]> {
  const key = keyFor(client, sheetId);
  let fetchedHeaders: string[] = [];
  let fetchedDataRows: unknown[][] = [];
  const loadingPromise = fetchSheetRows(client, sheetId).then(({ headers, dataRows, rows }) => {
    fetchedHeaders = headers;
    fetchedDataRows = dataRows;
    return rows;
  });

  cache.set(key, { ...cache.get(key), loadingPromise });

  try {
    const rows = await loadingPromise;
    snapshotStore?.save(key, fetchedHeaders, fetchedDataRows);
    refreshFailureCounts.delete(key);
    cache.set(key, { rows, expiresAt: Date.now() + ttl });
    updateCachedRowMetric();
    scheduleProactiveRefresh(client, sheetId, ttl);
    return rows;
  } catch (err) {
    const entry = cache.get(key);
    if (entry?.rows) {
      cache.set(key, { rows: entry.rows, expiresAt: entry.expiresAt });
      const failures = (refreshFailureCounts.get(key) ?? 0) + 1;
      refreshFailureCounts.set(key, failures);
      const retryDelayMs = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failures - 1));
      scheduleProactiveRefresh(client, sheetId, ttl, retryDelayMs);
    } else {
      cache.delete(key);
      refreshFailureCounts.delete(key);
      updateCachedRowMetric();
    }
    throw err;
  }
}

function scheduleBackgroundRefresh(client: GoogleSheetsClient, sheetId: string, ttl: number): void {
  const key = keyFor(client, sheetId);
  const entry = cache.get(key);
  if (entry?.loadingPromise) {
    return;
  }

  void loadSheetRows(client, sheetId, ttl).catch((err) => {
    console.error('[SHEETS:CACHE] Background refresh failed:', err);
  });
}

function seedSheetCacheFromSnapshot(
  client: GoogleSheetsClient,
  sheetId: string,
  ttlMs?: number,
): number {
  if (!snapshotStore) return 0;
  const key = keyFor(client, sheetId);
  const snapshot = snapshotStore.load(key);
  if (!snapshot || snapshot.rows.length === 0) return 0;

  const troopRows = snapshot.rows.map((row) => new TroopRow(snapshot.headers, row));
  cache.set(key, { rows: troopRows, expiresAt: 0 });
  updateCachedRowMetric();
  const ttl = ttlMs === undefined ? DEFAULT_TTL_MS : resolveTtlMs(ttlMs);
  scheduleBackgroundRefresh(client, sheetId, ttl);
  return troopRows.length;
}

function peekCachedSheetRows(
  client: GoogleSheetsClient,
  sheetId: string,
  ttlMs?: number,
): TroopRow[] | null {
  const ttl = ttlMs === undefined ? DEFAULT_TTL_MS : resolveTtlMs(ttlMs);
  const key = keyFor(client, sheetId);
  const entry = cache.get(key);
  if (!entry?.rows) return null;

  googleSheetCacheHits.inc();
  updateCachedRowMetric();
  if (!entry.expiresAt || entry.expiresAt <= Date.now()) {
    scheduleBackgroundRefresh(client, sheetId, ttl);
  }
  return entry.rows;
}

async function getSheetRowsCached(
  client: GoogleSheetsClient,
  sheetId: string,
  ttlMs?: number,
): Promise<TroopRow[]> {
  const ttl = ttlMs === undefined ? DEFAULT_TTL_MS : resolveTtlMs(ttlMs);
  const key = keyFor(client, sheetId);
  const now = Date.now();

  const entry = cache.get(key);

  if (entry?.rows && entry.expiresAt && entry.expiresAt > now) {
    googleSheetCacheHits.inc();
    updateCachedRowMetric();
    return entry.rows;
  }

  if (entry?.rows) {
    googleSheetCacheHits.inc();
    updateCachedRowMetric();
    scheduleBackgroundRefresh(client, sheetId, ttl);
    return entry.rows;
  }

  googleSheetCacheMisses.inc();

  if (entry?.loadingPromise) {
    return entry.loadingPromise;
  }

  return loadSheetRows(client, sheetId, ttl);
}

function invalidateSheetCache(sheetId: string, client?: GoogleSheetsClient): void {
  if (client) {
    const key = keyFor(client, sheetId);
    clearProactiveRefresh(key);
    cache.delete(key);
    sheetTitleByKey.delete(key);
    refreshFailureCounts.delete(key);
    updateCachedRowMetric();
    return;
  }
  for (const k of cache.keys()) {
    if (k.endsWith(`:${sheetId}`)) {
      clearProactiveRefresh(k);
      cache.delete(k);
      refreshFailureCounts.delete(k);
    }
  }
  for (const k of sheetTitleByKey.keys()) {
    if (k.endsWith(`:${sheetId}`)) {
      sheetTitleByKey.delete(k);
    }
  }
  updateCachedRowMetric();
}

function clearAllSheetCache(): void {
  for (const key of refreshTimers.keys()) {
    clearProactiveRefresh(key);
  }
  cache.clear();
  sheetTitleByKey.clear();
  refreshFailureCounts.clear();
  updateCachedRowMetric();
}

function getCacheStats(): {
  size: number;
  keys: string[];
  expirations: Array<{ key: string; expiresAt: string; hasRows: boolean }>;
} {
  return {
    size: cache.size,
    keys: Array.from(cache.keys()),
    expirations: Array.from(cache.entries()).map(([key, v]) => ({
      key,
      expiresAt: v.expiresAt ? new Date(v.expiresAt).toISOString() : '',
      hasRows: !!v.rows,
    })),
  };
}

export {
  SHEET_REQUEST_TIMEOUT_MS,
  computeProactiveRefreshDelayMs,
  configureSheetSnapshotStore,
  seedSheetCacheFromSnapshot,
  peekCachedSheetRows,
  getSheetRowsCached,
  registerSheetTitle,
  invalidateSheetCache,
  clearAllSheetCache,
  getCacheStats,
};
