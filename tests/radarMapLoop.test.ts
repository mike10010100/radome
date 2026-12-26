import { describe, expect, it } from 'vitest';
import { advanceLoopPlayhead } from '../src/map/playbackLoop';
import { buildStationsGeoJson, computeContiguousLoopRange } from '../src/map/radarMapConstants';
import type { RadarStation } from '../src/types/radar';

const SAMPLE_STATIONS: RadarStation[] = [
  {
    id: 'KTLX',
    name: 'Oklahoma City',
    state: 'OK',
    country: 'US',
    lat: 35.333,
    lon: -97.278,
    elevationM: 370,
    stationType: 'WSR-88D',
  },
  {
    id: 'TOKC',
    name: 'Oklahoma City TDWR',
    state: 'OK',
    country: 'US',
    lat: 35.276,
    lon: -97.51,
    elevationM: 360,
    stationType: 'TDWR',
  },
];

describe('computeContiguousLoopRange', () => {
  it('returns empty range when totalFrames <= 0 or ready set is empty', () => {
    expect(computeContiguousLoopRange(new Set(), 10, 9)).toEqual({
      start: 0,
      end: 0,
      count: 0,
    });
    expect(computeContiguousLoopRange(new Set([0, 1]), 0, 0)).toEqual({
      start: 0,
      end: 0,
      count: 0,
    });
  });

  it('anchors at liveIdx and expands contiguously across observed and future frames', () => {
    const ready = new Set([0, 2, 3, 4, 5, 6, 8]);
    expect(computeContiguousLoopRange(ready, 10, 4)).toEqual({
      start: 2,
      end: 6,
      count: 5,
    });
  });

  it('falls back to nearest earlier ready frame when liveIdx is not ready', () => {
    const ready = new Set([0, 1, 2, 6, 7]);
    expect(computeContiguousLoopRange(ready, 8, 4)).toEqual({
      start: 0,
      end: 2,
      count: 3,
    });
  });

  it('falls back to latest ready frame when no ready frame exists at or before liveIdx', () => {
    const ready = new Set([5, 6, 7]);
    expect(computeContiguousLoopRange(ready, 10, 2)).toEqual({
      start: 5,
      end: 7,
      count: 3,
    });
  });

  it('clamps out-of-range liveIdx values safely', () => {
    const ready = new Set([0, 1, 2]);
    expect(computeContiguousLoopRange(ready, 3, 99)).toEqual({
      start: 0,
      end: 2,
      count: 3,
    });
    expect(computeContiguousLoopRange(ready, 3, -5)).toEqual({
      start: 0,
      end: 2,
      count: 3,
    });
  });
});

describe('buildStationsGeoJson', () => {
  it('marks only the selected station with selected=1 and preserves coordinates', () => {
    const fc = buildStationsGeoJson(SAMPLE_STATIONS, 'TOKC');
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features).toHaveLength(2);

    const first = fc.features[0];
    expect(first.geometry).toEqual({
      type: 'Point',
      coordinates: [-97.278, 35.333],
    });
    expect(first.properties).toEqual({
      id: 'KTLX',
      name: 'Oklahoma City',
      stationType: 'WSR-88D',
      selected: 0,
    });

    const second = fc.features[1];
    expect(second.properties?.selected).toBe(1);
    expect(second.properties?.stationType).toBe('TDWR');
  });

  it('handles null selection and empty station lists', () => {
    expect(buildStationsGeoJson([], null)).toEqual({
      type: 'FeatureCollection',
      features: [],
    });
    const fc = buildStationsGeoJson(SAMPLE_STATIONS, null);
    expect(fc.features.every((f) => f.properties?.selected === 0)).toBe(true);
  });
});

describe('advanceLoopPlayhead', () => {
  const range = { start: 2, end: 5, count: 4 };
  const timing = { frameDurationMs: 500, holdDurationMs: 300 };

  it('is a no-op when fewer than 2 contiguous frames are ready', () => {
    const prev = { playhead: 1, endHoldMs: 50, hasAdvancedOnce: false };
    expect(advanceLoopPlayhead(prev, 100, { start: 1, end: 1, count: 1 }, timing)).toBe(prev);
  });

  it('snaps to range.start when starting below start or at end before first advance', () => {
    expect(
      advanceLoopPlayhead(
        { playhead: 0, endHoldMs: 0, hasAdvancedOnce: false },
        100,
        range,
        timing,
      ),
    ).toEqual({
      playhead: 2,
      endHoldMs: 0,
      hasAdvancedOnce: true,
    });

    expect(
      advanceLoopPlayhead(
        { playhead: 5, endHoldMs: 0, hasAdvancedOnce: false },
        100,
        range,
        timing,
      ),
    ).toEqual({
      playhead: 2,
      endHoldMs: 0,
      hasAdvancedOnce: true,
    });
  });

  it('advances smoothly, clamps at end, holds, and wraps back to start', () => {
    let state = { playhead: 2, endHoldMs: 0, hasAdvancedOnce: true };

    state = advanceLoopPlayhead(state, 250, range, timing);
    expect(state.playhead).toBeCloseTo(2.5, 5);
    expect(state.endHoldMs).toBe(0);

    // Jump straight to end and verify hold
    state = advanceLoopPlayhead(state, 1500, range, timing);
    expect(state.playhead).toBe(5);
    expect(state.endHoldMs).toBe(0);

    // Accumulate partial hold (< 300ms)
    state = advanceLoopPlayhead(state, 150, range, timing);
    expect(state.playhead).toBe(5);
    expect(state.endHoldMs).toBe(150);

    // Exceed holdDurationMs -> wraps to range.start
    state = advanceLoopPlayhead(state, 200, range, timing);
    expect(state.playhead).toBe(2);
    expect(state.endHoldMs).toBe(0);
  });
});
