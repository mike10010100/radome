import { describe, expect, it } from 'vitest';
import {
  applyStormRelativeVelocity,
  computeBeamHeightM,
  geoToPolar,
} from '../src/nexrad/polarMath';

describe('NEXRAD Level II polar & beam geometry math', () => {
  it('computes 4/3 Earth-radius beam height accurately for 0.5° tilt at 100 km', () => {
    // At 100 km slant range and 0.5° elevation:
    // linear rise ≈ 872.6 m, Earth curvature (4/3 R_e) ≈ 588.6 m => ~1461 m AGL + site elevation
    const h = computeBeamHeightM(100_000, 0.5, 300);
    expect(h).toBeGreaterThan(1740);
    expect(h).toBeLessThan(1780);
    expect(computeBeamHeightM(0, 0.5, 300)).toBe(300);
  });

  it('converts radar site + target coordinates into range and azimuth', () => {
    const dueNorth = geoToPolar(35.0, -97.0, 36.0, -97.0);
    expect(dueNorth.rangeM).toBeGreaterThan(110_000);
    expect(dueNorth.rangeM).toBeLessThan(112_000);
    expect(dueNorth.azimuthDeg).toBeCloseTo(0, 1);

    const dueEast = geoToPolar(0, 0, 0, 1);
    expect(dueEast.azimuthDeg).toBeCloseTo(90, 1);
  });

  it('computes Storm-Relative Velocity along and perpendicular to storm motion', () => {
    // Storm moving FROM 270° (west) => moving TO 90° (east) at 20 kt (~10.289 m/s)
    const storm = { speedKt: 20, fromDeg: 270, source: 'manual' as const };
    // Looking due east (az=90°): beam aligns with motionTo, so SRV = V_r - S
    expect(applyStormRelativeVelocity(15, 90, storm)).toBeCloseTo(15 - 20 * 0.514444, 4);
    // Looking due north (az=0°): perpendicular to motionTo, so SRV = V_r
    expect(applyStormRelativeVelocity(15, 0, storm)).toBeCloseTo(15, 4);
    // Looking due west (az=270°): opposite motionTo, so SRV = V_r + S
    expect(applyStormRelativeVelocity(-15, 270, storm)).toBeCloseTo(-15 + 20 * 0.514444, 4);
  });
});
