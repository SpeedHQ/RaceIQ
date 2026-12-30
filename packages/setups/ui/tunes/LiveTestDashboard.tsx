import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { type ComponentType, memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { type ComparedVersion, CornerAverages, countedLaps, FigureTiles, semanticTuneSampleFromView, type VersionFigures, versionFigures } from "@raceiq/session-analyse/ui";
import { CurrentLapTireStrip } from "./CurrentLapTireStrip";
import { LiveLapInfo } from "./LiveLapInfo";
import type { TrackCompetitor, TrackPanelProps } from "./track-panel";
import type { TrackMapBoundaries, ExperimentGameId, ExperimentLapMetric, Point, PitLine } from "../../contracts";
import { CARD, PRESSABLE } from "../tune/browser/styles";
import { PitExitBanner } from "./run/PitExitBanner";
import { otherCars, type PitExitCall, pitExitCall, pitExitFraction, trackFractionFinder } from "./run/pit-exit-call";
import { RunLaps } from "./run/RunLaps";
import { RunList } from "./run/RunList";
import { isPitLine } from "@raceiq/client-platform/canvas/draw-track";
import { DEFAULT_TRACK_OVERLAYS } from "@raceiq/client-platform/canvas/track-overlays";
import { useTrackBoundaries, useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

function viewToSemanticFrame(view: LiveTelemetryView): SemanticAnalysisFrame {
  return {
    values: {
      "identity.track-id": view.identity.trackId,
      "identity.car-id": view.identity.carId,
      "motion.position-x": view.motion.position?.x,
      "motion.position-z": view.motion.position?.z,
      "motion.speed": view.motion.speedMps,
      "motion.yaw": view.motion.attitude?.yaw,
      "motion.pitch": view.motion.attitude?.pitch,
      "motion.roll": view.motion.attitude?.roll,
      "inputs.accel": view.inputs.throttle,
      "inputs.brake": view.inputs.brake,
      "inputs.steer": view.inputs.steer,
      "inputs.gear": view.inputs.gear,
      "timing.distance-traveled": view.motion.distanceM,
      "timing.current-lap": view.timing.currentLapS,
      "tire.temperature.surface.representative": view.tires.surfaceTemperatureC && [
        view.tires.surfaceTemperatureC.fl.representative,
        view.tires.surfaceTemperatureC.fr.representative,
        view.tires.surfaceTemperatureC.rl.representative,
        view.tires.surfaceTemperatureC.rr.representative,
      ],
    },
    states: {},
    freshness: {},
  };
}

const MAX_LIVE_TRACE = 5000;

const WEATHER_LABEL_KEYS: Record<number, () => string> = {
  0: () => m.tunes_weather_clear(),
  1: () => m.tunes_weather_light_cloud(),
  2: () => m.tunes_weather_overcast(),
  3: () => m.tunes_weather_light_rain(),
  4: () => m.tunes_weather_heavy_rain(),
  5: () => m.tunes_weather_storm(),
};

/** Top-level track conditions from catalog-resolved semantic telemetry. */
export function LiveTrackConditions({ view }: { view: LiveTelemetryView | null | undefined }) {
  const temperatureUnit = useTelemetryStore((state) => state.temperatureUnit);
  if (!view) return null;
  const weather = view.weather;
  if (weather.kind == null && weather.trackTemperatureC == null && weather.airTemperatureC == null) return null;
  return (
    <div className="absolute bottom-2 right-2 bg-app-surface-alt/80 backdrop-blur border border-app-border-input/50 rounded-lg px-2.5 py-1.5 text-app-caption space-y-0.5">
      {weather.kind != null && <div className="text-app-text font-medium">{WEATHER_LABEL_KEYS[weather.kind]?.() ?? m.common_unknown()}</div>}
      {(weather.trackTemperatureC != null || weather.airTemperatureC != null) && (
        <div className="flex gap-3 text-app-text-muted">
          {weather.trackTemperatureC != null && <span>{m.tunes_track_temperature({ temperature: convertTemp(weather.trackTemperatureC, temperatureUnit, "C").toFixed(0), unit: temperatureUnit })}</span>}
          {weather.airTemperatureC != null && <span>{m.tunes_air_temperature({ temperature: convertTemp(weather.airTemperatureC, temperatureUnit, "C").toFixed(0), unit: temperatureUnit })}</span>}
        </div>
      )}
    </div>
  );
}

/** The laps and figures of the version under test. */
export interface TestedVersion {
  run: ExperimentRunView;
  /** Laps of the run on screen, in driving order. */
  runNumber: number | null;
  laps: LapMeta[];
  counted: ReturnType<typeof countedLaps>;
  current: ComparedVersion;
  base: ComparedVersion | null;
  metricsById: ReadonlyMap<number, ExperimentLapMetric>;
}

const POSITIONS_EXPIRE_MS = 2_000;
const NO_METRICS: ReadonlyMap<number, ExperimentLapMetric> = new Map();
const NO_CARS: readonly TrackCompetitor[] = [];

function useIsRecent(view: LiveTelemetryView | null): boolean {
  const key = view && `${view.streamId}:${view.sequence}`;
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setExpired(key), POSITIONS_EXPIRE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return key !== null && key !== expired;
}

/** The live trace of the lap being driven. It carries its game, so a route change never shows samples of the previous one. */
function useLapTrace(gameId: ExperimentGameId, liveView: LiveTelemetryView | null, initialViews: LiveTelemetryView[]): LiveTelemetryView[] {
  const [trace, setTrace] = useState<{ gameId: ExperimentGameId; views: LiveTelemetryView[] }>(() => ({ gameId, views: initialViews }));
  useEffect(() => {
    if (!liveView) {
      setTrace((current) => (current.gameId === gameId ? current : { gameId, views: initialViews }));
      return;
    }
    setTrace((current) => {
      const currentViews = current.gameId === gameId ? current.views : initialViews;
      const previous = currentViews.at(-1);
      if (previous?.streamId === liveView.streamId && previous.sequence === liveView.sequence) {
        return current.gameId === gameId ? current : { gameId, views: currentViews };
      }
      const streamChanged = previous !== undefined && previous.streamId !== liveView.streamId;
      const lapChanged = previous?.timing.lapNumber !== undefined && liveView.timing.lapNumber !== undefined && previous.timing.lapNumber !== liveView.timing.lapNumber;
      const next = streamChanged || lapChanged ? [liveView] : [...currentViews, liveView];
      return { gameId, views: next.length > MAX_LIVE_TRACE ? next.slice(next.length - MAX_LIVE_TRACE) : next };
    });
  }, [gameId, initialViews, liveView]);
  return trace.gameId === gameId ? trace.views : initialViews;
}

function useLiveSession(gameId: ExperimentGameId, initialViews: LiveTelemetryView[] | undefined) {
  const telemetryView = useTelemetryStore((state) => state.telemetryView);
  const initialGameViews = useMemo(() => (initialViews ?? []).filter((view) => view.simulator === gameId), [gameId, initialViews]);
  const liveView = telemetryView?.simulator === gameId ? telemetryView : null;
  const currentView = liveView ?? initialGameViews.at(-1) ?? null;
  const sessionLaps = useTelemetryStore((state) => state.sessionLaps);
  const allSectors = useTelemetryStore((state) => state.sectors);
  const sectors = liveView ? allSectors : null;
  const gameLaps = useMemo(() => sessionLaps.filter((lap) => lap.gameId === gameId), [gameId, sessionLaps]);
  return { initialGameViews, liveView, currentView, sectors, gameLaps };
}

function drivenLap(view: LiveTelemetryView | null): { currentLap: number | null; currentLapS: number | null } {
  return { currentLap: view?.timing.lapNumber ?? null, currentLapS: view?.timing.currentLapS ?? null };
}

/** Rounded to the figure on the card, so the card only draws again when that changes. */
function litresLeft(sample: SemanticTuneSample | undefined): number | null {
  return sample?.fuelUnit === "litre" && sample.fuel != null ? Math.round(sample.fuel * 10) / 10 : null;
}

function useTrackMap(trackId: string | null, gameId: ExperimentGameId) {
  const { data: outlineRaw } = useTrackOutline(trackId ?? undefined, gameId);
  const outline = useMemo<Point[] | null>(() => {
    if (!outlineRaw) return null;
    return Array.isArray(outlineRaw) ? outlineRaw : (outlineRaw.points ?? null);
  }, [outlineRaw]);
  const pitLines = useMemo<PitLine[] | null>(() => (outlineRaw && !Array.isArray(outlineRaw) ? (outlineRaw.pitLines?.filter(isPitLine) ?? null) : null), [outlineRaw]);
  const { data } = useTrackBoundaries(trackId ?? undefined, gameId);
  return { outline, pitLines, boundaries: (data as TrackMapBoundaries | null | undefined) ?? null };
}

function usePitExitCall(view: LiveTelemetryView | null, outline: Point[] | null, boundaries: TrackMapBoundaries | null, bestLapS: number | undefined): PitExitCall | null {
  const findFraction = useMemo(() => outline && trackFractionFinder(outline), [outline]);
  const exit = useMemo(() => findFraction && pitExitFraction(findFraction, boundaries?.pitLane), [findFraction, boundaries]);
  const pitStatus = view?.race.pitStatus;
  if (!view || !findFraction || exit == null || (pitStatus !== "in_pit" && pitStatus !== "pit_lane")) return null;
  return pitExitCall(otherCars(view), findFraction, exit, bestLapS);
}

function TrackCard({ TrackPanel, gameId, trackId, frames, liveView, bestLapS }: { TrackPanel: ComponentType<TrackPanelProps>; gameId: ExperimentGameId; trackId: string | null; frames: SemanticAnalysisFrame[]; liveView: LiveTelemetryView | null; bestLapS: number | undefined }) {
  const [rotateWithCar, setRotateWithCar] = useState(false);
  const [mapZoom, setMapZoom] = useState(1);
  const { outline, pitLines, boundaries } = useTrackMap(trackId, gameId);
  const recentView = useIsRecent(liveView) ? liveView : null;
  const competitors = useMemo(
    () => (recentView ? otherCars(recentView).flatMap(({ carIndex, carNumber, position, worldX, worldZ }, index) => (worldX == null || worldZ == null ? [] : [{ id: carIndex ?? index, carNumber, racePosition: position, x: worldX, z: worldZ }])) : NO_CARS),
    [recentView],
  );
  const call = usePitExitCall(recentView, outline, boundaries, bestLapS);
  return (
    <section aria-label={m.tunes_track_position()} className={`${CARD} relative h-[22.5rem] overflow-hidden @min-[1000px]/workspace:h-auto @min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-1`}>
      {call && <PitExitBanner call={call} />}
      <TrackPanel
        gameId={gameId}
        telemetry={frames}
        cursorIdx={frames.length - 1}
        competitors={competitors}
        outline={outline}
        pitLines={pitLines}
        boundaries={boundaries}
        sectors={null}
        segments={null}
        currentFrame={frames.at(-1) ?? null}
        showTrace={false}
        rotateWithCar={rotateWithCar}
        trackOverlays={DEFAULT_TRACK_OVERLAYS}
        mapZoom={mapZoom}
        onRotateWithCarToggle={() => setRotateWithCar((rotate) => !rotate)}
        onMapZoomChange={setMapZoom}
        hideSteeringOverlay
        weatherBottomRight
        className="bg-transparent p-3.5"
      />
    </section>
  );
}

const TIRE_VIEWS = { lap: m.tunes_current_lap, average: m.review_average_per_lap };

/** Opens on the current lap while driving and on the averages otherwise, until the driver picks one. */
function TiresCard({ figures, telemetry, live, driving }: { figures: VersionFigures; telemetry: SemanticTuneSample[]; live: boolean; driving: boolean }) {
  const units = useUnits();
  const [picked, setPicked] = useState<keyof typeof TIRE_VIEWS | null>(null);
  const view = live ? (picked ?? (driving ? "lap" : "average")) : "average";
  return (
    <section aria-label={m.experiment_test_tires()} className={`${CARD} flex-1 px-4 py-3 @min-[1000px]/workspace:min-h-44 @min-[1000px]/workspace:overflow-y-auto @min-[1000px]/workspace:[scrollbar-width:thin]`}>
      <div className="mb-1.5 flex min-h-7 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h2 className="text-app-heading font-medium text-app-text">{m.experiment_test_tires()}</h2>
        {live && (
          <div className="flex gap-1">
            {(["lap", "average"] as const).map((key) => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => setPicked(key)} className={`h-7 rounded-full px-2.5 text-app-detail text-app-text-muted hover:text-app-text aria-pressed:bg-app-selected aria-pressed:text-app-text ${PRESSABLE}`}>{TIRE_VIEWS[key]()}</button>
            ))}
          </div>
        )}
      </div>
      {view === "lap" ? <CurrentLapTireStrip telemetry={telemetry} /> : (
        <div className="[&_td]:px-1 [&_th+th]:px-1 [&_tr>:last-child]:pr-0"><CornerAverages figures={figures} units={units} /></div>
      )}
    </section>
  );
}

/** `fuel` is rounded by the caller, so the card only draws again when a shown figure changes. */
const FiguresCard = memo(function FiguresCard({ current, base, fuel }: { current: ComparedVersion; base: ComparedVersion | null; fuel: number | null }) {
  const units = useUnits();
  const perLap = current.figures.fuel;
  const fuelLaps = fuel != null && perLap ? Math.floor(fuel / perLap) : null;
  return (
    <section aria-label={m.review_fuel_and_tires()} className={`${CARD} shrink-0 p-3.5`}>
      <FigureTiles
        current={current}
        base={base}
        units={units}
        className="@lg/workspace:grid-cols-2"
        more={[{ label: m.experiment_test_fuel_left(), value: fuelLaps, digits: 0, unit: m.pitwindow_laps(), note: fuel == null ? undefined : m.experiment_test_in_tank({ amount: fuel.toFixed(1) }) }]}
      />
    </section>
  );
});

const NO_LAPS = countedLaps([], undefined);
const NO_FIGURES = versionFigures(NO_LAPS, undefined);
const SESSION_VERSION: ComparedVersion = { label: "", figures: NO_FIGURES };

/**
 * The live test screen, the same for every run. Left: progress, runs and tires. Middle: the lap being driven and the track.
 * Right: fuel, wear, top speed and the laps of the run. Without `tested` it shows the laps of the live session.
 */
export function LiveTestDashboard({
  TrackPanel,
  gameId,
  trackId,
  initialViews,
  tested = null,
  children,
}: {
  TrackPanel: ComponentType<TrackPanelProps>;
  gameId: ExperimentGameId;
  trackId: string | null;
  /** Story-only canonical trace for immediate rendering. */
  initialViews?: LiveTelemetryView[];
  tested?: TestedVersion | null;
  /** The progress card with the test controls. */
  children?: ReactNode;
}) {
  const { initialGameViews, liveView, currentView, sectors, gameLaps } = useLiveSession(gameId, initialViews);
  const sessionCounted = useMemo(() => countedLaps(gameLaps, undefined), [gameLaps]);

  const viewTrace = useLapTrace(gameId, liveView, initialGameViews);
  const activeViews = useMemo(() => (viewTrace.length > 0 ? viewTrace : currentView ? [currentView] : []), [viewTrace, currentView]);
  const frames = useMemo(() => activeViews.map(viewToSemanticFrame), [activeViews]);
  const tuneTrace = useMemo(() => activeViews.map(semanticTuneSampleFromView), [activeViews]);

  const shown: Omit<TestedVersion, "run"> = tested ?? { runNumber: null, laps: gameLaps, counted: sessionCounted, current: SESSION_VERSION, base: null, metricsById: NO_METRICS };
  const { current, base } = shown;
  const reference = useMemo(() => base && { label: base.label, averageS: base.figures.averageS }, [base]);

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3.5 @min-[1000px]/workspace:grid-cols-[minmax(270px,5fr)_minmax(0,7fr)_minmax(290px,5fr)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
      <div className="flex min-h-0 min-w-0 flex-col gap-3.5 @min-[1000px]/workspace:overflow-y-auto @min-[1000px]/workspace:[scrollbar-width:none]">
        {children}
        {tested && <RunList run={tested.run} />}
        <TiresCard figures={current.figures} telemetry={tuneTrace} live={currentView != null} driving={!tested || tested.run.state === "recording"} />
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-3.5">
        <LiveLapInfo sectors={sectors} {...drivenLap(tested?.run.inPits ? null : currentView)} run={tested && tested.run.state !== "ended" ? tested.run.outing : null} />
        <TrackCard TrackPanel={TrackPanel} gameId={gameId} trackId={trackId ?? gameLaps.at(-1)?.trackId ?? currentView?.identity.trackId ?? null} frames={frames} liveView={liveView} bestLapS={current.figures.bestS ?? currentView?.timing.bestLapS} />
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-3.5">
        <FiguresCard current={current} base={base} fuel={litresLeft(tuneTrace.at(-1))} />
        <RunLaps run={shown.runNumber} laps={shown.laps} counted={shown.counted} metricsById={shown.metricsById} reference={reference} />
      </div>
    </div>
  );
}
