import type { LoopRange } from './radarMapConstants';

export interface PlayheadLoopState {
  playhead: number;
  endHoldMs: number;
  hasAdvancedOnce: boolean;
}

export interface PlayheadTiming {
  frameDurationMs: number;
  holdDurationMs: number;
}

export function advanceLoopPlayhead(
  prev: PlayheadLoopState,
  dtMs: number,
  range: LoopRange,
  timing: PlayheadTiming,
): PlayheadLoopState {
  if (range.count < 2) return prev;

  let { playhead, endHoldMs } = prev;
  if (playhead < range.start) {
    playhead = range.start;
    endHoldMs = 0;
  } else if (playhead >= range.end) {
    if (!prev.hasAdvancedOnce) {
      playhead = range.start;
      endHoldMs = 0;
    } else {
      playhead = range.end;
      endHoldMs += dtMs;
      if (endHoldMs >= timing.holdDurationMs) {
        endHoldMs = 0;
        playhead = range.start;
      }
    }
  } else {
    endHoldMs = 0;
    const next = playhead + dtMs / timing.frameDurationMs;
    if (next >= range.end) {
      playhead = range.end;
      endHoldMs = 0;
    } else {
      playhead = next;
    }
  }

  return {
    playhead,
    endHoldMs,
    hasAdvancedOnce: true,
  };
}

export interface PlaybackRafOptions {
  playheadRef: { current: number };
  lastEmittedRef: { current: number };
  getRange: () => LoopRange;
  canAdvance: () => boolean;
  getTiming: () => PlayheadTiming;
  getMaxIndex: () => number;
  onRender: (playhead: number) => void;
  onIndexChange: (index: number) => void;
  onInitOutOfRange?: (startIndex: number) => void;
  onInitReady?: () => void;
}

export function startPlaybackRafLoop(opts: PlaybackRafOptions): () => void {
  const initRange = opts.getRange();
  if (initRange.count >= 2) {
    if (opts.playheadRef.current < initRange.start || opts.playheadRef.current >= initRange.end) {
      opts.playheadRef.current = initRange.start;
      opts.onInitOutOfRange?.(initRange.start);
      if (opts.lastEmittedRef.current !== initRange.start) {
        opts.lastEmittedRef.current = initRange.start;
        opts.onIndexChange(initRange.start);
      }
    }
    opts.onInitReady?.();
  }

  let lastNow = performance.now();
  let state: PlayheadLoopState = {
    playhead: opts.playheadRef.current,
    endHoldMs: 0,
    hasAdvancedOnce: false,
  };
  let rafId = 0;

  const tick = (now: number) => {
    const dtMs = Math.min(250, Math.max(0, now - lastNow));
    lastNow = now;

    if (!document.hidden) {
      const range = opts.getRange();
      if (range.count >= 2 && opts.canAdvance()) {
        state = advanceLoopPlayhead(
          { ...state, playhead: opts.playheadRef.current },
          dtMs,
          range,
          opts.getTiming(),
        );
        opts.playheadRef.current = state.playhead;
        opts.onRender(state.playhead);

        const maxIndex = Math.max(0, opts.getMaxIndex());
        const floorIdx = Math.max(0, Math.min(maxIndex, Math.floor(state.playhead)));
        if (floorIdx !== opts.lastEmittedRef.current) {
          opts.lastEmittedRef.current = floorIdx;
          opts.onIndexChange(floorIdx);
        }
      }
    }

    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(rafId);
}
