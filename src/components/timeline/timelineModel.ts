import { formatUtcTime } from '../../providers/registry';
import type { Level2ScanRef } from '../../nexrad/s3Client';
import type {
  CompositeMode,
  RadarQualityState,
  RadarStation,
  SingleSiteProduct,
  TimelineFrame,
  WindAltitude,
} from '../../types/radar';

export interface TimelineModelInput {
  frames: TimelineFrame[];
  activeIndex: number;
  liveIndex: number;
  futureEnabled: boolean;
  isPlaying: boolean;
  readyCount: number;
  radarQuality: RadarQualityState;
  compositeMode: CompositeMode;
  winterPrecip: boolean;
  windEnabled: boolean;
  windAltitude: WindAltitude;
  proMode: boolean;
  selectedStation: RadarStation | null;
  selectedMoment: SingleSiteProduct;
  singleSiteTimestampMs: number | null;
  level2Scans: Level2ScanRef[];
  level2ActiveIndex: number;
  level2ReadyIndices: number[];
  level2LoadingScanKey: string | null;
}

export interface TimelineViewModel {
  isSingleWsr: boolean;
  useLevel2Timeline: boolean;
  maxIdx: number;
  currentIdx: number;
  activeFrame: TimelineFrame | undefined;
  activeL2Scan: Level2ScanRef | null;
  displayTs: number;
  minsDelta: number;
  isForecastFrame: boolean;
  forecastDeltaLabel: string;
  hrrrRunShort: string | null;
  isL2Streaming: boolean;
  isBuffering: boolean;
  showResolutionShimmer: boolean;
  playDisabled: boolean;
  targetLiveIdx: number;
  isAtLive: boolean;
  nowMarkerPct: number | null;
  showWindShearLegend: boolean;
  showWinterLegend: boolean;
}

function resolveDisplayTimestamp(
  useLevel2Timeline: boolean,
  isSingleWsr: boolean,
  activeL2Scan: Level2ScanRef | null,
  singleSiteTimestampMs: number | null,
  activeFrame: TimelineFrame | undefined,
  nowMs: number,
): number {
  let rawDisplayTs: number;
  if (useLevel2Timeline) {
    rawDisplayTs = activeL2Scan?.timestampMs ?? singleSiteTimestampMs ?? nowMs;
  } else if (isSingleWsr && singleSiteTimestampMs) {
    rawDisplayTs = singleSiteTimestampMs;
  } else {
    rawDisplayTs = activeFrame?.timestampMs ?? nowMs;
  }
  return Number.isFinite(rawDisplayTs) ? rawDisplayTs : nowMs;
}

function formatForecastDelta(forecastMinutes: number): string {
  if (forecastMinutes >= 60) {
    return `+${Number((forecastMinutes / 60).toFixed(1))}h`;
  }
  return `+${forecastMinutes}m`;
}

function computeTimelineIndices(
  useLevel2Timeline: boolean,
  level2Scans: Level2ScanRef[],
  frames: TimelineFrame[],
  level2ActiveIndex: number,
  activeIndex: number,
): { maxIdx: number; currentIdx: number } {
  const maxIdx = useLevel2Timeline
    ? Math.max(0, level2Scans.length - 1)
    : Math.max(0, frames.length - 1);
  const currentIdx = useLevel2Timeline
    ? Math.max(0, Math.min(maxIdx, level2ActiveIndex))
    : activeIndex;
  return { maxIdx, currentIdx };
}

function computeTimelineFlags(
  useLevel2Timeline: boolean,
  isSingleWsr: boolean,
  isPlaying: boolean,
  radarQuality: RadarQualityState,
  readyCount: number,
  framesLength: number,
  liveIndex: number,
  level2ScansLength: number,
  level2ReadyCount: number,
  level2LoadingScanKey: string | null,
): {
  isL2Streaming: boolean;
  isBuffering: boolean;
  showResolutionShimmer: boolean;
  playDisabled: boolean;
} {
  const isL2Streaming =
    useLevel2Timeline && (level2LoadingScanKey !== null || level2ReadyCount < level2ScansLength);
  const isBuffering = useLevel2Timeline
    ? isPlaying && level2ReadyCount < 2
    : isPlaying && framesLength > 1 && readyCount < Math.min(framesLength, liveIndex + 1);
  const showResolutionShimmer = useLevel2Timeline
    ? level2LoadingScanKey !== null
    : !isSingleWsr && !isPlaying && (radarQuality === 'loading' || radarQuality === 'sharpening');
  const playDisabled = useLevel2Timeline && level2ReadyCount < 2;
  return { isL2Streaming, isBuffering, showResolutionShimmer, playDisabled };
}

export function deriveTimelineViewModel(
  input: TimelineModelInput,
  nowMs = Date.now(),
): TimelineViewModel {
  const {
    frames,
    activeIndex,
    liveIndex,
    futureEnabled,
    isPlaying,
    readyCount,
    radarQuality,
    compositeMode,
    winterPrecip,
    windEnabled,
    windAltitude,
    proMode,
    selectedStation,
    singleSiteTimestampMs,
    level2Scans,
    level2ActiveIndex,
    level2ReadyIndices,
    level2LoadingScanKey,
  } = input;

  const isSingleWsr =
    proMode && selectedStation !== null && selectedStation.stationType === 'WSR-88D';
  const useLevel2Timeline = isSingleWsr && level2Scans.length > 0;
  const { maxIdx, currentIdx } = computeTimelineIndices(
    useLevel2Timeline,
    level2Scans,
    frames,
    level2ActiveIndex,
    activeIndex,
  );

  const activeFrame = frames[activeIndex];
  const activeL2Scan = useLevel2Timeline ? (level2Scans[currentIdx] ?? null) : null;
  const displayTs = resolveDisplayTimestamp(
    useLevel2Timeline,
    isSingleWsr,
    activeL2Scan,
    singleSiteTimestampMs,
    activeFrame,
    nowMs,
  );
  const minsDelta = Math.max(0, Math.round((nowMs - displayTs) / 60000));
  const isForecastFrame = !isSingleWsr && activeFrame != null && activeFrame.kind !== 'observed';
  const forecastDeltaLabel = formatForecastDelta(activeFrame?.forecastMinutes ?? 0);
  const hrrrRunShort = activeFrame?.hrrrModelInitIso
    ? formatUtcTime(Date.parse(activeFrame.hrrrModelInitIso))
    : null;

  const flags = computeTimelineFlags(
    useLevel2Timeline,
    isSingleWsr,
    isPlaying,
    radarQuality,
    readyCount,
    frames.length,
    liveIndex,
    level2Scans.length,
    level2ReadyIndices.length,
    level2LoadingScanKey,
  );

  const targetLiveIdx = useLevel2Timeline ? Math.max(0, level2Scans.length - 1) : liveIndex;
  const isAtLive = useLevel2Timeline
    ? currentIdx === level2Scans.length - 1
    : (activeFrame?.isLive ?? false);
  const nowMarkerPct =
    futureEnabled && !useLevel2Timeline && maxIdx > 0 ? (liveIndex / maxIdx) * 100 : null;
  const showWindShearLegend = windEnabled && windAltitude === 'stacked';
  const showWinterLegend =
    !isSingleWsr &&
    winterPrecip &&
    (compositeMode === 'unified' || compositeMode === 'canada-eccc');

  return {
    isSingleWsr,
    useLevel2Timeline,
    maxIdx,
    currentIdx,
    activeFrame,
    activeL2Scan,
    displayTs,
    minsDelta,
    isForecastFrame,
    forecastDeltaLabel,
    hrrrRunShort,
    ...flags,
    targetLiveIdx,
    isAtLive,
    nowMarkerPct,
    showWindShearLegend,
    showWinterLegend,
  };
}
