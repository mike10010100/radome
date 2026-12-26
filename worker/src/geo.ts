export interface GeoGeom {
  type: string;
  coordinates: unknown;
}

function edgeCrossesRay(x: number, y: number, pi: unknown, pj: unknown): boolean {
  if (!Array.isArray(pi) || !Array.isArray(pj)) return false;
  const xi = pi[0];
  const yi = pi[1];
  const xj = pj[0];
  const yj = pj[1];
  if (
    typeof xi !== 'number' ||
    typeof yi !== 'number' ||
    typeof xj !== 'number' ||
    typeof yj !== 'number'
  ) {
    return false;
  }
  return yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
}

function pointInRing(x: number, y: number, ring: number[][]): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (edgeCrossesRay(x, y, ring[i], ring[j])) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInPolygonRings(lon: number, lat: number, rings: number[][][]): boolean {
  if (!Array.isArray(rings) || !rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

export function pointInGeometry(
  lon: number,
  lat: number,
  geom: GeoGeom | null | undefined,
): boolean {
  if (!geom) return false;
  if (geom.type === 'Polygon') {
    return pointInPolygonRings(lon, lat, geom.coordinates as number[][][]);
  }
  if (geom.type === 'MultiPolygon') {
    const polys = geom.coordinates as number[][][][];
    if (!Array.isArray(polys)) return false;
    return polys.some((rings) => pointInPolygonRings(lon, lat, rings));
  }
  return false;
}

interface BboxAccumulator {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

function updateBboxPoint(lon: number, lat: number, acc: BboxAccumulator): void {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
  acc.minLon = Math.min(acc.minLon, lon);
  acc.maxLon = Math.max(acc.maxLon, lon);
  acc.minLat = Math.min(acc.minLat, lat);
  acc.maxLat = Math.max(acc.maxLat, lat);
}

function scanBboxCoords(coords: unknown, depth: number, acc: BboxAccumulator): void {
  if (depth > 6 || !Array.isArray(coords) || coords.length === 0) return;
  const lon = coords[0];
  const lat = coords[1];
  if (typeof lon === 'number' && typeof lat === 'number') {
    updateBboxPoint(lon, lat, acc);
    return;
  }
  for (const c of coords) {
    scanBboxCoords(c, depth + 1, acc);
  }
}

export function geometryBbox(geom: GeoGeom): [number, number, number, number] | null {
  const acc: BboxAccumulator = {
    minLon: Infinity,
    maxLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
  };
  scanBboxCoords(geom.coordinates, 0, acc);
  if (!Number.isFinite(acc.minLon)) return null;
  return [acc.minLat, acc.maxLat, acc.minLon, acc.maxLon];
}
