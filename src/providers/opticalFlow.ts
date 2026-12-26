/**
 * Seamless Cross-Tile Optical Flow Estimator & Advection Engine.
 *
 * Key invariant — ZERO tile-boundary seams:
 * Every tile (z, x, y) is stitched with a `PAD_RATIO` (80 px at 256 px res) halo copied from
 * its 8 surrounding neighbor tiles (x±1, y±1). Optical flow is evaluated on a world-aligned
 * 9×9 vertex grid (0/8..8/8 of the tile) using symmetric patches inside the padded halo, so
 * the motion vector at the right edge of tile (x, y) is BIT-FOR-BIT IDENTICAL to the motion
 * vector at the left edge of tile (x+1, y) — and backward-advection seamlessly pulls storm
 * pixels straight across tile boundaries with zero black gaps or shear cracks!
 */

export const FLOW_GRID_STEPS = 8;
/** 9×9 world-aligned corner vertices spanning [0..8] so opposite tile borders share identical nodes */
export const FLOW_VERTS = FLOW_GRID_STEPS + 1;
/** 11×11 world-aligned padded vertex ring (-1..9) so 3×3 smoothing stays bit-for-bit identical across seams */
export const FLOW_RING_VERTS = FLOW_VERTS + 2;
/** Maximum UV displacement represented in the 8-bit GPU flow texture (~14% of tile width) */
export const MAX_FLOW_UV = 0.14;
/** Halo padding ratio (20/64 = 80 px at 256 px res -> zero clipping on 11×11 ring + covers +45m @ 120 km/h) */
export const PAD_RATIO = 20 / 64;

export interface OpticalFlowPrior {
  /** 11 (preferred 11×11 ring -1..9) or 9 (9×9 inner vertices 0..8) */
  dim: number;
  /** Physical displacement from prev -> curr in normalized tile UV space (NaN where unavailable) */
  du: Float32Array;
  dv: Float32Array;
}

export interface OpticalFlowField {
  /** Number of vertices per axis (9 -> indices 0..8 matching tile fractions 0/8..8/8) */
  dim: number;
  /** Displacement from prev -> curr in normalized tile UV space [-MAX_FLOW_UV, +MAX_FLOW_UV] */
  du: Float32Array;
  dv: Float32Array;
  hasMotion: boolean;
}

export interface PaddedField {
  data: Uint8Array;
  size: number;
  resPx: number;
  padPx: number;
}

function copyNeighborTileRegion(
  tile: Uint8Array | undefined,
  minTileLen: number,
  safeRes: number,
  safePad: number,
  size: number,
  dy: number,
  dx: number,
  out: Uint8Array,
): void {
  const dstW = dx === 0 ? safeRes : safePad;
  const dstH = dy === 0 ? safeRes : safePad;
  if (!tile || tile.length < minTileLen || dstW <= 0 || dstH <= 0) return;

  const dstY0 = dy === -1 ? 0 : dy === 0 ? safePad : safePad + safeRes;
  const srcY0 = dy === -1 ? safeRes - safePad : 0;
  const dstX0 = dx === -1 ? 0 : dx === 0 ? safePad : safePad + safeRes;
  const srcX0 = dx === -1 ? safeRes - safePad : 0;

  for (let row = 0; row < dstH; row++) {
    const srcOff = (srcY0 + row) * safeRes + srcX0;
    const dstOff = (dstY0 + row) * size + dstX0;
    out.set(tile.subarray(srcOff, srcOff + dstW), dstOff);
  }
}

/**
 * Stitches a center tile `packedField` (`resPx × resPx`) with a `padPx` border halo copied from
 * its 3×3 neighborhood (`neighbors[dy + 1][dx + 1]` where `(0,0)` is center).
 * Missing off-edge neighbors gracefully repeat border pixels rather than leaving black voids.
 */
export function buildPaddedField(
  neighbors: Array<Uint8Array | undefined>, // length 9, row-major (dy=-1..1, dx=-1..1)
  resPx: number,
  padPx: number,
): PaddedField {
  const safeRes = Number.isInteger(resPx) && resPx > 0 ? resPx : 0;
  const safePad = Number.isInteger(padPx) && padPx >= 0 ? Math.min(padPx, safeRes) : 0;
  const size = safeRes + safePad * 2;
  const out = new Uint8Array(size * size);
  if (safeRes === 0) {
    return { data: out, size: 0, resPx: 0, padPx: 0 };
  }
  const minTileLen = safeRes * safeRes;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      copyNeighborTileRegion(
        neighbors[(dy + 1) * 3 + (dx + 1)],
        minTileLen,
        safeRes,
        safePad,
        size,
        dy,
        dx,
        out,
      );
    }
  }

  return { data: out, size, resPx: safeRes, padPx: safePad };
}

const WORK_CENTER = 64;
const WORK_PAD = 20; // matches PAD_RATIO = 20 / 64 -> zero clipping across all 11x11 ring vertices!
const WORK_SIZE = WORK_CENTER + WORK_PAD * 2; // 104
const MAX_SHIFT = 6;
const BLIND_MAX_SHIFT = 5;
const HALF_PATCH = 5;

function downsamplePaddedIntensity(padded: PaddedField): Uint8Array {
  const out = new Uint8Array(WORK_SIZE * WORK_SIZE);
  if (!padded || padded.size <= 0 || padded.data.length < padded.size * padded.size) {
    return out;
  }
  const step = padded.size / WORK_SIZE;
  for (let y = 0; y < WORK_SIZE; y++) {
    const sy0 = Math.floor(y * step);
    const sy1 = Math.min(padded.size, Math.max(sy0 + 1, Math.floor((y + 1) * step)));
    const rowOut = y * WORK_SIZE;
    for (let x = 0; x < WORK_SIZE; x++) {
      const sx0 = Math.floor(x * step);
      const sx1 = Math.min(padded.size, Math.max(sx0 + 1, Math.floor((x + 1) * step)));
      let sum = 0;
      let cnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const row = sy * padded.size;
        for (let sx = sx0; sx < sx1; sx++) {
          sum += (padded.data[row + sx] & 63) << 1;
          cnt++;
        }
      }
      out[rowOut + x] = cnt > 0 ? Math.round(sum / cnt) : 0;
    }
  }
  return out;
}

function countActiveWorkPixels(b: Uint8Array): number {
  let active = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] > 7) active++;
  }
  return active;
}

function buildPriorDisplacementArrays(prior: OpticalFlowPrior | null | undefined): {
  priorDxArr: Float32Array;
  priorDyArr: Float32Array;
  priorValidMask: Uint8Array;
} {
  const ringN = FLOW_RING_VERTS;
  const priorDxArr = new Float32Array(ringN * ringN);
  const priorDyArr = new Float32Array(ringN * ringN);
  const priorValidMask = new Uint8Array(ringN * ringN);

  if (
    !prior ||
    (prior.dim !== ringN && prior.dim !== FLOW_VERTS) ||
    prior.du.length < prior.dim * prior.dim ||
    prior.dv.length < prior.dim * prior.dim
  ) {
    return { priorDxArr, priorDyArr, priorValidMask };
  }

  for (let ry = 0; ry < ringN; ry++) {
    const py = prior.dim === ringN ? ry : Math.max(0, Math.min(FLOW_VERTS - 1, ry - 1));
    for (let rx = 0; rx < ringN; rx++) {
      const px = prior.dim === ringN ? rx : Math.max(0, Math.min(FLOW_VERTS - 1, rx - 1));
      const pIdx = py * prior.dim + px;
      const pu = prior.du[pIdx];
      const pv = prior.dv[pIdx];
      if (Number.isFinite(pu) && Number.isFinite(pv)) {
        const rIdx = ry * ringN + rx;
        priorDxArr[rIdx] = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, pu * WORK_CENTER));
        priorDyArr[rIdx] = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, pv * WORK_CENTER));
        priorValidMask[rIdx] = 1;
      }
    }
  }
  return { priorDxArr, priorDyArr, priorValidMask };
}

function evalGlobalShiftScore(a: Uint8Array, b: Uint8Array, dx: number, dy: number): number {
  let sad = 0;
  let samples = 0;
  for (let y = WORK_PAD; y < WORK_PAD + WORK_CENTER; y += 2) {
    const rA = y * WORK_SIZE;
    const rB = (y + dy) * WORK_SIZE;
    for (let x = WORK_PAD; x < WORK_PAD + WORK_CENTER; x += 2) {
      const va = a[rA + x];
      const vb = b[rB + x + dx];
      if (va < 6 && vb < 6) continue;
      sad += Math.abs(va - vb);
      samples++;
    }
  }
  if (samples < 8) return Infinity;
  return sad / samples + (dx * dx + dy * dy) * 0.2;
}

function findBlindFallbackVelocity(a: Uint8Array, b: Uint8Array): [number, number] {
  let bestFallback = Infinity;
  let fallbackDx = 0;
  let fallbackDy = 0;
  for (let dy = -BLIND_MAX_SHIFT; dy <= BLIND_MAX_SHIFT; dy++) {
    for (let dx = -BLIND_MAX_SHIFT; dx <= BLIND_MAX_SHIFT; dx++) {
      const score = evalGlobalShiftScore(a, b, dx, dy);
      if (score < bestFallback) {
        bestFallback = score;
        fallbackDx = dx;
        fallbackDy = dy;
      }
    }
  }
  return [fallbackDx, fallbackDy];
}

function hasLocalPatchEnergy(a: Uint8Array, b: Uint8Array, cx: number, cy: number): boolean {
  let energy = 0;
  for (let py = -HALF_PATCH; py <= HALF_PATCH; py += 2) {
    const yy = cy + py;
    if (yy < 0 || yy >= WORK_SIZE) continue;
    const row = yy * WORK_SIZE;
    for (let px = -HALF_PATCH; px <= HALF_PATCH; px += 2) {
      const xx = cx + px;
      if (xx < 0 || xx >= WORK_SIZE) continue;
      if (a[row + xx] > 7 || b[row + xx] > 7) energy++;
    }
  }
  return energy >= 4;
}

function evalPatchSadMean(
  a: Uint8Array,
  b: Uint8Array,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  let sad = 0;
  let cnt = 0;
  for (let py = -HALF_PATCH; py <= HALF_PATCH; py += 2) {
    const ay = cy + py;
    const by = ay + dy;
    if (ay < 0 || ay >= WORK_SIZE || by < 0 || by >= WORK_SIZE) continue;
    const rA = ay * WORK_SIZE;
    const rB = by * WORK_SIZE;
    for (let px = -HALF_PATCH; px <= HALF_PATCH; px += 2) {
      const ax = cx + px;
      const bx = ax + dx;
      if (ax < 0 || ax >= WORK_SIZE || bx < 0 || bx >= WORK_SIZE) continue;
      sad += Math.abs(a[rA + ax] - b[rB + bx]);
      cnt++;
    }
  }
  return cnt < 10 ? Infinity : sad / cnt;
}

function refineWithSteeringPrior(
  a: Uint8Array,
  b: Uint8Array,
  cx: number,
  cy: number,
  pDx: number,
  pDy: number,
): [number, number] {
  const cDx = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, Math.round(pDx)));
  const cDy = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, Math.round(pDy)));
  const priorSad = evalPatchSadMean(a, b, cx, cy, cDx, cDy);
  let bestSad = priorSad;
  let bestScore = priorSad + ((cDx - pDx) * (cDx - pDx) + (cDy - pDy) * (cDy - pDy)) * 0.45;
  let coarseDx = cDx;
  let coarseDy = cDy;

  for (let oy = -2; oy <= 2; oy += 2) {
    for (let ox = -2; ox <= 2; ox += 2) {
      if (ox === 0 && oy === 0) continue;
      const dx = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, cDx + ox));
      const dy = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, cDy + oy));
      const sadMean = evalPatchSadMean(a, b, cx, cy, dx, dy);
      const score = sadMean + ((dx - pDx) * (dx - pDx) + (dy - pDy) * (dy - pDy)) * 0.45;
      if (score < bestScore) {
        bestScore = score;
        bestSad = sadMean;
        coarseDx = dx;
        coarseDy = dy;
      }
    }
  }

  let bestDx = coarseDx;
  let bestDy = coarseDy;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (ox === 0 && oy === 0) continue;
      const dx = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, coarseDx + ox));
      const dy = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, coarseDy + oy));
      const sadMean = evalPatchSadMean(a, b, cx, cy, dx, dy);
      const score = sadMean + ((dx - pDx) * (dx - pDx) + (dy - pDy) * (dy - pDy)) * 0.45;
      if (score < bestScore) {
        bestScore = score;
        bestSad = sadMean;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  if (!Number.isFinite(bestSad) || priorSad - bestSad < 0.6) {
    return [pDx, pDy];
  }
  return [bestDx, bestDy];
}

function searchBlindFlow(a: Uint8Array, b: Uint8Array, cx: number, cy: number): [number, number] {
  let bestScore = Infinity;
  let coarseDx = 0;
  let coarseDy = 0;

  for (let dy = -4; dy <= 4; dy += 2) {
    for (let dx = -4; dx <= 4; dx += 2) {
      const score = evalPatchSadMean(a, b, cx, cy, dx, dy) + (dx * dx + dy * dy) * 0.28;
      if (score < bestScore) {
        bestScore = score;
        coarseDx = dx;
        coarseDy = dy;
      }
    }
  }

  let bestDx = coarseDx;
  let bestDy = coarseDy;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (ox === 0 && oy === 0) continue;
      const dx = Math.max(-BLIND_MAX_SHIFT, Math.min(BLIND_MAX_SHIFT, coarseDx + ox));
      const dy = Math.max(-BLIND_MAX_SHIFT, Math.min(BLIND_MAX_SHIFT, coarseDy + oy));
      const score = evalPatchSadMean(a, b, cx, cy, dx, dy) + (dx * dx + dy * dy) * 0.28;
      if (score < bestScore) {
        bestScore = score;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }
  return [bestDx, bestDy];
}

function smoothVertexVelocity(
  ry: number,
  rx: number,
  rawDx: Float32Array,
  rawDy: Float32Array,
  validMask: Uint8Array,
): { vx: number; vy: number } | null {
  const ringN = FLOW_RING_VERTS;
  let sx = 0;
  let sy = 0;
  let w = 0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const nIdx = (ry + oy) * ringN + (rx + ox);
      if (!validMask[nIdx]) continue;
      const k = ox === 0 && oy === 0 ? 4 : ox === 0 || oy === 0 ? 2 : 1;
      sx += rawDx[nIdx] * k;
      sy += rawDy[nIdx] * k;
      w += k;
    }
  }
  return w > 0 ? { vx: sx / w, vy: sy / w } : null;
}

function smoothInnerFlowField(
  rawDx: Float32Array,
  rawDy: Float32Array,
  validMask: Uint8Array,
  priorDxArr: Float32Array,
  priorDyArr: Float32Array,
  priorValidMask: Uint8Array,
  a: Uint8Array,
  b: Uint8Array,
): { du: Float32Array; dv: Float32Array; maxMag: number } {
  const ringN = FLOW_RING_VERTS;
  const du = new Float32Array(FLOW_VERTS * FLOW_VERTS);
  const dv = new Float32Array(FLOW_VERTS * FLOW_VERTS);
  let fallback: [number, number] | null = null;
  let maxMag = 0;

  for (let gy = 0; gy < FLOW_VERTS; gy++) {
    const ry = gy + 1;
    for (let gx = 0; gx < FLOW_VERTS; gx++) {
      const rx = gx + 1;
      const centerRingIdx = ry * ringN + rx;
      const smoothed = smoothVertexVelocity(ry, rx, rawDx, rawDy, validMask);
      let vx: number;
      let vy: number;
      if (smoothed) {
        vx = smoothed.vx;
        vy = smoothed.vy;
      } else if (priorValidMask[centerRingIdx]) {
        vx = priorDxArr[centerRingIdx];
        vy = priorDyArr[centerRingIdx];
      } else {
        if (!fallback) fallback = findBlindFallbackVelocity(a, b);
        vx = fallback[0];
        vy = fallback[1];
      }
      const uVal = Math.max(-MAX_FLOW_UV, Math.min(MAX_FLOW_UV, vx / WORK_CENTER));
      const vVal = Math.max(-MAX_FLOW_UV, Math.min(MAX_FLOW_UV, vy / WORK_CENTER));
      const idx = gy * FLOW_VERTS + gx;
      du[idx] = uVal;
      dv[idx] = vVal;
      const mag = Math.hypot(uVal, vVal);
      if (mag > maxMag) maxMag = mag;
    }
  }
  return { du, dv, maxMag };
}

/**
 * Estimates a world-aligned, C⁰-continuous 9×9 optical flow field from `prevPadded` to `currPadded`.
 *
 * When a physical `prior` (from NEXRAD storm cells or 700/500 hPa steering winds) is provided:
 * - Centers each vertex's block match at `round(prior)` with a tighter ±3 px local refinement
 *   window (17 checks vs 34 blind) and skips the 121-shift global fallback scan (~2.5× faster!).
 * - Regularizes softly toward the physical prior instead of `(0, 0)` and falls back to the smooth
 *   sub-pixel prior on low-texture stratiform patches (`contrast < 0.6`) or quiet skies.
 * - Keeps all shifts strictly inside `[-6..+6]` (`by ∈ [1..103]`) with exact world-aligned 11×11
 *   ring priors so adjacent tiles remain BIT-FOR-BIT IDENTICAL across every seam!
 */
export function estimatePaddedOpticalFlow(
  prevPadded: PaddedField,
  currPadded: PaddedField,
  prior?: OpticalFlowPrior | null,
): OpticalFlowField {
  const a = downsamplePaddedIntensity(prevPadded);
  const b = downsamplePaddedIntensity(currPadded);

  if (countActiveWorkPixels(b) < 10) {
    return {
      dim: FLOW_VERTS,
      du: new Float32Array(FLOW_VERTS * FLOW_VERTS),
      dv: new Float32Array(FLOW_VERTS * FLOW_VERTS),
      hasMotion: false,
    };
  }

  const ringN = FLOW_RING_VERTS;
  const rawDx = new Float32Array(ringN * ringN);
  const rawDy = new Float32Array(ringN * ringN);
  const validMask = new Uint8Array(ringN * ringN);
  const { priorDxArr, priorDyArr, priorValidMask } = buildPriorDisplacementArrays(prior);

  const step = WORK_CENTER / FLOW_GRID_STEPS; // 8px in 104×104 space
  for (let ry = 0; ry < ringN; ry++) {
    const cy = WORK_PAD + (ry - 1) * step; // 12..92
    for (let rx = 0; rx < ringN; rx++) {
      const cx = WORK_PAD + (rx - 1) * step; // 12..92
      if (!hasLocalPatchEnergy(a, b, cx, cy)) continue;

      const rIdx = ry * ringN + rx;
      const [vx, vy] = priorValidMask[rIdx]
        ? refineWithSteeringPrior(a, b, cx, cy, priorDxArr[rIdx], priorDyArr[rIdx])
        : searchBlindFlow(a, b, cx, cy);
      rawDx[rIdx] = vx;
      rawDy[rIdx] = vy;
      validMask[rIdx] = 1;
    }
  }

  const { du, dv, maxMag } = smoothInnerFlowField(
    rawDx,
    rawDy,
    validMask,
    priorDxArr,
    priorDyArr,
    priorValidMask,
    a,
    b,
  );

  return {
    dim: FLOW_VERTS,
    du,
    dv,
    hasMotion: maxMag > 0.002,
  };
}

/**
 * Convenience single-tile optical flow estimator (wraps single tiles in edge-clamped padding).
 */
export function estimateOpticalFlow(
  prevField: Uint8Array,
  currField: Uint8Array,
  resPx: number,
): OpticalFlowField {
  const padPx = Math.round(resPx * PAD_RATIO);
  const pPrev = buildPaddedField(
    [
      undefined,
      undefined,
      undefined,
      undefined,
      prevField,
      undefined,
      undefined,
      undefined,
      undefined,
    ],
    resPx,
    padPx,
  );
  const pCurr = buildPaddedField(
    [
      undefined,
      undefined,
      undefined,
      undefined,
      currField,
      undefined,
      undefined,
      undefined,
      undefined,
    ],
    resPx,
    padPx,
  );
  return estimatePaddedOpticalFlow(pPrev, pCurr);
}

export interface NowcastAdvectOptions {
  /** Optional padded 3×3 NOAA 1 km Echo Tops heightfield (bytes 0..255 -> 0..70 kft) */
  echoTopPadded?: PaddedField | null;
}

function sampleEchoTopRetention(
  echoData: Uint8Array | null,
  echoSize: number,
  echoScale: number,
  sx: number,
  sy: number,
  steps15: number,
  safeDecay: number,
): number {
  if (!echoData) return safeDecay;
  const ex = Math.min(echoSize - 1, Math.max(0, Math.round(sx * echoScale)));
  const ey = Math.min(echoSize - 1, Math.max(0, Math.round(sy * echoScale)));
  const echoByte = echoData[ey * echoSize + ex];
  if (echoByte <= 0) return safeDecay;
  // Matches ECHO_TOP_MAX_KFT = 70 in echoTopsDecoder.ts
  const kft = (echoByte / 255) * 70;
  const t = kft <= 15 ? 0 : kft >= 32 ? 1 : (kft - 15) / 17;
  const stepRetention = 0.88 + t * 0.1;
  return Math.max(0.55, Math.min(0.99, Math.pow(stepRetention, steps15)));
}

function voteWeightedPrecipClass(
  weights: Float32Array,
  p00: number,
  p10: number,
  p01: number,
  p11: number,
  v00: number,
  v10: number,
  v01: number,
  v11: number,
  fx: number,
  fy: number,
): number {
  weights[0] = 0;
  weights[1] = 0;
  weights[2] = 0;
  weights[3] = 0;
  weights[(p00 >> 6) & 3] += v00 * (1 - fx) * (1 - fy);
  weights[(p10 >> 6) & 3] += v10 * fx * (1 - fy);
  weights[(p01 >> 6) & 3] += v01 * (1 - fx) * fy;
  weights[(p11 >> 6) & 3] += v11 * fx * fy;

  let bestCls = 0;
  let bestW = weights[0];
  for (let c = 1; c < 4; c++) {
    if (weights[c] > bestW) {
      bestW = weights[c];
      bestCls = c;
    }
  }
  return bestCls;
}

function isInvalidAdvectInput(currPadded: PaddedField, flow: OpticalFlowField): boolean {
  const { data, size, resPx } = currPadded;
  return (
    !Number.isInteger(resPx) ||
    resPx <= 0 ||
    !Number.isInteger(size) ||
    size <= 1 ||
    data.length < size * size ||
    !flow ||
    flow.dim < 2 ||
    flow.du.length < flow.dim * flow.dim ||
    flow.dv.length < flow.dim * flow.dim
  );
}

/**
 * Backward-advects `currPadded` forward in time along `flow * scale` with bilinear sampling
 * directly across the `padPx` neighbor halo — producing a 100% seamless `resPx × resPx` tile
 * with ZERO black boundary gaps and ZERO shear seams!
 *
 * When a cached padded NOAA Echo Tops heightfield is supplied, modulates per-pixel reflectivity
 * persistence at the Lagrangian source coordinate `(sx, sy)`:
 * - Deep convective cores (>= 32 kft): ~0.98× retention per 15-min step
 * - Shallow dying stratiform drizzle (<= 15 kft): ~0.88× retention per 15-min step
 */
export function advectPaddedNowcastField(
  currPadded: PaddedField,
  flow: OpticalFlowField,
  scale: number,
  confidenceDecay = 0.94,
  options?: NowcastAdvectOptions,
): Uint8Array {
  const { data, size, resPx, padPx } = currPadded;
  if (isInvalidAdvectInput(currPadded, flow)) {
    return new Uint8Array(resPx > 0 ? resPx * resPx : 0);
  }
  const out = new Uint8Array(resPx * resPx);
  const dim = flow.dim; // 9 (vertices 0..8 spanning 0..resPx)
  const maxPadded = size - 1;
  const safeScale = Number.isFinite(scale) ? scale : 0;
  const safeDecay = Number.isFinite(confidenceDecay)
    ? Math.max(0, Math.min(1, confidenceDecay))
    : 0.94;
  const maxShift = Math.max(0, padPx - 1);

  const rawEchoPad = options?.echoTopPadded ?? null;
  const echoPad =
    rawEchoPad && rawEchoPad.size > 0 && rawEchoPad.data.length >= rawEchoPad.size * rawEchoPad.size
      ? rawEchoPad
      : null;
  const echoData = echoPad ? echoPad.data : null;
  const echoSize = echoPad ? echoPad.size : 0;
  const echoScale = echoPad ? echoSize / size : 0;
  // Approximate number of 15-min steps (typical base-prev dt is ~12 min -> scale 1.25 ≈ 1 step)
  const steps15 = Math.max(0.5, Math.min(4.5, safeScale * 0.8));
  const classWeights = new Float32Array(4);

  for (let y = 0; y < resPx; y++) {
    const fv = ((y + 0.5) / resPx) * (dim - 1);
    const r0 = Math.min(dim - 2, Math.floor(fv));
    const ty = fv - r0;
    const rowOut = y * resPx;

    for (let x = 0; x < resPx; x++) {
      const fu = ((x + 0.5) / resPx) * (dim - 1);
      const c0 = Math.min(dim - 2, Math.floor(fu));
      const tx = fu - c0;

      const i00 = r0 * dim + c0;
      const i10 = i00 + 1;
      const i01 = i00 + dim;
      const i11 = i01 + 1;

      const du0 = flow.du[i00] + (flow.du[i10] - flow.du[i00]) * tx;
      const du1 = flow.du[i01] + (flow.du[i11] - flow.du[i01]) * tx;
      const dv0 = flow.dv[i00] + (flow.dv[i10] - flow.dv[i00]) * tx;
      const dv1 = flow.dv[i01] + (flow.dv[i11] - flow.dv[i01]) * tx;

      const rawShiftX = (du0 + (du1 - du0) * ty) * resPx * safeScale;
      const rawShiftY = (dv0 + (dv1 - dv0) * ty) * resPx * safeScale;
      const shiftX = Number.isFinite(rawShiftX)
        ? Math.max(-maxShift, Math.min(maxShift, rawShiftX))
        : 0;
      const shiftY = Number.isFinite(rawShiftY)
        ? Math.max(-maxShift, Math.min(maxShift, rawShiftY))
        : 0;

      const sx = padPx + x - shiftX;
      const sy = padPx + y - shiftY;
      if (sx < 0 || sx >= maxPadded || sy < 0 || sy >= maxPadded) continue;

      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;

      const row0 = iy * size + ix;
      const row1 = row0 + size;
      const p00 = data[row0];
      const p10 = data[row0 + 1];
      const p01 = data[row1];
      const p11 = data[row1 + 1];

      const v00 = p00 & 63;
      const v10 = p10 & 63;
      const v01 = p01 & 63;
      const v11 = p11 & 63;

      const vTop = v00 + (v10 - v00) * fx;
      const vBot = v01 + (v11 - v01) * fx;
      const pixelDecay = sampleEchoTopRetention(
        echoData,
        echoSize,
        echoScale,
        sx,
        sy,
        steps15,
        safeDecay,
      );
      const val = Math.round((vTop + (vBot - vTop) * fy) * pixelDecay);
      if (val <= 1) continue;

      const bestCls = voteWeightedPrecipClass(
        classWeights,
        p00,
        p10,
        p01,
        p11,
        v00,
        v10,
        v01,
        v11,
        fx,
        fy,
      );
      out[rowOut + x] = (bestCls << 6) | Math.min(63, val);
    }
  }

  return out;
}

export interface HrrrBlendBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

// Exact IEM HRRR 4326 raster cutoff (`refd_0060.wld`: -126..-65 lon, 23.2..50.0 lat)
const HRRR_EDGE_WEST = -126.0;
const HRRR_EDGE_EAST = -65.0;
const HRRR_EDGE_SOUTH = 23.2;
const HRRR_EDGE_NORTH = 50.0;
const HRRR_EDGE_PAD_DEG = 0.08;
const HRRR_FEATHER_DEG = 1.8;

function edgeFeather1D(coord: number, minEdge: number, maxEdge: number): number {
  const dMin = coord - (minEdge + HRRR_EDGE_PAD_DEG);
  const dMax = maxEdge - HRRR_EDGE_PAD_DEG - coord;
  const d = Math.min(dMin, dMax);
  if (d <= 0) return 0;
  if (d >= HRRR_FEATHER_DEG) return 1;
  const t = d / HRRR_FEATHER_DEG;
  return t * t * (3 - 2 * t);
}

type HrrrFeatherResult =
  | { kind: 'outside' }
  | { kind: 'inside' }
  | { kind: 'feathered'; colMask: Float32Array; rowMask: Float32Array };

function computeHrrrFeatherMasks(
  tileBounds: HrrrBlendBounds | null | undefined,
  resPx: number,
  len: number,
): HrrrFeatherResult {
  const validBounds =
    tileBounds &&
    Number.isFinite(tileBounds.west) &&
    Number.isFinite(tileBounds.east) &&
    Number.isFinite(tileBounds.south) &&
    Number.isFinite(tileBounds.north) &&
    tileBounds.east > tileBounds.west &&
    tileBounds.north > tileBounds.south;
  if (!validBounds || !tileBounds || resPx * resPx !== len) {
    return { kind: 'inside' };
  }

  const fullyOutside =
    tileBounds.east <= HRRR_EDGE_WEST + HRRR_EDGE_PAD_DEG ||
    tileBounds.west >= HRRR_EDGE_EAST - HRRR_EDGE_PAD_DEG ||
    tileBounds.north <= HRRR_EDGE_SOUTH + HRRR_EDGE_PAD_DEG ||
    tileBounds.south >= HRRR_EDGE_NORTH - HRRR_EDGE_PAD_DEG;
  if (fullyOutside) return { kind: 'outside' };

  const coreMinLon = HRRR_EDGE_WEST + HRRR_EDGE_PAD_DEG + HRRR_FEATHER_DEG;
  const coreMaxLon = HRRR_EDGE_EAST - HRRR_EDGE_PAD_DEG - HRRR_FEATHER_DEG;
  const coreMinLat = HRRR_EDGE_SOUTH + HRRR_EDGE_PAD_DEG + HRRR_FEATHER_DEG;
  const coreMaxLat = HRRR_EDGE_NORTH - HRRR_EDGE_PAD_DEG - HRRR_FEATHER_DEG;
  const straddlesEdge =
    tileBounds.west < coreMinLon ||
    tileBounds.east > coreMaxLon ||
    tileBounds.south < coreMinLat ||
    tileBounds.north > coreMaxLat;
  if (!straddlesEdge) return { kind: 'inside' };

  const colMask = new Float32Array(resPx);
  const rowMask = new Float32Array(resPx);
  const lonSpan = tileBounds.east - tileBounds.west;
  for (let x = 0; x < resPx; x++) {
    const lon = tileBounds.west + ((x + 0.5) / resPx) * lonSpan;
    colMask[x] = edgeFeather1D(lon, HRRR_EDGE_WEST, HRRR_EDGE_EAST);
  }
  const radN = (Math.max(-85, Math.min(85, tileBounds.north)) * Math.PI) / 180;
  const radS = (Math.max(-85, Math.min(85, tileBounds.south)) * Math.PI) / 180;
  const myN = (1 - Math.log(Math.tan(radN) + 1 / Math.cos(radN)) / Math.PI) / 2;
  const myS = (1 - Math.log(Math.tan(radS) + 1 / Math.cos(radS)) / Math.PI) / 2;
  const mySpan = myS - myN;
  for (let y = 0; y < resPx; y++) {
    const my = myN + ((y + 0.5) / resPx) * mySpan;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
    rowMask[y] = edgeFeather1D(lat, HRRR_EDGE_SOUTH, HRRR_EDGE_NORTH);
  }
  return { kind: 'feathered', colMask, rowMask };
}

function blendPackedPixel(pf: number, ph: number, weight: number): number {
  const vf = pf & 63;
  const vh = ph & 63;
  if (vf === 0 && vh === 0) return 0;
  const wfVal = vf * (1 - weight);
  const whVal = vh * weight;
  const val = Math.round(wfVal + whVal);
  if (val <= 1) return 0;
  const cf = (pf >> 6) & 3;
  const ch = (ph >> 6) & 3;
  const cls = whVal > wfVal ? ch : cf;
  return (cls << 6) | Math.min(63, val);
}

/**
 * Smoothly blends an advected optical-flow `packedField` with an aligned NOAA HRRR `packedField`
 * (or clear-sky dissipation inside the HRRR domain when `hrrrField === null && fadeToClear`).
 *
 * When `tileBounds` is supplied on a border tile straddling IEM's exact HRRR raster boundary
 * (`[-126..-65] × [23.2..50.0]`), applies a smooth ~150 km per-pixel cubic feather mask so
 * blended frames never show a hard rectangular cutoff across Atlantic Canada, northern Canada,
 * Mexico, or coastal oceans.
 * Uses weighted intensity blending plus dominant-weight precip-class voting so Rain / Snow /
 * Mix / Freezing Rain boundaries stay crisp without color-fringe artifacts.
 */
export function blendNowcastWithHrrr(
  flowField: Uint8Array,
  hrrrField: Uint8Array | null,
  hrrrWeight: number,
  fadeToClear = false,
  tileBounds?: HrrrBlendBounds | null,
): Uint8Array {
  if (!Number.isFinite(hrrrWeight) || flowField.length === 0) return flowField;
  const w = Math.max(0, Math.min(1, hrrrWeight));
  if (w <= 0.001) return flowField;
  const usableHrrr = hrrrField && hrrrField.length === flowField.length ? hrrrField : null;
  if (!usableHrrr && !fadeToClear) return flowField;

  const len = flowField.length;
  const resPx = Math.round(Math.sqrt(len));
  const feather = computeHrrrFeatherMasks(tileBounds, resPx, len);
  if (feather.kind === 'outside') return flowField;

  const out = new Uint8Array(len);
  if (feather.kind === 'inside') {
    for (let p = 0; p < len; p++) {
      out[p] = blendPackedPixel(flowField[p], usableHrrr ? usableHrrr[p] : 0, w);
    }
    return out;
  }

  for (let y = 0; y < resPx; y++) {
    const rm = feather.rowMask[y];
    const rowOff = y * resPx;
    for (let x = 0; x < resPx; x++) {
      const p = rowOff + x;
      const pf = flowField[p];
      const effW = w * rm * feather.colMask[x];
      if (effW <= 0.001) {
        out[p] = pf;
      } else {
        out[p] = blendPackedPixel(pf, usableHrrr ? usableHrrr[p] : 0, effW);
      }
    }
  }

  return out;
}

/**
 * Encodes a 9×9 OpticalFlowField into a 9×9 RGBA Uint8Array texture for GPU advection shaders.
 * R = du mapped [-MAX_FLOW_UV, +MAX_FLOW_UV] -> [0, 255] (128 = 0)
 * G = dv mapped [-MAX_FLOW_UV, +MAX_FLOW_UV] -> [0, 255] (128 = 0)
 */
export function encodeFlowToRgba(flow: OpticalFlowField): Uint8Array {
  if (!flow || !Number.isInteger(flow.dim) || flow.dim <= 0) return new Uint8Array(0);
  const n = flow.dim * flow.dim;
  const rgba = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const u = i < flow.du.length && Number.isFinite(flow.du[i]) ? flow.du[i] : 0;
    const v = i < flow.dv.length && Number.isFinite(flow.dv[i]) ? flow.dv[i] : 0;
    const r = Math.max(0, Math.min(255, Math.round(128 + (u / MAX_FLOW_UV) * 127)));
    const g = Math.max(0, Math.min(255, Math.round(128 + (v / MAX_FLOW_UV) * 127)));
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = 0;
    rgba[o + 3] = 255;
  }
  return rgba;
}
