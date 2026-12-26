import type { WorkerCtxLike } from './index';
import { corsHeaders, jsonRes, readBoundedText } from './http';

const MAX_NDBC_OBS_BYTES = 512_000;
const NDBC_LATEST_OBS_URL = 'https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt';
const BUOYS_CACHE_KEY = 'https://baric-api.internal/v1/buoys-v1';
const BUOYS_CACHE_TTL_SEC = 300;

export interface NdbcBuoyWire {
  id: string;
  lat: number;
  lon: number;
  timeIso: string;
  wdir: number | null;
  wspd: number | null;
  gst: number | null;
  wvht: number | null;
  dpd: number | null;
  mwd: number | null;
  pres: number | null;
  atmp: number | null;
  wtmp: number | null;
}

function parseNdbcNum(token: string | undefined, min: number, max: number): number | null {
  if (!token || token === 'MM') return null;
  const n = Number(token);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 100) / 100;
}

function formatNdbcTime(cols: string[]): string {
  const yr = cols[3];
  const mo = cols[4];
  const dy = cols[5];
  const hr = cols[6];
  const mn = cols[7];
  if (
    /^\d{4}$/.test(yr) &&
    /^\d{2}$/.test(mo) &&
    /^\d{2}$/.test(dy) &&
    /^\d{2}$/.test(hr) &&
    /^\d{2}$/.test(mn)
  ) {
    return `${yr}-${mo}-${dy}T${hr}:${mn}:00Z`;
  }
  return '';
}

function parseNdbcLine(rawLine: string): NdbcBuoyWire | null {
  const line = rawLine.trim();
  if (!line || line.startsWith('#')) return null;
  const cols = line.split(/\s+/);
  if (cols.length < 19) return null;

  const id = cols[0];
  if (!id || id.length > 12 || !/^[A-Za-z0-9_-]+$/.test(id)) return null;

  const lat = parseNdbcNum(cols[1], -85, 85);
  const lon = parseNdbcNum(cols[2], -180, 180);
  if (lat === null || lon === null) return null;

  const wdir = parseNdbcNum(cols[8], 0, 360);
  const wspd = parseNdbcNum(cols[9], 0, 120);
  const gst = parseNdbcNum(cols[10], 0, 150);
  const wvht = parseNdbcNum(cols[11], 0, 35);
  const dpd = parseNdbcNum(cols[12], 0.5, 40) ?? parseNdbcNum(cols[13], 0.5, 40);
  const mwd = parseNdbcNum(cols[14], 0, 360);
  const pres = parseNdbcNum(cols[15], 850, 1085);
  const atmp = parseNdbcNum(cols[17], -60, 60);
  const wtmp = parseNdbcNum(cols[18], -5, 45);

  if (wvht === null && wtmp === null && wspd === null && atmp === null && pres === null) {
    return null;
  }

  return {
    id,
    lat,
    lon,
    timeIso: formatNdbcTime(cols),
    wdir,
    wspd,
    gst,
    wvht,
    dpd,
    mwd,
    pres,
    atmp,
    wtmp,
  };
}

/**
 * Parses NOAA NDBC `latest_obs.txt` fixed-column whitespace format into compact JSON objects.
 * Columns: #STN LAT LON YYYY MM DD hh mm WDIR WSPD GST WVHT DPD APD MWD PRES PTDY ATMP WTMP DEWP VIS TIDE
 */
export function parseNdbcLatestObs(text: string): NdbcBuoyWire[] {
  const lines = text.split(/\r?\n/);
  const out: NdbcBuoyWire[] = [];
  for (const rawLine of lines) {
    const parsed = parseNdbcLine(rawLine);
    if (parsed) out.push(parsed);
  }
  return out;
}

function getDefaultCache(): Cache | null {
  if (typeof caches !== 'undefined' && 'default' in caches) {
    return (caches as unknown as { default: Cache }).default;
  }
  return null;
}

function buoyJsonResponse(request: Request, body: BodyInit | null, cacheHit: boolean): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': `public, max-age=${BUOYS_CACHE_TTL_SEC}`,
      'X-Cache': cacheHit ? 'HIT' : 'MISS',
      ...corsHeaders(request),
    },
  });
}

async function matchBuoysEdgeCache(
  edgeCache: Cache | null,
  cacheReq: Request,
  request: Request,
): Promise<Response | null> {
  if (!edgeCache) return null;
  try {
    const cached = await edgeCache.match(cacheReq);
    if (cached) return buoyJsonResponse(request, cached.body, true);
  } catch {
    // Proceed to live fetch if edge cache lookup fails
  }
  return null;
}

export async function handleBuoysRoute(request: Request, ctx: WorkerCtxLike): Promise<Response> {
  const edgeCache = getDefaultCache();
  const cacheReq = new Request(BUOYS_CACHE_KEY, { method: 'GET' });
  const cachedRes = await matchBuoysEdgeCache(edgeCache, cacheReq, request);
  if (cachedRes) return cachedRes;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8_000);
  try {
    const upstream = await fetch(NDBC_LATEST_OBS_URL, {
      headers: {
        'User-Agent': 'BaricWeatherOps/1.0 (https://baric.app, alerts@baric.app)',
      },
      signal: ctrl.signal,
    });
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      return jsonRes(request, { error: 'Upstream NDBC buoys unavailable' }, 502);
    }
    const rawText = await readBoundedText(upstream, MAX_NDBC_OBS_BYTES);
    if (!rawText) {
      return jsonRes(request, { error: 'Upstream NDBC payload invalid or too large' }, 502);
    }
    const buoys = parseNdbcLatestObs(rawText);
    const payloadJson = JSON.stringify({
      fetchedAtMs: Date.now(),
      count: buoys.length,
      buoys,
    });

    if (edgeCache && buoys.length > 0) {
      const toCache = new Response(payloadJson, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${BUOYS_CACHE_TTL_SEC}`,
        },
      });
      ctx.waitUntil(edgeCache.put(cacheReq, toCache).catch(() => {}));
    }

    return buoyJsonResponse(request, payloadJson, false);
  } catch {
    return jsonRes(request, { error: 'Upstream NDBC buoys timeout' }, 502);
  } finally {
    clearTimeout(timer);
  }
}
