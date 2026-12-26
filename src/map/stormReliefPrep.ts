import { PRECIP_CLASS_SHIFT, PRECIP_INTENSITY_MASK } from '../data/palettes';
import {
  getCachedEchoTopTile,
  requestEchoTopTileAsync,
  tileIntersectsNoaaEchoTops,
} from '../providers/echoTops';
import { buildPaddedField, type PaddedField } from '../providers/opticalFlow';
import type { TimelineFrame } from '../types/radar';
import type { LodTileCoord } from './stormReliefLod';

type EchoTopTileEntry = NonNullable<ReturnType<typeof getCachedEchoTopTile>>;

export interface EchoTopResolution {
  cachedH: EchoTopTileEntry | undefined;
  usedIsoA: string;
  usedHZ: number;
  usedHX: number;
  usedHY: number;
}

export interface DeferredEchoTopRequest {
  iso: string;
  z: number;
  x: number;
  y: number;
}

function clampMissingNeighborRegion(
  data: Uint8Array,
  center: Uint8Array,
  size: number,
  resPx: number,
  padPx: number,
  dx: number,
  dy: number,
): void {
  const dstY0 = dy === -1 ? 0 : dy === 0 ? padPx : padPx + resPx;
  const dstH = dy === 0 ? resPx : padPx;
  const dstX0 = dx === -1 ? 0 : dx === 0 ? padPx : padPx + resPx;
  const dstW = dx === 0 ? resPx : padPx;
  const edgeCol = dx === -1 ? 0 : resPx - 1;
  const fixedSrcRow = dy === -1 ? 0 : resPx - 1;

  for (let row = 0; row < dstH; row++) {
    const srcRowOff = (dy === 0 ? row : fixedSrcRow) * resPx;
    const dstRowOff = (dstY0 + row) * size + dstX0;
    if (dx === 0) {
      data.set(center.subarray(srcRowOff, srcRowOff + resPx), dstRowOff);
    } else {
      data.fill(center[srcRowOff + edgeCol], dstRowOff, dstRowOff + dstW);
    }
  }
}

/**
 * Stitches a 3x3 padded tile halo where verified clear-sky neighbors stay 0 while
 * uncached neighbors (e.g. across multi-zoom LOD transitions or while deferred neighbors
 * stream in) gracefully clamp-repeat the center tile edge so 3D canopies never plunge to 0 cliffs!
 */
export function buildClampedPaddedField(
  ring: Array<Uint8Array | undefined>,
  knownMask: number,
  resPx: number,
  padPx: number,
): PaddedField {
  const padded = buildPaddedField(ring, resPx, padPx);
  const center = ring[4];
  if (!center) return padded;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const idx = (dy + 1) * 3 + (dx + 1);
      // Skip neighbors that either provided real data OR are verified clear-sky
      if (ring[idx] || (knownMask & (1 << idx)) !== 0) continue;
      clampMissingNeighborRegion(padded.data, center, padded.size, resPx, padPx, dx, dy);
    }
  }
  return padded;
}

export function computeRingNeighborMask(
  ring: Array<Uint8Array | undefined>,
  knownMask: number,
): number {
  let mask = knownMask << 9;
  for (let i = 0; i < 9; i++) {
    if (ring[i]) mask |= 1 << i;
  }
  return mask;
}

function writePackedPixelRgba(rgba: Uint8Array, offset: number, packed: number): void {
  const level = packed & PRECIP_INTENSITY_MASK;
  const r = level === 0 ? 0 : Math.min(255, Math.round((level / 63) * 255));
  const cls = (packed >> PRECIP_CLASS_SHIFT) & 3;
  rgba[offset] = r;
  rgba[offset + 1] = cls === 1 ? r : 0;
  rgba[offset + 2] = cls === 2 ? r : 0;
  rgba[offset + 3] = cls === 3 ? r : 0;
}

export function packPaddedFieldRgba(
  padded: PaddedField,
  caPadded: PaddedField | null,
  rgba: Uint8Array,
): void {
  const size = padded.size;
  if (!caPadded) {
    const pixelCount = size * size;
    for (let p = 0; p < pixelCount; p++) {
      writePackedPixelRgba(rgba, p * 4, padded.data[p]);
    }
    return;
  }

  const ratio = caPadded.size / size;
  for (let y = 0; y < size; y++) {
    const cy = Math.min(caPadded.size - 1, Math.floor(y * ratio));
    const pRow = y * size;
    const cRow = cy * caPadded.size;
    for (let x = 0; x < size; x++) {
      const cx = Math.min(caPadded.size - 1, Math.floor(x * ratio));
      const p0 = padded.data[pRow + x];
      const p1 = caPadded.data[cRow + cx];
      const packed = (p1 & PRECIP_INTENSITY_MASK) > (p0 & PRECIP_INTENSITY_MASK) ? p1 : p0;
      writePackedPixelRgba(rgba, (pRow + x) * 4, packed);
    }
  }
}

function findAncestorEchoTopTile(
  isoTime: string,
  srcZ: number,
  srcX: number,
  srcY: number,
  idealHZ: number,
): { entry: EchoTopTileEntry; z: number; x: number; y: number } | null {
  for (let pz = idealHZ - 1; pz >= Math.max(2, idealHZ - 4); pz--) {
    const px = srcX >> (srcZ - pz);
    const py = srcY >> (srcZ - pz);
    const parentH = getCachedEchoTopTile(isoTime, pz, px, py);
    if (parentH && ((!parentH.empty && parentH.heightField) || pz === idealHZ - 1)) {
      return { entry: parentH, z: pz, x: px, y: py };
    }
  }
  return null;
}

function findAdjacentPlaybackEchoTopTile(
  frames: TimelineFrame[],
  idxA: number,
  idealHZ: number,
  idealHX: number,
  idealHY: number,
): { entry: EchoTopTileEntry; isoTime: string } | null {
  const adjOffsets = [-1, 1, -2, 2];
  for (let ai = 0; ai < adjOffsets.length; ai++) {
    const adjIdx = idxA + adjOffsets[ai];
    if (adjIdx < 0 || adjIdx >= frames.length) continue;
    const adjFrame = frames[adjIdx];
    if (!adjFrame || adjFrame.kind === 'hrrr') continue;
    const adjH = getCachedEchoTopTile(adjFrame.isoTime, idealHZ, idealHX, idealHY);
    if (adjH && !adjH.empty && adjH.heightField) {
      return { entry: adjH, isoTime: adjFrame.isoTime };
    }
  }
  return null;
}

export function resolveEchoTopTileForFrame(
  srcZ: number,
  srcX: number,
  srcY: number,
  idealHZ: number,
  idealHX: number,
  idealHY: number,
  frames: TimelineFrame[],
  idxA: number,
  isPlaying: boolean,
): EchoTopResolution {
  const frameA = frames[idxA];
  let usedIsoA = frameA.isoTime;
  let usedHZ = idealHZ;
  let usedHX = idealHX;
  let usedHY = idealHY;
  let cachedH = getCachedEchoTopTile(frameA.isoTime, idealHZ, idealHX, idealHY);

  if (!cachedH) {
    requestEchoTopTileAsync(frameA.isoTime, idealHZ, idealHX, idealHY, 'high');
    const anc = findAncestorEchoTopTile(frameA.isoTime, srcZ, srcX, srcY, idealHZ);
    if (anc) {
      cachedH = anc.entry;
      usedHZ = anc.z;
      usedHX = anc.x;
      usedHY = anc.y;
    } else if (isPlaying && frames.length > 1) {
      const adj = findAdjacentPlaybackEchoTopTile(frames, idxA, idealHZ, idealHX, idealHY);
      if (adj) {
        cachedH = adj.entry;
        usedIsoA = adj.isoTime;
      }
    }
  }

  return { cachedH, usedIsoA, usedHZ, usedHX, usedHY };
}

export function queueMissingEchoTopNeighbors(
  iso: string,
  z: number,
  x: number,
  y: number,
  knownMask: number,
  out: DeferredEchoTopRequest[],
): void {
  const hn = 2 ** z;
  if (x > 0 && (knownMask & (1 << 3)) === 0) out.push({ iso, z, x: x - 1, y });
  if (x < hn - 1 && (knownMask & (1 << 5)) === 0) out.push({ iso, z, x: x + 1, y });
  if (y > 0 && (knownMask & (1 << 1)) === 0) out.push({ iso, z, x, y: y - 1 });
  if (y < hn - 1 && (knownMask & (1 << 7)) === 0) out.push({ iso, z, x, y: y + 1 });
}

export function prewarmPlaybackEchoTops(
  lodTiles: LodTileCoord[],
  frames: TimelineFrame[],
  idxA: number,
  idxB: number,
  lastSig: string,
): string {
  const first = lodTiles[0];
  const last = lodTiles[lodTiles.length - 1];
  const prewarmSig = `${idxA}|${frames.length}|${lodTiles.length}|${first.srcZ}/${first.srcX}/${first.srcY}|${last.srcZ}/${last.srcX}/${last.srcY}`;
  if (prewarmSig === lastSig) return lastSig;

  const uniqueHeightTiles: Array<{ z: number; x: number; y: number }> = [];
  const seen = new Set<string>();
  for (let ti = 0; ti < lodTiles.length; ti++) {
    const { srcZ, srcX, srcY } = lodTiles[ti];
    const hZ = Math.max(1, Math.min(7, srcZ));
    const hx = srcX >> (srcZ - hZ);
    const hy = srcY >> (srcZ - hZ);
    const hk = `${hZ}/${hx}/${hy}`;
    if (seen.has(hk)) continue;
    seen.add(hk);
    if (tileIntersectsNoaaEchoTops(hZ, hx, hy)) {
      uniqueHeightTiles.push({ z: hZ, x: hx, y: hy });
    }
  }

  const totalFrames = frames.length;
  for (let step = 0; step < totalFrames; step++) {
    const fi = (idxB + step) % totalFrames;
    const targetFrame = frames[fi];
    if (!targetFrame || targetFrame.kind === 'hrrr') continue;
    const prio: 'high' | 'low' = step <= 1 ? 'high' : 'low';
    for (let hi = 0; hi < uniqueHeightTiles.length; hi++) {
      const ht = uniqueHeightTiles[hi];
      requestEchoTopTileAsync(targetFrame.isoTime, ht.z, ht.x, ht.y, prio);
    }
  }

  return prewarmSig;
}
