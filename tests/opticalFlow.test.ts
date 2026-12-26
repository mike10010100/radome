import { describe, expect, it } from 'vitest';
import { PRECIP_CLASS_SHIFT, PRECIP_RAIN, PRECIP_SNOW } from '../src/data/palettes';
import {
  FLOW_VERTS,
  PAD_RATIO,
  advectPaddedNowcastField,
  blendNowcastWithHrrr,
  buildPaddedField,
  encodeFlowToRgba,
  estimateOpticalFlow,
  estimatePaddedOpticalFlow,
  type OpticalFlowField,
} from '../src/providers/opticalFlow';

function makeBlankField(resPx: number): Uint8Array {
  return new Uint8Array(resPx * resPx);
}

function paintBlob(
  field: Uint8Array,
  resPx: number,
  cx: number,
  cy: number,
  radius: number,
  intensity63: number,
  precipClass = PRECIP_RAIN,
): void {
  const packed = (precipClass << PRECIP_CLASS_SHIFT) | Math.min(63, intensity63);
  for (let y = Math.max(0, cy - radius); y <= Math.min(resPx - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(resPx - 1, cx + radius); x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= radius) {
        const taper = Math.max(8, Math.round(intensity63 * (1 - (dist / (radius + 1)) * 0.45)));
        field[y * resPx + x] = (precipClass << PRECIP_CLASS_SHIFT) | taper;
        if (dist === 0) field[y * resPx + x] = packed;
      }
    }
  }
}

describe('opticalFlow seamless stitching, estimation, advection & HRRR blend', () => {
  it('buildPaddedField stitches center and neighbor tiles seamlessly and leaves missing edges at 0', () => {
    const resPx = 8;
    const padPx = 2;
    const center = makeBlankField(resPx).fill(15);
    const west = makeBlankField(resPx).fill(42);
    const north = makeBlankField(resPx).fill(28);

    const padded = buildPaddedField(
      [undefined, north, undefined, west, center, undefined, undefined, undefined, undefined],
      resPx,
      padPx,
    );

    expect(padded.size).toBe(12);
    // West halo column (x=0..1, y=2..9) comes from west tile
    expect(padded.data[2 * 12 + 0]).toBe(42);
    // North halo row (y=0..1, x=2..9) comes from north tile
    expect(padded.data[3]).toBe(28);
    // Center tile starts at (2, 2)
    expect(padded.data[3 * 12 + 3]).toBe(15);
    // Missing east halo stays 0
    expect(padded.data[3 * 12 + 11]).toBe(0);
    // Invalid resPx safely returns empty
    expect(buildPaddedField([], 0, 2).size).toBe(0);
  });

  it('estimates eastward storm motion and reports no motion on empty skies', () => {
    const resPx = 64;
    const empty = makeBlankField(resPx);
    const noFlow = estimateOpticalFlow(empty, empty, resPx);
    expect(noFlow.hasMotion).toBe(false);
    expect(noFlow.dim).toBe(FLOW_VERTS);

    const prev = makeBlankField(resPx);
    const curr = makeBlankField(resPx);
    paintBlob(prev, resPx, 28, 32, 8, 50);
    paintBlob(curr, resPx, 32, 32, 8, 50); // +4 px eastward shift

    const flow = estimateOpticalFlow(prev, curr, resPx);
    expect(flow.hasMotion).toBe(true);
    const centerIdx = 4 * FLOW_VERTS + 4;
    expect(flow.du[centerIdx]).toBeGreaterThan(0.02);
    expect(Math.abs(flow.dv[centerIdx])).toBeLessThan(0.025);
  });

  it('advectPaddedNowcastField translates snow cores cleanly and applies echo-top retention', () => {
    const resPx = 64;
    const padPx = Math.round(resPx * PAD_RATIO);
    const curr = makeBlankField(resPx);
    paintBlob(curr, resPx, 24, 32, 6, 48, PRECIP_SNOW);

    const paddedCurr = buildPaddedField(
      [
        undefined,
        undefined,
        undefined,
        undefined,
        curr,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
      resPx,
      padPx,
    );
    const flow: OpticalFlowField = {
      dim: FLOW_VERTS,
      du: new Float32Array(FLOW_VERTS * FLOW_VERTS).fill(0.1),
      dv: new Float32Array(FLOW_VERTS * FLOW_VERTS).fill(0),
      hasMotion: true,
    };

    const deepEcho = new Uint8Array(resPx * resPx).fill(180); // ~49 kft deep storm
    const shallowEcho = new Uint8Array(resPx * resPx).fill(35); // ~9.6 kft shallow drizzle
    const deepPadded = buildPaddedField(
      [
        undefined,
        undefined,
        undefined,
        undefined,
        deepEcho,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
      resPx,
      padPx,
    );
    const shallowPadded = buildPaddedField(
      [
        undefined,
        undefined,
        undefined,
        undefined,
        shallowEcho,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
      resPx,
      padPx,
    );

    const outDeep = advectPaddedNowcastField(paddedCurr, flow, 1.5, 0.94, {
      echoTopPadded: deepPadded,
    });
    const outShallow = advectPaddedNowcastField(paddedCurr, flow, 1.5, 0.94, {
      echoTopPadded: shallowPadded,
    });

    // Storm center shifted ~9.6 px right from x=24 -> x≈34
    const sampledDeep = outDeep[32 * resPx + 34];
    const sampledShallow = outShallow[32 * resPx + 34];
    expect((sampledDeep >> PRECIP_CLASS_SHIFT) & 3).toBe(PRECIP_SNOW);
    expect(sampledDeep & 63).toBeGreaterThan(sampledShallow & 63);
  });

  it('blendNowcastWithHrrr blends classes, fades to clear, and feathers outside HRRR boundaries', () => {
    const resPx = 16;
    const len = resPx * resPx;
    const flowField = new Uint8Array(len).fill((PRECIP_RAIN << PRECIP_CLASS_SHIFT) | 40);
    const hrrrField = new Uint8Array(len).fill((PRECIP_SNOW << PRECIP_CLASS_SHIFT) | 20);

    // Inside HRRR core with 80% HRRR weight -> Snow wins class and blended intensity is round(8 + 16) = 24
    const blended = blendNowcastWithHrrr(flowField, hrrrField, 0.8, false, {
      west: -100,
      south: 35,
      east: -95,
      north: 40,
    });
    expect(blended[0]).toBe((PRECIP_SNOW << PRECIP_CLASS_SHIFT) | 24);

    // Fully outside HRRR bounds (e.g. Europe) -> flowField preserved untouched
    const outside = blendNowcastWithHrrr(flowField, null, 0.8, true, {
      west: 0,
      south: 45,
      east: 10,
      north: 52,
    });
    expect(outside[0]).toBe(flowField[0]);

    // Fade to clear inside HRRR core when hrrrField is null
    const faded = blendNowcastWithHrrr(flowField, null, 0.5, true);
    expect(faded[0] & 63).toBe(20);

    // Zero flow encodes to neutral (128, 128, 0, 255)
    const zeroFlow = estimatePaddedOpticalFlow(
      buildPaddedField([], 16, 4),
      buildPaddedField([], 16, 4),
    );
    const rgba = encodeFlowToRgba(zeroFlow);
    expect(rgba.slice(0, 4)).toEqual(new Uint8Array([128, 128, 0, 255]));
  });
});
