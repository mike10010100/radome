import type * as maplibregl from 'maplibre-gl';
import type { ResolvedTheme } from '../types/radar';
import {
  ALERTS_FILL,
  AQI_LABELS_LAYER,
  AQI_LABELS_SOURCE,
  SMOKE_FILL,
  SMOKE_LINE,
  SMOKE_SOURCE,
} from './radarMapConstants';

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function findFirstSymbolId(map: maplibregl.Map, fallback?: string): string | undefined {
  const first = map.getStyle()?.layers?.find((l) => l.type === 'symbol');
  return first?.id ?? fallback;
}

function ensureAirQualityVectorLayers(map: maplibregl.Map, theme: ResolvedTheme): void {
  const beforeAlerts = map.getLayer(ALERTS_FILL) ? ALERTS_FILL : undefined;
  const beforeSymbol = findFirstSymbolId(map, beforeAlerts);
  const isDark = theme === 'dark';

  if (!map.getSource(SMOKE_SOURCE)) {
    map.addSource(SMOKE_SOURCE, { type: 'geojson', data: EMPTY_FC });
    map.addLayer(
      {
        id: SMOKE_FILL,
        type: 'fill',
        source: SMOKE_SOURCE,
        layout: { visibility: 'none' },
        paint: {
          'fill-color': ['coalesce', ['get', 'color'], '#f59e0b'],
          'fill-opacity': ['coalesce', ['get', 'opacity'], 0.24],
        },
      },
      beforeSymbol,
    );
    map.addLayer(
      {
        id: SMOKE_LINE,
        type: 'line',
        source: SMOKE_SOURCE,
        layout: { visibility: 'none' },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#f59e0b'],
          'line-width': 1.3,
          'line-opacity': 0.72,
          'line-dasharray': [3, 2],
        },
      },
      beforeSymbol,
    );
  }

  if (!map.getSource(AQI_LABELS_SOURCE)) {
    map.addSource(AQI_LABELS_SOURCE, { type: 'geojson', data: EMPTY_FC });
    map.addLayer(
      {
        id: AQI_LABELS_LAYER,
        type: 'symbol',
        source: AQI_LABELS_SOURCE,
        layout: {
          visibility: 'none',
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 7, 11.5],
          'text-allow-overlap': false,
          'text-padding': 44,
          'symbol-avoid-edges': true,
        },
        paint: {
          'text-color': isDark ? '#f8fafc' : '#0f172a',
          'text-halo-color': isDark ? 'rgba(6, 13, 26, 0.92)' : 'rgba(255, 255, 255, 0.96)',
          'text-halo-width': 2.2,
        },
      },
      beforeSymbol,
    );
  }
}

export function applySmokePlumesToMap(
  map: maplibregl.Map,
  geojson: GeoJSON.FeatureCollection | null,
  visible: boolean,
  theme: ResolvedTheme,
): void {
  if (visible) ensureAirQualityVectorLayers(map, theme);
  const hasData = Boolean(visible && geojson && geojson.features.length > 0);
  const src = map.getSource<maplibregl.GeoJSONSource>(SMOKE_SOURCE);
  if (src) void src.setData(hasData && geojson ? geojson : EMPTY_FC);
  const vis = hasData ? 'visible' : 'none';
  for (const id of [SMOKE_FILL, SMOKE_LINE]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

export function applyAirQualityLabelsToMap(
  map: maplibregl.Map,
  geojson: GeoJSON.FeatureCollection | null,
  visible: boolean,
  theme: ResolvedTheme,
): void {
  if (visible) ensureAirQualityVectorLayers(map, theme);
  const hasData = Boolean(visible && geojson && geojson.features.length > 0);
  const src = map.getSource<maplibregl.GeoJSONSource>(AQI_LABELS_SOURCE);
  if (src) void src.setData(hasData && geojson ? geojson : EMPTY_FC);
  if (map.getLayer(AQI_LABELS_LAYER)) {
    map.setLayoutProperty(AQI_LABELS_LAYER, 'visibility', hasData ? 'visible' : 'none');
  }
}
