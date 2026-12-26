import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { FALLBACK_STATIONS } from '../data/stations';
import {
  copyTextToClipboard,
  serializeUrlHash,
  type CameraView,
  type ParsedUrlState,
  type ShareableAppState,
} from '../utils/urlState';

export interface UseUrlHashSyncOptions {
  cameraView: CameraView;
  setCameraView: Dispatch<SetStateAction<CameraView>>;
  cameraViewRef: RefObject<CameraView>;
  userInteractedCameraRef: RefObject<boolean>;
  urlDirtyRef: RefObject<boolean>;
  shareParams: Omit<ShareableAppState, 'camera'>;
  onCameraMoved?: (view: CameraView) => void;
}

export function resolveInitialCamera(
  initialUrl: ParsedUrlState,
  initialSavedLoc: { lat: number; lon: number } | null,
): CameraView {
  if (initialUrl.map) return initialUrl.map;
  if (initialUrl.domeId) {
    const st = FALLBACK_STATIONS.find((s) => s.id === initialUrl.domeId);
    if (st) {
      return {
        center: [st.lon, st.lat],
        zoom: st.stationType === 'TDWR' ? 8.1 : 6.7,
      };
    }
  }
  if (initialUrl.pin) {
    return { center: [initialUrl.pin.lon, initialUrl.pin.lat], zoom: 7.4 };
  }
  if (initialSavedLoc) {
    return { center: [initialSavedLoc.lon, initialSavedLoc.lat], zoom: 6.2 };
  }
  return { center: [-96.5, 42.5], zoom: 3.7 };
}

export function useUrlHashSync({
  cameraView,
  setCameraView,
  cameraViewRef,
  userInteractedCameraRef,
  urlDirtyRef,
  shareParams,
  onCameraMoved,
}: UseUrlHashSyncOptions) {
  const shareParamsRef = useRef(shareParams);
  const prevShareParamsRef = useRef(shareParams);

  useEffect(() => {
    shareParamsRef.current = shareParams;
  }, [shareParams]);

  // Mark URL dirty whenever a user changes non-default shareable controls
  useEffect(() => {
    if (prevShareParamsRef.current === shareParams) return;
    prevShareParamsRef.current = shareParams;
    urlDirtyRef.current = true;
  }, [shareParams, urlDirtyRef]);

  const nextHash = useMemo(
    () => serializeUrlHash({ camera: cameraView, ...shareParams }),
    [cameraView, shareParams],
  );

  // Debounced URL hash sync via history.replaceState (never spams browser history)
  useEffect(() => {
    if (!urlDirtyRef.current) return undefined;
    const timer = window.setTimeout(() => {
      if (window.location.hash !== nextHash) {
        try {
          window.history.replaceState(null, '', nextHash);
        } catch {
          // Ignore restricted history API contexts
        }
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [nextHash, urlDirtyRef]);

  const handleCameraChange = useCallback(
    (view: {
      center: [number, number];
      zoom: number;
      bearing: number;
      pitch: number;
      userInitiated: boolean;
    }) => {
      const next: CameraView = {
        center: view.center,
        zoom: view.zoom,
        bearing: view.bearing,
        pitch: view.pitch,
      };
      cameraViewRef.current = next;
      if (view.userInitiated) {
        userInteractedCameraRef.current = true;
        urlDirtyRef.current = true;
      }
      setCameraView(next);
      onCameraMoved?.(next);
    },
    [cameraViewRef, onCameraMoved, setCameraView, urlDirtyRef, userInteractedCameraRef],
  );

  // Flush exact latest URL hash synchronously and copy full shareable link
  const handleShareView = useCallback(async (): Promise<boolean> => {
    urlDirtyRef.current = true;
    const latestHash = serializeUrlHash({
      camera: cameraViewRef.current,
      ...shareParamsRef.current,
    });
    try {
      window.history.replaceState(null, '', latestHash);
    } catch {
      // Ignore restricted history API contexts
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${latestHash}`;
    return copyTextToClipboard(shareUrl);
  }, [cameraViewRef, urlDirtyRef]);

  return {
    handleCameraChange,
    handleShareView,
  };
}
