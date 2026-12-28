import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CornerFocusActive, CornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import type { CornerAction, ReplaySession, SpectateController, SpectateSegment, TurnIdentity } from "@raceiq/lap-replay-contracts";
import {
  cornerTurnsFromSegments,
  distanceScaleForLap,
  replaysSameLaps,
  resolveSessionCornerFocus,
  startCornerFocus,
  type CornerFocusHandle,
} from "./corner-focus";

const NO_TURNS: readonly TurnIdentity[] = [];

/**
 * Session-level focus dispatcher. One controller, one distance conversion,
 * one close path for solo, A, B and linked A/B (Issue #515).
 */
export function useCornerFocus(
  pair: ReplaySession | null,
  segments: readonly SpectateSegment[],
  controller: SpectateController | null,
): CornerFocusController {
  const context = useMemo(() => {
    if (!pair) return null;
    const fallbackMaximum = pair.comparison.traces?.distance.at(-1);
    return {
      turns: cornerTurnsFromSegments(segments),
      segments,
      scale: {
        a: distanceScaleForLap(pair.a, fallbackMaximum),
        b: pair.b ? distanceScaleForLap(pair.b, fallbackMaximum) : null,
        coverage: {
          a: { distance: pair.a.distance, hasProgress: pair.a.hasProgress },
          b: pair.b ? { distance: pair.b.distance, hasProgress: pair.b.hasProgress } : null,
        },
      },
    };
  }, [pair, segments]);
  const focusedPair = useRef(pair);
  const handleRef = useRef<CornerFocusHandle | null>(null);
  const [active, setActive] = useState<CornerFocusActive | null>(null);
  const [running, setRunning] = useState(false);

  const stop = useCallback(() => {
    handleRef.current?.stop();
    handleRef.current = null;
  }, []);

  useEffect(() => () => stop(), [stop]);

  const focus = useCallback(
    (action: CornerAction, options: { loop: boolean }) => {
      if (!context || !controller) return false;
      const resolution = resolveSessionCornerFocus(action, context.turns, context.segments, context.scale);
      if (!resolution) return false;
      stop();
      const handle = startCornerFocus(controller, {
        ranges: resolution.ranges,
        loop: options.loop,
        primary: resolution.primary,
        primaryExit: resolution.primaryExit,
        entry: Math.min(...resolution.rangesBySide[resolution.primary].map((range) => range.start)),
        exits: resolution.exits,
        onExit: () => setRunning(false),
        onCancel: () => setRunning(false),
      });
      if (!handle) return false;
      handleRef.current = handle;
      setActive({
        action,
        ranges: resolution.ranges,
        rangesBySide: resolution.rangesBySide,
        primary: resolution.primary,
      });
      setRunning(true);
      return true;
    },
    [context, controller, stop],
  );

  /** Stop following the range without changing playback (P2 is not bound here). */
  const clear = useCallback(() => {
    stop();
    setActive(null);
    setRunning(false);
  }, [stop]);

  useEffect(() => clear(), [segments, controller, clear]);
  useEffect(() => {
    const previous = focusedPair.current;
    focusedPair.current = pair;
    if (!replaysSameLaps(previous, pair)) clear();
  }, [pair, clear]);

  const turns = context?.turns ?? NO_TURNS;
  const target = pair?.b ? "linked" : "solo";
  return useMemo(() => ({ focus, clear, active, running, turns, target, enabled: true }), [focus, clear, active, running, turns, target]);
}
