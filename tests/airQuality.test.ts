import { describe, expect, it } from 'vitest';
import {
  airQualityGridCoversViewport,
  buildAirQualityLabelsGeoJson,
  classifyUsAqi,
  classifyUvIndex,
  parseAirQualityGridResponse,
  parseSmokePlumesGeoJson,
  sampleAirQualityAt,
} from '../src/providers/airQuality';

describe('Air Quality & UV classifiers', () => {
  it('classifies US EPA AQI thresholds accurately', () => {
    expect(classifyUsAqi(24).label).toBe('Good');
    expect(classifyUsAqi(72).label).toBe('Moderate');
    expect(classifyUsAqi(125).label).toBe('Sensitive Groups');
    expect(classifyUsAqi(175).label).toBe('Unhealthy');
    expect(classifyUsAqi(240).label).toBe('Very Unhealthy');
    expect(classifyUsAqi(360).label).toBe('Hazardous');
  });

  it('classifies WMO UV index categories accurately', () => {
    expect(classifyUvIndex(1.5).label).toBe('Low');
    expect(classifyUvIndex(4.5).label).toBe('Moderate');
    expect(classifyUvIndex(6.8).label).toBe('High');
    expect(classifyUvIndex(9.2).label).toBe('Very High');
    expect(classifyUvIndex(11.4).label).toBe('Extreme');
  });
});

describe('Air Quality grid parsing, sampling & smoke plumes', () => {
  it('parses gridded Open-Meteo AQ payloads and bilinearly samples AQI & UV', () => {
    const items = [
      { hourly: { us_aqi: [20], pm2_5: [4.2], uv_index: [2.0] } },
      { hourly: { us_aqi: [60], pm2_5: [14.0], uv_index: [6.0] } },
      { hourly: { us_aqi: [40], pm2_5: [8.0], uv_index: [4.0] } },
      { hourly: { us_aqi: [80], pm2_5: [22.0], uv_index: [8.0] } },
    ];
    const grid = parseAirQualityGridResponse(
      items,
      { west: -120, south: 32, east: -116, north: 36, cols: 2, rows: 2 },
      1_700_000_000_000,
    );
    expect(grid.hasData).toBe(true);
    const mid = sampleAirQualityAt(grid, 34, -118, 0);
    expect(mid?.usAqi).toBeCloseTo(50, 1);
    expect(mid?.uvIndex).toBeCloseTo(5.0, 1);

    const aqiLabels = buildAirQualityLabelsGeoJson(grid, 'aqi', 0);
    expect(aqiLabels.features.length).toBeGreaterThan(0);
    expect(aqiLabels.features[0].properties?.label).toBe('AQI 20');

    expect(
      airQualityGridCoversViewport(
        grid,
        { west: -119.5, south: 32.5, east: -116.5, north: 35.5 },
        1_700_000_050_000,
      ),
    ).toBe(true);
  });

  it('filters NOAA NDGD smoke plumes to active timestamp and drops 0 - 3 noise', () => {
    const raw: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-120, 35],
                [-119, 35],
                [-119, 36],
                [-120, 36],
                [-120, 35],
              ],
            ],
          },
          properties: { smoke_classdesc: '0 - 3', todate: 1000 },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-120, 35],
                [-119, 35],
                [-119, 36],
                [-120, 36],
                [-120, 35],
              ],
            ],
          },
          properties: { smoke_classdesc: '25 - 63', todate: 1000 },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-120, 35],
                [-119, 35],
                [-119, 36],
                [-120, 36],
                [-120, 35],
              ],
            ],
          },
          properties: { smoke_classdesc: '63 - 158', todate: 2000 },
        },
      ],
    };

    const parsed = parseSmokePlumesGeoJson(raw);
    expect(parsed.features).toHaveLength(1);
    expect(parsed.features[0].properties?.tier).toBe(2);
    expect(parsed.features[0].properties?.color).toBe('#f97316');
  });
});
