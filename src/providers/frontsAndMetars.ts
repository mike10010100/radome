import type {
  FlightCategory,
  FrontKind,
  MetarObservation,
  UnitPreferences,
  WeatherFrontsBundle,
} from '../types/radar';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import { formatTempDeg } from '../utils/units';

const WPC_FRONTS_URL =
  'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/natl_fcst_wx_chart/MapServer/2/query?where=1%3D1&outFields=feat,popupconte,idp_filedate&f=geojson';

const WPC_CENTERS_URL =
  'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/natl_fcst_wx_chart/MapServer/1/query?where=1%3D1&outFields=feat,popupconte,idp_filedate&f=geojson';

const AWC_METAR_BASE_URL =
  'https://mapservices.weather.noaa.gov/vector/rest/services/aviation/awc_aviation_weather/MapServer/12/query';

const AWC_METAR_FIELDS = [
  'station_id',
  'raw_text',
  'observation_time',
  'temp_c',
  'dewpoint_c',
  'winddir',
  'wind_speed_kt',
  'wind_gust_kt',
  'visibility_statute_mi',
  'altim_in_hg',
  'sea_level_pressure_mb',
  'wx_string',
  'sky_cover',
  'flight_category',
  'ceiling_ft',
  'elevation_m',
  'priority',
].join(',');

const FRONTS_CACHE_TTL_MS = 15 * 60 * 1000;
const METARS_CACHE_TTL_MS = 4 * 60 * 1000;

interface ViewportBBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface MetarCacheEntry {
  bounds: ViewportBBox;
  zoom: number;
  observations: MetarObservation[];
  fetchedAtMs: number;
}

let frontsCache: WeatherFrontsBundle | null = null;
let frontsInFlight: Promise<WeatherFrontsBundle | null> | null = null;

let metarCache: MetarCacheEntry | null = null;
let metarLastKey = '';
let metarInFlight: Promise<MetarObservation[]> | null = null;

export function classifyFrontKind(rawLabel: unknown): FrontKind | null {
  if (typeof rawLabel !== 'string') return null;
  const s = rawLabel.toLowerCase();
  if (s.includes('cold')) return 'cold';
  if (s.includes('warm')) return 'warm';
  if (s.includes('stationary')) return 'stationary';
  if (s.includes('occluded')) return 'occluded';
  if (s.includes('dry')) return 'dryline';
  if (s.includes('trough')) return 'trough';
  return null;
}

export function normalizeFlightCategory(raw: unknown): FlightCategory {
  if (typeof raw !== 'string') return 'UNKNOWN';
  const up = raw.trim().toUpperCase();
  if (up === 'VFR' || up === 'MVFR' || up === 'IFR' || up === 'LIFR') return up;
  return 'UNKNOWN';
}

export function flightCategoryColor(cat: FlightCategory): string {
  if (cat === 'VFR') return '#22c55e';
  if (cat === 'MVFR') return '#38bdf8';
  if (cat === 'IFR') return '#ef4444';
  if (cat === 'LIFR') return '#e879f9';
  return '#94a3b8';
}

function numOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function strOrNull(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeFrontFeature(raw: GeoJSON.Feature): GeoJSON.Feature | null {
  if (!raw.geometry) return null;
  const t = raw.geometry.type;
  if (t !== 'LineString' && t !== 'MultiLineString') return null;
  const props = (raw.properties ?? {}) as Record<string, unknown>;
  const frontKind = classifyFrontKind(props.feat ?? props.popupconte);
  if (!frontKind) return null;
  return {
    type: 'Feature',
    geometry: raw.geometry,
    properties: {
      frontKind,
      label: typeof props.popupconte === 'string' ? props.popupconte : frontKind,
    },
  };
}

function normalizeCenterFeature(raw: GeoJSON.Feature): GeoJSON.Feature | null {
  if (!raw.geometry || raw.geometry.type !== 'Point') return null;
  const props = (raw.properties ?? {}) as Record<string, unknown>;
  const label = (strOrNull(props.feat) ?? strOrNull(props.popupconte) ?? '').toLowerCase();
  const kind = label.includes('high') ? 'H' : label.includes('low') ? 'L' : null;
  if (!kind) return null;
  return {
    type: 'Feature',
    geometry: raw.geometry,
    properties: {
      kind,
      popup: typeof props.popupconte === 'string' ? props.popupconte : kind,
    },
  };
}

export function parseWpcFrontsResponses(
  frontsRaw: GeoJSON.FeatureCollection | null,
  centersRaw: GeoJSON.FeatureCollection | null,
  nowMs: number = Date.now(),
): WeatherFrontsBundle {
  const frontFeatures: GeoJSON.Feature[] = [];
  let validLabel: string | null = null;

  for (const f of frontsRaw?.features ?? []) {
    const norm = normalizeFrontFeature(f);
    if (!norm) continue;
    frontFeatures.push(norm);
    if (!validLabel && typeof norm.properties?.label === 'string') {
      const m = norm.properties.label.match(/Valid:\s*(.+)$/i);
      if (m?.[1]) validLabel = m[1].trim();
    }
  }

  const centerFeatures: GeoJSON.Feature[] = [];
  for (const f of centersRaw?.features ?? []) {
    const norm = normalizeCenterFeature(f);
    if (norm) centerFeatures.push(norm);
  }

  return {
    frontsGeoJson: { type: 'FeatureCollection', features: frontFeatures },
    centersGeoJson: { type: 'FeatureCollection', features: centerFeatures },
    validLabel,
    fetchedAtMs: nowMs,
  };
}

async function fetchGeoJsonSafe(
  url: string,
  signal?: AbortSignal,
): Promise<GeoJSON.FeatureCollection | null> {
  try {
    const res = await fetchWithTimeout(
      url,
      { headers: { Accept: 'application/geo+json, application/json' }, signal },
      10_000,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as GeoJSON.FeatureCollection;
    return data && Array.isArray(data.features) ? data : null;
  } catch {
    return null;
  }
}

export function getCachedWpcFronts(): WeatherFrontsBundle | null {
  if (!frontsCache) return null;
  if (Date.now() - frontsCache.fetchedAtMs > FRONTS_CACHE_TTL_MS) return null;
  return frontsCache;
}

export async function fetchWpcFrontsBundle(
  signal?: AbortSignal,
): Promise<WeatherFrontsBundle | null> {
  const cached = getCachedWpcFronts();
  if (cached) return cached;
  if (frontsInFlight) return frontsInFlight;

  const job = (async () => {
    const [frontsRaw, centersRaw] = await Promise.all([
      fetchGeoJsonSafe(WPC_FRONTS_URL, signal),
      fetchGeoJsonSafe(WPC_CENTERS_URL, signal),
    ]);
    if (!frontsRaw && !centersRaw) return frontsCache;
    const bundle = parseWpcFrontsResponses(frontsRaw, centersRaw);
    frontsCache = bundle;
    return bundle;
  })();

  frontsInFlight = job;
  try {
    return await job;
  } finally {
    if (frontsInFlight === job) frontsInFlight = null;
  }
}

function extractPointCoords(geom: GeoJSON.Geometry | null | undefined): [number, number] | null {
  if (!geom) return null;
  if (geom.type === 'Point' && geom.coordinates.length >= 2) {
    return [geom.coordinates[0], geom.coordinates[1]];
  }
  if (
    geom.type === 'MultiPoint' &&
    geom.coordinates.length > 0 &&
    geom.coordinates[0].length >= 2
  ) {
    return [geom.coordinates[0][0], geom.coordinates[0][1]];
  }
  return null;
}

function parseObsIso(rawTime: unknown): string {
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
    return new Date(rawTime).toISOString();
  }
  if (typeof rawTime === 'string' && rawTime.trim().length > 0) {
    return rawTime.trim();
  }
  return new Date().toISOString();
}

export function parseAwcMetarFeature(raw: GeoJSON.Feature): MetarObservation | null {
  const coords = extractPointCoords(raw.geometry);
  if (!coords) return null;
  const [lon, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const p = (raw.properties ?? {}) as Record<string, unknown>;
  const id = strOrNull(p.station_id);
  if (!id) return null;

  const windDirRaw = numOrNull(p.winddir);
  const windDirDeg =
    windDirRaw !== null && windDirRaw >= 0 && windDirRaw <= 360 ? windDirRaw : null;

  return {
    id,
    lat,
    lon,
    timeIso: parseObsIso(p.observation_time),
    rawText: strOrNull(p.raw_text) ?? id,
    tempC: numOrNull(p.temp_c),
    dewpointC: numOrNull(p.dewpoint_c),
    windDirDeg,
    windSpeedKt: numOrNull(p.wind_speed_kt),
    windGustKt: numOrNull(p.wind_gust_kt),
    visibilityMi: strOrNull(p.visibility_statute_mi),
    altimInHg: numOrNull(p.altim_in_hg),
    seaLevelPressureMb: numOrNull(p.sea_level_pressure_mb),
    wxString: strOrNull(p.wx_string),
    skyCover: strOrNull(p.sky_cover),
    ceilingFt: numOrNull(p.ceiling_ft),
    flightCategory: normalizeFlightCategory(p.flight_category),
    elevationM: numOrNull(p.elevation_m),
    priority: numOrNull(p.priority) ?? 6,
  };
}

export function parseAwcMetarsCollection(fc: GeoJSON.FeatureCollection | null): MetarObservation[] {
  if (!fc || !Array.isArray(fc.features)) return [];
  const seen = new Set<string>();
  const out: MetarObservation[] = [];
  for (const feat of fc.features) {
    const obs = parseAwcMetarFeature(feat);
    if (!obs || seen.has(obs.id)) continue;
    seen.add(obs.id);
    out.push(obs);
  }
  return out;
}

export function padMetarViewport(bounds: ViewportBBox): ViewportBBox {
  const lonSpan = Math.max(1.5, bounds.east - bounds.west);
  const latSpan = Math.max(1.2, bounds.north - bounds.south);
  const padLon = Math.min(18, lonSpan * 0.22);
  const padLat = Math.min(12, latSpan * 0.22);
  return {
    west: Math.max(-180, bounds.west - padLon),
    south: Math.max(-82, bounds.south - padLat),
    east: Math.min(180, bounds.east + padLon),
    north: Math.min(82, bounds.north + padLat),
  };
}

export function metarCacheCoversViewport(
  entry: MetarCacheEntry | null,
  bounds: ViewportBBox,
  zoom: number,
  nowMs: number = Date.now(),
): boolean {
  if (!entry) return false;
  if (nowMs - entry.fetchedAtMs > METARS_CACHE_TTL_MS) return false;
  const inside =
    bounds.west >= entry.bounds.west &&
    bounds.east <= entry.bounds.east &&
    bounds.south >= entry.bounds.south &&
    bounds.north <= entry.bounds.north;
  if (!inside) return false;
  // Auto-refine when user zooms in noticeably so regional stations appear
  if (zoom - entry.zoom >= 1.4 && entry.zoom < 8) return false;
  return true;
}

function buildAwcMetarQueryUrl(padded: ViewportBBox, zoom: number): string {
  const maxPriority = zoom < 4.2 ? 2 : zoom < 6.2 ? 4 : 6;
  const maxRecords = zoom < 4.2 ? 90 : zoom < 6.2 ? 170 : zoom < 8.0 ? 240 : 320;
  const where = maxPriority < 6 ? `priority <= ${maxPriority}` : '1=1';
  const geom = `${padded.west.toFixed(3)},${padded.south.toFixed(3)},${padded.east.toFixed(3)},${padded.north.toFixed(3)}`;
  const params = new URLSearchParams({
    geometry: geom,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    where,
    outFields: AWC_METAR_FIELDS,
    orderByFields: 'priority ASC',
    resultRecordCount: String(maxRecords),
    f: 'geojson',
  });
  return `${AWC_METAR_BASE_URL}?${params.toString()}`;
}

export function getCachedMetars(): MetarObservation[] {
  return metarCache?.observations ?? [];
}

export async function fetchViewportMetars(
  bounds: ViewportBBox,
  zoom: number,
  signal?: AbortSignal,
): Promise<MetarObservation[]> {
  if (metarCacheCoversViewport(metarCache, bounds, zoom)) {
    return metarCache!.observations;
  }

  const padded = padMetarViewport(bounds);
  const reqKey = `${padded.west.toFixed(1)},${padded.south.toFixed(1)},${padded.east.toFixed(1)},${padded.north.toFixed(1)}|${Math.floor(zoom)}`;
  if (metarInFlight && metarLastKey === reqKey) return metarInFlight;

  metarLastKey = reqKey;
  const url = buildAwcMetarQueryUrl(padded, zoom);
  const job = (async () => {
    const fc = await fetchGeoJsonSafe(url, signal);
    if (!fc) return metarCache?.observations ?? [];
    const observations = parseAwcMetarsCollection(fc);
    metarCache = { bounds: padded, zoom, observations, fetchedAtMs: Date.now() };
    return observations;
  })();

  metarInFlight = job;
  try {
    return await job;
  } finally {
    if (metarInFlight === job) metarInFlight = null;
  }
}

export function buildMetarsGeoJson(
  metars: MetarObservation[],
  units: UnitPreferences,
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = metars.map((m) => {
    const tempTxt = m.tempC != null ? formatTempDeg(m.tempC, units) : null;
    const label = tempTxt ? `${tempTxt} ${m.id}` : m.id;
    const hasWind = m.windSpeedKt != null && m.windSpeedKt >= 3 && m.windDirDeg != null;
    const windToDeg = hasWind && m.windDirDeg != null ? (m.windDirDeg + 180) % 360 : 0;

    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
      properties: {
        id: m.id,
        label,
        flightCategory: m.flightCategory,
        color: flightCategoryColor(m.flightCategory),
        priority: m.priority,
        hasWind: hasWind ? 1 : 0,
        windToDeg,
      },
    };
  });

  return { type: 'FeatureCollection', features };
}

export function findNearestMetar(
  lat: number,
  lon: number,
  maxDistanceKm: number = 35,
): { metar: MetarObservation; distanceKm: number } | null {
  const list = getCachedMetars();
  if (list.length === 0) return null;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  let best: MetarObservation | null = null;
  let bestKm = maxDistanceKm;

  for (const m of list) {
    const dLat = (m.lat - lat) * 111.32;
    const dLon = (m.lon - lon) * 111.32 * cosLat;
    const km = Math.hypot(dLat, dLon);
    if (km < bestKm) {
      bestKm = km;
      best = m;
    }
  }

  return best ? { metar: best, distanceKm: bestKm } : null;
}
