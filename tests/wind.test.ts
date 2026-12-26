import { describe, expect, it } from 'vitest';
import {
  computeVectorShearKt,
  formatWindCompass,
  samplePressureAt,
  sampleUpperWindAt,
  sampleWind10mAt,
  sampleWind500At,
  sampleWind700At,
  sampleWindAt,
  windGridCoversViewport,
} from '../src/providers/wind';
import type { WindGrid } from '../src/types/radar';

function makeWindGrid(overrides: Partial<WindGrid> = {}): WindGrid {
  // 2x2 grid covering [-100..-90] x [30..40], 2 hours
  // Hour 0: blowing from South (u=0, v=+10 m/s -> FROM 180°)
  // Hour 1: blowing from West (u=+10, v=0 m/s -> FROM 270°)
  const u = new Float32Array([0, 0, 0, 0, 10, 10, 10, 10]);
  const v = new Float32Array([10, 10, 10, 10, 0, 0, 0, 0]);
  const pressureHpa = new Float32Array([1012, 1016, 1008, 1012, 1010, 1014, 1006, 1010]);
  return {
    west: -100,
    south: 30,
    east: -90,
    north: 40,
    cols: 2,
    rows: 2,
    hours: 2,
    u,
    v,
    pressureHpa,
    maxSpeedMs: 10,
    altitude: '10m',
    fetchedAtMs: Date.now(),
    ...overrides,
  };
}

describe('wind grid coverage, bilinear interpolation, shear & pressure sampling', () => {
  it('validates viewport coverage, TTL expiration, altitude match, and >3x zoom-in', () => {
    const grid = makeWindGrid();
    expect(
      windGridCoversViewport(grid, { west: -98, south: 32, east: -92, north: 38 }, '10m'),
    ).toBe(true);
    expect(
      windGridCoversViewport(grid, { west: -98, south: 32, east: -92, north: 38 }, '850hPa'),
    ).toBe(false);
    // Out of bounds
    expect(
      windGridCoversViewport(grid, { west: -102, south: 32, east: -92, north: 38 }, '10m'),
    ).toBe(false);
    // >3x finer viewport zoom (span 2° vs grid span 10°) triggers sharper refetch
    expect(
      windGridCoversViewport(grid, { west: -96, south: 34, east: -94, north: 36 }, '10m'),
    ).toBe(false);

    const expired = makeWindGrid({ fetchedAtMs: Date.now() - 45 * 60 * 1000 });
    expect(
      windGridCoversViewport(expired, { west: -98, south: 32, east: -92, north: 38 }, '10m'),
    ).toBe(false);
  });

  it('bilinearly interpolates wind vectors across space and time with meteorological FROM angles', () => {
    const grid = makeWindGrid();

    const h0 = sampleWindAt(grid, 35, -95, 0);
    expect(h0).not.toBeNull();
    expect(h0!.speedMs).toBeCloseTo(10, 4);
    expect(h0!.directionFromDeg).toBeCloseTo(180, 3);

    const h1 = sampleWindAt(grid, 35, -95, 1);
    expect(h1).not.toBeNull();
    expect(h1!.speedMs).toBeCloseTo(10, 4);
    expect(h1!.directionFromDeg).toBeCloseTo(270, 3);

    // Midpoint in time (hourFloat = 0.5): u=5, v=5 -> FROM 225° (SW)
    const mid = sampleWindAt(grid, 35, -95, 0.5);
    expect(mid).not.toBeNull();
    expect(mid!.directionFromDeg).toBeCloseTo(225, 3);
    expect(formatWindCompass(mid!.directionFromDeg)).toBe('SW');

    // Out-of-bounds returns null
    expect(sampleWindAt(grid, 45, -95, 0)).toBeNull();
  });

  it('samples 10m, 700 hPa, 500 hPa, and stacked upper winds and computes vector shear in knots', () => {
    const grid = makeWindGrid({
      altitude: 'stacked',
      u700: new Float32Array(8).fill(15),
      v700: new Float32Array(8).fill(0),
      u500: new Float32Array(8).fill(25),
      v500: new Float32Array(8).fill(0),
      uUpper: new Float32Array(8).fill(0),
      vUpper: new Float32Array(8).fill(-20),
    });

    const sfc = sampleWind10mAt(grid, 35, -95, 0);
    const w700 = sampleWind700At(grid, 35, -95, 0);
    const w500 = sampleWind500At(grid, 35, -95, 0);
    const upper = sampleUpperWindAt(grid, 35, -95, 0);

    expect(sfc?.speedMs).toBeCloseTo(10, 4);
    expect(w700?.directionFromDeg).toBeCloseTo(270, 3);
    expect(w500?.speedMs).toBeCloseTo(25, 4);
    expect(upper?.directionFromDeg).toBeCloseTo(0, 3);

    // Opposing vectors: (0, +10) and (0, -20) => delta = 30 m/s => ~58 kt
    expect(computeVectorShearKt(sfc!, upper!)).toBe(Math.round(30 * 1.94384));
  });

  it('bilinearly samples sea-level pressure across space and forecast hours', () => {
    const grid = makeWindGrid();
    // At center (35, -95) hour 0: average of [1012, 1016, 1008, 1012] = 1012 hPa
    expect(samplePressureAt(grid, 35, -95, 0)).toBeCloseTo(1012, 4);
    // At hour 0.5: halfway between 1012 and 1010 = 1011 hPa
    expect(samplePressureAt(grid, 35, -95, 0.5)).toBeCloseTo(1011, 4);
    expect(samplePressureAt(grid, 25, -95, 0)).toBeNull();
  });
});
