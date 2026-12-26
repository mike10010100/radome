import { describe, expect, it } from 'vitest';
import {
  buildMetarsGeoJson,
  classifyFrontKind,
  flightCategoryColor,
  metarCacheCoversViewport,
  padMetarViewport,
  parseAwcMetarFeature,
  parseAwcMetarsCollection,
  parseWpcFrontsResponses,
} from '../src/providers/frontsAndMetars';
import { IMPERIAL_UNIT_PREFS, METRIC_UNIT_PREFS } from '../src/utils/units';

describe('WPC Fronts parser', () => {
  it('classifies all standard meteorological front types', () => {
    expect(classifyFrontKind('Cold Front Valid')).toBe('cold');
    expect(classifyFrontKind('Warm Front Valid')).toBe('warm');
    expect(classifyFrontKind('Stationary Front Valid')).toBe('stationary');
    expect(classifyFrontKind('Occluded Front Valid')).toBe('occluded');
    expect(classifyFrontKind('Trough Valid')).toBe('trough');
    expect(classifyFrontKind('Dryline')).toBe('dryline');
    expect(classifyFrontKind('Unknown Line')).toBeNull();
  });

  it('normalizes WPC fronts and High/Low centers GeoJSON cleanly', () => {
    const frontsRaw: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [-100, 40],
              [-95, 38],
            ],
          },
          properties: {
            feat: 'Cold Front Valid',
            popupconte: 'Cold Front Valid: Sat Dec 26 2026',
          },
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-90, 35] },
          properties: { feat: 'Cold Front Valid' },
        },
      ],
    };
    const centersRaw: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-107, 40] },
          properties: { feat: 'High Valid', popupconte: 'High Valid: Sat Dec 26 2026' },
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-82, 43] },
          properties: { feat: 'Low Valid', popupconte: 'Low Valid: Sat Dec 26 2026' },
        },
      ],
    };

    const bundle = parseWpcFrontsResponses(frontsRaw, centersRaw, 1_700_000_000_000);
    expect(bundle.frontsGeoJson.features).toHaveLength(1);
    expect(bundle.frontsGeoJson.features[0].properties?.frontKind).toBe('cold');
    expect(bundle.validLabel).toBe('Sat Dec 26 2026');
    expect(bundle.centersGeoJson.features).toHaveLength(2);
    expect(bundle.centersGeoJson.features[0].properties?.kind).toBe('H');
    expect(bundle.centersGeoJson.features[1].properties?.kind).toBe('L');
  });
});

describe('AWC Global METAR parser & viewport cache', () => {
  it('parses MultiPoint AWC METAR features and deduplicates by station_id', () => {
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'MultiPoint', coordinates: [[-118.3866, 33.9382]] },
          properties: {
            station_id: 'KLAX',
            raw_text: 'METAR KLAX 262153Z 26009KT 10SM FEW038 22/03 A3020',
            observation_time: 1_798_321_980_000,
            temp_c: 21.7,
            dewpoint_c: 2.8,
            winddir: 260,
            wind_speed_kt: 9,
            wind_gust_kt: null,
            visibility_statute_mi: '10+',
            altim_in_hg: 30.2,
            sea_level_pressure_mb: 1022.5,
            sky_cover: 'FEW',
            flight_category: 'VFR',
            ceiling_ft: 3800,
            elevation_m: 30,
            priority: 1,
          },
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-118.3866, 33.9382] },
          properties: { station_id: 'KLAX', flight_category: 'IFR' },
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-0.4543, 51.47] },
          properties: {
            station_id: 'EGLL',
            temp_c: 8.0,
            winddir: 90,
            wind_speed_kt: 14,
            flight_category: 'MVFR',
            priority: 1,
          },
        },
      ],
    };

    const obs = parseAwcMetarsCollection(fc);
    expect(obs).toHaveLength(2);
    expect(obs[0].id).toBe('KLAX');
    expect(obs[0].lat).toBeCloseTo(33.9382, 3);
    expect(obs[0].flightCategory).toBe('VFR');
    expect(obs[1].id).toBe('EGLL');
    expect(flightCategoryColor(obs[1].flightCategory)).toBe('#38bdf8');

    const imperial = buildMetarsGeoJson(obs, IMPERIAL_UNIT_PREFS);
    expect(imperial.features[0].properties?.label).toBe('71° KLAX');
    expect(imperial.features[0].properties?.windToDeg).toBe(80);
    const metric = buildMetarsGeoJson(obs, METRIC_UNIT_PREFS);
    expect(metric.features[1].properties?.label).toBe('8° EGLL');
  });

  it('rejects malformed METAR features without station_id or coordinates', () => {
    const bad: GeoJSON.Feature = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-118, 34] },
      properties: { temp_c: 20 },
    };
    expect(parseAwcMetarFeature(bad)).toBeNull();
  });

  it('refines cached METARs on deep zoom-in and invalidates outside viewport', () => {
    const baseBounds = { west: -125, south: 25, east: -105, north: 45 };
    const padded = padMetarViewport(baseBounds);
    const entry = {
      bounds: padded,
      zoom: 5,
      observations: [],
      fetchedAtMs: 100_000,
    };
    expect(
      metarCacheCoversViewport(
        entry,
        { west: -120, south: 32, east: -115, north: 36 },
        5.5,
        110_000,
      ),
    ).toBe(true);
    // Zooming in >= 1.4 levels triggers denser regional METAR fetch
    expect(
      metarCacheCoversViewport(
        entry,
        { west: -119, south: 33, east: -117, north: 35 },
        7.0,
        110_000,
      ),
    ).toBe(false);
    // Panning outside padded bounds triggers fetch
    expect(
      metarCacheCoversViewport(entry, { west: -80, south: 38, east: -70, north: 44 }, 5.0, 110_000),
    ).toBe(false);
  });
});
