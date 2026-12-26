import type * as maplibregl from 'maplibre-gl';
import type { ResolvedTheme, WeatherFrontsBundle } from '../types/radar';
import {
  ALERTS_FILL,
  FRONTS_CENTERS_BADGE,
  FRONTS_CENTERS_SOURCE,
  FRONTS_DASHED,
  FRONTS_LINE,
  FRONTS_SOURCE,
  FRONTS_SYMBOLS,
  METARS_DOT,
  METARS_LABEL,
  METARS_SOURCE,
  METARS_WIND,
} from './radarMapConstants';

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export const FRONT_COLD_IMG_DARK = 'baric-front-cold-dark';
export const FRONT_COLD_IMG_LIGHT = 'baric-front-cold-light';
export const FRONT_WARM_IMG_DARK = 'baric-front-warm-dark';
export const FRONT_WARM_IMG_LIGHT = 'baric-front-warm-light';
export const FRONT_STATIONARY_IMG_DARK = 'baric-front-stationary-dark';
export const FRONT_STATIONARY_IMG_LIGHT = 'baric-front-stationary-light';
export const FRONT_OCCLUDED_IMG_DARK = 'baric-front-occluded-dark';
export const FRONT_OCCLUDED_IMG_LIGHT = 'baric-front-occluded-light';
export const FRONT_DRYLINE_IMG_DARK = 'baric-front-dryline-dark';
export const FRONT_DRYLINE_IMG_LIGHT = 'baric-front-dryline-light';
export const METAR_WIND_IMG_DARK = 'baric-metar-wind-dark';
export const METAR_WIND_IMG_LIGHT = 'baric-metar-wind-light';

function createCanvas2d(width: number, height: number): CanvasRenderingContext2D | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height).getContext('2d') as CanvasRenderingContext2D | null;
  }
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c.getContext('2d');
}

function addCanvasSprite(
  map: maplibregl.Map,
  id: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): void {
  if (map.hasImage(id)) return;
  const ctx = createCanvas2d(width, height);
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  draw(ctx);
  map.addImage(id, ctx.getImageData(0, 0, width, height), { pixelRatio: 2 });
}

function drawColdFrontPip(ctx: CanvasRenderingContext2D, isDark: boolean): void {
  // 28x28 canvas, centerline y=14; crisp blue triangle pointing above centerline
  ctx.fillStyle = isDark ? '#38bdf8' : '#2563eb';
  ctx.strokeStyle = isDark ? 'rgba(6, 13, 26, 0.85)' : 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 2.0;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(7, 14);
  ctx.lineTo(14, 3);
  ctx.lineTo(21, 14);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

function drawWarmFrontPip(ctx: CanvasRenderingContext2D, isDark: boolean): void {
  // 28x28 canvas, centerline y=14; crisp red semicircle arching above centerline
  ctx.fillStyle = isDark ? '#f87171' : '#dc2626';
  ctx.strokeStyle = isDark ? 'rgba(6, 13, 26, 0.85)' : 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(14, 14, 7.2, Math.PI, 0, false);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

function drawStationaryFrontPip(ctx: CanvasRenderingContext2D, isDark: boolean): void {
  // 44x28 canvas, centerline y=14: blue triangle pointing down + red semicircle pointing up
  const halo = isDark ? 'rgba(6, 13, 26, 0.85)' : 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 2.0;
  ctx.lineJoin = 'round';

  // Left: red semicircle above centerline
  ctx.fillStyle = isDark ? '#f87171' : '#dc2626';
  ctx.strokeStyle = halo;
  ctx.beginPath();
  ctx.arc(13, 14, 6.4, Math.PI, 0, false);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();

  // Right: blue triangle below centerline
  ctx.fillStyle = isDark ? '#38bdf8' : '#2563eb';
  ctx.beginPath();
  ctx.moveTo(25, 14);
  ctx.lineTo(31, 24);
  ctx.lineTo(37, 14);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

function drawOccludedFrontPip(ctx: CanvasRenderingContext2D, isDark: boolean): void {
  // 44x28 canvas, centerline y=14: purple triangle + purple semicircle on same side (above)
  ctx.fillStyle = isDark ? '#c084fc' : '#9333ea';
  ctx.strokeStyle = isDark ? 'rgba(6, 13, 26, 0.85)' : 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 2.0;
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(6, 14);
  ctx.lineTo(12, 4);
  ctx.lineTo(18, 14);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();

  ctx.beginPath();
  ctx.arc(30, 14, 6.4, Math.PI, 0, false);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

function drawDrylinePip(ctx: CanvasRenderingContext2D, isDark: boolean): void {
  ctx.strokeStyle = isDark ? '#fb923c' : '#ea580c';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(14, 14, 6.2, Math.PI, 0, false);
  ctx.stroke();
}

function drawMetarWindPointer(ctx: CanvasRenderingContext2D, isDark: boolean): void {
  // 40x40 canvas pointing straight UP (0 deg = blowing north, rotated by windToDeg)
  const stroke = isDark ? 'rgba(226, 232, 240, 0.92)' : 'rgba(15, 23, 42, 0.88)';
  const halo = isDark ? 'rgba(6, 13, 26, 0.82)' : 'rgba(255, 255, 255, 0.92)';
  const drawPath = () => {
    ctx.beginPath();
    ctx.moveTo(20, 15);
    ctx.lineTo(20, 4);
    ctx.moveTo(15.5, 9.5);
    ctx.lineTo(20, 4);
    ctx.lineTo(24.5, 9.5);
    ctx.stroke();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = 4.6;
  drawPath();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.2;
  drawPath();
}

export function registerFrontAndMetarSprites(map: maplibregl.Map): void {
  addCanvasSprite(map, FRONT_COLD_IMG_DARK, 28, 28, (c) => drawColdFrontPip(c, true));
  addCanvasSprite(map, FRONT_COLD_IMG_LIGHT, 28, 28, (c) => drawColdFrontPip(c, false));
  addCanvasSprite(map, FRONT_WARM_IMG_DARK, 28, 28, (c) => drawWarmFrontPip(c, true));
  addCanvasSprite(map, FRONT_WARM_IMG_LIGHT, 28, 28, (c) => drawWarmFrontPip(c, false));
  addCanvasSprite(map, FRONT_STATIONARY_IMG_DARK, 44, 28, (c) => drawStationaryFrontPip(c, true));
  addCanvasSprite(map, FRONT_STATIONARY_IMG_LIGHT, 44, 28, (c) => drawStationaryFrontPip(c, false));
  addCanvasSprite(map, FRONT_OCCLUDED_IMG_DARK, 44, 28, (c) => drawOccludedFrontPip(c, true));
  addCanvasSprite(map, FRONT_OCCLUDED_IMG_LIGHT, 44, 28, (c) => drawOccludedFrontPip(c, false));
  addCanvasSprite(map, FRONT_DRYLINE_IMG_DARK, 28, 28, (c) => drawDrylinePip(c, true));
  addCanvasSprite(map, FRONT_DRYLINE_IMG_LIGHT, 28, 28, (c) => drawDrylinePip(c, false));
  addCanvasSprite(map, METAR_WIND_IMG_DARK, 40, 40, (c) => drawMetarWindPointer(c, true));
  addCanvasSprite(map, METAR_WIND_IMG_LIGHT, 40, 40, (c) => drawMetarWindPointer(c, false));
}

function getFrontsThemePalette(theme: ResolvedTheme) {
  if (theme === 'dark') {
    return {
      halo: 'rgba(6, 13, 26, 0.94)',
      cold: '#38bdf8',
      warm: '#f87171',
      occluded: '#c084fc',
      dryline: '#fb923c',
      stationary: '#60a5fa',
      trough: '#fbbf24',
      high: '#38bdf8',
      low: '#fb7185',
      coldImg: FRONT_COLD_IMG_DARK,
      warmImg: FRONT_WARM_IMG_DARK,
      stationaryImg: FRONT_STATIONARY_IMG_DARK,
      occludedImg: FRONT_OCCLUDED_IMG_DARK,
      drylineImg: FRONT_DRYLINE_IMG_DARK,
    };
  }
  return {
    halo: 'rgba(244, 247, 251, 0.96)',
    cold: '#2563eb',
    warm: '#dc2626',
    occluded: '#9333ea',
    dryline: '#ea580c',
    stationary: '#2563eb',
    trough: '#d97706',
    high: '#1d4ed8',
    low: '#dc2626',
    coldImg: FRONT_COLD_IMG_LIGHT,
    warmImg: FRONT_WARM_IMG_LIGHT,
    stationaryImg: FRONT_STATIONARY_IMG_LIGHT,
    occludedImg: FRONT_OCCLUDED_IMG_LIGHT,
    drylineImg: FRONT_DRYLINE_IMG_LIGHT,
  };
}

function ensureFrontsLayers(map: maplibregl.Map, theme: ResolvedTheme): void {
  registerFrontAndMetarSprites(map);
  const beforeId = map.getLayer(ALERTS_FILL) ? ALERTS_FILL : undefined;
  const p = getFrontsThemePalette(theme);

  if (!map.getSource(FRONTS_SOURCE)) {
    map.addSource(FRONTS_SOURCE, { type: 'geojson', data: EMPTY_FC });
    map.addLayer(
      {
        id: FRONTS_LINE,
        type: 'line',
        source: FRONTS_SOURCE,
        filter: ['in', ['get', 'frontKind'], ['literal', ['cold', 'warm', 'occluded', 'dryline']]],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'frontKind'],
            'cold',
            p.cold,
            'warm',
            p.warm,
            'occluded',
            p.occluded,
            p.dryline,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 2, 2.2, 7, 3.0],
          'line-opacity': 0.94,
        },
      },
      beforeId,
    );
    map.addLayer(
      {
        id: FRONTS_DASHED,
        type: 'line',
        source: FRONTS_SOURCE,
        filter: ['in', ['get', 'frontKind'], ['literal', ['stationary', 'trough']]],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 'frontKind'], 'stationary', p.stationary, p.trough],
          'line-width': ['interpolate', ['linear'], ['zoom'], 2, 2.0, 7, 2.8],
          'line-dasharray': [4, 2.5],
          'line-opacity': 0.92,
        },
      },
      beforeId,
    );
    map.addLayer(
      {
        id: FRONTS_SYMBOLS,
        type: 'symbol',
        source: FRONTS_SOURCE,
        filter: ['!=', ['get', 'frontKind'], 'trough'],
        layout: {
          visibility: 'none',
          'symbol-placement': 'line',
          'symbol-spacing': 44,
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-image': [
            'match',
            ['get', 'frontKind'],
            'cold',
            p.coldImg,
            'warm',
            p.warmImg,
            'stationary',
            p.stationaryImg,
            'occluded',
            p.occludedImg,
            p.drylineImg,
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.85, 6, 1.05],
        },
      },
      beforeId,
    );
  }

  if (!map.getSource(FRONTS_CENTERS_SOURCE)) {
    map.addSource(FRONTS_CENTERS_SOURCE, { type: 'geojson', data: EMPTY_FC });
    map.addLayer(
      {
        id: FRONTS_CENTERS_BADGE,
        type: 'symbol',
        source: FRONTS_CENTERS_SOURCE,
        layout: {
          visibility: 'none',
          'text-field': ['get', 'kind'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 22,
          'text-allow-overlap': false,
          'text-padding': 10,
        },
        paint: {
          'text-color': ['match', ['get', 'kind'], 'H', p.high, p.low],
          'text-halo-color': p.halo,
          'text-halo-width': 3.0,
        },
      },
      beforeId,
    );
  }
}

function ensureMetarsLayers(map: maplibregl.Map, theme: ResolvedTheme): void {
  if (map.getSource(METARS_SOURCE)) return;
  registerFrontAndMetarSprites(map);
  const beforeId = map.getLayer(ALERTS_FILL) ? ALERTS_FILL : undefined;
  const isDark = theme === 'dark';
  map.addSource(METARS_SOURCE, { type: 'geojson', data: EMPTY_FC });
  map.addLayer(
    {
      id: METARS_WIND,
      type: 'symbol',
      source: METARS_SOURCE,
      filter: ['==', ['get', 'hasWind'], 1],
      layout: {
        visibility: 'none',
        'icon-image': isDark ? METAR_WIND_IMG_DARK : METAR_WIND_IMG_LIGHT,
        'icon-rotate': ['get', 'windToDeg'],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 3, 0.72, 7, 0.95],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': 0.9 },
    },
    beforeId,
  );
  map.addLayer(
    {
      id: METARS_DOT,
      type: 'circle',
      source: METARS_SOURCE,
      layout: { visibility: 'none' },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 4.2, 7, 5.8, 10, 6.8],
        'circle-color': ['coalesce', ['get', 'color'], '#94a3b8'],
        'circle-stroke-color': isDark ? '#060d1a' : '#ffffff',
        'circle-stroke-width': 1.8,
      },
    },
    beforeId,
  );
  map.addLayer(
    {
      id: METARS_LABEL,
      type: 'symbol',
      source: METARS_SOURCE,
      layout: {
        visibility: 'none',
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 9.5, 7, 11, 10, 12],
        'text-offset': [0, 1.15],
        'text-anchor': 'top',
        'text-allow-overlap': false,
        'text-padding': 10,
        'symbol-sort-key': ['coalesce', ['get', 'priority'], 6],
      },
      paint: {
        'text-color': isDark ? '#f1f5f9' : '#0f172a',
        'text-halo-color': isDark ? 'rgba(6, 13, 26, 0.92)' : 'rgba(255, 255, 255, 0.95)',
        'text-halo-width': 2.0,
      },
    },
    beforeId,
  );
}

function syncGeoJsonLayerGroup(
  map: maplibregl.Map,
  sourceId: string,
  layerIds: string[],
  data: GeoJSON.FeatureCollection | null,
  visible: boolean,
): void {
  const hasData = Boolean(visible && data && data.features.length > 0);
  const src = map.getSource<maplibregl.GeoJSONSource>(sourceId);
  if (src) void src.setData(hasData && data ? data : EMPTY_FC);
  const vis = hasData ? 'visible' : 'none';
  for (const id of layerIds) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

export function applyFrontsToMap(
  map: maplibregl.Map,
  bundle: WeatherFrontsBundle | null,
  visible: boolean,
  showCenters: boolean,
  theme: ResolvedTheme,
): void {
  if (visible) ensureFrontsLayers(map, theme);
  syncGeoJsonLayerGroup(
    map,
    FRONTS_SOURCE,
    [FRONTS_LINE, FRONTS_DASHED, FRONTS_SYMBOLS],
    bundle?.frontsGeoJson ?? null,
    visible,
  );
  syncGeoJsonLayerGroup(
    map,
    FRONTS_CENTERS_SOURCE,
    [FRONTS_CENTERS_BADGE],
    bundle?.centersGeoJson ?? null,
    visible && showCenters,
  );
}

export function applyMetarsToMap(
  map: maplibregl.Map,
  geoJson: GeoJSON.FeatureCollection | null,
  visible: boolean,
  theme: ResolvedTheme,
): void {
  if (visible) ensureMetarsLayers(map, theme);
  syncGeoJsonLayerGroup(
    map,
    METARS_SOURCE,
    [METARS_WIND, METARS_DOT, METARS_LABEL],
    geoJson,
    visible,
  );
}
