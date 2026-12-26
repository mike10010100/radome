import type { StyleSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { BASEMAP_ORDER, findRadarAnchorLayer, stripUsgsWhiteBorder } from '../src/map/basemap';

const TILE_PX = 256;

function makeTileRgba(r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const data = new Uint8ClampedArray(TILE_PX * TILE_PX * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return data;
}

function paintRect(
  data: Uint8ClampedArray,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const o = (y * TILE_PX + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
}

function alphaAt(data: Uint8ClampedArray, x: number, y: number): number {
  return data[(y * TILE_PX + x) * 4 + 3];
}

describe('basemap ordering and radar anchor resolution', () => {
  it('preserves canonical basemap cycle order', () => {
    expect(BASEMAP_ORDER).toEqual(['vector', 'satellite', 'night', 'earth']);
  });

  it('skips baric basemap/coastline layers and picks the first boundary/highway/symbol anchor', () => {
    const style = {
      version: 8,
      sources: {},
      layers: [
        { id: 'background', type: 'background' },
        { id: 'baric-basemap-eox', type: 'raster', source: 'baric-sat-eox' },
        { id: 'baric-basemap-label-stub', type: 'raster', source: 'baric-sat-eox' },
        { id: 'baric-coastline', type: 'line', source: 'openmaptiles' },
        { id: 'water', type: 'fill', source: 'openmaptiles' },
        { id: 'boundary_state', type: 'line', source: 'openmaptiles' },
        { id: 'place_city', type: 'symbol', source: 'openmaptiles' },
      ],
    } as unknown as StyleSpecification;

    expect(findRadarAnchorLayer(style)).toBe('boundary_state');
  });

  it('matches symbol layers when no boundary or highway precedes them', () => {
    const style = {
      version: 8,
      sources: {},
      layers: [
        { id: 'background', type: 'background' },
        { id: 'landcover', type: 'fill', source: 'openmaptiles' },
        { id: 'water_name', type: 'symbol', source: 'openmaptiles' },
      ],
    } as unknown as StyleSpecification;

    expect(findRadarAnchorLayer(style)).toBe('water_name');
  });

  it('returns undefined when no anchor layer exists', () => {
    const style = {
      version: 8,
      sources: {},
      layers: [
        { id: 'background', type: 'background' },
        { id: 'baric-coastline', type: 'line', source: 'openmaptiles' },
        { id: 'water', type: 'fill', source: 'openmaptiles' },
      ],
    } as unknown as StyleSpecification;

    expect(findRadarAnchorLayer(style)).toBeUndefined();
  });
});

describe('stripUsgsWhiteBorder flood fill', () => {
  it('leaves tiles without edge white runs untouched, preserving interior white roofs/snow', () => {
    const data = makeTileRgba(40, 80, 55);
    paintRect(data, 100, 100, 24, 24, 255, 255, 255);

    const res = stripUsgsWhiteBorder(data);
    expect(res).toEqual({ modified: false, anyOpaque: true });
    expect(alphaAt(data, 110, 110)).toBe(255);
  });

  it('ignores short (< 6 px) white edge touches such as roads meeting a tile boundary', () => {
    const data = makeTileRgba(45, 70, 50);
    paintRect(data, 120, 0, 4, 20, 255, 255, 255);

    const res = stripUsgsWhiteBorder(data);
    expect(res).toEqual({ modified: false, anyOpaque: true });
    expect(alphaAt(data, 121, 0)).toBe(255);
  });

  it('marks fully white exterior placeholder tiles as transparent with anyOpaque=false', () => {
    const data = makeTileRgba(255, 255, 255);

    const res = stripUsgsWhiteBorder(data);
    expect(res).toEqual({ modified: true, anyOpaque: false });
    expect(alphaAt(data, 0, 0)).toBe(0);
    expect(alphaAt(data, 128, 128)).toBe(0);
  });

  it('clears border-connected white cutout while preserving interior white roofs in straddling tiles', () => {
    const data = makeTileRgba(40, 75, 48);
    // Exterior white cutout along top-left border
    paintRect(data, 0, 0, 64, 48, 255, 255, 255);
    // Subtle JPEG compression ringing adjacent to the pure-white cutout
    paintRect(data, 64, 0, 2, 48, 247, 247, 247);
    // Isolated interior bright white roof/snow inside valid US imagery
    paintRect(data, 180, 180, 16, 16, 255, 255, 255);

    const res = stripUsgsWhiteBorder(data);
    expect(res).toEqual({ modified: true, anyOpaque: true });
    expect(alphaAt(data, 10, 10)).toBe(0);
    expect(alphaAt(data, 65, 10)).toBe(0);
    expect(alphaAt(data, 120, 120)).toBe(255);
    expect(alphaAt(data, 188, 188)).toBe(255);
  });
});
