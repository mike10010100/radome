import type { MeasurePoint } from '../types/radar';

export interface DualPaneCamera {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface DualPaneSyncBus {
  syncFromPrimary: ((cam: DualPaneCamera) => void) | null;
  syncFromSecondary: ((cam: DualPaneCamera) => void) | null;
  syncPolarPlayhead: ((playhead: number) => void) | null;
  setPrimaryMirrorCoord: ((pt: MeasurePoint | null) => void) | null;
  setSecondaryMirrorCoord: ((pt: MeasurePoint | null) => void) | null;
  lock: 'primary' | 'secondary' | null;
}

export function createDualPaneSyncBus(): DualPaneSyncBus {
  return {
    syncFromPrimary: null,
    syncFromSecondary: null,
    syncPolarPlayhead: null,
    setPrimaryMirrorCoord: null,
    setSecondaryMirrorCoord: null,
    lock: null,
  };
}

export function bindSecondarySyncBus(
  syncBus: DualPaneSyncBus,
  handlers: {
    syncFromPrimary: (cam: DualPaneCamera) => void;
    syncPolarPlayhead: (playhead: number) => void;
    setSecondaryMirrorCoord: (pt: MeasurePoint | null) => void;
  },
): () => void {
  syncBus.syncFromPrimary = handlers.syncFromPrimary;
  syncBus.syncPolarPlayhead = handlers.syncPolarPlayhead;
  syncBus.setSecondaryMirrorCoord = handlers.setSecondaryMirrorCoord;
  return () => {
    syncBus.syncFromPrimary = null;
    syncBus.syncPolarPlayhead = null;
    syncBus.setSecondaryMirrorCoord = null;
    syncBus.setPrimaryMirrorCoord?.(null);
  };
}

export function forwardSecondaryMoveToPrimaryBus(
  syncBus: DualPaneSyncBus,
  cam: DualPaneCamera,
): void {
  if (syncBus.lock === 'primary') return;
  syncBus.lock = 'secondary';
  try {
    syncBus.syncFromSecondary?.(cam);
  } finally {
    syncBus.lock = null;
  }
}
