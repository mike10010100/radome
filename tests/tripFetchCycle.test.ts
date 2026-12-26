import { describe, expect, it, vi } from 'vitest';
import { startTripFetchCycle } from '../src/hooks/tripFetchCycle';
import type { TripCorridorRaw, TripEndpoint } from '../src/types/radar';

const ORIGIN: TripEndpoint = { label: 'Norman, OK', lat: 35.2226, lon: -97.4395 };
const DEST: TripEndpoint = { label: 'Tulsa, OK', lat: 36.154, lon: -95.9928 };

function makeSampleCorridor(): TripCorridorRaw {
  return {
    origin: ORIGIN,
    destination: DEST,
    distanceKm: 175,
    durationHours: 1.8,
    geometry: [
      [ORIGIN.lon, ORIGIN.lat],
      [DEST.lon, DEST.lat],
    ],
    waypoints: [],
  };
}

function flushMacrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 15);
  });
}

describe('startTripFetchCycle', () => {
  it('does not overwrite tripLoading back to true when fetcher returns a pre-resolved Promise (routeCache hit)', async () => {
    const sample = makeSampleCorridor();
    let loading = false;
    let error: string | null = 'stale error';
    let activeWp: number | null = 2;
    let raw: TripCorridorRaw | null = null;
    let anchorMs = 0;
    const onSuccessFit = vi.fn<(r: TripCorridorRaw) => void>();

    startTripFetchCycle({
      origin: ORIGIN,
      destination: DEST,
      fetcher: () => Promise.resolve(sample),
      setTripLoading: (v) => {
        loading = v;
      },
      setTripError: (v) => {
        error = v;
      },
      setTripActiveWaypointIdx: (v) => {
        activeWp = v;
      },
      setTripRaw: (v) => {
        raw = v;
      },
      setTripNowAnchorMs: (v) => {
        anchorMs = v;
      },
      onSuccessFit,
    });

    await flushMacrotasks();

    expect(loading).toBe(false);
    expect(error).toBeNull();
    expect(activeWp).toBeNull();
    expect(raw).toBe(sample);
    expect(anchorMs).toBeGreaterThan(0);
    expect(onSuccessFit).toHaveBeenCalledTimes(1);
    expect(onSuccessFit).toHaveBeenCalledWith(sample);
  });

  it('preserves tripError and keeps tripLoading false when fetcher returns a pre-rejected Promise (< 1 km validation failure)', async () => {
    let loading = false;
    let error: string | null = null;
    let activeWp: number | null = 3;
    let raw: TripCorridorRaw | null = makeSampleCorridor();
    const onSuccessFit = vi.fn<(r: TripCorridorRaw) => void>();

    startTripFetchCycle({
      origin: ORIGIN,
      destination: ORIGIN,
      fetcher: () => Promise.reject(new Error('Origin and destination are less than 1 km apart.')),
      setTripLoading: (v) => {
        loading = v;
      },
      setTripError: (v) => {
        error = v;
      },
      setTripActiveWaypointIdx: (v) => {
        activeWp = v;
      },
      setTripRaw: (v) => {
        raw = v;
      },
      setTripNowAnchorMs: () => {},
      onSuccessFit,
    });

    await flushMacrotasks();

    expect(loading).toBe(false);
    expect(error).toBe('Origin and destination are less than 1 km apart.');
    expect(activeWp).toBeNull();
    expect(raw).toBeNull();
    expect(onSuccessFit).not.toHaveBeenCalled();
  });

  it('transitions loading -> true via 0ms timer and settles cleanly on normal slow async resolution', async () => {
    const sample = makeSampleCorridor();
    const states: boolean[] = [];
    let error: string | null = 'old';
    let activeWp: number | null = 1;
    let raw: TripCorridorRaw | null = null;
    const onSuccessFit = vi.fn<(r: TripCorridorRaw) => void>();

    let resolveFetch!: (val: TripCorridorRaw) => void;
    const pendingPromise = new Promise<TripCorridorRaw>((resolve) => {
      resolveFetch = resolve;
    });

    startTripFetchCycle({
      origin: ORIGIN,
      destination: DEST,
      fetcher: () => pendingPromise,
      setTripLoading: (v) => {
        states.push(v);
      },
      setTripError: (v) => {
        error = v;
      },
      setTripActiveWaypointIdx: (v) => {
        activeWp = v;
      },
      setTripRaw: (v) => {
        raw = v;
      },
      setTripNowAnchorMs: () => {},
      onSuccessFit,
    });

    await flushMacrotasks();
    expect(states).toEqual([true]);
    expect(error).toBeNull();
    expect(activeWp).toBeNull();

    resolveFetch(sample);
    await flushMacrotasks();

    expect(states).toEqual([true, false]);
    expect(raw).toBe(sample);
    expect(error).toBeNull();
    expect(activeWp).toBeNull();
    expect(onSuccessFit).toHaveBeenCalledWith(sample);
  });

  it('aborts signal, cancels 0ms start timer, and ignores late settlement on cleanup', async () => {
    const sample = makeSampleCorridor();
    let capturedSignal: AbortSignal | undefined;
    let resolveFetch!: (val: TripCorridorRaw) => void;
    const setTripLoading = vi.fn<(loading: boolean) => void>();
    const setTripError = vi.fn<(error: string | null) => void>();
    const setTripActiveWaypointIdx = vi.fn<(idx: number | null) => void>();
    const setTripRaw = vi.fn<(raw: TripCorridorRaw | null) => void>();
    const setTripNowAnchorMs = vi.fn<(nowMs: number) => void>();
    const onSuccessFit = vi.fn<(raw: TripCorridorRaw) => void>();

    const cleanup = startTripFetchCycle({
      origin: ORIGIN,
      destination: DEST,
      fetcher: (_o, _d, signal) => {
        capturedSignal = signal;
        return new Promise<TripCorridorRaw>((resolve) => {
          resolveFetch = resolve;
        });
      },
      setTripLoading,
      setTripError,
      setTripActiveWaypointIdx,
      setTripRaw,
      setTripNowAnchorMs,
      onSuccessFit,
    });

    cleanup();
    expect(capturedSignal?.aborted).toBe(true);

    resolveFetch(sample);
    await flushMacrotasks();

    expect(setTripLoading).not.toHaveBeenCalled();
    expect(setTripError).not.toHaveBeenCalled();
    expect(setTripActiveWaypointIdx).not.toHaveBeenCalled();
    expect(setTripRaw).not.toHaveBeenCalled();
    expect(setTripNowAnchorMs).not.toHaveBeenCalled();
    expect(onSuccessFit).not.toHaveBeenCalled();
  });
});
