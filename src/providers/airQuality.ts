import type { AirQualityGrid, AirQualityMode, PointAirQuality } from '../types/radar';
import { fetchWithTimeout, safeParseJson } from '../utils/fetchWithTimeout';

export interface AirQualityViewport {
  west: number;
  south: number;
  east: number;
  north: number;
}

const AQ_API_BASE = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const NOAA_NDGD_SMOKE_URL =
  'https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/NDGD_SmokeForecast_v1/FeatureServer/0/query?where=1%3D1&outFields=smoke_classdesc,referencedate,todate&f=geojson&outSR=4326';

const GRID_CACHE_TTL_MS = 25 * 60 * 1000;
const POINT_CACHE_TTL_MS = 12 * 60 * 1000;
const SMOKE_CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_GRID_CACHE = 12;
const FORECAST_HOURS = 7;

export const AQI_MAX_SCALE = 300;
export const UV_MAX_SCALE = 12;

export const AQI_GRADIENT_CSS =
  'linear-gradient(to right, #22c55e 0%, #84cc16 17%, #eab308 33%, #f97316 50%, #ef4444 67%, #a855f7 85%, #be123c 100%)';

export const UV_GRADIENT_CSS =
  'linear-gradient(to right, #22c55e 0%, #84cc16 20%, #eab308 42%, #f97316 62%, #ef4444 80%, #a855f7 100%)';

export interface AirQualityCategory {
  label: string;
  shortLabel: string;
  color: string;
}

export function classifyUsAqi(aqi: number): AirQualityCategory {
  if (aqi <= 50) return { label: 'Good', shortLabel: 'Good', color: '#22c55e' };
  if (aqi <= 100) return { label: 'Moderate', shortLabel: 'Mod', color: '#eab308' };
  if (aqi <= 150) {
    return { label: 'Sensitive Groups', shortLabel: 'USG', color: '#f97316' };
  }
  if (aqi <= 200) return { label: 'Unhealthy', shortLabel: 'Unhealthy', color: '#ef4444' };
  if (aqi <= 300) return { label: 'Very Unhealthy', shortLabel: 'V. Unhlth', color: '#a855f7' };
  return { label: 'Hazardous', shortLabel: 'Hazard', color: '#be123c' };
}

export function classifyUvIndex(uv: number): AirQualityCategory {
  if (uv < 3) return { label: 'Low', shortLabel: 'Low', color: '#22c55e' };
  if (uv < 6) return { label: 'Moderate', shortLabel: 'Mod', color: '#eab308' };
  if (uv < 8) return { label: 'High', shortLabel: 'High', color: '#f97316' };
  if (uv < 11) return { label: 'Very High', shortLabel: 'V. High', color: '#ef4444' };
  return { label: 'Extreme', shortLabel: 'Extreme', color: '#a855f7' };
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function wrapLon180(lon: number): number {
  let w = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (w === -180 && lon > 0) w = 180;
  return w;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const gridCache = new Map<string, AirQualityGrid>();
const inflightGrids = new Map<string, Promise<AirQualityGrid>>();
const pointCache = new Map<string, { data: PointAirQuality; fetchedAtMs: number }>();

let smokeCache: { geojson: GeoJSON.FeatureCollection; fetchedAtMs: number } | null = null;
let smokeInFlight: Promise<GeoJSON.FeatureCollection | null> | null = null;

function resolveQuantStep(spanLon: number): number {
  if (spanLon <= 6) return 0.25;
  if (spanLon <= 25) return 0.5;
  if (spanLon <= 60) return 1.0;
  return 2.0;
}

function normalizeAqViewport(vp: AirQualityViewport) {
  const rawSpan = vp.east - vp.west;
  let west = -180;
  let east = 180;
  if (Number.isFinite(rawSpan) && rawSpan > 0 && rawSpan < 310) {
    const span = clamp(rawSpan, 1.0, 330);
    const center = (vp.west + vp.east) * 0.5;
    const pad = Math.min(6, Math.max(0.2, span * 0.12));
    west = center - span * 0.5 - pad;
    east = center + span * 0.5 + pad;
    if (east - west >= 350) {
      west = -180;
      east = 180;
    }
  }

  const rawSouth = clamp(Number.isFinite(vp.south) ? vp.south : -55, -72, 72);
  const rawNorth = clamp(Number.isFinite(vp.north) ? vp.north : 65, -72, 72);
  const spanLat = clamp(Math.max(0.8, rawNorth - rawSouth), 0.8, 140);
  const centerLat = (rawSouth + rawNorth) * 0.5;
  const padLat = Math.min(5, Math.max(0.15, spanLat * 0.12));
  const south = clamp(centerLat - spanLat * 0.5 - padLat, -72, 70);
  const north = clamp(centerLat + spanLat * 0.5 + padLat, Math.min(72, south + 0.8), 72);

  const quant = resolveQuantStep(east - west);
  const qWest = Math.floor(west / quant) * quant;
  const qEast = Math.ceil(east / quant) * quant;
  const qSouth = clamp(Math.floor(south / quant) * quant, -72, 70);
  const qNorth = clamp(Math.ceil(north / quant) * quant, qSouth + 0.8, 72);

  const cols = 11;
  const rows = 7;
  return { west: qWest, south: qSouth, east: qEast, north: qNorth, cols, rows };
}

export function airQualityGridCoversViewport(
  grid: AirQualityGrid | null,
  vp: AirQualityViewport,
  nowMs: number = Date.now(),
): boolean {
  if (!grid || !grid.hasData) return false;
  if (nowMs - grid.fetchedAtMs > GRID_CACHE_TTL_MS) return false;

  const vpSouth = clamp(vp.south, -72, 72);
  const vpNorth = clamp(vp.north, -72, 72);
  if (vpSouth < grid.south - 0.15 || vpNorth > grid.north + 0.15) return false;

  const vpSpanLon = Math.max(0.4, vp.east - vp.west);
  const gridSpanLon = Math.max(0.4, grid.east - grid.west);
  const cellLon = gridSpanLon / Math.max(1, grid.cols - 1);
  if (gridSpanLon > vpSpanLon * 2.2 && cellLon > 0.12) return false;
  if (gridSpanLon >= 355) return true;

  const gridMid = (grid.west + grid.east) * 0.5;
  const vpMid = (vp.west + vp.east) * 0.5;
  const shift = Math.round((gridMid - vpMid) / 360) * 360;
  return vp.west + shift >= grid.west - 0.15 && vp.east + shift <= grid.east + 0.15;
}

interface RawAqPointItem {
  hourly?: {
    us_aqi?: Array<number | null>;
    pm2_5?: Array<number | null>;
    uv_index?: Array<number | null>;
  };
}

function writeAqPointHours(
  item: RawAqPointItem | undefined,
  idx: number,
  count: number,
  hours: number,
  usAqi: Float32Array,
  pm25: Float32Array,
  uvIndex: Float32Array,
): boolean {
  const h = item?.hourly;
  if (!h) return false;
  let found = false;
  for (let hr = 0; hr < hours; hr++) {
    const slot = hr * count + idx;
    const aqi = numOrNull(h.us_aqi?.[hr]);
    const pm = numOrNull(h.pm2_5?.[hr]);
    const uv = numOrNull(h.uv_index?.[hr]);
    if (aqi !== null) {
      usAqi[slot] = Math.max(0, aqi);
      found = true;
    }
    if (pm !== null) pm25[slot] = Math.max(0, pm);
    if (uv !== null) {
      uvIndex[slot] = Math.max(0, uv);
      found = true;
    }
  }
  return found;
}

export function parseAirQualityGridResponse(
  raw: RawAqPointItem | RawAqPointItem[] | null,
  box: { west: number; south: number; east: number; north: number; cols: number; rows: number },
  nowMs: number = Date.now(),
): AirQualityGrid {
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const count = box.cols * box.rows;
  const usAqi = new Float32Array(FORECAST_HOURS * count).fill(Number.NaN);
  const pm25 = new Float32Array(FORECAST_HOURS * count).fill(Number.NaN);
  const uvIndex = new Float32Array(FORECAST_HOURS * count).fill(Number.NaN);
  let hasData = false;

  for (let i = 0; i < count; i++) {
    if (writeAqPointHours(items[i], i, count, FORECAST_HOURS, usAqi, pm25, uvIndex)) {
      hasData = true;
    }
  }

  return {
    west: box.west,
    south: box.south,
    east: box.east,
    north: box.north,
    cols: box.cols,
    rows: box.rows,
    hours: FORECAST_HOURS,
    usAqi,
    pm25,
    uvIndex,
    hasData,
    fetchedAtMs: nowMs,
  };
}

export async function fetchAirQualityGrid(
  vp: AirQualityViewport,
  signal?: AbortSignal,
): Promise<AirQualityGrid> {
  const box = normalizeAqViewport(vp);
  const key = `${box.west.toFixed(2)},${box.south.toFixed(2)},${box.east.toFixed(2)},${box.north.toFixed(2)}`;

  const cached = gridCache.get(key);
  if (cached && Date.now() - cached.fetchedAtMs < GRID_CACHE_TTL_MS) {
    return cached;
  }
  const existing = inflightGrids.get(key);
  if (existing) return existing;

  const lats: string[] = [];
  const lons: string[] = [];
  for (let r = 0; r < box.rows; r++) {
    const lat = box.south + (r / Math.max(1, box.rows - 1)) * (box.north - box.south);
    for (let c = 0; c < box.cols; c++) {
      const lon = wrapLon180(box.west + (c / Math.max(1, box.cols - 1)) * (box.east - box.west));
      lats.push(lat.toFixed(2));
      lons.push(lon.toFixed(2));
    }
  }

  const params = new URLSearchParams({
    latitude: lats.join(','),
    longitude: lons.join(','),
    hourly: 'us_aqi,pm2_5,uv_index',
    forecast_days: '1',
    timezone: 'GMT',
  });

  const job = (async () => {
    const res = await fetchWithTimeout(`${AQ_API_BASE}?${params.toString()}`, { signal }, 12_000);
    if (!res.ok) throw new Error(`Air Quality HTTP ${res.status}`);
    const raw = await safeParseJson<RawAqPointItem | RawAqPointItem[]>(res);
    const grid = parseAirQualityGridResponse(raw, box);
    if (grid.hasData) {
      gridCache.set(key, grid);
      if (gridCache.size > MAX_GRID_CACHE) {
        const oldest = gridCache.keys().next().value;
        if (oldest !== undefined) gridCache.delete(oldest);
      }
    }
    return grid;
  })();

  inflightGrids.set(key, job);
  try {
    return await job;
  } finally {
    if (inflightGrids.get(key) === job) inflightGrids.delete(key);
  }
}

function sampleFieldBilinear(
  arr: Float32Array,
  grid: AirQualityGrid,
  lat: number,
  lon: number,
  hourFloat: number,
): number | null {
  const lonSpan = Math.max(1e-4, grid.east - grid.west);
  const latSpan = Math.max(1e-4, grid.north - grid.south);
  const gridMid = 0.5 * (grid.west + grid.east);
  const adjLon = lon + Math.round((gridMid - lon) / 360) * 360;
  const fx = (adjLon - grid.west) / lonSpan;
  const fy = (lat - grid.south) / latSpan;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;

  const cx = fx * (grid.cols - 1);
  const cy = fy * (grid.rows - 1);
  const c0 = Math.min(grid.cols - 1, Math.floor(cx));
  const c1 = Math.min(grid.cols - 1, c0 + 1);
  const r0 = Math.min(grid.rows - 1, Math.floor(cy));
  const r1 = Math.min(grid.rows - 1, r0 + 1);
  const tx = cx - c0;
  const ty = cy - r0;

  const h = Math.max(0, Math.min(grid.hours - 1, Math.round(hourFloat)));
  const base = h * grid.rows * grid.cols;
  const vals = [
    { v: arr[base + r0 * grid.cols + c0], w: (1 - tx) * (1 - ty) },
    { v: arr[base + r0 * grid.cols + c1], w: tx * (1 - ty) },
    { v: arr[base + r1 * grid.cols + c0], w: (1 - tx) * ty },
    { v: arr[base + r1 * grid.cols + c1], w: tx * ty },
  ];

  let sum = 0;
  let wSum = 0;
  for (const item of vals) {
    if (Number.isFinite(item.v)) {
      sum += item.v * item.w;
      wSum += item.w;
    }
  }
  return wSum > 0.05 ? sum / wSum : null;
}

export function sampleAirQualityAt(
  grid: AirQualityGrid | null,
  lat: number,
  lon: number,
  hourFloat: number,
): { usAqi: number | null; pm25: number | null; uvIndex: number | null } | null {
  if (!grid || !grid.hasData) return null;
  const usAqi = sampleFieldBilinear(grid.usAqi, grid, lat, lon, hourFloat);
  const pm25 = sampleFieldBilinear(grid.pm25, grid, lat, lon, hourFloat);
  const uvIndex = sampleFieldBilinear(grid.uvIndex, grid, lat, lon, hourFloat);
  if (usAqi === null && uvIndex === null) return null;
  return { usAqi, pm25, uvIndex };
}

function buildAqLabelFeature(
  grid: AirQualityGrid,
  mode: Exclude<AirQualityMode, 'off'>,
  hourIdx: number,
  r: number,
  c: number,
): GeoJSON.Feature | null {
  const count = grid.rows * grid.cols;
  const idx = hourIdx * count + r * grid.cols + c;
  const val = mode === 'aqi' ? grid.usAqi[idx] : grid.uvIndex[idx];
  if (!Number.isFinite(val)) return null;
  if (mode === 'uv' && val < 0.5) return null;

  const lat = grid.south + (r / Math.max(1, grid.rows - 1)) * (grid.north - grid.south);
  const lon = wrapLon180(grid.west + (c / Math.max(1, grid.cols - 1)) * (grid.east - grid.west));
  const cat = mode === 'aqi' ? classifyUsAqi(val) : classifyUvIndex(val);
  const label = mode === 'aqi' ? `AQI ${Math.round(val)}` : `UV ${val.toFixed(1)}`;
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { label, color: cat.color },
  };
}

export function buildAirQualityLabelsGeoJson(
  grid: AirQualityGrid | null,
  mode: Exclude<AirQualityMode, 'off'>,
  hourFloat: number,
): GeoJSON.FeatureCollection {
  if (!grid || !grid.hasData) return { type: 'FeatureCollection', features: [] };
  const h = Math.max(0, Math.min(grid.hours - 1, Math.round(hourFloat)));
  const features: GeoJSON.Feature[] = [];

  for (let r = 0; r < grid.rows; r += 2) {
    for (let c = 0; c < grid.cols; c += 2) {
      const feat = buildAqLabelFeature(grid, mode, h, r, c);
      if (feat) features.push(feat);
    }
  }

  return { type: 'FeatureCollection', features };
}

function classifySmokePlume(desc: string): { tier: number; color: string; opacity: number } | null {
  const s = desc.trim();
  if (!s || s.startsWith('0 - 3')) return null;
  if (s.startsWith('3 - 25') || s.startsWith('3-25')) {
    return { tier: 1, color: '#f59e0b', opacity: 0.22 };
  }
  if (s.startsWith('25 - 63') || s.startsWith('25-63')) {
    return { tier: 2, color: '#f97316', opacity: 0.32 };
  }
  if (s.startsWith('63 - 158') || s.startsWith('63-158')) {
    return { tier: 3, color: '#ef4444', opacity: 0.4 };
  }
  return { tier: 4, color: '#9333ea', opacity: 0.46 };
}

function findEarliestSmokeToDate(features: GeoJSON.Feature[]): number | null {
  let target: number | null = null;
  for (const f of features) {
    const td = numOrNull(f.properties?.todate);
    if (td !== null && (target === null || td < target)) target = td;
  }
  return target;
}

function toSmokePlumeFeature(
  f: GeoJSON.Feature,
  targetToDate: number | null,
): GeoJSON.Feature | null {
  const geomType = f.geometry?.type;
  if (geomType !== 'Polygon' && geomType !== 'MultiPolygon') return null;
  const props = f.properties ?? {};
  const td = numOrNull(props.todate);
  if (targetToDate !== null && td !== null && td !== targetToDate) return null;
  const desc = typeof props.smoke_classdesc === 'string' ? props.smoke_classdesc : '';
  const style = classifySmokePlume(desc);
  if (!style) return null;
  return {
    type: 'Feature',
    geometry: f.geometry,
    properties: { tier: style.tier, color: style.color, opacity: style.opacity, desc },
  };
}

export function parseSmokePlumesGeoJson(
  raw: GeoJSON.FeatureCollection | null,
): GeoJSON.FeatureCollection {
  if (!raw || !Array.isArray(raw.features)) {
    return { type: 'FeatureCollection', features: [] };
  }
  const targetToDate = findEarliestSmokeToDate(raw.features);
  const features: GeoJSON.Feature[] = [];
  for (const f of raw.features) {
    const feat = toSmokePlumeFeature(f, targetToDate);
    if (feat) features.push(feat);
  }
  return { type: 'FeatureCollection', features };
}

export async function fetchNoaaSmokePlumes(
  signal?: AbortSignal,
): Promise<GeoJSON.FeatureCollection | null> {
  if (smokeCache && Date.now() - smokeCache.fetchedAtMs < SMOKE_CACHE_TTL_MS) {
    return smokeCache.geojson;
  }
  if (smokeInFlight) return smokeInFlight;

  const job = (async () => {
    try {
      const res = await fetchWithTimeout(NOAA_NDGD_SMOKE_URL, { signal }, 10_000);
      if (!res.ok) return smokeCache?.geojson ?? null;
      const raw = await safeParseJson<GeoJSON.FeatureCollection>(res);
      const geojson = parseSmokePlumesGeoJson(raw);
      smokeCache = { geojson, fetchedAtMs: Date.now() };
      return geojson;
    } catch {
      return smokeCache?.geojson ?? null;
    }
  })();

  smokeInFlight = job;
  try {
    return await job;
  } finally {
    if (smokeInFlight === job) smokeInFlight = null;
  }
}

interface RawPointAqResponse {
  current?: {
    time?: string;
    us_aqi?: number | null;
    european_aqi?: number | null;
    pm2_5?: number | null;
    pm10?: number | null;
    uv_index?: number | null;
    dust?: number | null;
  };
  hourly?: {
    uv_index?: Array<number | null>;
  };
}

export async function fetchPointAirQuality(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<PointAirQuality | null> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = pointCache.get(key);
  if (cached && Date.now() - cached.fetchedAtMs < POINT_CACHE_TTL_MS) {
    return cached.data;
  }

  const params = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    current: 'us_aqi,european_aqi,pm2_5,pm10,uv_index,dust',
    hourly: 'uv_index',
    forecast_days: '1',
    timezone: 'auto',
  });

  try {
    const res = await fetchWithTimeout(`${AQ_API_BASE}?${params.toString()}`, { signal }, 8_000);
    if (!res.ok) return null;
    const raw = await safeParseJson<RawPointAqResponse>(res);
    const cur = raw?.current;
    if (!cur) return null;

    let uvMaxToday: number | null = null;
    for (const v of raw.hourly?.uv_index ?? []) {
      const n = numOrNull(v);
      if (n !== null && (uvMaxToday === null || n > uvMaxToday)) uvMaxToday = n;
    }

    const data: PointAirQuality = {
      usAqi: numOrNull(cur.us_aqi),
      europeanAqi: numOrNull(cur.european_aqi),
      pm25: numOrNull(cur.pm2_5),
      pm10: numOrNull(cur.pm10),
      uvIndex: numOrNull(cur.uv_index),
      uvMaxToday,
      dust: numOrNull(cur.dust),
      timeIso: typeof cur.time === 'string' ? cur.time : new Date().toISOString(),
    };
    pointCache.set(key, { data, fetchedAtMs: Date.now() });
    return data;
  } catch {
    return null;
  }
}
