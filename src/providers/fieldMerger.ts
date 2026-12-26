import {
  PRECIP_CLASS_SHIFT,
  PRECIP_INTENSITY_MASK,
  PRECIP_RAIN,
  PRECIP_SNOW,
  getAgencyDecoderLut,
  getPackedDecoderLut,
  type PackedDecoderKind,
} from '../data/palettes';
import type { UpstreamTileTask } from './registry';

export const TELEMETRY_SAMPLE_GRID = 32;

export interface DecodedTaskPixels {
  pixels: Uint8ClampedArray | null;
  ok: boolean;
}

export interface MergedFieldResult {
  packedField: Uint8Array | null;
  telemetry: Uint8Array | null;
  cacheable: boolean;
}

/**
 * Downsamples a full-resolution `packedField` (`resPx × resPx`) into a compact
 * 32×32 telemetry grid for instant hover/cursor readout without retaining full buffers.
 */
export function buildTelemetrySampleGrid(packedField: Uint8Array, resPx: number): Uint8Array {
  const telemetry = new Uint8Array(TELEMETRY_SAMPLE_GRID * TELEMETRY_SAMPLE_GRID);
  if (!Number.isInteger(resPx) || resPx <= 0 || packedField.length < resPx * resPx) {
    return telemetry;
  }
  const step = resPx / TELEMETRY_SAMPLE_GRID;
  for (let gy = 0; gy < TELEMETRY_SAMPLE_GRID; gy++) {
    const py = Math.min(resPx - 1, Math.floor(gy * step + step / 2));
    const srcRow = py * resPx;
    const dstRow = gy * TELEMETRY_SAMPLE_GRID;
    for (let gx = 0; gx < TELEMETRY_SAMPLE_GRID; gx++) {
      const px = Math.min(resPx - 1, Math.floor(gx * step + step / 2));
      telemetry[dstRow + gx] = packedField[srcRow + px];
    }
  }
  return telemetry;
}

/**
 * Fuses intensity, base precip class, categorical precip-type mask, and ECCC mask floor
 * into a 1-byte-per-pixel palette-independent field (`bits 0..5 = intensity`, `bits 6..7 = class`).
 */
export function packIntensityAndClass(
  intensityField: Uint8Array,
  classField: Uint8Array,
  maskClassField: Uint8Array,
  maskFloorField: Uint8Array,
  pixelCount: number,
): Uint8Array | null {
  const packedField = new Uint8Array(pixelCount);
  let anyPacked = false;

  for (let p = 0; p < pixelCount; p++) {
    let v = intensityField[p];
    let cls = classField[p];
    const mCls = maskClassField[p];
    if (mCls > 0) {
      if (v > 1) {
        cls = mCls;
      } else if (maskFloorField[p] > 1) {
        v = maskFloorField[p];
        cls = mCls;
      }
    }
    if (v > 1) {
      packedField[p] = (cls << PRECIP_CLASS_SHIFT) | Math.min(63, v);
      anyPacked = true;
    }
  }

  return anyPacked ? packedField : null;
}

function applyPrecipMaskTask(
  buf: Uint8ClampedArray,
  decoder: PackedDecoderKind,
  pixelCount: number,
  maskClassField: Uint8Array,
  maskFloorField: Uint8Array,
): boolean {
  const packedLut = getPackedDecoderLut(decoder);
  const allowFloor = decoder === 'eccc-sfcptype-mask';
  let anyFloorData = false;

  for (let p = 0; p < pixelCount; p++) {
    const o = p * 4;
    if (buf[o + 3] < 40) continue;
    const r = buf[o];
    const g = buf[o + 1];
    const b = buf[o + 2];
    if (r < 12 && g < 12 && b < 12) continue;
    const decoded = packedLut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
    const cls = (decoded >> PRECIP_CLASS_SHIFT) & 3;
    if (cls === 0) continue;
    maskClassField[p] = cls;
    if (allowFloor) {
      const floorVal = decoded & PRECIP_INTENSITY_MASK;
      if (floorVal > maskFloorField[p]) {
        maskFloorField[p] = floorVal;
        anyFloorData = true;
      }
    }
  }

  return anyFloorData;
}

function applyMultiClassTask(
  buf: Uint8ClampedArray,
  decoder: PackedDecoderKind,
  pixelCount: number,
  isFillTier: boolean,
  intensityField: Uint8Array,
  classField: Uint8Array,
): boolean {
  const packedLut = getPackedDecoderLut(decoder);
  let anyData = false;

  for (let p = 0; p < pixelCount; p++) {
    if (isFillTier && intensityField[p] > 0) continue;
    const o = p * 4;
    const a = buf[o + 3];
    if (a < 18) continue;
    const r = buf[o];
    const g = buf[o + 1];
    const b = buf[o + 2];
    if (r < 12 && g < 12 && b < 12) continue;
    const decoded = packedLut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
    let v63 = decoded & PRECIP_INTENSITY_MASK;
    if (v63 === 0) continue;
    if (a < 220) v63 = Math.round((v63 * a) / 220);
    if (v63 > intensityField[p]) {
      intensityField[p] = v63;
      classField[p] = (decoded >> PRECIP_CLASS_SHIFT) & 3;
      anyData = true;
    }
  }

  return anyData;
}

function applyScalarAgencyTask(
  buf: Uint8ClampedArray,
  task: UpstreamTileTask,
  pixelCount: number,
  isFillTier: boolean,
  intensityField: Uint8Array,
  classField: Uint8Array,
): boolean {
  const lut = getAgencyDecoderLut(task.decoder);
  const taskClass = task.isSnow ? PRECIP_SNOW : PRECIP_RAIN;
  let anyData = false;

  for (let p = 0; p < pixelCount; p++) {
    if (isFillTier && intensityField[p] > 0) continue;
    const o = p * 4;
    const a = buf[o + 3];
    if (a < 18) continue;
    const r = buf[o];
    const g = buf[o + 1];
    const b = buf[o + 2];
    if (r < 12 && g < 12 && b < 12) continue;
    let v255 = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
    if (v255 === 0) continue;
    if (a < 220) v255 = Math.round((v255 * a) / 220);
    const v63 = Math.min(63, Math.round((v255 / 255) * 63));
    if (v63 > intensityField[p]) {
      intensityField[p] = v63;
      classField[p] = taskClass;
      anyData = true;
    }
  }

  return anyData;
}

function applyTaskToFields(
  task: UpstreamTileTask,
  buf: Uint8ClampedArray,
  pixelCount: number,
  isFillTier: boolean,
  intensityField: Uint8Array,
  classField: Uint8Array,
  maskClassField: Uint8Array,
  maskFloorField: Uint8Array,
): boolean {
  if (task.isPrecipMask) {
    return applyPrecipMaskTask(
      buf,
      task.decoder as PackedDecoderKind,
      pixelCount,
      maskClassField,
      maskFloorField,
    );
  }
  if (task.isMultiClass) {
    return applyMultiClassTask(
      buf,
      task.decoder as PackedDecoderKind,
      pixelCount,
      isFillTier,
      intensityField,
      classField,
    );
  }
  return applyScalarAgencyTask(buf, task, pixelCount, isFillTier, intensityField, classField);
}

/**
 * Pure multi-tier pixel fusion engine shared by `tileWorker.ts` and `tileHarmonizer.ts`:
 * - Tier 0: Direct high-res national ground radars (NOAA, ECCC, DWD, KNMI, FMI, JMA) & precip masks
 * - Tier 1: Regional/pan-European community radar gap-fill (RainViewer) ONLY on empty pixels
 * - Tier 2: Global satellite fallback (CMORPH2) ONLY on remaining empty pixels
 */
export function mergeUpstreamTaskPixels(
  tasks: UpstreamTileTask[],
  taskPixelBuffers: DecodedTaskPixels[],
  resPx: number,
): MergedFieldResult {
  if (!Number.isInteger(resPx) || resPx <= 0 || tasks.length === 0) {
    return { packedField: null, telemetry: null, cacheable: true };
  }

  const pixelCount = resPx * resPx;
  const intensityField = new Uint8Array(pixelCount);
  const classField = new Uint8Array(pixelCount);
  const maskClassField = new Uint8Array(pixelCount);
  const maskFloorField = new Uint8Array(pixelCount);
  let anyData = false;
  let anyPrimaryOk = false;
  let anyPrimaryFailed = false;

  for (const activeTier of [0, 1, 2] as const) {
    const isFillTier = activeTier > 0;
    for (let tIdx = 0; tIdx < tasks.length; tIdx++) {
      const task = tasks[tIdx];
      const taskTier = task.fillTier ?? (task.isFallback ? 2 : 0);
      if (taskTier !== activeTier) continue;
      const entry = taskPixelBuffers[tIdx] ?? { pixels: null, ok: false };
      if (!task.isPrecipMask && taskTier === 0) {
        if (entry.ok) anyPrimaryOk = true;
        else anyPrimaryFailed = true;
      }
      const buf = entry.pixels;
      if (!buf || buf.length < pixelCount * 4) continue;

      if (
        applyTaskToFields(
          task,
          buf,
          pixelCount,
          isFillTier,
          intensityField,
          classField,
          maskClassField,
          maskFloorField,
        )
      ) {
        anyData = true;
      }
    }
  }

  const cacheable = !(anyPrimaryFailed && !anyPrimaryOk);
  if (!anyData) {
    return { packedField: null, telemetry: null, cacheable };
  }

  const packedField = packIntensityAndClass(
    intensityField,
    classField,
    maskClassField,
    maskFloorField,
    pixelCount,
  );
  if (!packedField) {
    return { packedField: null, telemetry: null, cacheable };
  }

  return {
    packedField,
    telemetry: buildTelemetrySampleGrid(packedField, resPx),
    cacheable: true,
  };
}
