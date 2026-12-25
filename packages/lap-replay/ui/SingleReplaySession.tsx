import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import type { TrackMapBoundaries } from "../contracts/host";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import type { ReplayOpponentMetadata, ReplaySession as ReplaySessionData, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { OpponentSemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { createSpectateController, placeIRacingSpectateLaps, prepareSpectateLap } from "./spectate-replay";
import { useCornerFocus } from "./corner-focus-react";
import { SpectateView } from "./SpectateView";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
/** Focused controls own Space; the replay shortcut only drives empty surfaces. */
const INTERACTIVE_SPACE_TARGETS = 'button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]';

export interface SingleReplaySessionProps {
  gameId: GameId;
  lap: LapMeta | ReplayOpponentMetadata;
  replay: SemanticLapTelemetry | OpponentSemanticLapTelemetry;
  outline: readonly { x: number; z: number }[] | null;
  trackProjection?: TrackProjection | null;
  trackBoundaries?: TrackMapBoundaries | null;
  segments: readonly SpectateSegment[];
  trackLengthM?: number;
  initialFrame?: number;
  ai: (headerTarget: HTMLDivElement | null) => ReactNode;
  aiOpen: boolean;
  onAiOpenChange: (open: boolean) => void;
  onController?: (controller: SpectateController | null) => void;
  panelHeaderTarget: HTMLDivElement | null;
}

/** One native replay clock rendered through the same scene and panels as comparison. */
export function SingleReplaySession({ gameId, lap, replay, outline, trackProjection, trackBoundaries, segments, trackLengthM, initialFrame, ai, aiOpen, onAiOpenChange, onController, panelHeaderTarget }: SingleReplaySessionProps) {
  const a = useMemo(() => {
    const prepared = prepareSpectateLap(replay);
    if (typeof trackLengthM === "number" && Number.isFinite(trackLengthM) && trackLengthM > 0) prepared.trackLengthM = trackLengthM;
    return gameId === "iracing" ? placeIRacingSpectateLaps([prepared, prepared], trackProjection ?? null)[0] : prepared;
  }, [gameId, replay, trackLengthM, trackProjection]);
  const session = useMemo<ReplaySessionData>(() => ({
    gameId,
    a,
    b: null,
    comparison: { lapA: lap, lapB: null },
  }), [gameId, lap, a]);
  const { displaySettings } = useSettings();
  const initialFrameRef = useRef(initialFrame);
  initialFrameRef.current = initialFrame;
  const onControllerRef = useRef(onController);
  onControllerRef.current = onController;
  const fpsCapRef = useRef(displaySettings.renderFpsCap);
  fpsCapRef.current = displaySettings.renderFpsCap;
  const [telemetryOpen, setTelemetryOpen] = useLocalStorage("replay-telemetry-open", false);
  const [carPanelOpen, setCarPanelOpen] = useLocalStorage("replay-car-open", false);
  const [active, setActive] = useState<{ a: ReplaySessionData["a"]; gameId: GameId; controller: SpectateController } | null>(null);
  const controller = active?.a === a && active.gameId === gameId ? active.controller : null;
  const cornerFocus = useCornerFocus(session, segments, controller);
  useEffect(() => {
    const next = createSpectateController(a, null, undefined, () => fpsCapRef.current);
    next.setActive(true);
    const frame = initialFrameRef.current;
    if (frame !== undefined && Number.isInteger(frame) && frame >= 0) next.seekFrame("a", frame);
    setActive({ a, gameId, controller: next });
    onControllerRef.current?.(next);
    return () => {
      next.setActive(false);
      onControllerRef.current?.(null);
      next.dispose();
    };
  }, [a, gameId]);

  useEffect(() => {
    const target = window as Window & {
      __recording?: boolean;
      __seekReplayFrame?: (index: number) => void;
    };
    if (!target.__recording || !controller) return;
    target.__seekReplayFrame = (index) => {
      if (!Number.isInteger(index) || index < 0 || !a.replay.envelopes[index]) throw new Error("Replay frame unavailable");
      controller.pause();
      controller.seekFrame("a", index);
    };
    return () => { delete target.__seekReplayFrame; };
  }, [a, controller]);

  useEffect(() => {
    if (!controller) return;
    const handleKey = (event: KeyboardEvent) => {
      const arrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
      if ((!arrow && event.code !== "Space" && event.key !== " ") || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('textarea, select, [role="textbox"], [role="dialog"], [role="alertdialog"], [data-replay-native-space]'))) return;
      if (target instanceof HTMLInputElement && !["range", "checkbox", "radio", "button", "submit", "reset"].includes(target.type)) return;
      if (arrow && target instanceof Element && target.closest('input, [role="separator"], [role="slider"], [role="combobox"], [role="listbox"], [role="tablist"], [role="menu"], [role="tree"], [role="grid"], [role="spinbutton"], [role="radiogroup"], [role="toolbar"]')) return;
      // Space belongs to the focused control (native activation); arrows keep
      // their existing scrub behaviour on interactive targets.
      if (!arrow && target instanceof Element && target.closest(INTERACTIVE_SPACE_TARGETS)) return;
      event.preventDefault();
      event.stopPropagation();
      if (arrow) {
        if (event.type !== "keydown" || a.samples.length === 0) return;
        const time = controller.getFrameSnapshot(performance.now()).time;
        let low = 0, high = a.samples.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (a.samples[middle]!.time < time || (event.key === "ArrowRight" && a.samples[middle]!.time === time)) low = middle + 1;
          else high = middle;
        }
        const index = Math.max(0, Math.min(a.samples.length - 1, event.key === "ArrowLeft" ? low - 1 : low));
        controller.scrub(a.samples[index]!.time);
        return;
      }
      if (event.type === "keydown" && !event.repeat) {
        if (controller.getSnapshot().playing) controller.pause();
        else controller.play();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("keyup", handleKey, true);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("keyup", handleKey, true);
    };
  }, [a, controller]);
  if (!controller) return null;
  return <SpectateView pair={session} controller={controller} outline={outline} trackProjection={trackProjection} trackBoundaries={trackBoundaries} segments={segments} cornerFocus={cornerFocus}
    ai={ai} aiOpen={aiOpen} onAiOpenChange={onAiOpenChange} telemetryOpen={telemetryOpen}
    onTelemetryOpenChange={setTelemetryOpen} carPanelOpen={carPanelOpen} onCarPanelOpenChange={setCarPanelOpen}
    panelHeaderTarget={panelHeaderTarget} />;
}
