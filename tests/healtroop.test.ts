import { describe, expect, it } from 'vitest';

import {
  getModifier,
  getOptimalModifier,
  calculateResourceCost,
  calculateHealingCosts,
} from '../src/commands/aow/healtroop.js';
import { createMockRow } from './helpers.js';

describe('getModifier', () => {
  it('matches threshold boundaries exactly', () => {
    expect(getModifier(3500)).toBe(0.22);
    expect(getModifier(3501)).toBe(0.25);
    expect(getModifier(1500)).toBe(0.19);
    expect(getModifier(1501)).toBe(0.22);
    expect(getModifier(900)).toBe(0.17);
    expect(getModifier(901)).toBe(0.19);
    expect(getModifier(500)).toBe(0.15);
    expect(getModifier(501)).toBe(0.17);
    expect(getModifier(200)).toBe(0.1);
    expect(getModifier(201)).toBe(0.15);
  });
});

describe('getOptimalModifier', () => {
  it('returns the current bracket modifier and its upper unit ceiling', () => {
    expect(getOptimalModifier(3501)).toEqual({ modifier: 0.25, units: -1 });
    expect(getOptimalModifier(1000)).toEqual({ modifier: 0.19, units: 1500 });
    expect(getOptimalModifier(500)).toEqual({ modifier: 0.15, units: 500 });
    expect(getOptimalModifier(50)).toEqual({ modifier: 0.1, units: 200 });
  });

  it('always targets the troop’s own bracket without stepping into the next tier', () => {
    for (const units of [1, 50, 200, 201, 300, 500, 501, 900, 901, 1000, 1500, 1501, 3500]) {
      const opt = getOptimalModifier(units);
      expect(opt.modifier).toBe(getModifier(units));
      expect(getModifier(opt.units)).toBe(opt.modifier);
      expect(getModifier(opt.units + 1)).toBeGreaterThan(opt.modifier);
      const optQty = Math.floor(opt.units / units);
      expect(optQty).toBeGreaterThanOrEqual(1);
      expect(getModifier(optQty * units)).toBe(opt.modifier);
    }
  });
});

describe('calculateResourceCost', () => {
  it('parses comma-formatted values and rounds up partial costs', () => {
    expect(calculateResourceCost('1,000,000', 1, 0.1)).toBe(100000);
    expect(calculateResourceCost('101', 1, 0.17)).toBe(18);
  });

  it('avoids floating-point ceil drift for integer percentage modifiers', () => {
    expect(calculateResourceCost(10, 3, 0.1)).toBe(3);
  });

  it('returns null for missing, negative, or invalid numeric data', () => {
    expect(calculateResourceCost(null, 10, 0.25)).toBeNull();
    expect(calculateResourceCost(undefined, 10, 0.25)).toBeNull();
    expect(calculateResourceCost('', 10, 0.25)).toBeNull();
    expect(calculateResourceCost('-5', 10, 0.25)).toBeNull();
    expect(calculateResourceCost('abc', 10, 0.25)).toBeNull();
  });

  it('preserves decimal base costs instead of truncating them', () => {
    expect(calculateResourceCost('100.9', 10, 0.25)).toBe(253);
  });
});

describe('calculateHealingCosts', () => {
  it('returns null for invalid troop unit definitions', () => {
    const row = createMockRow({ troopUnits: '0' });
    expect(calculateHealingCosts(row, 10)).toBeNull();

    const row2 = createMockRow({ troopUnits: '-1' });
    expect(calculateHealingCosts(row2, 10)).toBeNull();

    const row3 = createMockRow({ troopUnits: 'invalid' });
    expect(calculateHealingCosts(row3, 10)).toBeNull();
  });

  it('calculates total units and active modifier', () => {
    const row = createMockRow({
      troopUnits: '100',
      foodCost: '1000',
    });

    const costs = calculateHealingCosts(row, 50);

    expect(costs?.totalUnits).toBe(5000);
    expect(costs?.modifier).toBe(0.25);
  });

  it('computes resource costs for current and optimal tiers', () => {
    const row = createMockRow({
      troopUnits: '100',
      foodCost: '1000',
      partsCost: '500',
    });

    const costs = calculateHealingCosts(row, 50);

    expect(costs?.resources['foodCost']?.current).toBe(12500);
    expect(costs?.resources['foodCost']?.optimal).toBe(5000);
    expect(costs?.resources['partsCost']?.current).toBe(6250);
    expect(costs?.resources['partsCost']?.optimal).toBe(2500);
  });

  it('computes special costs using full chunks and remainder without inflating zero costs', () => {
    const unitOne = createMockRow({
      troopUnits: '100',
      smCost: '1',
    });
    expect(calculateHealingCosts(unitOne, 50)?.special['smCost']).toEqual({
      current: 13,
      optimal: 25,
    });

    const multiChunk = createMockRow({
      troopUnits: '100',
      smCost: 10,
      ucCost: 0,
    });
    const multiCosts = calculateHealingCosts(multiChunk, 5);
    expect(multiCosts?.special['smCost']).toEqual({ current: 8, optimal: 5 });
    expect(multiCosts?.special['ucCost']).toEqual({ current: 0, optimal: 0 });
  });

  it('preserves decimal other stats and avoids float ceil drift', () => {
    const row = createMockRow({
      troopUnits: '100',
      foodCost: '1',
      powerLost: '500.9',
      kePoints: '100',
      hePoints: 0.14,
    });

    const costs = calculateHealingCosts(row, 100);

    expect(costs?.other['powerLost']).toBe(50090);
    expect(costs?.other['kePoints']).toBe(10000);
    expect(costs?.other['hePoints']).toBe(14);
  });

  it('sets hasData only when at least one cost bucket is present', () => {
    const row = createMockRow({
      troopUnits: '100',
      foodCost: '1000',
    });

    const costs = calculateHealingCosts(row, 10);
    expect(costs?.hasData).toBe(true);
  });

  it('returns null when no cost data exists', () => {
    const row = createMockRow({
      troopUnits: '100',
    });

    const costs = calculateHealingCosts(row, 10);
    expect(costs).toBeNull();
  });

  it('computes optimal quantity from per-troop unit size', () => {
    const row = createMockRow({
      troopUnits: '500',
      foodCost: '1000',
    });

    const costs = calculateHealingCosts(row, 10);

    expect(costs?.optQty).toBe(1);
  });
});
