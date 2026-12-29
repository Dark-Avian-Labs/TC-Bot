import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { silenceConsole } from './fakes.js';

type Tracker = typeof import('../src/helper/usageTracker.js');

const EPOCH = '1970-01-01 00:00:00';

let tmpDir: string;
let dbPath: string;
let tracker: Tracker | null = null;
let consoleSpies: ReturnType<typeof silenceConsole>;

/** The module reads its env once at import, so every test imports a fresh copy against a temp database. */
async function loadTracker(env: Record<string, string> = {}): Promise<Tracker> {
  vi.resetModules();
  vi.stubEnv('SQLITE_DB_PATH', dbPath);
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  tracker = await import('../src/helper/usageTracker.js');
  return tracker;
}

function withRawDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function usageRows() {
  return withRawDb(
    (db) =>
      db
        .prepare('SELECT command_name, user_id, guild_id, success, error_message FROM command_usage ORDER BY id')
        .all() as {
        command_name: string;
        user_id: string | null;
        guild_id: string | null;
        success: number;
        error_message: string | null;
      }[],
  );
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-bot-usage-'));
  dbPath = path.join(tmpDir, 'nested', 'metrics.db');
  consoleSpies = silenceConsole();
});

afterEach(() => {
  tracker?.stopWALCheckpoint();
  tracker?.closeDb();
  tracker = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('command usage', () => {
  it('creates the database directory and stores nothing until something is logged', async () => {
    const t = await loadTracker();

    expect(t.getMetricsTotals(EPOCH)).toEqual({ total_count: 0, success_count: 0, failure_count: 0 });
    expect(fs.existsSync(dbPath)).toBe(true);
  });

  it('batches events and writes them once the batch size is reached', async () => {
    const t = await loadTracker({ METRICS_FLUSH_BATCH_SIZE: '3' });

    t.logCommandUsage({ commandName: 'ping', userId: 'u1', guildId: 'g1', success: true });
    t.logCommandUsage({ commandName: 'ping', userId: 'u2', guildId: 'g1', success: false, errorMessage: 'boom' });
    expect(fs.existsSync(dbPath)).toBe(false);

    t.logCommandUsage({ commandName: 'help', userId: 'u1', guildId: null, success: true });

    expect(usageRows()).toEqual([
      { command_name: 'ping', user_id: 'u1', guild_id: 'g1', success: 1, error_message: null },
      { command_name: 'ping', user_id: 'u2', guild_id: 'g1', success: 0, error_message: 'boom' },
      { command_name: 'help', user_id: 'u1', guild_id: null, success: 1, error_message: null },
    ]);
  });

  it('flushes a partial batch after the flush interval', async () => {
    vi.useFakeTimers();
    const t = await loadTracker({ METRICS_FLUSH_INTERVAL_MS: '250' });

    t.logCommandUsage({ commandName: 'ping', success: true });
    vi.advanceTimersByTime(249);
    expect(fs.existsSync(dbPath)).toBe(false);

    vi.advanceTimersByTime(1);
    expect(usageRows()).toHaveLength(1);
  });

  it('writes pending events when the database is closed', async () => {
    const t = await loadTracker();

    t.logCommandUsage({ commandName: 'its', success: true });
    t.closeDb();

    expect(usageRows().map((row) => row.command_name)).toEqual(['its']);
  });

  it('normalizes missing names, numeric ids and over-long error messages', async () => {
    const t = await loadTracker();

    t.logCommandUsage({
      commandName: '',
      userId: 123 as unknown as string,
      guildId: 456 as unknown as string,
      success: false,
      errorMessage: 'x'.repeat(1500),
    });
    t.closeDb();

    const [row] = usageRows();
    expect(row.command_name).toBe('unknown');
    expect(row.user_id).toBe('123');
    expect(row.guild_id).toBe('456');
    expect(row.error_message).toHaveLength(1000);
  });

  it('drops the oldest queued events once the queue cap is reached', async () => {
    const t = await loadTracker({ METRICS_MAX_QUEUE_LENGTH: '2', METRICS_FLUSH_BATCH_SIZE: '100' });

    for (const name of ['c1', 'c2', 'c3', 'c4']) t.logCommandUsage({ commandName: name, success: true });
    t.closeDb();

    expect(usageRows().map((row) => row.command_name)).toEqual(['c3', 'c4']);
    expect(consoleSpies.warn).toHaveBeenCalledWith(expect.stringContaining('queue length cap reached'));
  });

  it('requeues a failed batch and gives up after the retry limit', async () => {
    vi.useFakeTimers();
    const t = await loadTracker({
      METRICS_FLUSH_BATCH_SIZE: '1',
      METRICS_MAX_RETRIES: '2',
      METRICS_FLUSH_INTERVAL_MS: '100',
    });
    t.getMetricsTotals(EPOCH);
    withRawDb((db) => db.exec('DROP TABLE command_usage'));

    t.logCommandUsage({ commandName: 'ping', success: true });
    expect(consoleSpies.error).toHaveBeenCalledWith(
      '[USAGE:SQLite] Failed to flush command usage batch:',
      expect.any(Error),
    );
    expect(consoleSpies.warn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(100);

    expect(consoleSpies.warn).toHaveBeenCalledWith(expect.stringContaining('retry limit reached'));
  });
});

describe('metrics queries', () => {
  function seed(rows: [string, number, string][]) {
    withRawDb((db) => {
      const insert = db.prepare('INSERT INTO command_usage (command_name, success, created_at) VALUES (?, ?, ?)');
      for (const row of rows) insert.run(...row);
    });
  }

  it('totals successes and failures since a point in time', async () => {
    const t = await loadTracker();
    t.getMetricsTotals(EPOCH);
    seed([
      ['ping', 1, '2026-01-01 10:00:00'],
      ['ping', 0, '2026-01-02 10:00:00'],
      ['help', 1, '2026-01-03 10:00:00'],
      ['old', 1, '2025-06-01 10:00:00'],
    ]);

    expect(t.getMetricsTotals('2026-01-02 00:00:00')).toEqual({
      total_count: 2,
      success_count: 1,
      failure_count: 1,
    });
    expect(t.getMetricsTotals('2027-01-01 00:00:00')).toEqual({ total_count: 0, success_count: 0, failure_count: 0 });
  });

  it('ranks top commands by count, then name, within the limit', async () => {
    const t = await loadTracker();
    t.getMetricsTotals(EPOCH);
    seed([
      ['zeta', 1, '2026-01-02 10:00:00'],
      ['alpha', 1, '2026-01-02 10:00:00'],
      ['beta', 1, '2026-01-02 10:00:00'],
      ['beta', 0, '2026-01-02 11:00:00'],
      ['beta', 1, '2026-01-02 12:00:00'],
      ['alpha', 1, '2026-01-02 13:00:00'],
      ['zeta', 1, '2026-01-02 14:00:00'],
      ['ancient', 1, '2020-01-01 00:00:00'],
    ]);

    expect(t.getTopCommands('2026-01-01 00:00:00', 10)).toEqual([
      { command_name: 'beta', cnt: 3 },
      { command_name: 'alpha', cnt: 2 },
      { command_name: 'zeta', cnt: 2 },
    ]);
    expect(t.getTopCommands('2026-01-01 00:00:00', 2).map((row) => row.command_name)).toEqual(['beta', 'alpha']);
  });
});

describe('retention', () => {
  function seedAges(daysAgo: number[]) {
    withRawDb((db) => {
      const insert = db.prepare(
        "INSERT INTO command_usage (command_name, success, created_at) VALUES (?, 1, datetime('now', ?))",
      );
      for (const days of daysAgo) insert.run(`${days}d`, `-${days} days`);
    });
  }

  async function remainingAfterOpen(env: Record<string, string>, daysAgo: number[]) {
    const first = await loadTracker();
    first.getMetricsTotals(EPOCH);
    first.closeDb();
    seedAges(daysAgo);

    const t = await loadTracker(env);
    t.getMetricsTotals(EPOCH);
    t.closeDb();
    return usageRows().map((row) => row.command_name);
  }

  it('purges rows older than METRICS_RETENTION_DAYS when the database opens', async () => {
    expect(await remainingAfterOpen({ METRICS_RETENTION_DAYS: '30' }, [5, 29, 31, 400])).toEqual(['5d', '29d']);
  });

  it.each(['', 'abc', '-5'])('falls back to 90 days for %j', async (value) => {
    expect(await remainingAfterOpen({ METRICS_RETENTION_DAYS: value }, [80, 100])).toEqual(['80d']);
  });

  it('keeps everything when METRICS_RETENTION_DAYS is 0', async () => {
    expect(await remainingAfterOpen({ METRICS_RETENTION_DAYS: '0' }, [10, 4000])).toEqual(['10d', '4000d']);
    expect(consoleSpies.log).toHaveBeenCalledWith(expect.stringContaining('automatic retention purge disabled'));
  });

  it('purges again on every WAL checkpoint tick', async () => {
    vi.useFakeTimers();
    const t = await loadTracker({ METRICS_RETENTION_DAYS: '30' });
    t.startWALCheckpoint(1_000);
    seedAges([5, 60]);

    vi.advanceTimersByTime(1_000);

    expect(usageRows().map((row) => row.command_name)).toEqual(['5d']);
  });
});

describe('WAL checkpoint timer', () => {
  it('starts one timer however often it is started, and stops cleanly', async () => {
    vi.useFakeTimers();
    const t = await loadTracker();

    t.startWALCheckpoint(1_000);
    t.startWALCheckpoint(1_000);
    t.stopWALCheckpoint();
    t.stopWALCheckpoint();

    expect(consoleSpies.log.mock.calls.filter(([message]) => String(message).includes('timer started'))).toHaveLength(
      1,
    );
    expect(consoleSpies.log.mock.calls.filter(([message]) => String(message).includes('timer stopped'))).toHaveLength(
      1,
    );
  });

  it('accepts the SQLite checkpoint modes and falls back to TRUNCATE for anything else', async () => {
    const t = await loadTracker();

    t.checkpoint('full');
    expect(consoleSpies.warn).not.toHaveBeenCalled();

    t.checkpoint('bogus');
    expect(consoleSpies.warn).toHaveBeenCalledWith(expect.stringContaining('Invalid checkpoint mode "bogus"'));
    expect(consoleSpies.error).not.toHaveBeenCalled();
  });
});

describe('mopup state', () => {
  it('reports how long a key still has to wait before its next update', async () => {
    const t = await loadTracker();

    expect(t.getMopupUpdateWaitMs('mopup:scheduler', 5_000, 10_000)).toBe(0);

    t.setMopupUpdateTimestamp('mopup:scheduler', 10_000.9);
    expect(t.getMopupUpdateWaitMs('mopup:scheduler', 5_000, 12_000)).toBe(3_000);
    expect(t.getMopupUpdateWaitMs('mopup:scheduler', 5_000, 15_000)).toBe(0);
    expect(t.getMopupUpdateWaitMs('mopup:other', 5_000, 12_000)).toBe(0);
  });

  it('keeps the last known status across restarts', async () => {
    const first = await loadTracker();
    expect(first.getMopupLastKnownStatus()).toEqual({ ok: true, status: null });

    expect(first.setMopupLastKnownStatus('ACTIVE')).toBe(true);
    first.setMopupUpdateTimestamp('mopup:channel:1', 20_000);
    first.closeDb();

    const second = await loadTracker();
    expect(second.getMopupLastKnownStatus()).toEqual({ ok: true, status: 'ACTIVE' });
    expect(second.getMopupUpdateWaitMs('mopup:channel:1', 1_000, 20_500)).toBe(500);

    second.setMopupLastKnownStatus('INACTIVE');
    expect(second.getMopupLastKnownStatus()).toEqual({ ok: true, status: 'INACTIVE' });
  });

  it('ignores a status value it does not recognize', async () => {
    const t = await loadTracker();
    t.getMopupLastKnownStatus();
    withRawDb((db) => db.prepare("INSERT INTO mopup_kv_state (key, value) VALUES ('last-status', 'PAUSED')").run());

    expect(t.getMopupLastKnownStatus()).toEqual({ ok: true, status: null });
  });
});

describe('event locks', () => {
  it('lets only the first caller take a key until it expires', async () => {
    const t = await loadTracker();

    expect(t.tryAcquireEventLock('interaction:exec:1', 1_000, 5_000)).toBe(true);
    expect(t.tryAcquireEventLock('interaction:exec:1', 1_000, 5_500)).toBe(false);
    expect(t.tryAcquireEventLock('interaction:exec:2', 1_000, 5_500)).toBe(true);

    expect(t.tryAcquireEventLock('interaction:exec:1', 1_000, 6_000)).toBe(true);
    expect(t.tryAcquireEventLock('interaction:exec:1', 1_000, 6_500)).toBe(false);
  });

  it('shares locks between processes through the database file', async () => {
    const first = await loadTracker();
    expect(first.tryAcquireEventLock('interaction:exec:9', 60_000, 1_000)).toBe(true);
    first.closeDb();

    const second = await loadTracker();
    expect(second.tryAcquireEventLock('interaction:exec:9', 60_000, 2_000)).toBe(false);
  });

  it('treats a non-positive TTL as one millisecond', async () => {
    const t = await loadTracker();

    expect(t.tryAcquireEventLock('k', 0, 1_000)).toBe(true);
    expect(t.tryAcquireEventLock('k', 0, 1_000)).toBe(false);
    expect(t.tryAcquireEventLock('k', 0, 1_001)).toBe(true);
  });
});

describe('sheet snapshots', () => {
  it('saves and reloads snapshots across restarts and overwrites on conflict', async () => {
    const first = await loadTracker();
    expect(first.loadSheetSnapshot('sheet:1')).toBeNull();

    expect(first.saveSheetSnapshot('sheet:1', ['troopName', 'troopTier'], [['Ranger', 1]], 1000)).toBe(true);
    expect(
      first.saveSheetSnapshot(
        'sheet:1',
        ['troopName', 'troopTier'],
        [
          ['Ranger', 1],
          ['Yeti', 1],
        ],
        2000,
      ),
    ).toBe(true);
    first.closeDb();

    const second = await loadTracker();
    expect(second.loadSheetSnapshot('sheet:1')).toEqual({
      headers: ['troopName', 'troopTier'],
      rows: [
        ['Ranger', 1],
        ['Yeti', 1],
      ],
      updatedAtMs: 2000,
    });
  });

  it('returns null for corrupt snapshot JSON or invalid shapes', async () => {
    const t = await loadTracker();
    t.loadSheetSnapshot('seed');
    withRawDb((db) => {
      db.prepare(
        "INSERT INTO sheet_cache_snapshot (key, headers_json, rows_json, updated_at_ms) VALUES ('bad-json', '{nope', '[]', 1)",
      ).run();
      db.prepare(
        "INSERT INTO sheet_cache_snapshot (key, headers_json, rows_json, updated_at_ms) VALUES ('bad-shape', '[123]', '[]', 1)",
      ).run();
    });

    expect(t.loadSheetSnapshot('bad-json')).toBeNull();
    expect(t.loadSheetSnapshot('bad-shape')).toBeNull();
  });
});
