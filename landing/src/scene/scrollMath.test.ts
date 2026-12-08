import { describe, expect, it } from 'vitest';
import { STATION_INFO, STATION_MODULES } from '../config/station';
import { clamp01, computeFillState, computeScrollProgress } from './scrollMath';

describe('clamp01', () => {
  it('clamps out-of-range and non-finite numbers safely into [0, 1]', () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(1.8)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clamp01(0.42)).toBe(0.42);
  });
});

describe('computeScrollProgress', () => {
  it('returns 0 when page is not scrollable (no division by zero)', () => {
    expect(computeScrollProgress(0, 900, 900)).toBe(0);
    expect(computeScrollProgress(120, 800, 900)).toBe(0);
  });

  it('handles negative overscroll, midpoint, and bottom overscroll', () => {
    expect(computeScrollProgress(-40, 3000, 1000)).toBe(0);
    expect(computeScrollProgress(1000, 3000, 1000)).toBe(0.5);
    expect(computeScrollProgress(2400, 3000, 1000)).toBe(1);
  });
});

describe('computeFillState 4-beat refill-to-system story', () => {
  it('starts closed at p=0 and lifts cap during uncap beat (p=0.15)', () => {
    const start = computeFillState(0);
    expect(start.stage).toBe('uncap');
    expect(start.capLift).toBe(0);
    expect(start.nozzleDrop).toBe(0);
    expect(start.streamOpacity).toBe(0);
    expect(start.liters).toBe(0);

    const uncap = computeFillState(0.15);
    expect(uncap.stage).toBe('uncap');
    expect(uncap.capLift).toBeGreaterThan(0.5);
    expect(uncap.nozzleDrop).toBe(0);
    expect(uncap.liters).toBe(0);
  });

  it('drops nozzle, streams water, and rises 0->25 L during pour beat (p=0.48)', () => {
    const pour = computeFillState(0.48);
    expect(pour.stage).toBe('pour');
    expect(pour.capLift).toBe(1);
    expect(pour.nozzleDrop).toBe(1);
    expect(pour.streamOpacity).toBe(1);
    expect(pour.liters).toBeGreaterThan(8);
    expect(pour.liters).toBeLessThan(18);
  });

  it('retracts nozzle and snaps cap shut at seal beat (p=0.84) with 25 L full', () => {
    const seal = computeFillState(0.84);
    expect(seal.stage).toBe('seal');
    expect(seal.capLift).toBe(0);
    expect(seal.nozzleDrop).toBe(0);
    expect(seal.streamOpacity).toBe(0);
    expect(seal.liters).toBe(25);
    expect(seal.fillRatio).toBeCloseTo(0.94, 2);
  });

  it('glides jug right for final system finale beat (p=1.0)', () => {
    const finale = computeFillState(1);
    expect(finale.stage).toBe('system');
    expect(finale.capLift).toBe(0);
    expect(finale.nozzleDrop).toBe(0);
    expect(finale.streamOpacity).toBe(0);
    expect(finale.liters).toBe(25);
    expect(finale.jugOffsetX).toBe(1);
  });
});

describe('Hydrop Deepo Management System portal config', () => {
  it('exposes all 4 approved Hydrop Deepo modules and a non-empty appUrl', () => {
    expect(STATION_MODULES.map((m) => m.name)).toEqual([
      'Point of Sale',
      'Dashboard',
      'Activity Calendar',
      'Inventory',
    ]);
    expect(STATION_INFO.appUrl.trim().length).toBeGreaterThan(0);
  });
});
