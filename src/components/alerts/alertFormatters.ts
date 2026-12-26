import { formatTempWithUnit, formatWindSpeedKmh } from '../../utils/units';
import type { PrecipMinIntensity, UnitPreferences, WarningTier } from '../../types/radar';

export const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);

export const WARNING_TIER_OPTIONS: Array<{ val: WarningTier; label: string }> = [
  { val: 'all', label: 'All Official' },
  { val: 'warnings', label: 'Warnings+' },
  { val: 'extreme', label: 'Extreme Only' },
];

export const PRECIP_INTENSITY_OPTIONS: Array<{ val: PrecipMinIntensity; label: string }> = [
  { val: 'any', label: 'Any Rain / Snow' },
  { val: 'heavy', label: 'Heavy Only' },
];

export function fmtTemp(c: number, units: UnitPreferences): string {
  return formatTempWithUnit(c, units);
}

export function fmtSpeed(kmh: number, units: UnitPreferences): string {
  return formatWindSpeedKmh(kmh, units);
}

export function fmtDist(km: number, units: UnitPreferences): string {
  return units.distance === 'mi'
    ? `${Math.max(1, Math.round(km * 0.621371))} mi`
    : `${Math.max(1, Math.round(km))} km`;
}

export function fmtRelativeTime(tsMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(tsMs)) return 'Just now';
  const diffMin = Math.max(0, Math.round((nowMs - tsMs) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const h = Math.floor(diffMin / 60);
  return `${h}h ago`;
}

export function getWindOptions(
  units: UnitPreferences,
): Array<{ val: number | null; label: string }> {
  return [
    { val: null, label: 'Off' },
    { val: 48, label: formatWindSpeedKmh(48, units) },
    { val: 64, label: formatWindSpeedKmh(64, units) },
    { val: 80, label: formatWindSpeedKmh(80, units) },
  ];
}

export function getLightningOptions(
  units: UnitPreferences,
): Array<{ val: 16 | 24 | 40; label: string }> {
  return [
    { val: 16, label: units.distance === 'mi' ? '10 mi' : '16 km' },
    { val: 24, label: units.distance === 'mi' ? '15 mi' : '24 km' },
    { val: 40, label: units.distance === 'mi' ? '25 mi' : '40 km' },
  ];
}
