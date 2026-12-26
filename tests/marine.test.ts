import { describe, expect, it } from 'vitest';
import {
  describeSeaState,
  findNearestBuoy,
  formatWaveHeight,
  sampleMarineAt,
} from '../src/providers/marine';
import { IMPERIAL_UNIT_PREFS, METRIC_UNIT_PREFS } from '../src/utils/units';
import { parseNdbcLatestObs } from '../worker/src/index';
import type { BuoyObservation, MarineGrid } from '../src/types/radar';

function make2x2Grid(
  heights: [number, number, number, number],
  dirs: [number, number, number, number],
): MarineGrid {
  return {
    west: -74,
    south: 40,
    east: -72,
    north: 42,
    cols: 2,
    rows: 2,
    hours: 1,
    waveHeightM: new Float32Array(heights),
    waveDirDeg: new Float32Array(dirs),
    wavePeriodS: new Float32Array([10, 10, 10, 10]),
    swellHeightM: new Float32Array([1, 1, 1, 1]),
    maxWaveM: 3,
    hasWaterData: true,
    fetchedAtMs: Date.now(),
  };
}

describe('marine grid interpolation and sea state helpers', () => {
  it('avoids coastal land dilution via premultiplied bilinear weights and returns null inland', () => {
    // SW & SE are water (2.0 m); NW & NE are NaN (land)
    const grid = make2x2Grid(
      [2.0, 2.0, Number.NaN, Number.NaN],
      [180, 180, Number.NaN, Number.NaN],
    );

    // Near the water edge (lat 40.5 => 75% water weight): should stay un-diluted at 2.0 m!
    const coastalWater = sampleMarineAt(grid, 40.5, -73.0, 0);
    expect(coastalWater).not.toBeNull();
    expect(coastalWater!.waveHeightM).toBeCloseTo(2.0, 4);

    // Deep into the NaN land side (lat 41.8 => 10% water weight < 0.30 threshold): cleanly null!
    const inland = sampleMarineAt(grid, 41.8, -73.0, 0);
    expect(inland).toBeNull();
  });

  it('vector-averages circular wave directions across 0°/360° wraparound', () => {
    const grid = make2x2Grid([1.5, 1.5, 1.5, 1.5], [355, 5, 355, 5]);
    const mid = sampleMarineAt(grid, 41.0, -73.0, 0);
    expect(mid).not.toBeNull();
    // Should wrap cleanly to ~0° (or 360°), NEVER 180°!
    const distFromNorth = Math.min(mid!.waveDirDeg!, 360 - mid!.waveDirDeg!);
    expect(distFromNorth).toBeLessThan(0.5);
  });

  it('formats wave heights in feet/meters and classifies WMO sea state tiers', () => {
    expect(formatWaveHeight(2.0, IMPERIAL_UNIT_PREFS)).toBe('6.6 ft');
    expect(formatWaveHeight(2.0, METRIC_UNIT_PREFS)).toBe('2.0 m');
    expect(describeSeaState(0.3).label).toBe('Calm');
    expect(describeSeaState(1.8).label).toBe('Moderate');
    expect(describeSeaState(4.5).label).toBe('Very Rough');
    expect(describeSeaState(6.5).label).toBe('High Seas');
  });

  it('finds nearest live buoy within distance threshold', () => {
    const buoys: BuoyObservation[] = [
      {
        id: '44025',
        lat: 40.25,
        lon: -73.16,
        timeIso: '2026-12-26T17:00:00Z',
        windDirDeg: 220,
        windSpeedMs: 8,
        windGustMs: 11,
        waveHeightM: 1.8,
        dominantPeriodS: 11,
        meanWaveDirDeg: 130,
        pressureHpa: 1020,
        airTempC: 8,
        waterTempC: 11,
      },
    ];
    const hit = findNearestBuoy(40.3, -73.2, buoys, 50);
    expect(hit?.buoy.id).toBe('44025');
    expect(hit!.distanceKm).toBeLessThan(10);
    expect(findNearestBuoy(30.0, -80.0, buoys, 50)).toBeNull();
  });
});

describe('NOAA NDBC latest_obs.txt parser', () => {
  it('parses ocean wave buoys, Great Lakes C-MAN stations, APD fallback, and rejects bad rows', () => {
    const sample = [
      '#STN       LAT      LON  YYYY MM DD hh mm WDIR WSPD   GST WVHT  DPD APD MWD   PRES  PTDY  ATMP  WTMP  DEWP  VIS  TIDE',
      '#text      deg      deg    yr mo day hr mn degT  m/s   m/s    m  sec sec degT   hPa   hPa  degC  degC  degC  nmi    ft',
      '44025   40.251  -73.164  2026 12 26 16 40   MM   MM    MM  1.8   11  7.2 127     MM    MM    MM  10.9    MM   MM    MM',
      'DISW3   47.008  -90.736  2026 12 26 17 00  240  9.3  12.4   MM   MM   MM  MM 1014.2  -0.5  -3.1   4.2    MM   MM    MM',
      '45001   48.061  -87.793  2026 12 26 17 00  190  6.0    MM  1.1   MM  4.8 200     MM    MM   1.0   3.8    MM   MM    MM',
      'BAD99   99.000  -70.000  2026 12 26 17 00  100  5.0    MM  1.0    5   MM  MM     MM    MM   5.0   5.0    MM   MM    MM',
      'EMPTY   41.000  -71.000  2026 12 26 17 00   MM   MM    MM   MM   MM   MM  MM     MM    MM    MM    MM    MM   MM    MM',
    ].join('\n');

    const buoys = parseNdbcLatestObs(sample);
    expect(buoys).toHaveLength(3);

    expect(buoys[0]).toMatchObject({
      id: '44025',
      lat: 40.25,
      lon: -73.16,
      timeIso: '2026-12-26T16:40:00Z',
      wvht: 1.8,
      dpd: 11,
      mwd: 127,
      wtmp: 10.9,
      wspd: null,
    });

    // Great Lakes C-MAN without wave sensor retains wind, pressure, air & water temp
    expect(buoys[1]).toMatchObject({
      id: 'DISW3',
      wdir: 240,
      wspd: 9.3,
      gst: 12.4,
      wvht: null,
      pres: 1014.2,
      wtmp: 4.2,
    });

    // Falls back to APD (4.8s) when DPD is MM
    expect(buoys[2]).toMatchObject({
      id: '45001',
      wvht: 1.1,
      dpd: 4.8,
    });
  });
});
