import type {
  DistanceUnit,
  PressureUnit,
  TempUnit,
  UnitPreferences,
  UnitsSystem,
  WindUnit,
} from '../types/radar';

export const IMPERIAL_UNIT_PREFS: UnitPreferences = {
  temp: 'F',
  wind: 'mph',
  pressure: 'inHg',
  distance: 'mi',
};

export const METRIC_UNIT_PREFS: UnitPreferences = {
  temp: 'C',
  wind: 'kmh',
  pressure: 'hPa',
  distance: 'km',
};

const UNIT_PREFS_STORAGE_KEY = 'baric:unit-prefs-v1';

const VALID_TEMP = new Set<TempUnit>(['F', 'C']);
const VALID_WIND = new Set<WindUnit>(['mph', 'kt', 'kmh', 'ms']);
const VALID_PRESSURE = new Set<PressureUnit>(['inHg', 'hPa']);
const VALID_DISTANCE = new Set<DistanceUnit>(['mi', 'km']);

export function resolveUnitPreferences(u: UnitPreferences | UnitsSystem): UnitPreferences {
  if (typeof u === 'string') {
    return u === 'metric' ? METRIC_UNIT_PREFS : IMPERIAL_UNIT_PREFS;
  }
  return u;
}

export function loadUnitPreferences(): UnitPreferences {
  try {
    const raw = localStorage.getItem(UNIT_PREFS_STORAGE_KEY);
    if (!raw) return IMPERIAL_UNIT_PREFS;
    const parsed = JSON.parse(raw) as Partial<Record<keyof UnitPreferences, unknown>>;
    if (!parsed || typeof parsed !== 'object') return IMPERIAL_UNIT_PREFS;
    return {
      temp: VALID_TEMP.has(parsed.temp as TempUnit) ? (parsed.temp as TempUnit) : 'F',
      wind: VALID_WIND.has(parsed.wind as WindUnit) ? (parsed.wind as WindUnit) : 'mph',
      pressure: VALID_PRESSURE.has(parsed.pressure as PressureUnit)
        ? (parsed.pressure as PressureUnit)
        : 'inHg',
      distance: VALID_DISTANCE.has(parsed.distance as DistanceUnit)
        ? (parsed.distance as DistanceUnit)
        : 'mi',
    };
  } catch {
    return IMPERIAL_UNIT_PREFS;
  }
}

export function saveUnitPreferences(prefs: UnitPreferences): void {
  try {
    if (detectUnitPreset(prefs) === 'imperial') {
      localStorage.removeItem(UNIT_PREFS_STORAGE_KEY);
    } else {
      localStorage.setItem(UNIT_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage failures
  }
}

export function detectUnitPreset(prefs: UnitPreferences): 'imperial' | 'metric' | 'custom' {
  if (
    prefs.temp === 'F' &&
    prefs.wind === 'mph' &&
    prefs.pressure === 'inHg' &&
    prefs.distance === 'mi'
  ) {
    return 'imperial';
  }
  if (
    prefs.temp === 'C' &&
    prefs.wind === 'kmh' &&
    prefs.pressure === 'hPa' &&
    prefs.distance === 'km'
  ) {
    return 'metric';
  }
  return 'custom';
}

export function windUnitLabel(wind: WindUnit): string {
  switch (wind) {
    case 'mph':
      return 'mph';
    case 'kt':
      return 'kt';
    case 'kmh':
      return 'km/h';
    case 'ms':
      return 'm/s';
  }
}

export function summarizeUnitPreferences(prefs: UnitPreferences): string {
  const t = prefs.temp === 'F' ? '°F' : '°C';
  const w = windUnitLabel(prefs.wind);
  const p = prefs.pressure;
  return `${t} · ${w} · ${p}`;
}

export function formatTempDeg(tempC: number, u: UnitPreferences | UnitsSystem): string {
  const prefs = resolveUnitPreferences(u);
  if (!Number.isFinite(tempC)) return '—';
  return prefs.temp === 'F'
    ? `${Math.round((tempC * 9) / 5 + 32)}°`
    : `${Math.round(tempC)}°`;
}

export function formatTempWithUnit(tempC: number, u: UnitPreferences | UnitsSystem): string {
  const prefs = resolveUnitPreferences(u);
  if (!Number.isFinite(tempC)) return '—';
  return prefs.temp === 'F'
    ? `${Math.round((tempC * 9) / 5 + 32)}°F`
    : `${Math.round(tempC)}°C`;
}

export function formatWindSpeedKmh(kmh: number, u: UnitPreferences | UnitsSystem): string {
  const prefs = resolveUnitPreferences(u);
  const safe = Number.isFinite(kmh) ? kmh : 0;
  switch (prefs.wind) {
    case 'mph':
      return `${Math.round(safe * 0.621371)} mph`;
    case 'kt':
      return `${Math.round(safe * 0.539957)} kt`;
    case 'ms': {
      const ms = safe / 3.6;
      return ms < 10 ? `${ms.toFixed(1)} m/s` : `${Math.round(ms)} m/s`;
    }
    case 'kmh':
    default:
      return `${Math.round(safe)} km/h`;
  }
}

export function formatWindSpeedKt(kt: number, u: UnitPreferences | UnitsSystem): string {
  return formatWindSpeedKmh((Number.isFinite(kt) ? kt : 0) * 1.852, u);
}

export function formatPressureHpa(hpa: number, u: UnitPreferences | UnitsSystem): string {
  const prefs = resolveUnitPreferences(u);
  if (!Number.isFinite(hpa)) return '--';
  if (prefs.pressure === 'inHg') {
    return `${(hpa * 0.029529983).toFixed(2)} inHg`;
  }
  return `${hpa.toFixed(1)} hPa`;
}
