import { describe, expect, it } from 'vitest';
import type { Level2ScanRef } from '../src/nexrad/s3Client';
import type { RadarStation, TimelineFrame } from '../src/types/radar';
import {
  deriveTimelineViewModel,
  type TimelineModelInput,
} from '../src/components/timeline/timelineModel';

const BASE_NOW_MS = Date.UTC(2026, 5, 15, 18, 30, 0);

const WSR_STATION: RadarStation = {
  id: 'KTLX',
  name: 'Oklahoma City',
  state: 'OK',
  country: 'US',
  lat: 35.333,
  lon: -97.278,
  elevationM: 370,
  stationType: 'WSR-88D',
};

const TDWR_STATION: RadarStation = {
  id: 'TOKC',
  name: 'Oklahoma City TDWR',
  state: 'OK',
  country: 'US',
  lat: 35.276,
  lon: -97.51,
  elevationM: 360,
  stationType: 'TDWR',
};

function makeFrame(overrides: Partial<TimelineFrame> = {}): TimelineFrame {
  const timestampMs = overrides.timestampMs ?? BASE_NOW_MS;
  return {
    id: overrides.id ?? 'f-live',
    timestampMs,
    isoTime: new Date(timestampMs).toISOString(),
    iemOffset: '',
    label: 'Live',
    isLive: false,
    kind: 'observed',
    ...overrides,
  };
}

function makeScan(idx: number, minsAgo: number): Level2ScanRef {
  const timestampMs = BASE_NOW_MS - minsAgo * 60_000;
  return {
    key: `scan-${idx}`,
    url: `https://example.test/scan-${idx}`,
    size: 2_500_000,
    lastModifiedMs: timestampMs,
    timestampMs,
    label: `-${minsAgo}m`,
  };
}

function makeInput(overrides: Partial<TimelineModelInput> = {}): TimelineModelInput {
  const frames = [
    makeFrame({ id: 'f-0', timestampMs: BASE_NOW_MS - 30 * 60_000, label: '-30m' }),
    makeFrame({ id: 'f-1', timestampMs: BASE_NOW_MS - 15 * 60_000, label: '-15m' }),
    makeFrame({ id: 'f-2', timestampMs: BASE_NOW_MS, isLive: true, label: 'Live' }),
  ];
  return {
    frames,
    activeIndex: 2,
    liveIndex: 2,
    futureEnabled: false,
    isPlaying: false,
    readyCount: 3,
    radarQuality: 'hd',
    compositeMode: 'unified',
    winterPrecip: true,
    windEnabled: false,
    windAltitude: '10m',
    proMode: false,
    selectedStation: null,
    selectedMoment: 'REF',
    singleSiteTimestampMs: null,
    level2Scans: [],
    level2ActiveIndex: 0,
    level2ReadyIndices: [],
    level2LoadingScanKey: null,
    ...overrides,
  };
}

describe('deriveTimelineViewModel', () => {
  it('derives live composite state, minsDelta, and shimmer flags', () => {
    const vm = deriveTimelineViewModel(makeInput(), BASE_NOW_MS);

    expect(vm.isSingleWsr).toBe(false);
    expect(vm.useLevel2Timeline).toBe(false);
    expect(vm.maxIdx).toBe(2);
    expect(vm.currentIdx).toBe(2);
    expect(vm.displayTs).toBe(BASE_NOW_MS);
    expect(vm.minsDelta).toBe(0);
    expect(vm.isAtLive).toBe(true);
    expect(vm.isForecastFrame).toBe(false);
    expect(vm.showResolutionShimmer).toBe(false);
    expect(vm.nowMarkerPct).toBeNull();
    expect(vm.targetLiveIdx).toBe(2);
    expect(vm.playDisabled).toBe(false);
  });

  it('computes past frame delta and suppresses shimmer when playing', () => {
    const loadingVm = deriveTimelineViewModel(
      makeInput({ activeIndex: 0, radarQuality: 'sharpening', isPlaying: false }),
      BASE_NOW_MS,
    );
    expect(loadingVm.minsDelta).toBe(30);
    expect(loadingVm.isAtLive).toBe(false);
    expect(loadingVm.showResolutionShimmer).toBe(true);

    const playingVm = deriveTimelineViewModel(
      makeInput({ activeIndex: 0, radarQuality: 'loading', isPlaying: true, readyCount: 1 }),
      BASE_NOW_MS,
    );
    expect(playingVm.showResolutionShimmer).toBe(false);
    expect(playingVm.isBuffering).toBe(true);
  });

  it('computes forecast delta labels, hrrrRunShort, and nowMarkerPct when +6h is active', () => {
    const frames = [
      makeFrame({ id: 'obs-1', timestampMs: BASE_NOW_MS - 15 * 60_000 }),
      makeFrame({ id: 'obs-live', timestampMs: BASE_NOW_MS, isLive: true }),
      makeFrame({
        id: 'nowcast-30',
        timestampMs: BASE_NOW_MS + 30 * 60_000,
        kind: 'nowcast',
        forecastMinutes: 30,
        hrrrBlendWeight: 0.4,
        hrrrModelInitIso: '2026-06-15T18:00:00Z',
      }),
      makeFrame({
        id: 'hrrr-90',
        timestampMs: BASE_NOW_MS + 90 * 60_000,
        kind: 'hrrr',
        forecastMinutes: 90,
        hrrrModelInitIso: '2026-06-15T18:00:00Z',
      }),
    ];

    const nowcastVm = deriveTimelineViewModel(
      makeInput({ frames, activeIndex: 2, liveIndex: 1, futureEnabled: true, readyCount: 4 }),
      BASE_NOW_MS,
    );
    expect(nowcastVm.isForecastFrame).toBe(true);
    expect(nowcastVm.forecastDeltaLabel).toBe('+30m');
    expect(nowcastVm.hrrrRunShort).toBe('18:00Z');
    expect(nowcastVm.isAtLive).toBe(false);
    expect(nowcastVm.nowMarkerPct).toBeCloseTo((1 / 3) * 100, 5);

    const hrrrVm = deriveTimelineViewModel(
      makeInput({ frames, activeIndex: 3, liveIndex: 1, futureEnabled: true, readyCount: 4 }),
      BASE_NOW_MS,
    );
    expect(hrrrVm.isForecastFrame).toBe(true);
    expect(hrrrVm.forecastDeltaLabel).toBe('+1.5h');
    expect(hrrrVm.hrrrRunShort).toBe('18:00Z');
  });

  it('derives Level II timeline clamping, streaming, buffering, and live jump state', () => {
    const level2Scans = [makeScan(0, 20), makeScan(1, 10), makeScan(2, 0)];

    const streamingVm = deriveTimelineViewModel(
      makeInput({
        proMode: true,
        selectedStation: WSR_STATION,
        futureEnabled: true,
        level2Scans,
        level2ActiveIndex: 99,
        level2ReadyIndices: [2],
        level2LoadingScanKey: 'scan-1',
        isPlaying: true,
      }),
      BASE_NOW_MS,
    );

    expect(streamingVm.isSingleWsr).toBe(true);
    expect(streamingVm.useLevel2Timeline).toBe(true);
    expect(streamingVm.maxIdx).toBe(2);
    expect(streamingVm.currentIdx).toBe(2);
    expect(streamingVm.isAtLive).toBe(true);
    expect(streamingVm.targetLiveIdx).toBe(2);
    expect(streamingVm.isL2Streaming).toBe(true);
    expect(streamingVm.isBuffering).toBe(true);
    expect(streamingVm.playDisabled).toBe(true);
    expect(streamingVm.showResolutionShimmer).toBe(true);
    expect(streamingVm.nowMarkerPct).toBeNull();
    expect(streamingVm.minsDelta).toBe(0);

    const readyPastVm = deriveTimelineViewModel(
      makeInput({
        proMode: true,
        selectedStation: WSR_STATION,
        level2Scans,
        level2ActiveIndex: 0,
        level2ReadyIndices: [0, 1, 2],
        level2LoadingScanKey: null,
      }),
      BASE_NOW_MS,
    );
    expect(readyPastVm.currentIdx).toBe(0);
    expect(readyPastVm.minsDelta).toBe(20);
    expect(readyPastVm.isAtLive).toBe(false);
    expect(readyPastVm.isL2Streaming).toBe(false);
    expect(readyPastVm.playDisabled).toBe(false);
    expect(readyPastVm.showResolutionShimmer).toBe(false);
  });

  it('uses singleSiteTimestampMs fallback for WSR without Level II scan array and treats TDWR as non-WSR', () => {
    const wsrNoScansVm = deriveTimelineViewModel(
      makeInput({
        proMode: true,
        selectedStation: WSR_STATION,
        singleSiteTimestampMs: BASE_NOW_MS - 12 * 60_000,
        radarQuality: 'loading',
      }),
      BASE_NOW_MS,
    );
    expect(wsrNoScansVm.isSingleWsr).toBe(true);
    expect(wsrNoScansVm.useLevel2Timeline).toBe(false);
    expect(wsrNoScansVm.displayTs).toBe(BASE_NOW_MS - 12 * 60_000);
    expect(wsrNoScansVm.minsDelta).toBe(12);
    expect(wsrNoScansVm.showResolutionShimmer).toBe(false);
    expect(wsrNoScansVm.showWinterLegend).toBe(false);

    const tdwrVm = deriveTimelineViewModel(
      makeInput({
        proMode: true,
        selectedStation: TDWR_STATION,
        level2Scans: [makeScan(0, 5)],
      }),
      BASE_NOW_MS,
    );
    expect(tdwrVm.isSingleWsr).toBe(false);
    expect(tdwrVm.useLevel2Timeline).toBe(false);
  });

  it('computes showWindShearLegend and showWinterLegend flags accurately', () => {
    const shearAndWinter = deriveTimelineViewModel(
      makeInput({
        windEnabled: true,
        windAltitude: 'stacked',
        winterPrecip: true,
        compositeMode: 'canada-eccc',
      }),
      BASE_NOW_MS,
    );
    expect(shearAndWinter.showWindShearLegend).toBe(true);
    expect(shearAndWinter.showWinterLegend).toBe(true);

    const usNoaaWinter = deriveTimelineViewModel(
      makeInput({
        windEnabled: false,
        windAltitude: 'stacked',
        winterPrecip: true,
        compositeMode: 'us-noaa',
      }),
      BASE_NOW_MS,
    );
    expect(usNoaaWinter.showWindShearLegend).toBe(false);
    expect(usNoaaWinter.showWinterLegend).toBe(false);
  });
});
