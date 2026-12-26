import { describe, expect, it } from 'vitest';
import {
  IMPERIAL_UNIT_PREFS,
  METRIC_UNIT_PREFS,
  detectUnitPreset,
  formatPressureHpa,
  formatTempDeg,
  formatTempWithUnit,
  formatWindSpeedKmh,
  formatWindSpeedKt,
  resolveUnitPreferences,
  summarizeUnitPreferences,
  windUnitLabel,
} from '../src/utils/units';
import type { UnitPreferences } from '../src/types/radar';

describe('units preferences and formatters', () => {
  it('resolves legacy imperial/metric strings and passes through granular objects', () => {
    expect(resolveUnitPreferences('imperial')).toEqual(IMPERIAL_UNIT_PREFS);
    expect(resolveUnitPreferences('metric')).toEqual(METRIC_UNIT_PREFS);
    const custom: UnitPreferences = { temp: 'F', wind: 'kt', pressure: 'hPa', distance: 'mi' };
    expect(resolveUnitPreferences(custom)).toBe(custom);
  });

  it('detects imperial, metric, and custom mixed presets accurately', () => {
    expect(detectUnitPreset(IMPERIAL_UNIT_PREFS)).toBe('imperial');
    expect(detectUnitPreset(METRIC_UNIT_PREFS)).toBe('metric');
    expect(detectUnitPreset({ temp: 'F', wind: 'kt', pressure: 'hPa', distance: 'mi' })).toBe(
      'custom',
    );
    expect(
      summarizeUnitPreferences({ temp: 'F', wind: 'kt', pressure: 'hPa', distance: 'mi' }),
    ).toBe('°F · kt · hPa');
    expect(windUnitLabel('ms')).toBe('m/s');
  });

  it('formats temperature in °F and °C and handles non-finite inputs safely', () => {
    expect(formatTempDeg(0, IMPERIAL_UNIT_PREFS)).toBe('32°');
    expect(formatTempDeg(0, METRIC_UNIT_PREFS)).toBe('0°');
    expect(formatTempWithUnit(20, IMPERIAL_UNIT_PREFS)).toBe('68°F');
    expect(formatTempWithUnit(20, METRIC_UNIT_PREFS)).toBe('20°C');
    expect(formatTempDeg(Number.NaN, IMPERIAL_UNIT_PREFS)).toBe('—');
    expect(formatTempWithUnit(Number.POSITIVE_INFINITY, METRIC_UNIT_PREFS)).toBe('—');
  });

  it('formats wind speed across all 4 granular units (mph, kt, km/h, m/s)', () => {
    const base: UnitPreferences = { temp: 'C', wind: 'mph', pressure: 'hPa', distance: 'km' };
    expect(formatWindSpeedKmh(100, { ...base, wind: 'mph' })).toBe('62 mph');
    expect(formatWindSpeedKmh(100, { ...base, wind: 'kt' })).toBe('54 kt');
    expect(formatWindSpeedKmh(100, { ...base, wind: 'kmh' })).toBe('100 km/h');
    expect(formatWindSpeedKmh(18, { ...base, wind: 'ms' })).toBe('5.0 m/s');
    expect(formatWindSpeedKmh(54, { ...base, wind: 'ms' })).toBe('15 m/s');
    expect(formatWindSpeedKt(20, { ...base, wind: 'kt' })).toBe('20 kt');
  });

  it('formats barometric pressure in inHg and hPa', () => {
    expect(formatPressureHpa(1013.25, IMPERIAL_UNIT_PREFS)).toBe('29.92 inHg');
    expect(formatPressureHpa(1013.25, METRIC_UNIT_PREFS)).toBe('1013.3 hPa');
    expect(formatPressureHpa(Number.NaN, METRIC_UNIT_PREFS)).toBe('--');
  });
});
