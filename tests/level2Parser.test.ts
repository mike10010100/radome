import { describe, expect, it } from 'vitest';
import {
  getUniqueElevations,
  parseNexradLevel2,
  readSliceGate,
  resolveRawMoment,
  selectSweepForMoment,
} from '../src/nexrad/level2Parser';
import type { Level2MomentSlice, Level2Tilt, Level2Volume } from '../src/types/radar';

function makeTilt(
  elevationNumber: number,
  elevationDeg: number,
  nyquistMs: number | null,
  moments: Partial<Record<'REF' | 'VEL', { gateCount: number }>>,
): Level2Tilt {
  const built: Level2Tilt['moments'] = {};
  const available: Level2Tilt['availableMoments'] = [];
  for (const [k, cfg] of Object.entries(moments)) {
    const mKey = k as 'REF' | 'VEL';
    if (!cfg) continue;
    built[mKey] = {
      moment: mKey,
      gateCount: cfg.gateCount,
      firstGateM: 2125,
      gateSizeM: 250,
      scale: 2,
      offset: 66,
      dataWordSize: 8,
      raw: new Uint8Array(cfg.gateCount).fill(86),
      minVal: 10,
      maxVal: 10,
    };
    available.push(mKey);
  }
  return {
    elevationNumber,
    elevationDeg,
    radialCount: 36,
    azimuths: new Float32Array(36),
    nyquistMs,
    moments: built,
    availableMoments: available,
  };
}

function buildSyntheticMsg31Radial(opts: {
  azimuthDeg: number;
  elevationNumber: number;
  elevationDeg: number;
  vcp?: number;
  nyquistMs?: number;
  refGates: number[];
  phiGates?: number[];
}): Uint8Array {
  const hasVol = opts.vcp !== undefined;
  const hasRad = opts.nyquistMs !== undefined;
  const hasPhi = Array.isArray(opts.phiGates);
  const blockCount = 1 + (hasVol ? 1 : 0) + (hasRad ? 1 : 0) + (hasPhi ? 1 : 0);

  const ptrTableBytes = blockCount * 4;
  const volBytes = hasVol ? 44 : 0;
  const radBytes = hasRad ? 20 : 0;
  const refBlockBytes = 28 + opts.refGates.length;
  const phiBlockBytes = hasPhi ? 28 + opts.phiGates!.length * 2 : 0;

  const payloadLen = 32 + ptrTableBytes + volBytes + radBytes + refBlockBytes + phiBlockBytes;
  const totalBytes = 28 + payloadLen;
  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);

  // Message Header at pos + 12 (CTM = 12 bytes)
  view.setUint16(12, Math.ceil((totalBytes - 12) / 2), false);
  view.setUint8(15, 31); // Msg 31

  const payloadBase = 28;
  view.setFloat32(payloadBase + 12, opts.azimuthDeg, false);
  view.setUint8(payloadBase + 22, opts.elevationNumber);
  view.setFloat32(payloadBase + 24, opts.elevationDeg, false);
  view.setUint16(payloadBase + 30, blockCount, false);

  let relCursor = 32 + ptrTableBytes;
  let ptrIdx = 0;

  if (hasVol) {
    view.setUint32(payloadBase + 32 + ptrIdx * 4, relCursor, false);
    ptrIdx++;
    const off = payloadBase + relCursor;
    buf[off] = 'R'.charCodeAt(0);
    buf[off + 1] = 'V'.charCodeAt(0);
    buf[off + 2] = 'O'.charCodeAt(0);
    buf[off + 3] = 'L'.charCodeAt(0);
    view.setUint16(off + 40, opts.vcp!, false);
    relCursor += volBytes;
  }

  if (hasRad) {
    view.setUint32(payloadBase + 32 + ptrIdx * 4, relCursor, false);
    ptrIdx++;
    const off = payloadBase + relCursor;
    buf[off] = 'R'.charCodeAt(0);
    buf[off + 1] = 'R'.charCodeAt(0);
    buf[off + 2] = 'A'.charCodeAt(0);
    buf[off + 3] = 'D'.charCodeAt(0);
    view.setInt16(off + 16, Math.round(opts.nyquistMs! * 100), false);
    relCursor += radBytes;
  }

  // DREF block (8-bit)
  view.setUint32(payloadBase + 32 + ptrIdx * 4, relCursor, false);
  ptrIdx++;
  {
    const off = payloadBase + relCursor;
    buf[off] = 'D'.charCodeAt(0);
    buf[off + 1] = 'R'.charCodeAt(0);
    buf[off + 2] = 'E'.charCodeAt(0);
    buf[off + 3] = 'F'.charCodeAt(0);
    view.setUint16(off + 8, opts.refGates.length, false);
    view.setUint16(off + 10, 2125, false);
    view.setUint16(off + 12, 250, false);
    view.setUint8(off + 19, 8);
    view.setFloat32(off + 20, 2, false);
    view.setFloat32(off + 24, 66, false);
    for (let g = 0; g < opts.refGates.length; g++) {
      buf[off + 28 + g] = opts.refGates[g];
    }
    relCursor += refBlockBytes;
  }

  // DPHI block (16-bit)
  if (hasPhi) {
    view.setUint32(payloadBase + 32 + ptrIdx * 4, relCursor, false);
    const off = payloadBase + relCursor;
    buf[off] = 'D'.charCodeAt(0);
    buf[off + 1] = 'P'.charCodeAt(0);
    buf[off + 2] = 'H'.charCodeAt(0);
    buf[off + 3] = 'I'.charCodeAt(0);
    view.setUint16(off + 8, opts.phiGates!.length, false);
    view.setUint16(off + 10, 2125, false);
    view.setUint16(off + 12, 250, false);
    view.setUint8(off + 19, 16);
    view.setFloat32(off + 20, 10, false);
    view.setFloat32(off + 24, 2, false);
    for (let g = 0; g < opts.phiGates!.length; g++) {
      view.setUint16(off + 28 + g * 2, opts.phiGates![g], false);
    }
  }

  return buf;
}

function buildSyntheticArchive2(radials: Uint8Array[]): ArrayBuffer {
  const header = new Uint8Array(24);
  const hdrView = new DataView(header.buffer);
  for (const [i, ch] of 'AR2V0006.'.split('').entries()) {
    header[i] = ch.charCodeAt(0);
  }
  hdrView.setUint32(12, 60000, false);
  hdrView.setUint32(16, 43_200_000, false);
  for (const [i, ch] of 'KTLX'.split('').entries()) {
    header[20 + i] = ch.charCodeAt(0);
  }

  const totalMsgBytes = radials.reduce((sum, r) => sum + r.length, 0);
  const out = new Uint8Array(24 + 4 + totalMsgBytes);
  out.set(header, 0);
  const view = new DataView(out.buffer);
  view.setInt32(24, totalMsgBytes, false);
  let cursor = 28;
  for (const r of radials) {
    out.set(r, cursor);
    cursor += r.length;
  }
  return out.buffer;
}

describe('NEXRAD level2Parser', () => {
  it('decodes physical slice gates and treats sentinel codes 0 and 1 as NaN', () => {
    const slice: Level2MomentSlice = {
      moment: 'REF',
      gateCount: 4,
      firstGateM: 2125,
      gateSizeM: 250,
      scale: 2,
      offset: 66,
      dataWordSize: 8,
      raw: new Uint8Array([0, 1, 66, 146]),
      minVal: 0,
      maxVal: 40,
    };

    expect(Number.isNaN(readSliceGate(slice, 0))).toBe(true);
    expect(Number.isNaN(readSliceGate(slice, 1))).toBe(true);
    expect(Number.isNaN(readSliceGate(slice, 99))).toBe(true);
    expect(readSliceGate(slice, 2)).toBeCloseTo(0, 4);
    expect(readSliceGate(slice, 3)).toBeCloseTo(40, 4); // (146 - 66) / 2 = 40 dBZ
  });

  it('resolves SRV to VEL, deduplicates split-cut elevations, and selects optimal sweeps', () => {
    expect(resolveRawMoment('SRV')).toBe('VEL');
    expect(resolveRawMoment('REF')).toBe('REF');

    const volume: Level2Volume = {
      stationId: 'KTLX',
      scanKey: 'KTLX_01',
      timestampMs: 1_700_000_000_000,
      vcp: 215,
      tilts: [
        makeTilt(1, 0.5, null, { REF: { gateCount: 1832 } }), // Surveillance long-range cut
        makeTilt(2, 0.52, 28.5, { REF: { gateCount: 1200 }, VEL: { gateCount: 1200 } }), // Doppler cut
        makeTilt(3, 1.45, 29.0, { REF: { gateCount: 1500 }, VEL: { gateCount: 1200 } }),
      ],
    };

    expect(getUniqueElevations(volume)).toEqual([0.5, 1.5]);

    const refSweep = selectSweepForMoment(volume, 0.5, 'REF');
    expect(refSweep?.elevationNumber).toBe(1);

    const srvSweep = selectSweepForMoment(volume, 0.5, 'SRV');
    expect(srvSweep?.elevationNumber).toBe(2);
    expect(srvSweep?.nyquistMs).toBe(28.5);
  });

  it('parses synthetic Archive2 Message Type 31 radials with 8-bit REF and compacted 16-bit PHI', () => {
    const radials: Uint8Array[] = [];
    for (let i = 0; i < 36; i++) {
      radials.push(
        buildSyntheticMsg31Radial({
          azimuthDeg: (35 - i) * 10, // Reverse order to verify azimuth sorting
          elevationNumber: 1,
          elevationDeg: 0.5,
          vcp: i === 0 ? 215 : undefined,
          nyquistMs: i === 0 ? 26.4 : undefined,
          refGates: [0, 1, 66 + 40, 66 + 80], // 20 dBZ, 40 dBZ
          phiGates: [0, 1, 452, 902], // (452-2)/10=45°, (902-2)/10=90°
        }),
      );
    }

    const buffer = buildSyntheticArchive2(radials);
    const vol = parseNexradLevel2(buffer, 'FALL', 'scan-1', { compact16Bit: true });

    expect(vol.stationId).toBe('KTLX');
    expect(vol.vcp).toBe(215);
    expect(vol.tilts).toHaveLength(1);
    const tilt = vol.tilts[0];
    expect(tilt.radialCount).toBe(36);
    expect(tilt.azimuths[0]).toBe(0);
    expect(tilt.azimuths[35]).toBe(350);
    expect(tilt.nyquistMs).toBeCloseTo(26.4, 2);

    const refSlice = tilt.moments.REF!;
    expect(readSliceGate(refSlice, 2)).toBeCloseTo(20, 1);
    expect(readSliceGate(refSlice, 3)).toBeCloseTo(40, 1);

    const phiSlice = tilt.moments.PHI!;
    expect(phiSlice.dataWordSize).toBe(8);
    expect(phiSlice.raw).toBeInstanceOf(Uint8Array);
    expect(readSliceGate(phiSlice, 2)).toBeCloseTo(45, 0);
    expect(readSliceGate(phiSlice, 3)).toBeCloseTo(90, 0);

    expect(() => parseNexradLevel2(new ArrayBuffer(8), 'KTLX', 'bad')).toThrow(/too small/i);
  });
});
