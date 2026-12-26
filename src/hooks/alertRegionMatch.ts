import type { WeatherAlertFeature } from '../types/radar';

export function firstGeoPoint(geom: GeoJSON.Geometry): [number, number] | null {
  if (!geom) return null;
  if (geom.type === 'Point') return [geom.coordinates[0], geom.coordinates[1]];
  if (geom.type === 'Polygon') {
    const pt = geom.coordinates[0]?.[0];
    return pt ? [pt[0], pt[1]] : null;
  }
  if (geom.type === 'MultiPolygon') {
    const pt = geom.coordinates[0]?.[0]?.[0];
    return pt ? [pt[0], pt[1]] : null;
  }
  if (geom.type === 'LineString') {
    const pt = geom.coordinates[0];
    return pt ? [pt[0], pt[1]] : null;
  }
  return null;
}

export function alertMatchesRegion(alert: WeatherAlertFeature, regionId: string): boolean {
  if (regionId === 'global') return true;
  const pt = firstGeoPoint(alert.geometry);
  if (!pt) return regionId === 'north-america';
  const [lon, lat] = pt;
  switch (regionId) {
    case 'europe':
      return lon >= -25 && lon <= 45 && lat >= 34 && lat <= 75;
    case 'japan':
      return lon >= 118 && lon <= 156 && lat >= 18 && lat <= 50;
    case 'alaska':
      return lon <= -129 && lat >= 51;
    case 'hawaii':
      return lon >= -163 && lon <= -153 && lat >= 17 && lat <= 24;
    case 'caribbean':
      return lon >= -76 && lon <= -59 && lat >= 12 && lat <= 23;
    case 'canada':
      return (
        alert.senderName.toLowerCase().includes('canada') ||
        alert.senderName.toLowerCase().includes('eccc') ||
        (lon >= -142 && lon <= -50 && lat >= 49)
      );
    case 'us-conus':
      return lon >= -128 && lon <= -64 && lat >= 23 && lat <= 50;
    case 'north-america':
    default:
      return lon <= -45 && lat >= 10;
  }
}
