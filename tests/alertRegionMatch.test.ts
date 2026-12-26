import { describe, expect, it } from 'vitest';
import { alertMatchesRegion, firstGeoPoint } from '../src/hooks/alertRegionMatch';
import type { WeatherAlertFeature } from '../src/types/radar';

function makeAlert(geometry: GeoJSON.Geometry, senderName = 'NWS Norman OK'): WeatherAlertFeature {
  return {
    id: 'alert-1',
    event: 'Severe Thunderstorm Warning',
    severity: 'Severe',
    urgency: 'Immediate',
    headline: 'Severe Thunderstorm Warning',
    description: 'Damaging winds possible',
    instruction: 'Move indoors',
    areaDesc: 'Central Oklahoma',
    effective: '2026-05-01T18:00:00Z',
    expires: '2026-05-01T19:00:00Z',
    senderName,
    geometry,
  };
}

describe('firstGeoPoint', () => {
  it('extracts coordinates from Point, Polygon, MultiPolygon, and LineString', () => {
    expect(firstGeoPoint({ type: 'Point', coordinates: [-97.5, 35.2] })).toEqual([-97.5, 35.2]);
    expect(
      firstGeoPoint({
        type: 'Polygon',
        coordinates: [
          [
            [-98.0, 35.0],
            [-97.0, 35.0],
            [-97.0, 36.0],
            [-98.0, 35.0],
          ],
        ],
      }),
    ).toEqual([-98.0, 35.0]);
    expect(
      firstGeoPoint({
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [139.7, 35.6],
              [140.0, 35.6],
              [140.0, 35.9],
              [139.7, 35.6],
            ],
          ],
        ],
      }),
    ).toEqual([139.7, 35.6]);
    expect(
      firstGeoPoint({
        type: 'LineString',
        coordinates: [
          [10.2, 50.1],
          [11.0, 50.5],
        ],
      }),
    ).toEqual([10.2, 50.1]);
  });

  it('returns null for GeometryCollection or empty coordinates', () => {
    expect(
      firstGeoPoint({
        type: 'GeometryCollection',
        geometries: [{ type: 'Point', coordinates: [0, 0] }],
      }),
    ).toBeNull();
    expect(firstGeoPoint({ type: 'Polygon', coordinates: [] })).toBeNull();
    expect(firstGeoPoint({ type: 'LineString', coordinates: [] })).toBeNull();
  });
});

describe('alertMatchesRegion', () => {
  it('matches every alert when regionId is global', () => {
    const tokyo = makeAlert({ type: 'Point', coordinates: [139.7, 35.6] });
    const empty = makeAlert({ type: 'Polygon', coordinates: [] });
    expect(alertMatchesRegion(tokyo, 'global')).toBe(true);
    expect(alertMatchesRegion(empty, 'global')).toBe(true);
  });

  it('falls back to north-america only when geometry has no point', () => {
    const empty = makeAlert({ type: 'Polygon', coordinates: [] });
    expect(alertMatchesRegion(empty, 'north-america')).toBe(true);
    expect(alertMatchesRegion(empty, 'europe')).toBe(false);
    expect(alertMatchesRegion(empty, 'us-conus')).toBe(false);
  });

  it('matches US CONUS, Alaska, Hawaii, and Caribbean bounds accurately', () => {
    const oklahoma = makeAlert({ type: 'Point', coordinates: [-97.5, 35.4] });
    const anchorage = makeAlert({ type: 'Point', coordinates: [-149.9, 61.2] });
    const honolulu = makeAlert({ type: 'Point', coordinates: [-157.8, 21.3] });
    const sanJuan = makeAlert({ type: 'Point', coordinates: [-66.1, 18.4] });

    expect(alertMatchesRegion(oklahoma, 'us-conus')).toBe(true);
    expect(alertMatchesRegion(oklahoma, 'north-america')).toBe(true);
    expect(alertMatchesRegion(oklahoma, 'europe')).toBe(false);

    expect(alertMatchesRegion(anchorage, 'alaska')).toBe(true);
    expect(alertMatchesRegion(anchorage, 'us-conus')).toBe(false);

    expect(alertMatchesRegion(honolulu, 'hawaii')).toBe(true);
    expect(alertMatchesRegion(honolulu, 'us-conus')).toBe(false);

    expect(alertMatchesRegion(sanJuan, 'caribbean')).toBe(true);
    expect(alertMatchesRegion(sanJuan, 'us-conus')).toBe(false);
  });

  it('matches Europe and Japan regional bounds', () => {
    const berlin = makeAlert({ type: 'Point', coordinates: [13.4, 52.5] }, 'DWD');
    const osaka = makeAlert({ type: 'Point', coordinates: [135.5, 34.7] }, 'JMA');

    expect(alertMatchesRegion(berlin, 'europe')).toBe(true);
    expect(alertMatchesRegion(berlin, 'north-america')).toBe(false);
    expect(alertMatchesRegion(osaka, 'japan')).toBe(true);
    expect(alertMatchesRegion(osaka, 'europe')).toBe(false);
  });

  it('matches Canada by sender name (Canada / ECCC) or high-latitude bounds', () => {
    const torontoBySender = makeAlert(
      { type: 'Point', coordinates: [-79.38, 43.65] },
      'Environment Canada ECCC',
    );
    const edmontonByCoords = makeAlert(
      { type: 'Point', coordinates: [-113.49, 53.54] },
      'Weather Office',
    );
    const dallas = makeAlert({ type: 'Point', coordinates: [-96.8, 32.7] }, 'NWS Fort Worth');

    expect(alertMatchesRegion(torontoBySender, 'canada')).toBe(true);
    expect(alertMatchesRegion(edmontonByCoords, 'canada')).toBe(true);
    expect(alertMatchesRegion(dallas, 'canada')).toBe(false);
  });
});
