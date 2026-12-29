import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Guard = typeof import('../src/helper/idempotencyGuard.js');

let guard: Guard;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  guard = await import('../src/helper/idempotencyGuard.js');
});

afterEach(() => {
  guard.stopIdempotencyCleanup();
  vi.useRealTimers();
});

describe('isDuplicateEventId', () => {
  it('reports an id as new the first time and as a duplicate afterwards', () => {
    expect(guard.isDuplicateEventId('interaction:1')).toBe(false);
    expect(guard.isDuplicateEventId('interaction:1')).toBe(true);
    expect(guard.isDuplicateEventId('interaction:1')).toBe(true);
  });

  it('tracks ids independently', () => {
    expect(guard.isDuplicateEventId('interaction:1')).toBe(false);
    expect(guard.isDuplicateEventId('interaction:2')).toBe(false);
    expect(guard.isDuplicateEventId('interaction:1')).toBe(true);
  });

  it('forgets an id after two minutes by default', () => {
    guard.isDuplicateEventId('interaction:1');

    vi.advanceTimersByTime(2 * 60 * 1000 - 1);
    expect(guard.isDuplicateEventId('interaction:1')).toBe(true);

    vi.advanceTimersByTime(1);
    expect(guard.isDuplicateEventId('interaction:1')).toBe(false);
    expect(guard.isDuplicateEventId('interaction:1')).toBe(true);
  });

  it('honors a custom TTL per call', () => {
    guard.isDuplicateEventId('short', 500);
    guard.isDuplicateEventId('long', 5_000);

    vi.advanceTimersByTime(500);

    expect(guard.isDuplicateEventId('short', 500)).toBe(false);
    expect(guard.isDuplicateEventId('long', 5_000)).toBe(true);
  });

  it('keeps working once more than 5000 ids are tracked', () => {
    for (let i = 0; i < 5_000; i++) guard.isDuplicateEventId(`bulk:${i}`, 100);
    vi.advanceTimersByTime(101);

    expect(guard.isDuplicateEventId('bulk:0')).toBe(false);
    expect(guard.isDuplicateEventId('bulk:0')).toBe(true);
    expect(guard.isDuplicateEventId('bulk:4999')).toBe(false);
  });

  it('evicts the oldest live id once MAX_ENTRIES is exceeded', () => {
    for (let i = 0; i < 5_000; i++) guard.isDuplicateEventId(`live:${i}`, 60_000);
    expect(guard.isDuplicateEventId('live:5000', 60_000)).toBe(false);

    expect(guard.isDuplicateEventId('live:0', 60_000)).toBe(false);
    expect(guard.isDuplicateEventId('live:4999', 60_000)).toBe(true);
  });
});

describe('cleanup timer', () => {
  it('runs one unref-able timer from import until it is stopped', () => {
    expect(vi.getTimerCount()).toBe(1);

    guard.stopIdempotencyCleanup();
    expect(vi.getTimerCount()).toBe(0);

    guard.stopIdempotencyCleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sweeps expired ids on its interval without disturbing live ones', () => {
    guard.isDuplicateEventId('expired', 1_000);
    guard.isDuplicateEventId('live', 10 * 60 * 1000);

    vi.advanceTimersByTime(60 * 1000);

    expect(guard.isDuplicateEventId('expired')).toBe(false);
    expect(guard.isDuplicateEventId('live')).toBe(true);
  });
});
