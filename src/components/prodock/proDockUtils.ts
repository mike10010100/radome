import type { CompositeMode, SingleSiteProduct, UnitPreferences } from '../../types/radar';

export const COMPOSITE_OPTIONS: Array<{ id: CompositeMode; label: string; sub: string }> = [
  { id: 'unified', label: 'Auto (Global Seamless)', sub: 'US · CA · Full EU · JP · Global' },
  { id: 'us-noaa', label: 'NOAA QC Base Refl', sub: 'CONUS · AK · HI · PR (2-min)' },
  { id: 'us-ptype', label: 'NOAA Precip Type', sub: 'Rain / Snow / Ice / Mix' },
  { id: 'us-iem', label: 'IEM NEXRAD N0Q', sub: '5-min US loop' },
  { id: 'europe-beta', label: 'Europe Radar', sub: 'DWD · KNMI · FMI · RainViewer' },
  { id: 'japan-jma', label: 'Japan (JMA 250m)', sub: 'High-Res 5-min Nowcast' },
];

export const ALL_MOMENTS: SingleSiteProduct[] = ['REF', 'VEL', 'SRV', 'RHO', 'ZDR', 'SW', 'PHI'];
export const COMPACT_MOMENTS: SingleSiteProduct[] = ['REF', 'VEL', 'SRV', 'RHO'];

export function formatStationDist(km: number, units: UnitPreferences): string {
  if (!Number.isFinite(km)) return '';
  if (units.distance === 'mi') {
    const mi = km * 0.621371;
    return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`;
  }
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

export function getRdaStatusTone(status?: string): 'ok' | 'warn' | 'unknown' {
  if (!status) return 'unknown';
  const norm = status.toLowerCase();
  if (norm === 'operate' || norm.includes('on-line') || norm.includes('online')) return 'ok';
  return 'warn';
}
