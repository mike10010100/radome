import { describe, expect, it } from 'vitest';
import { computePrecipEta, type PrecipEtaBar } from '../src/providers/precipEta';
import type { PointWeather, TimelineFrame } from '../src/types/radar';

function makeBaseWeather(overrides: Partial<PointWeather> = {}): PointWeather {
  return {
    lat: 35.2,
    lon: -97.4,
    placeName: 'Norman, OK',
    temperatureC: 18,
    apparentTempC: 18,
    humidityPct: 65,
    windSpeedKmh: 16,
    windDirectionDeg: 200,
    windGustKmh: 24,
    precipMm: 0,
    weatherCode: 0,
    isDay: true,
    hourly: [],
    minutely15: [],
    ...overrides,
  };
}

const DRY_FRAME_LIST: TimelineFrame[] = [];

describe('computePrecipEta', () => {
  it('returns dry 6-hour summary when radar and 15-min forecast show no precipitation', () => {
    const weather = makeBaseWeather({
      minutely15: Array.from({ length: 24 }, (_, idx) => ({
        time: `2026-12-26T18:${String((idx * 15) % 60).padStart(2, '0')}:00Z`,
        precipMm: 0,
        rainMm: 0,
        snowCm: 0,
        weatherCode: 1,
      })),
    });

    const eta = computePrecipEta(weather, DRY_FRAME_LIST, 7, true, {
      steeringOverride: null,
      sampleLiveFine: () => ({ covered: true, dbz: 0, precipType: 'rain' }),
    });

    expect(eta.status).toBe('dry');
    expect(eta.headline).toBe('Dry for the next 6 hours');
    expect(eta.bars).toHaveLength(8);
    expect(eta.bars.every((b: PrecipEtaBar) => b.level01 === 0)).toBe(true);
  });

  it('detects active precipitation ending cleanly via 5-minute upwind radar ray', () => {
    const weather = makeBaseWeather({
      precipMm: 1.8,
      weatherCode: 63,
      minutely15: [
        { time: 't0', precipMm: 1.4, rainMm: 1.4, snowCm: 0, weatherCode: 63 },
        ...Array.from({ length: 23 }, (_, i) => ({
          time: `t${i + 1}`,
          precipMm: 0,
          rainMm: 0,
          snowCm: 0,
          weatherCode: 1,
        })),
      ],
    });

    // Upwind steering from West (270 deg) at 60 km/h => 1 km/min; 0..10m wet, >= 15m clear
    const eta = computePrecipEta(weather, DRY_FRAME_LIST, 8, true, {
      steeringOverride: {
        fromDeg: 270,
        speedKmh: 60,
        source: '700hPa',
        sourceLabel: '700 hPa Steering',
      },
      sampleLiveFine: (_lat, lon) => {
        const isUpwindClear = lon < -97.52;
        return {
          covered: true,
          dbz: isUpwindClear ? 0 : 42,
          precipType: 'rain',
        };
      },
    });

    expect(eta.status).toBe('active');
    expect(eta.headline).toMatch(/ending in ~15 min/);
    expect(eta.sourceLabel).toBe('Upwind · 700 hPa Steering');
  });

  it('detects incoming snow from upwind radar ray and extends duration into 15-min forecast', () => {
    const weather = makeBaseWeather({
      temperatureC: -2,
      minutely15: Array.from({ length: 24 }, (_, idx) => ({
        time: `t${idx}`,
        precipMm: idx >= 2 && idx <= 5 ? 0.6 : 0,
        rainMm: 0,
        snowCm: idx >= 2 && idx <= 5 ? 0.5 : 0,
        weatherCode: idx >= 2 && idx <= 5 ? 73 : 2,
      })),
    });

    // 0m dry at station, upwind snow band >= 20 min upstream
    const eta = computePrecipEta(weather, DRY_FRAME_LIST, 8, true, {
      steeringOverride: {
        fromDeg: 270,
        speedKmh: 60,
        source: 'cell',
        sourceLabel: 'Storm Cell',
      },
      sampleLiveFine: (_lat, lon) => {
        const distWestKm = (-97.4 - lon) * 91;
        const inSnowBand = distWestKm >= 18;
        return {
          covered: true,
          dbz: inSnowBand ? 30 : 0,
          precipType: 'snow',
        };
      },
    });

    expect(eta.status).toBe('incoming');
    expect(eta.precipType).toBe('snow');
    expect(eta.headline).toMatch(/^Snow starting in ~20 min$/);
    expect(eta.bars[0].level01).toBe(0);
  });

  it('suppresses light ghost NWP drizzle at Now when upwind radar sees clear sky, and uses hourly fallback when minutely15 is empty', () => {
    const ghostWeather = makeBaseWeather({
      precipMm: 0,
      minutely15: [
        { time: 't0', precipMm: 0.08, rainMm: 0.08, snowCm: 0, weatherCode: 51 },
        ...Array.from({ length: 23 }, (_, i) => ({
          time: `t${i + 1}`,
          precipMm: 0,
          rainMm: 0,
          snowCm: 0,
          weatherCode: 0,
        })),
      ],
    });

    const ghostEta = computePrecipEta(ghostWeather, DRY_FRAME_LIST, 7, true, {
      steeringOverride: {
        fromDeg: 270,
        speedKmh: 40,
        source: '700hPa',
        sourceLabel: '700 hPa',
      },
      sampleLiveFine: () => ({ covered: true, dbz: 0, precipType: 'rain' }),
    });
    expect(ghostEta.status).toBe('dry');
    expect(ghostEta.bars[0].level01).toBe(0);

    const hourlyOnly = makeBaseWeather({
      minutely15: [],
      hourly: [
        { time: 'h0', tempC: 12, precipProb: 10, precipMm: 0 },
        { time: 'h1', tempC: 12, precipProb: 80, precipMm: 2.0 },
      ],
    });
    const hourlyEta = computePrecipEta(hourlyOnly, DRY_FRAME_LIST, 6, true, {
      steeringOverride: null,
      sampleLiveFine: () => ({ covered: false, dbz: 0, precipType: 'rain' }),
    });
    expect(hourlyEta.status).toBe('incoming');
    expect(hourlyEta.headline).toBe('Rain starting in ~1h');
  });
});
