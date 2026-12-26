import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { FALLBACK_STATIONS, loadRadarStations } from '../data/stations';
import type { CameraCommand } from '../map/RadarMap';
import { getUniqueElevations } from '../nexrad/level2Parser';
import type { WorkerRequest, WorkerResponse } from '../nexrad/level2Worker';
import type { Level2ScanRef } from '../nexrad/s3Client';
import { computeSrvStormMotionAt, onSteeringUpdated } from '../providers/steeringFlow';
import { createDualPaneSyncBus } from '../utils/dualPaneSync';
import type {
  CrossSectionBaseline,
  Level2Volume,
  MeasurePoint,
  RadarStation,
  SingleSiteProduct,
  StormMotionVector,
  TdwrProduct,
} from '../types/radar';
import type { ParsedUrlState } from '../utils/urlState';

export interface UseSingleSiteLevel2Options {
  initialUrl: ParsedUrlState;
  pageVisibleRef: RefObject<boolean>;
  onPausePlayback: () => void;
  onClearTelemetry: () => void;
  onResetFilterFx: () => void;
  onSetView3D: Dispatch<SetStateAction<boolean>>;
  onClearMeasure: () => void;
  onFlyToCamera: (cmd: CameraCommand) => void;
  onMarkUrlDirty: () => void;
  onUserInteractedCamera: () => void;
}

const DEFAULT_STORM_MOTION: StormMotionVector = {
  fromDeg: 245,
  speedKt: 30,
  source: 'default',
};

function isCompactViewport(): boolean {
  return window.matchMedia?.('(max-width: 820px)').matches ?? false;
}

function resolveInitialProPanelOpen(initialUrl: ParsedUrlState): boolean {
  if (!(initialUrl.proMode ?? false)) return false;
  if (initialUrl.domeId && isCompactViewport()) return false;
  return true;
}

function resolveInitialSecondaryMoment(initialUrl: ParsedUrlState): SingleSiteProduct {
  if (initialUrl.secondaryMoment) return initialUrl.secondaryMoment;
  return initialUrl.moment === 'VEL' || initialUrl.moment === 'SRV' ? 'REF' : 'VEL';
}

function createPendingDeepLinkDome(initialUrl: ParsedUrlState): {
  id: string;
  moment: SingleSiteProduct;
  tiltDeg: number | null;
  tdwrProduct: TdwrProduct;
  hasExplicitMap: boolean;
} | null {
  if (!initialUrl.domeId) return null;
  return {
    id: initialUrl.domeId,
    moment: initialUrl.moment ?? 'REF',
    tiltDeg: initialUrl.tiltDeg ?? null,
    tdwrProduct: initialUrl.tdwrProduct ?? 'bref1',
    hasExplicitMap: Boolean(initialUrl.map),
  };
}

function deriveActiveLevel2Volume(
  level2Scans: Level2ScanRef[],
  level2Volumes: Record<string, Level2Volume>,
  level2ActiveIndex: number,
): Level2Volume | null {
  const activeScan = level2Scans[level2ActiveIndex];
  if (activeScan && level2Volumes[activeScan.key]) {
    return level2Volumes[activeScan.key];
  }
  for (let i = level2Scans.length - 1; i >= 0; i--) {
    const vol = level2Volumes[level2Scans[i].key];
    if (vol) return vol;
  }
  return null;
}

function deriveReadyIndices(
  level2Scans: Level2ScanRef[],
  level2Volumes: Record<string, Level2Volume>,
): number[] {
  const ready: number[] = [];
  for (let i = 0; i < level2Scans.length; i++) {
    if (level2Volumes[level2Scans[i].key]) ready.push(i);
  }
  return ready;
}

function retainValidVolumes(
  prev: Record<string, Level2Volume>,
  scans: Level2ScanRef[],
): Record<string, Level2Volume> {
  const validKeys = new Set(scans.map((s) => s.key));
  const next: Record<string, Level2Volume> = {};
  for (const [k, v] of Object.entries(prev)) {
    if (validKeys.has(k)) next[k] = v;
  }
  return next;
}

function pickInitialTiltDeg(elevs: number[], desiredTilt: number | null): number {
  if (desiredTilt === null) return elevs[0];
  return elevs.reduce((best, cur) =>
    Math.abs(cur - desiredTilt) < Math.abs(best - desiredTilt) ? cur : best,
  );
}

interface WorkerDispatchTargets {
  setLevel2Status: Dispatch<SetStateAction<string | null>>;
  setLevel2Error: Dispatch<SetStateAction<string | null>>;
  setLevel2Scans: Dispatch<SetStateAction<Level2ScanRef[]>>;
  setLevel2Volumes: Dispatch<SetStateAction<Record<string, Level2Volume>>>;
  setLevel2ActiveIndex: Dispatch<SetStateAction<number>>;
  setLevel2LoadingScanKey: Dispatch<SetStateAction<string | null>>;
  setSelectedElevationDeg: Dispatch<SetStateAction<number>>;
  level2InitialScanKeyRef: RefObject<string | undefined>;
  pendingDeepLinkTiltRef: RefObject<number | null>;
}

function applyLevel2WorkerMessage(msg: WorkerResponse, targets: WorkerDispatchTargets): void {
  switch (msg.type) {
    case 'progress':
      targets.setLevel2Status(msg.stage);
      targets.setLevel2Error(null);
      if (msg.scans) targets.setLevel2Scans(msg.scans);
      break;
    case 'scans': {
      targets.setLevel2Scans(msg.scans);
      targets.setLevel2Volumes((prev) => retainValidVolumes(prev, msg.scans));
      const reqKey = targets.level2InitialScanKeyRef.current;
      const initIdx = reqKey ? msg.scans.findIndex((s) => s.key === reqKey) : -1;
      targets.setLevel2ActiveIndex(initIdx >= 0 ? initIdx : Math.max(0, msg.scans.length - 1));
      break;
    }
    case 'scan-loading':
      targets.setLevel2LoadingScanKey(msg.scanKey);
      break;
    case 'volume': {
      targets.setLevel2Volumes((prev) => ({ ...prev, [msg.scanKey]: msg.volume }));
      targets.setLevel2Scans(msg.scans);
      targets.setLevel2Error(null);
      targets.setLevel2LoadingScanKey((cur) => (cur === msg.scanKey ? null : cur));
      if (msg.isInitial) {
        targets.setLevel2Status(null);
        const elevs = getUniqueElevations(msg.volume);
        if (elevs.length > 0) {
          const desiredTilt = targets.pendingDeepLinkTiltRef.current;
          targets.pendingDeepLinkTiltRef.current = null;
          targets.setSelectedElevationDeg(pickInitialTiltDeg(elevs, desiredTilt));
        }
      }
      break;
    }
    case 'scan-error':
      targets.setLevel2LoadingScanKey((cur) => (cur === msg.scanKey ? null : cur));
      break;
    case 'loop-complete':
      targets.setLevel2LoadingScanKey(null);
      targets.setLevel2Status(null);
      break;
    case 'error':
      targets.setLevel2Status(null);
      targets.setLevel2LoadingScanKey(null);
      targets.setLevel2Error(msg.message);
      break;
  }
}

export function useSingleSiteLevel2({
  initialUrl,
  pageVisibleRef,
  onPausePlayback,
  onClearTelemetry,
  onResetFilterFx,
  onSetView3D,
  onClearMeasure,
  onFlyToCamera,
  onMarkUrlDirty,
  onUserInteractedCamera,
}: UseSingleSiteLevel2Options) {
  const [stations, setStations] = useState<RadarStation[]>(FALLBACK_STATIONS);
  const [proMode, setProMode] = useState<boolean>(initialUrl.proMode ?? false);
  const [proPanelOpen, setProPanelOpen] = useState<boolean>(() =>
    resolveInitialProPanelOpen(initialUrl),
  );

  const [selectedStation, setSelectedStation] = useState<RadarStation | null>(null);
  const [level2Scans, setLevel2Scans] = useState<Level2ScanRef[]>([]);
  const [level2Volumes, setLevel2Volumes] = useState<Record<string, Level2Volume>>({});
  const [level2ActiveIndex, setLevel2ActiveIndex] = useState<number>(0);
  const [level2LoadingScanKey, setLevel2LoadingScanKey] = useState<string | null>(null);
  const [level2Status, setLevel2Status] = useState<string | null>(null);
  const [level2Error, setLevel2Error] = useState<string | null>(null);
  const [selectedMoment, setSelectedMoment] = useState<SingleSiteProduct>(
    initialUrl.moment ?? 'REF',
  );
  const [selectedElevationDeg, setSelectedElevationDeg] = useState<number>(
    initialUrl.tiltDeg ?? 0.5,
  );
  const [splitView, setSplitView] = useState<boolean>(initialUrl.splitView ?? false);
  const [secondaryMoment, setSecondaryMoment] = useState<SingleSiteProduct>(() =>
    resolveInitialSecondaryMoment(initialUrl),
  );
  const [stormMotion, setStormMotion] = useState<StormMotionVector>(DEFAULT_STORM_MOTION);
  const [rhiMode, setRhiMode] = useState<boolean>(false);
  const [rhiPoints, setRhiPoints] = useState<MeasurePoint[]>([]);
  const [rhiPreview, setRhiPreview] = useState<MeasurePoint | null>(null);
  const [rhiBaseline, setRhiBaseline] = useState<CrossSectionBaseline | null>(null);
  const [rhiMoment, setRhiMoment] = useState<SingleSiteProduct>('REF');
  const [rhiHoverCoord, setRhiHoverCoord] = useState<MeasurePoint | null>(null);
  const [volumetric3D, setVolumetric3D] = useState<boolean>(initialUrl.volumetric3D ?? false);
  const [volCutoffDbz, setVolCutoffDbz] = useState<number>(initialUrl.volCutoffDbz ?? 15);
  const [volExaggeration, setVolExaggeration] = useState<number>(initialUrl.volExaggeration ?? 2.2);
  const [volDensity, setVolDensity] = useState<number>(initialUrl.volDensity ?? 1.1);
  const [tdwrProduct, setTdwrProduct] = useState<TdwrProduct>(initialUrl.tdwrProduct ?? 'bref1');

  const [dualPaneSyncBus] = useState(() => createDualPaneSyncBus());
  const vol3dAutoEnabled3DRef = useRef(false);
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const level2InitialScanKeyRef = useRef<string | undefined>(undefined);
  const level2ScansRef = useRef<Level2ScanRef[]>([]);
  const level2VolumesRef = useRef<Record<string, Level2Volume>>({});
  const proModeRef = useRef(proMode);
  const stormMotionSourceRef = useRef(stormMotion.source);
  const pendingDeepLinkDomeRef = useRef(createPendingDeepLinkDome(initialUrl));
  const pendingDeepLinkTiltRef = useRef<number | null>(
    initialUrl.domeId && initialUrl.tiltDeg != null ? initialUrl.tiltDeg : null,
  );

  useEffect(() => {
    level2ScansRef.current = level2Scans;
    level2VolumesRef.current = level2Volumes;
    proModeRef.current = proMode;
    stormMotionSourceRef.current = stormMotion.source;
  }, [level2Scans, level2Volumes, proMode, stormMotion.source]);

  const isSingleWsr =
    proMode && selectedStation !== null && selectedStation.stationType === 'WSR-88D';
  const splitViewActive = isSingleWsr && splitView;

  const level2Volume = useMemo(
    () => deriveActiveLevel2Volume(level2Scans, level2Volumes, level2ActiveIndex),
    [level2Scans, level2ActiveIndex, level2Volumes],
  );

  const level2ReadyIndices = useMemo(
    () => deriveReadyIndices(level2Scans, level2Volumes),
    [level2Scans, level2Volumes],
  );

  useEffect(() => {
    let cancelled = false;
    loadRadarStations()
      .then((next) => {
        if (!cancelled) setStations(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Dedicated NEXRAD Level II Progressive Multi-Scan Loop Web Worker
  useEffect(() => {
    if (typeof Worker === 'undefined') return undefined;
    let worker: Worker;
    try {
      worker = new Worker(new URL('../nexrad/level2Worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      workerRef.current = null;
      return undefined;
    }

    const targets: WorkerDispatchTargets = {
      setLevel2Status,
      setLevel2Error,
      setLevel2Scans,
      setLevel2Volumes,
      setLevel2ActiveIndex,
      setLevel2LoadingScanKey,
      setSelectedElevationDeg,
      level2InitialScanKeyRef,
      pendingDeepLinkTiltRef,
    };

    const onMessage = (ev: MessageEvent<WorkerResponse>) => {
      if (ev.data.requestId !== requestIdRef.current) return;
      applyLevel2WorkerMessage(ev.data, targets);
    };
    const onError = () => {
      setLevel2Status(null);
      setLevel2LoadingScanKey(null);
      setLevel2Error('NEXRAD Level II decoder worker encountered an error.');
    };
    const onMessageError = () => {
      setLevel2Status(null);
      setLevel2LoadingScanKey(null);
      setLevel2Error('Unable to receive decoded NEXRAD Level II volume from worker.');
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onMessageError);
    workerRef.current = worker;

    return () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onMessageError);
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: 'set-paused',
      paused: !pageVisibleRef.current || !proMode,
    } satisfies WorkerRequest);
  }, [proMode, pageVisibleRef]);

  const syncWorkerVisibilityPause = useCallback((hidden: boolean) => {
    workerRef.current?.postMessage({
      type: 'set-paused',
      paused: hidden || !proModeRef.current,
    } satisfies WorkerRequest);
  }, []);

  // Sync SRV Bunkers Right-Mover motion whenever shared WindGrid or Storm Tracks update
  useEffect(() => {
    if (!proMode || !selectedStation || selectedStation.stationType !== 'WSR-88D') {
      return undefined;
    }
    const syncAutoMotion = () => {
      if (stormMotionSourceRef.current === 'manual') return;
      const autoVec = computeSrvStormMotionAt(selectedStation.lat, selectedStation.lon, {
        stationId: selectedStation.id,
      });
      if (!autoVec) return;
      setStormMotion((prev) => {
        if (
          prev.source === autoVec.source &&
          prev.fromDeg === autoVec.fromDeg &&
          prev.speedKt === autoVec.speedKt &&
          prev.shearKt === autoVec.shearKt
        ) {
          return prev;
        }
        return autoVec;
      });
    };
    return onSteeringUpdated(syncAutoMotion);
  }, [proMode, selectedStation]);

  const triggerLevel2Load = useCallback(
    (stationId: string, initialScanKey?: string, cachedKeys?: string[]) => {
      if (!workerRef.current) return;
      const reqId = ++requestIdRef.current;
      level2InitialScanKeyRef.current = initialScanKey;
      const compactMobile = isCompactViewport();
      const maxScans = compactMobile ? 6 : 8;
      if (!cachedKeys || cachedKeys.length === 0) {
        setLevel2Status(`Connecting to NOAA S3 (${stationId})…`);
      }
      setLevel2Error(null);
      workerRef.current.postMessage({
        type: 'load-station',
        requestId: reqId,
        stationId,
        maxScans,
        compactMobile,
        initialScanKey,
        cachedKeys,
      } satisfies WorkerRequest);
    },
    [],
  );

  const prioritizeLevel2Scan = useCallback((idx: number) => {
    const scans = level2ScansRef.current;
    const targetScan = scans[idx];
    if (targetScan && !level2VolumesRef.current[targetScan.key] && workerRef.current) {
      workerRef.current.postMessage({
        type: 'prioritize-scan',
        requestId: requestIdRef.current,
        scanKey: targetScan.key,
      } satisfies WorkerRequest);
    }
  }, []);

  const handleSelectLevel2Index = useCallback(
    (idx: number) => {
      const scans = level2ScansRef.current;
      if (scans.length === 0) return;
      const clamped = Math.max(0, Math.min(scans.length - 1, idx));
      onPausePlayback();
      onClearTelemetry();
      setLevel2ActiveIndex(clamped);
      prioritizeLevel2Scan(clamped);
    },
    [onClearTelemetry, onPausePlayback, prioritizeLevel2Scan],
  );

  const stepLevel2Scan = useCallback(
    (delta: -1 | 1) => {
      const scans = level2ScansRef.current;
      if (scans.length === 0) return;
      const len = scans.length;
      setLevel2ActiveIndex((idx) => {
        const next = delta < 0 ? (idx <= 0 ? len - 1 : idx - 1) : idx >= len - 1 ? 0 : idx + 1;
        prioritizeLevel2Scan(next);
        return next;
      });
      onPausePlayback();
    },
    [onPausePlayback, prioritizeLevel2Scan],
  );

  const resetRhiState = useCallback(() => {
    setRhiMode(false);
    setRhiPoints([]);
    setRhiPreview(null);
    setRhiBaseline(null);
    setRhiHoverCoord(null);
  }, []);

  const resetLevel2State = useCallback(() => {
    requestIdRef.current++;
    workerRef.current?.postMessage({ type: 'cancel' } satisfies WorkerRequest);
    pendingDeepLinkTiltRef.current = null;
    setLevel2Volumes({});
    setLevel2Scans([]);
    setLevel2ActiveIndex(0);
    setLevel2LoadingScanKey(null);
    setLevel2Status(null);
    setLevel2Error(null);
  }, []);

  const initStationData = useCallback(
    (
      station: RadarStation,
      options?: { moment?: SingleSiteProduct; tiltDeg?: number | null; tdwrProduct?: TdwrProduct },
    ) => {
      if (station.stationType === 'WSR-88D') {
        setStormMotion(
          computeSrvStormMotionAt(station.lat, station.lon, { stationId: station.id }) ??
            DEFAULT_STORM_MOTION,
        );
        setLevel2Volumes({});
        setLevel2Scans([]);
        setLevel2ActiveIndex(0);
        setLevel2LoadingScanKey(null);
        setSelectedMoment(options?.moment ?? 'REF');
        pendingDeepLinkTiltRef.current = options?.tiltDeg ?? null;
        triggerLevel2Load(station.id);
        return;
      }
      resetLevel2State();
      setSplitView(false);
      setVolumetric3D(false);
      if (options?.tdwrProduct) setTdwrProduct(options.tdwrProduct);
    },
    [resetLevel2State, triggerLevel2Load],
  );

  const handleSelectStation = useCallback(
    (
      station: RadarStation | null,
      options?: {
        preserveCamera?: boolean;
        moment?: SingleSiteProduct;
        tiltDeg?: number | null;
        tdwrProduct?: TdwrProduct;
      },
    ) => {
      onMarkUrlDirty();
      setSelectedStation(station);
      onPausePlayback();
      onClearTelemetry();
      resetRhiState();

      if (!station) {
        setStormMotion(DEFAULT_STORM_MOTION);
        setSplitView(false);
        setVolumetric3D(false);
        resetLevel2State();
        return;
      }

      onUserInteractedCamera();
      setProMode(true);
      setProPanelOpen(!isCompactViewport());
      if (!options?.preserveCamera) {
        onFlyToCamera({
          center: [station.lon, station.lat],
          zoom: station.stationType === 'TDWR' ? 8.1 : 6.7,
          nonce: Date.now(),
        });
      }
      initStationData(station, options);
    },
    [
      initStationData,
      onClearTelemetry,
      onFlyToCamera,
      onMarkUrlDirty,
      onPausePlayback,
      onUserInteractedCamera,
      resetLevel2State,
      resetRhiState,
    ],
  );

  // Hydrate deep-linked Pro dome once its station metadata is available
  useEffect(() => {
    const pending = pendingDeepLinkDomeRef.current;
    if (!pending) return;
    const match = stations.find((s) => s.id === pending.id);
    if (!match) return;
    pendingDeepLinkDomeRef.current = null;
    handleSelectStation(match, {
      preserveCamera: pending.hasExplicitMap,
      moment: pending.moment,
      tiltDeg: pending.tiltDeg,
      tdwrProduct: pending.tdwrProduct,
    });
  }, [stations, handleSelectStation]);

  const clearVol3dAutoEnabled3D = useCallback(() => {
    vol3dAutoEnabled3DRef.current = false;
  }, []);

  const handleExitPro = useCallback(() => {
    onPausePlayback();
    onResetFilterFx();
    setSelectedStation(null);
    resetLevel2State();
    setSplitView(false);
    setVolumetric3D(false);
    if (vol3dAutoEnabled3DRef.current) {
      vol3dAutoEnabled3DRef.current = false;
      onSetView3D(false);
    }
    resetRhiState();
    onClearTelemetry();
    setProMode(false);
    setProPanelOpen(false);
  }, [
    onClearTelemetry,
    onPausePlayback,
    onResetFilterFx,
    onSetView3D,
    resetLevel2State,
    resetRhiState,
  ]);

  const handleTogglePro = useCallback(() => {
    if (!proMode) {
      setProMode(true);
      setProPanelOpen(true);
    } else if (!proPanelOpen) {
      setProPanelOpen(true);
    } else {
      handleExitPro();
    }
  }, [proMode, proPanelOpen, handleExitPro]);

  const handleToggleSplitView = useCallback(() => {
    onClearTelemetry();
    setSplitView((prev) => {
      const next = !prev;
      if (next) {
        setSecondaryMoment((cur) =>
          cur === selectedMoment ? (selectedMoment === 'REF' ? 'VEL' : 'REF') : cur,
        );
        if (window.innerWidth < 1680) setProPanelOpen(false);
      }
      return next;
    });
  }, [onClearTelemetry, selectedMoment]);

  const handleToggleVolumetric3D = useCallback(() => {
    onClearTelemetry();
    setVolumetric3D((prev) => {
      const next = !prev;
      if (next) {
        onSetView3D((was3D) => {
          if (!was3D) vol3dAutoEnabled3DRef.current = true;
          return true;
        });
        if (isCompactViewport()) setProPanelOpen(false);
      } else if (vol3dAutoEnabled3DRef.current) {
        vol3dAutoEnabled3DRef.current = false;
        onSetView3D(false);
      }
      return next;
    });
  }, [onClearTelemetry, onSetView3D]);

  const handleToggleRhi = useCallback(() => {
    setRhiMode((prev) => {
      if (prev) {
        setRhiPoints([]);
        setRhiPreview(null);
        setRhiBaseline(null);
        setRhiHoverCoord(null);
        return false;
      }
      onClearMeasure();
      setRhiPoints([]);
      setRhiPreview(null);
      setRhiBaseline(null);
      setRhiHoverCoord(null);
      setRhiMoment(selectedMoment === 'PHI' || selectedMoment === 'SW' ? 'REF' : selectedMoment);
      if (isCompactViewport()) setProPanelOpen(false);
      return true;
    });
  }, [onClearMeasure, selectedMoment]);

  const handleAutoSliceCore = useCallback(() => {
    if (!selectedStation || !level2Volume) return;
    const station = selectedStation;
    const volume = level2Volume;
    void import('../nexrad/crossSection')
      .then(({ findStrongestStormBaseline }) => {
        const autoBase = findStrongestStormBaseline(station, volume);
        if (!autoBase) return;
        onClearMeasure();
        setRhiMode(true);
        setRhiPoints([autoBase.start, autoBase.end]);
        setRhiPreview(null);
        setRhiBaseline(autoBase);
        setRhiHoverCoord(null);
      })
      .catch(() => {});
  }, [selectedStation, level2Volume, onClearMeasure]);

  const handleRhiClick = useCallback((pt: MeasurePoint) => {
    setRhiPoints((prev) => {
      if (prev.length === 0 || prev.length >= 2) {
        setRhiBaseline(null);
        setRhiPreview(null);
        return [pt];
      }
      setRhiPreview(null);
      setRhiBaseline({ start: prev[0], end: pt });
      return [prev[0], pt];
    });
  }, []);

  const handleResetStormMotionAuto = useCallback(() => {
    if (selectedStation && selectedStation.stationType === 'WSR-88D') {
      const autoVec = computeSrvStormMotionAt(selectedStation.lat, selectedStation.lon, {
        stationId: selectedStation.id,
      });
      if (autoVec) {
        setStormMotion(autoVec);
        return;
      }
    }
    setStormMotion(DEFAULT_STORM_MOTION);
  }, [selectedStation]);

  return {
    stations,
    proMode,
    proPanelOpen,
    setProPanelOpen,
    selectedStation,
    level2Scans,
    level2Volumes,
    level2Volume,
    level2ActiveIndex,
    setLevel2ActiveIndex,
    level2ReadyIndices,
    level2LoadingScanKey,
    level2Status,
    level2Error,
    selectedMoment,
    setSelectedMoment,
    selectedElevationDeg,
    setSelectedElevationDeg,
    splitViewActive,
    setSplitView,
    secondaryMoment,
    setSecondaryMoment,
    stormMotion,
    setStormMotion,
    rhiMode,
    rhiPoints,
    rhiPreview,
    setRhiPreview,
    rhiBaseline,
    rhiMoment,
    setRhiMoment,
    rhiHoverCoord,
    setRhiHoverCoord,
    volumetric3D,
    volCutoffDbz,
    setVolCutoffDbz,
    volExaggeration,
    setVolExaggeration,
    volDensity,
    setVolDensity,
    clearVol3dAutoEnabled3D,
    dualPaneSyncBus,
    tdwrProduct,
    setTdwrProduct,
    isSingleWsr,
    hasLevel2Scans: () => level2ScansRef.current.length > 0,
    syncWorkerVisibilityPause,
    triggerLevel2Load,
    handleSelectLevel2Index,
    stepLevel2Scan,
    handleSelectStation,
    handleExitPro,
    handleTogglePro,
    handleToggleSplitView,
    handleToggleVolumetric3D,
    handleToggleRhi,
    resetRhiState,
    handleAutoSliceCore,
    handleRhiClick,
    handleResetStormMotionAuto,
  };
}
