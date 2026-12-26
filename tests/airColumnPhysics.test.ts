import { describe, expect, it } from 'vitest';
import {
  analyzeAirColumn24h,
  computeBestDryWindow,
  dewpointFromTempRh,
  estimateStationPressureHpa,
  wetBulbFromTempRh,
} from '../src/providers/airColumnPhysics';
import { IMPERIAL_UNIT_PREFS } from '../src/utils/units';
import type { HourlyAirColumn, HourlyForecastPoint } from '../src/types/radar';

function makeColumn(
  time: string,
  temps: { sfc: number; t925: number; t850: number; t700: number; t500: number },
  capeJkg = 0,
): HourlyAirColumn {
  return {
    time,
    freezingLevelM: temps.sfc > 0 ? 1500 : 0,
    capeJkg,
    wetBulbC: wetBulbFromTempRh(temps.sfc, 92),
    levels: [
      {
        pressureHpa: 1012,
        label: 'SFC',
        altAglM: 10,
        tempC: temps.sfc,
        dewpointC: temps.sfc - 1,
        rhPct: 92,
        windSpeedKmh: 20,
        windDirDeg: 45,
      },
      {
        pressureHpa: 925,
        label: '925',
        altAglM: 760,
        tempC: temps.t925,
        dewpointC: temps.t925 - 1,
        rhPct: 90,
        windSpeedKmh: 35,
        windDirDeg: 180,
      },
      {
        pressureHpa: 850,
        label: '850',
        altAglM: 1460,
        tempC: temps.t850,
        dewpointC: temps.t850 - 1,
        rhPct: 90,
        windSpeedKmh: 55,
        windDirDeg: 210,
      },
      {
        pressureHpa: 700,
        label: '700',
        altAglM: 3000,
        tempC: temps.t700,
        dewpointC: temps.t700 - 2,
        rhPct: 85,
        windSpeedKmh: 75,
        windDirDeg: 240,
      },
      {
        pressureHpa: 500,
        label: '500',
        altAglM: 5500,
        tempC: temps.t500,
        dewpointC: temps.t500 - 3,
        rhPct: 75,
        windSpeedKmh: 100,
        windDirDeg: 260,
      },
    ],
  };
}

describe('vertical air-column thermodynamics and hazard detection', () => {
  it('maintains physical inequality Td <= Tw <= T across temperatures and humidities', () => {
    for (const t of [-10, 0, 15, 32]) {
      for (const rh of [25, 60, 95, 100]) {
        const td = dewpointFromTempRh(t, rh);
        const tw = wetBulbFromTempRh(t, rh);
        expect(td).toBeLessThanOrEqual(tw + 1e-6);
        expect(tw).toBeLessThanOrEqual(t + 1e-6);
      }
    }
    expect(estimateStationPressureHpa(1013.25, 0)).toBeCloseTo(1013.25, 1);
    expect(estimateStationPressureHpa(1013.25, 1609)).toBeLessThan(860);
  });

  it('detects warm-nose freezing rain danger when aloft is >= +3°C over sub-freezing surface', () => {
    const col = makeColumn('2026-12-26T18:00', {
      sfc: -2.0,
      t925: 1.5,
      t850: 4.5,
      t700: -1.0,
      t500: -14.0,
    });
    const hourly: HourlyForecastPoint[] = [
      {
        time: '2026-12-26T18:00',
        tempC: -2.0,
        precipProb: 80,
        precipMm: 2.4,
        weatherCode: 66,
      },
    ];
    const analysis = analyzeAirColumn24h([col], hourly, 42.5, IMPERIAL_UNIT_PREFS);
    expect(analysis.hazard?.kind).toBe('freezing-rain');
    expect(analysis.hazard?.severity).toBe('danger');
  });

  it('detects all-snow profile when entire column is sub-freezing during precipitation', () => {
    const col = makeColumn('2026-12-26T18:00', {
      sfc: -4.0,
      t925: -7.0,
      t850: -11.0,
      t700: -17.0,
      t500: -28.0,
    });
    const hourly: HourlyForecastPoint[] = [
      {
        time: '2026-12-26T18:00',
        tempC: -4.0,
        precipProb: 85,
        precipMm: 1.8,
        snowfallCm: 2.2,
        weatherCode: 73,
      },
    ];
    const analysis = analyzeAirColumn24h([col], hourly, 42.5, IMPERIAL_UNIT_PREFS);
    expect(analysis.hazard?.kind).toBe('all-snow');
  });

  it('identifies best dry window across 24-hour hourly forecast', () => {
    const dryDay: HourlyForecastPoint[] = Array.from({ length: 12 }, (_, i) => ({
      time: `2026-12-26T${String(i).padStart(2, '0')}:00`,
      tempC: 12 + i * 0.5,
      precipProb: 5,
      precipMm: 0,
      weatherCode: 1,
    }));
    expect(computeBestDryWindow(dryDay, IMPERIAL_UNIT_PREFS)?.status).toBe('dry-24h');

    const wetDay: HourlyForecastPoint[] = Array.from({ length: 12 }, (_, i) => ({
      time: `2026-12-26T${String(i).padStart(2, '0')}:00`,
      tempC: 10,
      precipProb: 90,
      precipMm: 3.0,
      weatherCode: 63,
    }));
    expect(computeBestDryWindow(wetDay, IMPERIAL_UNIT_PREFS)?.status).toBe('wet-all-day');
  });
});
