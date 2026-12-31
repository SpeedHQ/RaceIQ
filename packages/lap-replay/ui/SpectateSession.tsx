import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import { loadCarBodyModel } from "@raceiq/scene-3d/wireframe/CarBody";
import type { OpponentLapReference, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useLapSemanticTelemetry } from "@raceiq/client-platform/hooks/laps";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { useOpponentLapSemanticTelemetry } from "@raceiq/client-platform/hooks/opponents";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { loadCarModelConfigs } from "@raceiq/client-platform/models/car-models";
import { resolveCarModelSelection } from "@raceiq/client-platform/models/resolve-car-model";
import { Button } from "@raceiq/client-ui/button";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { createSpectateController, placeIRacingSpectateLaps, prepareSpectateLap, type HydratableSpectateController } from "./spectate-replay";
import { replayPartsPair } from "./replay-parts-lap";
import { SpectateView } from "./SpectateView";
import { useCornerFocus } from "./corner-focus-react";
import { useReplayField } from "./replay-field-react";
import type { SpectateController, ReplaySession, SpectateLap, SpectateSegment } from "@raceiq/lap-replay-contracts";

/** Focused controls own Space; the replay shortcut only drives empty surfaces. */
const INTERACTIVE_SPACE_TARGETS = 'button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]';

type OpponentReplayComparison = {
  kind: "opponent";
  playerLap: LapMeta;
  opponent: OpponentLapSummary;
  reference: Extract<OpponentLapReference, { kind: "opponent" }>;
};
type ReplayPair = ReplaySession & { b: SpectateLap };

/** The lap once every part and the results over the whole lap have arrived. */
function wholeLapSource(replay: LapReplayParts | undefined) {
  const source = replay?.source;
  return source?.summary && source.parts.every(Boolean) ? source : null;
}

/** Kept above the conditional body: tabs preserve location, but never autoplay. */
export function SpectateSession({
  gameId,
  comparison,
  replays,
  onReplaysNeeded,
  active,
  outline,
  trackProjection,
  segments,
  distanceRef,
  onDistanceChange,
  cursor,
  aiOpen,
  telemetryOpen,
  carPanelOpen,
  onTelemetryOpenChange,
  onCarPanelOpenChange,
  panelHeaderTarget,
  onAiOpenChange,
  onOpponentStatusRefresh,
  chatKeyTerms,
  aiControlsTarget,
}: {
  gameId: GameId;
  comparison: ComparisonData | OpponentReplayComparison;
  /** Both laps of a player comparison; they start loading after `onReplaysNeeded`. */
  replays?: { a: LapReplayParts; b: LapReplayParts };
  onReplaysNeeded?: () => void;
  active: boolean;
  outline: readonly { x: number; z: number }[] | null;
  trackProjection?: TrackProjection | null;
  segments: readonly SpectateSegment[];
  distanceRef: { current: number | null };
  onDistanceChange: (distance: number | null) => void;
  cursor?: number;
  aiOpen: boolean;
  telemetryOpen: boolean;
  carPanelOpen: boolean;
  onTelemetryOpenChange: (open: boolean) => void;
  onCarPanelOpenChange: (open: boolean) => void;
  panelHeaderTarget: HTMLDivElement | null;
  onAiOpenChange: (open: boolean) => void;
  onOpponentStatusRefresh?: () => void;
  chatKeyTerms?: string[];
  aiControlsTarget?: HTMLDivElement | null;
}) { const { displaySettings } = useSettings();
const fpsCap = useRef(displaySettings.renderFpsCap);
fpsCap.current = displaySettings.renderFpsCap;
const [requested, setRequested] = useState(active);
useEffect(() => {
  if (active) setRequested(true);
}, [active]);
const playerComparison = "lapA" in comparison ? comparison : null;
const opponentComparison = "kind" in comparison ? comparison : null;
const playerLap = playerComparison ? playerComparison.lapA : opponentComparison!.playerLap;
const replayAllowed = requested && playerLap.processing.state === "ready"
  && (!playerComparison || playerComparison.lapB.processing.state === "ready");
const [sceneLoaded, setSceneLoaded] = useState(false);
const requestDetails = useCallback(() => setSceneLoaded(true), []);
const [loadDetail, setLoadDetail] = useState(false);
useEffect(() => {
  if (!active || !sceneLoaded || loadDetail) return;
  const timer = window.setTimeout(() => setLoadDetail(true), 1000);
  return () => window.clearTimeout(timer);
}, [active, sceneLoaded, loadDetail]);
const motionComparison = gameId === "iracing" ? null : playerComparison;
const needsReplays = replayAllowed && !!playerComparison && (!motionComparison || loadDetail);
useEffect(() => {
  if (needsReplays) onReplaysNeeded?.();
}, [needsReplays, onReplaysNeeded]);
const wholeA = wholeLapSource(replays?.a), wholeB = wholeLapSource(replays?.b);
const hasDetails = wholeA !== null && wholeB !== null;
const motionA = useLapSemanticTelemetry(replayAllowed && motionComparison && !hasDetails ? playerLap.id : null, undefined, true);
const motionB = useLapSemanticTelemetry(replayAllowed && motionComparison && !hasDetails ? motionComparison.lapB.id : null, undefined, true);
const replayPlayer = useLapSemanticTelemetry(replayAllowed && opponentComparison ? playerLap.id : null);
const replayOpponent = useOpponentLapSemanticTelemetry(replayAllowed && opponentComparison ? opponentComparison.reference : null);
const carA = playerLap.carId;
const carB = playerComparison?.lapB.carId;
useEffect(() => {
  if (!active || !replayAllowed || !playerComparison) return;
  let cancelled = false;
  void loadCarModelConfigs().then(async () => {
    if (cancelled) return;
    const preload = (carId: typeof carA) => {
      const { model } = resolveCarModelSelection(gameId, carId);
      if (model.hasModel) return loadCarBodyModel(model.modelPath);
    };
    await Promise.all([preload(carA), carB !== undefined && carB !== carA && preload(carB)]);
  }).catch(() => {});
  return () => { cancelled = true; };
}, [active, replayAllowed, playerComparison, gameId, carA, carB]);
const pair = useMemo<ReplayPair | null>(() => {
  if (playerLap.processing.state !== "ready" || (playerComparison && playerComparison.lapB.processing.state !== "ready")) return null;
  if (playerComparison) {
    if (wholeA && wholeB) {
      const [a, b] = replayPartsPair([wholeA, wholeB], { gameId, projection: trackProjection ?? null, comparison: playerComparison });
      return { gameId, comparison: playerComparison, a, b };
    }
    if (motionA.data?.lapId !== playerLap.id || motionB.data?.lapId !== playerComparison.lapB.id) return null;
    return { gameId, comparison: playerComparison, a: prepareSpectateLap(motionA.data, playerComparison, "a"), b: prepareSpectateLap(motionB.data, playerComparison, "b") };
  }
  const player = replayPlayer.data;
  if (!player || player.lapId !== playerLap.id) return null;
  const selected = opponentComparison!;
  const other = replayOpponent.data;
  if (!other || other.opponentLapId !== selected.reference.opponentLapId || other.sourceRevision !== selected.reference.sourceRevision) return null;
  const sectors = selected.opponent.sectors;
  const a = prepareSpectateLap(player, undefined, "a", { preserveLapDistance: true });
  const b = prepareSpectateLap(other, undefined, "b", { preserveLapDistance: true });
  const placed = gameId === "iracing" ? placeIRacingSpectateLaps([a, b], trackProjection ?? null) : [a, b];
  return {
    gameId,
    comparison: { lapA: selected.playerLap, lapB: {
      kind: "opponent", id: selected.opponent.opponentLapId, reference: selected.reference,
      trackId: selected.playerLap.trackId, lapNumber: selected.opponent.lapNumber,
      lapTime: selected.opponent.lapTime.state === "ok" ? selected.opponent.lapTime.value : null,
      ...(sectors.length && sectors.every((sector) => sector.duration.state === "ok" && sector.duration.value !== null)
        ? { sectorTimes: sectors.map((sector) => sector.duration.value!) } : {}),
    } },
    a: placed[0], b: placed[1],
  };
}, [gameId, playerLap, playerComparison, opponentComparison, wholeA, wholeB, motionA.data, motionB.data, replayPlayer.data, replayOpponent.data, trackProjection]);
useEffect(() => {
  if (pair && (pair.a.samples.length < 2 || pair.b.samples.length < 2)) setLoadDetail(true);
}, [pair]);
const driver = useRef<HydratableSpectateController | null>(null);
const [controller, setController] = useState<SpectateController | null>(null);
const cornerFocus = useCornerFocus(pair, segments, controller);
const field = useReplayField({ pair, controller, lapA: playerLap, lapBId: playerComparison?.lapB.id ?? null, active });
const distanceCallback = useRef(onDistanceChange);
distanceCallback.current = onDistanceChange;
useLayoutEffect(() => {
  if (!pair) return;
  if (driver.current) {
    driver.current.updateTelemetry(pair.a, pair.b);
    return;
  }
  const next = createSpectateController(pair.a, pair.b, distanceRef.current ?? undefined, () => fpsCap.current);
  driver.current = next;
  setController(next);
}, [pair, distanceRef]);
useLayoutEffect(() => () => {
  driver.current?.dispose();
  driver.current = null;
}, []);
useEffect(() => {
  if (!controller) return;
  if (active) {
    if (distanceRef.current != null) controller.seekDistance(distanceRef.current, true);
    controller.setActive(true);
  } else {
    controller.setActive(false);
    distanceCallback.current(controller.getSnapshot().a?.distance ?? null);
  }
  return () => controller.setActive(false);
}, [active, controller, distanceRef]);
useEffect(() => {
  if (!active || !controller) return;
  const handleSpace = (event: KeyboardEvent) => {
    if ((event.code !== "Space" && event.key !== " ") || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target instanceof HTMLElement) {
      if (target.isContentEditable || target.closest('textarea, select, [role="textbox"], [role="dialog"], [role="alertdialog"], [data-replay-native-space]')) return;
      if (target instanceof HTMLInputElement && !["range", "checkbox", "radio", "button", "submit", "reset"].includes(target.type)) return;
    }
    // Map markers are SVG elements, not HTMLElements: check every Element so a
    // focused role=button marker keeps its own Space activation.
    if (target instanceof Element && target.closest(INTERACTIVE_SPACE_TARGETS)) return;
    // Capture both phases of native Space activation before focused controls
    // can click, seek, or scroll instead of controlling replay.
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "keydown" && !event.repeat) {
      if (controller.getSnapshot().playing) controller.pause();
      else controller.play();
    }
  };
  window.addEventListener("keydown", handleSpace, true);
  window.addEventListener("keyup", handleSpace, true);
  return () => {
    window.removeEventListener("keydown", handleSpace, true);
    window.removeEventListener("keyup", handleSpace, true);
  };
}, [active, controller]);
const appliedCursor = useRef<number | undefined>(undefined);
useEffect(() => {
  if (cursor == null) {
    appliedCursor.current = undefined;
    return;
  }
  if (!controller || !active || !playerComparison || appliedCursor.current === cursor) return;
  const distances = playerComparison.traces.distance;
  const distance = distances[Math.max(0, Math.min(distances.length - 1, Math.floor(cursor)))];
  if (distance == null) return;
  controller.seekDistance(distance, true);
  appliedCursor.current = cursor;
}, [cursor, controller, playerComparison, active]);
if (!active) return null;
const blockedLap = playerLap.processing.state !== "ready" ? playerLap
  : playerComparison && playerComparison.lapB.processing.state !== "ready" ? playerComparison.lapB : null;
if (blockedLap) {
  const pending = blockedLap.processing.state === "queued" || blockedLap.processing.state === "processing";
  const message = blockedLap.processing.state === "queued" ? m.recording_processing_queued()
    : blockedLap.processing.state === "processing" ? m.recording_processing_running()
      : blockedLap.processing.error
        ? m.recording_processing_failed({ error: blockedLap.processing.error })
        : null;
  return <div role={pending ? "status" : "alert"} aria-busy={pending || undefined} data-processing-state={blockedLap.processing.state} className="flex flex-1 items-center justify-center text-app-detail text-app-text-secondary">{message}</div>;
}
const error = opponentComparison ? replayOpponent.error ?? replayPlayer.error : replays?.a.wholeLapError ?? replays?.b.wholeLapError ?? motionA.error ?? motionB.error;
const errorCode = error && "code" in error ? error.code : null;
if (error && opponentComparison && errorCode === "OPPONENT_INDEX_NOT_READY")
  return <div role="status" data-opponent-state="not-ready" className="flex flex-1 items-center justify-center"><LoadingIndicator label={m.compare_loading()} /></div>;
if (error && opponentComparison && errorCode === "OPPONENT_INDEX_FAILED")
  return <div role="alert" data-opponent-state="failed" className="flex flex-1 flex-col items-center justify-center gap-3 text-app-detail text-status-danger">
    <p>{m.compare_opponent_index_failed()}</p>
    <p>{error.message}</p>
    <Button variant="app-outline" disabled={!onOpponentStatusRefresh} onClick={() => onOpponentStatusRefresh?.()}>{m.recording_processing_refresh()}</Button>
  </div>;
if (error)
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 text-app-detail text-status-danger">
      <p>{m.spectate_replay_failed()}</p>
      <p>{error.message}</p>
      <Button
        variant="app-outline"
        onClick={() => {
          for (const replay of replays ? [replays.a, replays.b] : []) if (replay.wholeLapError) replay.loading.retry();
          if (replayPlayer.error) void replayPlayer.refetch();
          if (opponentComparison && replayOpponent.error) void replayOpponent.refetch();
          if (motionA.error) void motionA.refetch();
          if (motionB.error) void motionB.refetch();
        }}
      >
        {m.spectate_retry()}
      </Button>
    </div>
  );
if (!pair || !controller)
  return (
    <div className="flex flex-1 items-center justify-center">
      <LoadingIndicator label={m.compare_loading()} />
    </div>
  );
if (pair.a.samples.length < 2 || pair.b.samples.length < 2)
  return (
    <div role="alert" className="flex flex-1 items-center justify-center text-app-detail text-status-unavailable">
      {m.spectate_replay_unavailable()}
    </div>
  );
return <SpectateView field={field} cornerFocus={cornerFocus} onSceneSettled={requestDetails} pair={pair} controller={controller} outline={outline} trackProjection={trackProjection} segments={segments} aiOpen={aiOpen} telemetryOpen={telemetryOpen} carPanelOpen={carPanelOpen} onTelemetryOpenChange={onTelemetryOpenChange} onCarPanelOpenChange={onCarPanelOpenChange} onAiOpenChange={onAiOpenChange} panelHeaderTarget={panelHeaderTarget} chatKeyTerms={chatKeyTerms} aiControlsTarget={aiControlsTarget} />; }
