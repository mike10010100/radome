import * as maplibregl from 'maplibre-gl';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { BasemapStyle, ResolvedTheme } from '../types/radar';
import { buildSkySpecification } from './terrain3d';

const STYLE_URLS: Record<ResolvedTheme, string> = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
};

const EOX_S2_CLOUDLESS_URL =
  'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg';
const NASA_BLACK_MARBLE_URL =
  'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png';
const USGS_IMAGERY_BASE =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile';

export interface BasemapSpec {
  id: BasemapStyle;
  label: string;
  shortLabel: string;
  description: string;
}

export const BASEMAP_ORDER: BasemapStyle[] = ['vector', 'satellite', 'night', 'earth'];

export const BASEMAP_SPECS: Record<BasemapStyle, BasemapSpec> = {
  vector: {
    id: 'vector',
    label: 'Vector (Auto)',
    shortLabel: 'Vector',
    description: 'High-contrast OpenFreeMap vector map calibrated for radar legibility',
  },
  satellite: {
    id: 'satellite',
    label: 'Hybrid Satellite',
    shortLabel: 'Satellite',
    description:
      'EOX Sentinel-2 global cloudless aerials + USGS high-res US imagery with crisp labels',
  },
  night: {
    id: 'night',
    label: 'Earth at Night',
    shortLabel: 'Night',
    description:
      'NASA VIIRS Black Marble city lights from space blended with moonlit terrain & labels',
  },
  earth: {
    id: 'earth',
    label: 'Live Daily Earth',
    shortLabel: 'Live Earth',
    description: 'Daily NASA VIIRS NOAA-20 true-color Earth (real snowpack, sea ice, dust & smoke)',
  },
};

const styleCache = new Map<string, StyleSpecification>();
const inflightStyle = new Map<string, Promise<StyleSpecification>>();
const STYLE_FETCH_TIMEOUT_MS = 15_000;
const USGS_FETCH_TIMEOUT_MS = 12_000;

let usgsProtocolRegistered = false;
let emptyBitmapData: ImageData | null = null;
let usgsCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
const USGS_PX = 256;

function fetchWithTimeout(url: string, timeoutMs: number, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const outer = init?.signal;
  const onOuterAbort = () => controller.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) {
      controller.abort(outer.reason);
    } else {
      outer.addEventListener('abort', onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(
    () => controller.abort(new DOMException('Fetch timeout', 'TimeoutError')),
    timeoutMs,
  );
  return fetch(url, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  });
}

function createTransparentBitmap(): Promise<ImageBitmap> {
  if (!emptyBitmapData) {
    emptyBitmapData = new ImageData(1, 1);
  }
  return createImageBitmap(emptyBitmapData);
}

function getUsgsCtx(): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null {
  if (usgsCtx) return usgsCtx;
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(USGS_PX, USGS_PX);
    usgsCtx = canvas.getContext('2d', { willReadFrequently: true });
  } else {
    const c = document.createElement('canvas');
    c.width = USGS_PX;
    c.height = USGS_PX;
    usgsCtx = c.getContext('2d', { willReadFrequently: true });
  }
  return usgsCtx;
}

function isUsgsNoDataWhite(data: Uint8ClampedArray, pIdx: number): boolean {
  const o = pIdx * 4;
  return data[o] >= 250 && data[o + 1] >= 250 && data[o + 2] >= 250 && data[o + 3] >= 240;
}

function collectEdgeRunSeeds(
  data: Uint8ClampedArray,
  start: number,
  step: number,
  seeds: number[],
): void {
  let runStart = -1;
  for (let i = 0; i <= USGS_PX; i++) {
    if (i < USGS_PX && isUsgsNoDataWhite(data, start + i * step)) {
      if (runStart === -1) runStart = i;
      continue;
    }
    if (runStart !== -1 && i - runStart >= 6) {
      for (let k = runStart; k < i; k++) seeds.push(start + k * step);
    }
    runStart = -1;
  }
}

function collectUsgsEdgeSeeds(data: Uint8ClampedArray): number[] {
  const seeds: number[] = [];
  collectEdgeRunSeeds(data, 0, 1, seeds); // top
  collectEdgeRunSeeds(data, (USGS_PX - 1) * USGS_PX, 1, seeds); // bottom
  collectEdgeRunSeeds(data, 0, USGS_PX, seeds); // left
  collectEdgeRunSeeds(data, USGS_PX - 1, USGS_PX, seeds); // right
  return seeds;
}

function isFloodFillWhitePixel(data: Uint8ClampedArray, nIdx: number): boolean {
  const no = nIdx * 4;
  // Allow subtle JPEG compression ringing (246..255) only when connected to a pure-white border
  return data[no] >= 246 && data[no + 1] >= 246 && data[no + 2] >= 246 && data[no + 3] >= 16;
}

function pushUsgsWhiteNeighbor(
  data: Uint8ClampedArray,
  visited: Uint8Array,
  queue: Int32Array,
  tail: number,
  nIdx: number,
): number {
  if (visited[nIdx] || !isFloodFillWhitePixel(data, nIdx)) return tail;
  visited[nIdx] = 1;
  queue[tail] = nIdx;
  return tail + 1;
}

function floodClearUsgsExterior(
  data: Uint8ClampedArray,
  seeds: number[],
  visited: Uint8Array,
): number {
  const queue = new Int32Array(USGS_PX * USGS_PX);
  let head = 0;
  let tail = 0;

  for (const s of seeds) {
    if (!visited[s]) {
      visited[s] = 1;
      queue[tail++] = s;
    }
  }

  let cleared = 0;
  while (head < tail) {
    const cur = queue[head++];
    data[cur * 4 + 3] = 0;
    cleared++;

    const cx = cur % USGS_PX;
    const cy = (cur - cx) / USGS_PX;
    if (cx > 0) tail = pushUsgsWhiteNeighbor(data, visited, queue, tail, cur - 1);
    if (cx + 1 < USGS_PX) tail = pushUsgsWhiteNeighbor(data, visited, queue, tail, cur + 1);
    if (cy > 0) tail = pushUsgsWhiteNeighbor(data, visited, queue, tail, cur - USGS_PX);
    if (cy + 1 < USGS_PX) tail = pushUsgsWhiteNeighbor(data, visited, queue, tail, cur + USGS_PX);
  }

  return cleared;
}

function featherUsgsSeamFringe(data: Uint8ClampedArray, visited: Uint8Array): void {
  for (let y = 1; y < USGS_PX - 1; y++) {
    for (let x = 1; x < USGS_PX - 1; x++) {
      const idx = y * USGS_PX + x;
      if (visited[idx]) continue;
      const touchesCleared =
        visited[idx - 1] || visited[idx + 1] || visited[idx - USGS_PX] || visited[idx + USGS_PX];
      if (!touchesCleared) continue;
      const o = idx * 4;
      if (data[o] >= 210 && data[o + 1] >= 210 && data[o + 2] >= 210) {
        data[o + 3] = 0;
      }
    }
  }
}

/**
 * Strips solid-white (#FFFFFF) exterior no-data cutouts from USGS National Map tiles
 * (both full exterior tiles outside the US AND partial border-straddling tiles like
 * Niagara/Toronto, Detroit/Windsor, or El Paso/Juarez) using an edge-seeded flood fill
 * so real white buildings/snow inside the US remain 100% untouched while EOX Sentinel-2
 * seamlessly fills Canada, Mexico, and offshore water!
 */
export function stripUsgsWhiteBorder(data: Uint8ClampedArray): {
  modified: boolean;
  anyOpaque: boolean;
} {
  const seeds = collectUsgsEdgeSeeds(data);
  if (seeds.length === 0) {
    return { modified: false, anyOpaque: true };
  }

  const visited = new Uint8Array(USGS_PX * USGS_PX);
  const cleared = floodClearUsgsExterior(data, seeds, visited);

  if (cleared > 0 && cleared < USGS_PX * USGS_PX) {
    featherUsgsSeamFringe(data, visited);
  }

  return { modified: true, anyOpaque: cleared < USGS_PX * USGS_PX - 16 };
}

async function fetchAndDecodeUsgsTile(
  z: string,
  x: string,
  y: string,
  signal: AbortSignal,
): Promise<ImageBitmap> {
  // ArcGIS MapServer tile order is /{z}/{y}/{x}
  const url = `${USGS_IMAGERY_BASE}/${z}/${y}/${x}`;
  let bmp: ImageBitmap | null = null;
  try {
    const res = await fetchWithTimeout(url, USGS_FETCH_TIMEOUT_MS, { mode: 'cors', signal });
    if (!res.ok) return await createTransparentBitmap();
    const blob = await res.blob();
    if (signal.aborted || blob.size < 200) {
      return await createTransparentBitmap();
    }

    bmp = await createImageBitmap(blob);
    const ctx = getUsgsCtx();
    if (!ctx) {
      const out = bmp;
      bmp = null;
      return out;
    }

    ctx.clearRect(0, 0, USGS_PX, USGS_PX);
    ctx.drawImage(bmp, 0, 0, USGS_PX, USGS_PX);
    const imgData = ctx.getImageData(0, 0, USGS_PX, USGS_PX);
    const { modified, anyOpaque } = stripUsgsWhiteBorder(imgData.data);
    if (!modified) {
      const out = bmp;
      bmp = null;
      return out;
    }
    bmp.close();
    bmp = null;
    if (!anyOpaque) {
      return await createTransparentBitmap();
    }
    return await createImageBitmap(imgData);
  } catch {
    return await createTransparentBitmap();
  } finally {
    bmp?.close();
  }
}

/**
 * Registers the `baric-usgs://` MapLibre protocol for USGS National Map public-domain US aerials.
 * Silently turns out-of-country solid-white placeholder tiles AND partial border white cutouts
 * (e.g. Niagara/Toronto, Detroit/Windsor, coastline edges) into pure transparency so global
 * EOX Sentinel-2 shines through seamlessly with zero white seams or console errors.
 */
export function registerBaricUsgsProtocol(): void {
  if (usgsProtocolRegistered) return;
  usgsProtocolRegistered = true;

  maplibregl.addProtocol(
    'baric-usgs',
    async (params, abortController): Promise<{ data: ImageBitmap }> => {
      const match = /^baric-usgs:\/\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
      if (!match) return { data: await createTransparentBitmap() };
      return {
        data: await fetchAndDecodeUsgsTile(match[1], match[2], match[3], abortController.signal),
      };
    },
  );
}

/**
 * Returns the latest UTC date (`YYYY-MM-DD`, ~28 hours ago) guaranteed to have a complete
 * global daylight swath mosaic from NASA GIBS VIIRS NOAA-20 with zero missing orbital gaps.
 */
function getLatestCompleteViirsDateUtc(): string {
  const d = new Date(Date.now() - 28 * 3600 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Fetches OpenFreeMap vector styles and carefully re-grades land, water, coastlines,
 * borders, highways, typography, or injects hybrid satellite / Black Marble / daily VIIRS
 * raster layers underneath borders & labels.
 */
export async function loadBasemapStyle(
  theme: ResolvedTheme,
  basemap: BasemapStyle = 'vector',
): Promise<StyleSpecification> {
  const viirsDate = basemap === 'earth' ? getLatestCompleteViirsDateUtc() : '';
  const cacheKey =
    basemap === 'vector'
      ? `${theme}:vector`
      : basemap === 'earth'
        ? `sat:earth:${viirsDate}`
        : `sat:${basemap}`;
  const cached = styleCache.get(cacheKey);
  if (cached) return structuredClone(cached);

  let promise = inflightStyle.get(cacheKey);
  if (!promise) {
    const work =
      basemap === 'vector'
        ? fetchAndGradeVectorStyle(theme, cacheKey)
        : fetchAndBuildSatelliteHybridStyle(basemap, cacheKey, viirsDate);
    promise = work.finally(() => {
      inflightStyle.delete(cacheKey);
    });
    inflightStyle.set(cacheKey, promise);
  }
  const graded = await promise;
  return structuredClone(graded);
}

interface WaterSourceMeta {
  source: string;
  sourceLayer: string;
}

function readWaterLayerMeta(layer: LayerSpecification): WaterSourceMeta {
  return {
    source: 'source' in layer && typeof layer.source === 'string' ? layer.source : 'openmaptiles',
    sourceLayer:
      'source-layer' in layer && typeof layer['source-layer'] === 'string'
        ? layer['source-layer']
        : 'water',
  };
}

function resolveWaterSource(layers: LayerSpecification[] | undefined): WaterSourceMeta {
  for (const l of layers ?? []) {
    if (l.id.toLowerCase() === 'water' && l.type === 'fill') {
      return readWaterLayerMeta(l);
    }
  }
  return { source: 'openmaptiles', sourceLayer: 'water' };
}

function createCoastlineLayer(meta: WaterSourceMeta, lineColor: string): LayerSpecification {
  return {
    id: 'baric-coastline',
    type: 'line',
    source: meta.source,
    'source-layer': meta.sourceLayer,
    minzoom: 4,
    paint: {
      'line-color': lineColor,
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.85, 6, 1.05, 11, 1.4],
    },
  };
}

function gradeDarkFillPaint(paint: Record<string, unknown>, id: string): void {
  if (id === 'water') {
    paint['fill-color'] = '#060d1a';
    paint['fill-antialias'] = true;
    return;
  }
  if (id.includes('landcover_wood') || id.includes('landuse_park')) {
    paint['fill-color'] = '#1c293c';
    return;
  }
  if (id.includes('landuse_residential')) {
    paint['fill-color'] = '#1f2c40';
    return;
  }
  if (id.includes('landcover_ice') || id.includes('landcover_glacier')) {
    paint['fill-color'] = '#202d42';
    return;
  }
  if (id === 'building') {
    paint['fill-color'] = '#1e2a3d';
    paint['fill-outline-color'] = '#27364f';
  }
}

const DARK_LINE_RULES: ReadonlyArray<[string, string]> = [
  ['waterway', '#0a162b'],
  ['boundary_country', 'rgba(196, 218, 245, 0.56)'],
  ['boundary', 'rgba(148, 178, 216, 0.36)'],
  ['highway_motorway_casing', 'rgba(110, 142, 184, 0.48)'],
  ['highway_motorway_inner', 'rgba(148, 180, 218, 0.34)'],
  ['highway_major', 'rgba(92, 120, 158, 0.36)'],
  ['highway_minor', 'rgba(72, 95, 128, 0.28)'],
];

function gradeDarkLinePaint(paint: Record<string, unknown>, id: string): void {
  for (const [needle, color] of DARK_LINE_RULES) {
    if (id.includes(needle)) {
      paint['line-color'] = color;
      return;
    }
  }
}

function gradeDarkSymbolLayer(
  layer: LayerSpecification,
  paint: Record<string, unknown>,
  id: string,
): void {
  if (id.includes('water_name')) {
    paint['text-color'] = 'rgba(126, 178, 232, 0.62)';
    paint['text-halo-color'] = 'rgba(6, 13, 26, 0.9)';
    paint['text-halo-width'] = 1.2;
    return;
  }
  if (id === 'place_city_large' || id === 'place_city') {
    paint['text-color'] = '#dde8f6';
    paint['text-halo-color'] = 'rgba(7, 13, 25, 0.94)';
    paint['text-halo-width'] = 1.6;
    return;
  }
  if (id === 'place_state') {
    layer.minzoom = Math.max(layer.minzoom ?? 0, 4.5);
    paint['text-color'] = '#9ab1ce';
    paint['text-halo-color'] = 'rgba(7, 13, 25, 0.88)';
    paint['text-halo-width'] = 1.4;
    return;
  }
  if (id.startsWith('place_country')) {
    paint['text-color'] = '#9ab1ce';
    paint['text-halo-color'] = 'rgba(7, 13, 25, 0.88)';
    paint['text-halo-width'] = 1.4;
    return;
  }
  if (id.startsWith('place_')) {
    paint['text-color'] = '#b4c6dc';
    paint['text-halo-color'] = 'rgba(7, 13, 25, 0.9)';
    paint['text-halo-width'] = 1.3;
  }
}

function gradeDarkVectorLayer(
  layer: LayerSpecification,
  paint: Record<string, unknown>,
  id: string,
): void {
  if (layer.type === 'background') {
    paint['background-color'] = '#182233';
  } else if (layer.type === 'fill') {
    gradeDarkFillPaint(paint, id);
  } else if (layer.type === 'line') {
    gradeDarkLinePaint(paint, id);
  } else if (layer.type === 'symbol') {
    gradeDarkSymbolLayer(layer, paint, id);
  }
}

function gradeLightVectorLayer(
  layer: LayerSpecification,
  paint: Record<string, unknown>,
  id: string,
): void {
  if (layer.type === 'background') {
    paint['background-color'] = '#f4f7fb';
  } else if (id === 'water' && layer.type === 'fill') {
    paint['fill-color'] = '#c3daf2';
    paint['fill-antialias'] = true;
  } else if (id.includes('waterway') && layer.type === 'line') {
    paint['line-color'] = '#aecce9';
  } else if (id === 'place_state' && layer.type === 'symbol') {
    layer.minzoom = Math.max(layer.minzoom ?? 0, 4.5);
  } else if (id.includes('boundary_2') && layer.type === 'line') {
    paint['line-color'] = 'rgba(51, 65, 85, 0.45)';
  } else if (id.includes('boundary') && layer.type === 'line') {
    paint['line-color'] = 'rgba(71, 85, 105, 0.34)';
  }
}

function gradeVectorStyleLayers(layers: LayerSpecification[], theme: ResolvedTheme): void {
  let waterInsertIdx = -1;
  let waterMeta: WaterSourceMeta = { source: 'openmaptiles', sourceLayer: 'water' };

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const id = layer.id.toLowerCase();
    const paint = (layer.paint ?? {}) as Record<string, unknown>;

    if (id === 'water' && layer.type === 'fill') {
      waterInsertIdx = i + 1;
      waterMeta = readWaterLayerMeta(layer);
    }

    if (theme === 'dark') {
      gradeDarkVectorLayer(layer, paint, id);
    } else {
      gradeLightVectorLayer(layer, paint, id);
    }

    if (layer.paint) {
      layer.paint = paint;
    }
  }

  if (waterInsertIdx !== -1) {
    const lineColor = theme === 'dark' ? 'rgba(130, 178, 232, 0.36)' : 'rgba(64, 112, 166, 0.34)';
    layers.splice(waterInsertIdx, 0, createCoastlineLayer(waterMeta, lineColor));
  }
}

async function fetchAndGradeVectorStyle(
  theme: ResolvedTheme,
  cacheKey: string,
): Promise<StyleSpecification> {
  const res = await fetchWithTimeout(STYLE_URLS[theme], STYLE_FETCH_TIMEOUT_MS);
  if (!res.ok) {
    throw new Error(`OpenFreeMap style HTTP ${res.status}`);
  }
  const style = (await res.json()) as StyleSpecification;

  if (Array.isArray(style.layers)) {
    gradeVectorStyleLayers(style.layers, theme);
  }

  style.sky = buildSkySpecification(theme);
  styleCache.set(cacheKey, style);
  return style;
}

function buildSatelliteHybridSources(
  existingSources: StyleSpecification['sources'] | undefined,
  basemap: Exclude<BasemapStyle, 'vector'>,
  viirsDate: string,
): StyleSpecification['sources'] {
  const sources = (existingSources ?? {}) as Record<string, unknown>;
  sources['baric-sat-eox'] = {
    type: 'raster',
    tiles: [EOX_S2_CLOUDLESS_URL],
    tileSize: 256,
    maxzoom: 13,
    attribution: 'Sentinel-2 cloudless by EOX IT Services GmbH (Copernicus Sentinel data)',
  };
  sources['baric-sat-usgs'] = {
    type: 'raster',
    tiles: ['baric-usgs://{z}/{x}/{y}'],
    tileSize: 256,
    minzoom: 9,
    maxzoom: 15,
    bounds: [-179.9, 17.5, -64.5, 72.0],
    attribution: 'USGS National Map',
  };
  if (basemap === 'night') {
    sources['baric-sat-blackmarble'] = {
      type: 'raster',
      tiles: [NASA_BLACK_MARBLE_URL],
      tileSize: 256,
      maxzoom: 8,
      attribution: 'NASA Earth Observatory / VIIRS Black Marble',
    };
  } else if (basemap === 'earth') {
    sources['baric-sat-viirs'] = {
      type: 'raster',
      tiles: [
        `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${viirsDate}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
      ],
      tileSize: 256,
      maxzoom: 9,
      attribution: `NASA GIBS VIIRS NOAA-20 (${viirsDate})`,
    };
  }
  return sources as StyleSpecification['sources'];
}

function buildSatelliteHybridBaseLayers(
  basemap: Exclude<BasemapStyle, 'vector'>,
  waterMeta: WaterSourceMeta,
): LayerSpecification[] {
  const isNight = basemap === 'night';
  const isEarth = basemap === 'earth';

  const baseLayers: LayerSpecification[] = [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': isNight ? '#030814' : '#050c18' },
    },
    // Global EOX Sentinel-2 Cloudless foundation (full daylight in Satellite, moonlit in Night, high-zoom base in Live Earth)
    {
      id: 'baric-basemap-eox',
      type: 'raster',
      source: 'baric-sat-eox',
      paint: isNight
        ? {
            'raster-brightness-max': 0.32,
            'raster-saturation': -0.36,
            'raster-contrast': 0.14,
            'raster-fade-duration': 180,
          }
        : {
            'raster-brightness-max': 0.92,
            'raster-saturation': -0.06,
            'raster-contrast': 0.08,
            'raster-fade-duration': 180,
          },
    },
  ];

  // Daily NASA GIBS VIIRS NOAA-20 True Color (real snowpack, smoke, dust, sea ice; dissolves into Sentinel-2/USGS past z9)
  if (isEarth) {
    baseLayers.push({
      id: 'baric-basemap-viirs',
      type: 'raster',
      source: 'baric-sat-viirs',
      paint: {
        'raster-opacity': ['interpolate', ['linear'], ['zoom'], 2, 0.98, 8.6, 0.96, 10.2, 0],
        'raster-brightness-max': 0.94,
        'raster-contrast': 0.06,
        'raster-fade-duration': 200,
      },
    });
  }

  // USGS High-Res US Aerials seamlessly crossfade in at city/valley zooms (z9 -> z10.5)
  baseLayers.push({
    id: 'baric-basemap-usgs',
    type: 'raster',
    source: 'baric-sat-usgs',
    minzoom: 9,
    paint: isNight
      ? {
          'raster-opacity': ['interpolate', ['linear'], ['zoom'], 9.4, 0, 11, 0.88],
          'raster-brightness-max': 0.36,
          'raster-saturation': -0.34,
          'raster-contrast': 0.14,
          'raster-fade-duration': 180,
        }
      : {
          'raster-opacity': ['interpolate', ['linear'], ['zoom'], 9.2, 0, 10.4, 1],
          'raster-brightness-max': 0.94,
          'raster-contrast': 0.06,
          'raster-fade-duration': 180,
        },
  });

  // NASA VIIRS Black Marble real city lights from space (sits over moonlit terrain, eases gently at street zoom)
  if (isNight) {
    baseLayers.push({
      id: 'baric-basemap-blackmarble',
      type: 'raster',
      source: 'baric-sat-blackmarble',
      paint: {
        'raster-opacity': [
          'interpolate',
          ['linear'],
          ['zoom'],
          2,
          0.98,
          8.4,
          0.94,
          10.8,
          0.54,
          13,
          0.26,
        ],
        'raster-contrast': 0.18,
        'raster-saturation': 0.16,
        'raster-fade-duration': 180,
      },
    });
  }

  // Subtle vector coastline keeps shorelines unmistakable even on dark coasts / Black Marble
  baseLayers.push({
    id: 'baric-coastline',
    type: 'line',
    source: waterMeta.source,
    'source-layer': waterMeta.sourceLayer,
    minzoom: 4,
    paint: {
      'line-color': isNight ? 'rgba(116, 186, 255, 0.44)' : 'rgba(176, 222, 255, 0.32)',
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.8, 6, 1.0, 11, 1.3],
    },
  });

  return baseLayers;
}

const HYBRID_EXCLUDED_ID_TERMS = [
  'waterway',
  'aeroway',
  'road_pier',
  'highway_path',
  'railway',
  'road_oneway',
] as const;

function shouldExcludeHybridOverlayLayer(rawLayer: LayerSpecification, id: string): boolean {
  if (rawLayer.type === 'background' || rawLayer.type === 'fill') return true;
  return HYBRID_EXCLUDED_ID_TERMS.some((term) => id.includes(term));
}

function gradeHybridLinePaint(paint: Record<string, unknown>, id: string, isNight: boolean): void {
  const rules: ReadonlyArray<[string, string]> = [
    ['boundary_country', isNight ? 'rgba(206, 228, 255, 0.62)' : 'rgba(240, 248, 255, 0.72)'],
    ['boundary', isNight ? 'rgba(164, 198, 238, 0.42)' : 'rgba(226, 238, 252, 0.5)'],
    ['highway_motorway_casing', 'rgba(6, 12, 24, 0.62)'],
    ['highway_motorway_inner', isNight ? 'rgba(182, 210, 246, 0.42)' : 'rgba(248, 236, 194, 0.58)'],
    ['highway_motorway_subtle', 'rgba(224, 236, 250, 0.34)'],
    ['highway_major_casing', 'rgba(6, 12, 24, 0.5)'],
    ['highway_major', isNight ? 'rgba(154, 186, 224, 0.34)' : 'rgba(232, 240, 250, 0.44)'],
    ['highway_minor', 'rgba(206, 220, 238, 0.24)'],
  ];
  for (const [needle, color] of rules) {
    if (id.includes(needle)) {
      paint['line-color'] = color;
      return;
    }
  }
}

function gradeHybridSymbolLayer(
  layer: LayerSpecification,
  paint: Record<string, unknown>,
  id: string,
): void {
  if (id.includes('water_name')) {
    paint['text-color'] = 'rgba(162, 212, 255, 0.78)';
    paint['text-halo-color'] = 'rgba(4, 10, 22, 0.94)';
    paint['text-halo-width'] = 1.5;
    return;
  }
  if (id === 'place_city_large' || id === 'place_city') {
    paint['text-color'] = '#f8fbff';
    paint['text-halo-color'] = 'rgba(4, 9, 20, 0.96)';
    paint['text-halo-width'] = 1.9;
    return;
  }
  if (id === 'place_state') {
    layer.minzoom = Math.max(layer.minzoom ?? 0, 4.5);
    paint['text-color'] = '#dce9f9';
    paint['text-halo-color'] = 'rgba(4, 9, 20, 0.92)';
    paint['text-halo-width'] = 1.7;
    return;
  }
  if (id.startsWith('place_country')) {
    paint['text-color'] = '#dce9f9';
    paint['text-halo-color'] = 'rgba(4, 9, 20, 0.92)';
    paint['text-halo-width'] = 1.7;
    return;
  }
  paint['text-color'] = '#e6f0fc';
  paint['text-halo-color'] = 'rgba(4, 9, 20, 0.94)';
  paint['text-halo-width'] = 1.6;
}

function gradeHybridOverlayLayer(
  rawLayer: LayerSpecification,
  isNight: boolean,
): LayerSpecification {
  const id = rawLayer.id.toLowerCase();
  const layer = structuredClone(rawLayer);
  const paint = (layer.paint ?? {}) as Record<string, unknown>;

  if (layer.type === 'line') {
    gradeHybridLinePaint(paint, id, isNight);
  } else if (layer.type === 'symbol') {
    gradeHybridSymbolLayer(layer, paint, id);
  }

  if (layer.paint) {
    layer.paint = paint;
  }
  return layer;
}

/**
 * Builds Baric's Hybrid Satellite, Earth at Night (NASA Black Marble), and Live Daily Earth
 * (NASA VIIRS NOAA-20) styles by stripping opaque vector land/water polygons from OpenFreeMap
 * and injecting photographic Earth raster sources strictly beneath radar, roads, borders & labels.
 */
async function fetchAndBuildSatelliteHybridStyle(
  basemap: Exclude<BasemapStyle, 'vector'>,
  cacheKey: string,
  viirsDate: string,
): Promise<StyleSpecification> {
  const res = await fetchWithTimeout(STYLE_URLS.dark, STYLE_FETCH_TIMEOUT_MS);
  if (!res.ok) {
    throw new Error(`OpenFreeMap style HTTP ${res.status}`);
  }
  const style = (await res.json()) as StyleSpecification;
  const waterMeta = resolveWaterSource(style.layers);
  style.sources = buildSatelliteHybridSources(style.sources, basemap, viirsDate);

  const isNight = basemap === 'night';
  const baseLayers = buildSatelliteHybridBaseLayers(basemap, waterMeta);
  const overlayLayers: LayerSpecification[] = [];
  for (const rawLayer of style.layers ?? []) {
    if (!shouldExcludeHybridOverlayLayer(rawLayer, rawLayer.id.toLowerCase())) {
      overlayLayers.push(gradeHybridOverlayLayer(rawLayer, isNight));
    }
  }

  style.layers = [...baseLayers, ...overlayLayers];
  style.sky = buildSkySpecification('dark');
  if (basemap === 'earth') {
    for (const k of styleCache.keys()) {
      if (k.startsWith('sat:earth:') && k !== cacheKey) styleCache.delete(k);
    }
  }
  styleCache.set(cacheKey, style);
  return style;
}

/**
 * Finds the ideal MapLibre layer ID right beneath boundaries, highways, and city labels
 * so radar & satellite layers render underneath typography for studio-grade legibility.
 */
export function findRadarAnchorLayer(style: StyleSpecification): string | undefined {
  const layers = style.layers ?? [];
  for (const layer of layers) {
    const id = layer.id.toLowerCase();
    if (id === 'baric-coastline' || id.startsWith('baric-basemap-')) {
      continue;
    }
    if (
      layer.type === 'symbol' ||
      id.includes('boundary') ||
      id.includes('admin') ||
      id.includes('label') ||
      id.includes('place') ||
      id.includes('highway')
    ) {
      return layer.id;
    }
  }
  return undefined;
}
