import type { TripCorridorRaw, TripEndpoint } from '../types/radar';

export interface TripFetchCycleParams {
  origin: TripEndpoint;
  destination: TripEndpoint;
  fetcher: (
    origin: TripEndpoint,
    destination: TripEndpoint,
    signal: AbortSignal,
  ) => Promise<TripCorridorRaw>;
  setTripLoading: (loading: boolean) => void;
  setTripError: (error: string | null) => void;
  setTripActiveWaypointIdx: (idx: number | null) => void;
  setTripRaw: (raw: TripCorridorRaw | null) => void;
  setTripNowAnchorMs: (nowMs: number) => void;
  onSuccessFit: (raw: TripCorridorRaw) => void;
}

export function startTripFetchCycle({
  origin,
  destination,
  fetcher,
  setTripLoading,
  setTripError,
  setTripActiveWaypointIdx,
  setTripRaw,
  setTripNowAnchorMs,
  onSuccessFit,
}: TripFetchCycleParams): () => void {
  const ctrl = new AbortController();
  let active = true;
  let settled = false;

  const startTimer = setTimeout(() => {
    if (!active || settled) return;
    setTripLoading(true);
    setTripError(null);
    setTripActiveWaypointIdx(null);
  }, 0);

  fetcher(origin, destination, ctrl.signal)
    .then((res) => {
      settled = true;
      clearTimeout(startTimer);
      if (!active || ctrl.signal.aborted) return;
      setTripRaw(res);
      setTripNowAnchorMs(Date.now());
      setTripLoading(false);
      setTripError(null);
      setTripActiveWaypointIdx(null);
      onSuccessFit(res);
    })
    .catch((err) => {
      settled = true;
      clearTimeout(startTimer);
      if (!active || ctrl.signal.aborted) return;
      setTripLoading(false);
      setTripRaw(null);
      setTripActiveWaypointIdx(null);
      setTripError(err instanceof Error ? err.message : 'Unable to route trip corridor.');
    });

  return () => {
    active = false;
    clearTimeout(startTimer);
    ctrl.abort();
  };
}
