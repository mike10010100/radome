import { describe, expect, it } from 'vitest';
import {
  bearingDeg,
  buildGeodesicLine,
  classifyMeasureSteeringAlignment,
  formatMeasureBearing,
  formatMeasureDistance,
  formatStormEta,
  haversineKm,
} from '../src/utils/geoMeasure';
import { IMPERIAL_UNIT_PREFS, METRIC_UNIT_PREFS } from '../src/utils/units';

describe('geodesic measurement and storm ETA helpers', () => {
  it('computes accurate great-circle distance and cardinal bearings', () => {
    const nyc = { lat: 40.7128, lon: -74.006 };
    const london = { lat: 51.5074, lon: -0.1278 };
    const km = haversineKm(nyc, london);
    expect(km).toBeGreaterThan(5540);
    expect(km).toBeLessThan(5600);

    expect(haversineKm(nyc, nyc)).toBe(0);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 10, lon: 0 })).toBeCloseTo(0, 3);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 10 })).toBeCloseTo(90, 3);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: -10, lon: 0 })).toBeCloseTo(180, 3);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -10 })).toBeCloseTo(270, 3);
  });

  it('builds finite geodesic lines including antipodal endpoints', () => {
    const line = buildGeodesicLine({ lat: 40, lon: -74 }, { lat: 51, lon: 0 }, 16);
    expect(line).toHaveLength(17);
    expect(line[0]).toEqual([-74, 40]);

    const antipodal = buildGeodesicLine({ lat: 0, lon: 0 }, { lat: 0, lon: 180 }, 12);
    expect(antipodal).toHaveLength(13);
    expect(antipodal.every(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat))).toBe(
      true,
    );
  });

  it('formats distances, bearings, ETAs, and classifies moving-away steering alignment', () => {
    expect(formatMeasureDistance(16.0934, IMPERIAL_UNIT_PREFS)).toBe('10.0 mi');
    expect(formatMeasureDistance(16.0934, METRIC_UNIT_PREFS)).toBe('16.1 km');
    expect(formatMeasureBearing(90)).toBe('090° E');
    expect(formatStormEta(60, 60)).toBe('~1h');
    expect(formatStormEta(30, 60)).toBe('~30m');
    expect(formatStormEta(0.1, 60)).toBe('Now');

    expect(classifyMeasureSteeringAlignment(90, 95)).toEqual({
      angleDiffDeg: 5,
      isMovingAway: false,
    });
    expect(classifyMeasureSteeringAlignment(90, 260)).toEqual({
      angleDiffDeg: 170,
      isMovingAway: true,
    });
  });
});
