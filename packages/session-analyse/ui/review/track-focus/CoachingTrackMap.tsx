import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import { pointBounds } from "@raceiq/shared/racing/tracks/projection";
import { m } from "@raceiq/client-platform/messages";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { CoachingModel, CornerAdvice } from "../../coaching/coaching-model";
import { differsFromTarget, metres, type SpeedUnits, speedText, targetPointText } from "../../coaching/coaching-text";
import { placeLabels, type Rect, type ScreenPoint } from "../../coaching/label-placement";
import { TrackPhoto } from "@raceiq/client-platform/track-photo/TrackPhoto";
import type { Pt } from "../track-map-geometry";
import { headingAtDistance, MapMarker, type MarkerKind, phaseRuns, pointAtDistance, RacingLineLegend, startFlag, svgPoints, type TrackEdges } from "./racing-line-map";

type ReadyLine = Extract<PersonalRacingLine, { status: "ready" }>;
type MapScope = "corner" | "lap";

const FALLBACK_SIZE = { width: 640, height: 380 };
/** Least stretch of track a corner is shown with, in meters. */
const MIN_CORNER_VIEW_M = 180;
const LEGEND_HEIGHT_PX = 62;
const SCOPE_SWITCH_PX = { width: 230, height: 62 };
const OTHER_CORNER_OPACITY = 0.28;

function useMeasuredSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(FALLBACK_SIZE);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width > 0 && height > 0) setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

function pointAtFrac(samples: readonly SemanticTuneSample[], frac: number): Pt | null {
  const first = samples[0]?.distanceM;
  const last = samples.at(-1)?.distanceM;
  if (first === undefined || last === undefined) return null;
  const target = first + (last - first) * frac;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (samples[mid]!.distanceM! < target) low = mid + 1;
    else high = mid;
  }
  return samples[low]!.positionM ?? null;
}

interface CornerPoint { kind: MarkerKind; corner: number; at: Pt; heading: number }

function cornerPoints({ line }: ReadyLine, { corner, brake, throttle, apexDistance }: CornerAdvice): CornerPoint[] {
  const distances: [MarkerKind, number | null][] = [
    ["brake", brake.target],
    ["lap-brake", differsFromTarget(brake, line.length) ? brake.yours : null],
    ["apex", apexDistance],
    ["full-throttle", throttle.target],
    ["lap-full-throttle", differsFromTarget(throttle, line.length) ? throttle.yours : null],
  ];
  return distances.flatMap(([kind, distance]) => {
    if (distance === null) return [];
    const at = pointAtDistance(line, distance);
    return at ? [{ kind, corner, at, heading: headingAtDistance(line, distance) }] : [];
  });
}

/** The part of the track around `points`, in the shape of the map. */
function frame(points: readonly Pt[], { width, height }: { width: number; height: number }, zoom: number, least: number): Rect {
  const bounds = pointBounds(points) ?? { minX: 0, maxX: 1, minZ: 0, maxZ: 1 };
  const aspect = width / height;
  const boxHeight = Math.max((bounds.maxZ - bounds.minZ) * zoom, ((bounds.maxX - bounds.minX) * zoom) / aspect, least);
  const boxWidth = boxHeight * aspect;
  return { x: (bounds.minX + bounds.maxX - boxWidth) / 2, y: (bounds.minZ + bounds.maxZ - boxHeight) / 2, width: boxWidth, height: boxHeight };
}

interface MapLabel { key: string; at: Pt; title: string; details: string[]; tone: keyof typeof TITLE_TONE; corner?: number }

const TITLE_TONE = {
  brake: "font-semibold text-status-danger",
  throttle: "font-semibold text-status-success",
  apex: "font-semibold text-status-warning",
  yours: "font-medium text-app-text-secondary",
  corner: "font-semibold text-app-text",
} as const;

const LABEL_CLASS = "absolute top-0 left-0 grid rounded-xl px-2 py-1 text-left text-app-detail leading-snug whitespace-nowrap text-app-text-secondary @4xl/workspace:px-3 @4xl/workspace:py-1.5";

function cornerLabels(points: readonly CornerPoint[], advice: CornerAdvice, lapLength: number, units: SpeedUnits): MapLabel[] {
  const { brake, throttle, minSpeed } = advice;
  return points.map(({ kind, at }): MapLabel => {
    switch (kind) {
      case "brake": return { key: kind, at, title: m.coaching_brake_here(), details: [targetPointText(brake, lapLength)], tone: "brake" };
      case "lap-brake": return { key: kind, at, title: m.coaching_you_brake(), details: brake.yours === null ? [] : [metres(brake.yours)], tone: "yours" };
      case "apex": return { key: kind, at, title: advice.label, details: minSpeed.target === null ? [] : [speedText(minSpeed.target, units)], tone: "apex" };
      case "full-throttle": return { key: kind, at, title: m.coaching_throttle_here(), details: [targetPointText(throttle, lapLength)], tone: "throttle" };
      case "lap-full-throttle": return { key: kind, at, title: m.coaching_you_throttle(), details: throttle.yours === null ? [] : [metres(throttle.yours)], tone: "yours" };
    }
  });
}

function lapLabels({ line }: ReadyLine, model: CoachingModel, marked: readonly number[]): MapLabel[] {
  return model.corners.flatMap(({ corner, label, apexDistance, brake, throttle }) => {
    const at = pointAtDistance(line, apexDistance);
    if (!at) return [];
    const shown = marked.includes(corner);
    const details = shown ? [
      ...(brake.target === null ? [] : [`${m.racing_line_map_brake()} ${metres(brake.target)}`]),
      ...(throttle.target === null ? [] : [`${m.racing_line_map_full_throttle()} ${metres(throttle.target)}`]),
    ] : [];
    return [{ key: `corner-${corner}`, at, title: label, details, tone: shown ? "corner" as const : "yours" as const, corner }];
  });
}

/** Labels that keep clear of the track and each other. They are moved after they render, because their size decides their place. */
function MapLabels({ labels, track, toScreen, size, selectedCorner, onSelectCorner }: {
  labels: readonly MapLabel[];
  track: readonly Pt[];
  toScreen: (point: Pt) => ScreenPoint;
  size: { width: number; height: number };
  selectedCorner: number;
  onSelectCorner: (corner: number) => void;
}) {
  const boxesRef = useRef<HTMLDivElement>(null);
  const joinsRef = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const boxes = [...boxesRef.current!.children] as HTMLElement[];
    const joins = [...joinsRef.current!.children];
    const anchors = labels.map(({ at }) => toScreen(at));
    const visibleTrack = track.map(toScreen).filter(({ x, y }) => x > 0 && y > 0 && x < size.width && y < size.height);
    const taken = [
      { x: 0, y: 0, width: size.width, height: LEGEND_HEIGHT_PX },
      { x: 0, y: size.height - SCOPE_SWITCH_PX.height, ...SCOPE_SWITCH_PX },
    ];
    placeLabels({ anchors, sizes: boxes.map((box) => ({ width: box.offsetWidth, height: box.offsetHeight })), track: visibleTrack, taken, ...size }).forEach((place, index) => {
      boxes[index]!.style.transform = `translate(${place.x.toFixed(1)}px, ${place.y.toFixed(1)}px)`;
      const join = joins[index]!;
      join.setAttribute("x1", String(anchors[index]!.x));
      join.setAttribute("y1", String(anchors[index]!.y));
      join.setAttribute("x2", String(place.endX));
      join.setAttribute("y2", String(place.endY));
    });
  }, [labels, track, toScreen, size]);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <svg ref={joinsRef} aria-hidden="true" className="absolute inset-0 size-full">
        {labels.map(({ key }) => <line key={key} className="stroke-app-text-muted" />)}
      </svg>
      <div ref={boxesRef}>
        {labels.map(({ key, title, details, tone, corner }) => {
          const content = <><b className={`text-app-subtext ${TITLE_TONE[tone]}`}>{title}</b>{details.map((detail) => <span key={detail}>{detail}</span>)}</>;
          if (corner === undefined) return <div key={key} data-label={key} className={`${LABEL_CLASS} ${tone === "yours" ? "bg-app-card" : "bg-app-selected"}`}>{content}</div>;
          return (
            <button key={key} type="button" data-label={key} aria-pressed={corner === selectedCorner} onClick={() => onSelectCorner(corner)}
              className={`${LABEL_CLASS} pointer-events-auto cursor-pointer hover:bg-app-surface-hover focus-visible:outline-2 focus-visible:outline-app-accent aria-pressed:bg-app-surface-hover ${details.length ? "bg-app-selected" : ""}`}>
              {content}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The road with the driver's line, the suggested line and what to do in the selected corner. */
export function CoachingTrackMap({ gameId, trackId, racingLine, edges, telemetry, model, selectedCorner, onSelectCorner, cursorFrac, units, viewSwitch }: {
  gameId: GameId;
  trackId: string;
  racingLine: ReadyLine;
  edges: TrackEdges | null;
  telemetry: readonly SemanticTuneSample[] | null;
  model: CoachingModel;
  selectedCorner: number;
  onSelectCorner: (corner: number) => void;
  cursorFrac: number | null;
  units: SpeedUnits;
  viewSwitch: ReactNode;
}) {
  const { line } = racingLine;
  const { ref, size } = useMeasuredSize();
  const [chosenScope, setScope] = useState<MapScope>("corner");
  const advice = model.corners[selectedCorner];
  const scope = advice ? chosenScope : "lap";
  const samples = useMemo(() => (telemetry ?? []).filter((sample) => sample.positionM && Number.isFinite(sample.distanceM)), [telemetry]);
  const drivenLine = useMemo(() => svgPoints(samples.map((sample) => sample.positionM!)), [samples]);
  const linePoints = useMemo(() => line.points.map(([x, z]) => ({ x, z })), [line]);
  const runs = useMemo(() => phaseRuns(line), [line]);
  const points = useMemo(() => model.corners.map((corner) => cornerPoints(racingLine, corner)), [racingLine, model]);
  const flag = useMemo(() => startFlag(line, edges, scope === "lap"), [line, edges, scope]);
  const marked = useMemo(() => model.habits.find(({ corners }) => corners.includes(selectedCorner))?.corners ?? [selectedCorner], [model, selectedCorner]);
  const cursor = cursorFrac === null ? null : pointAtFrac(samples, cursorFrac);

  const home = useMemo(
    () => scope === "lap"
      ? frame(edges ? [...linePoints, ...edges.left, ...edges.right] : linePoints, size, 1.25, 1)
      : frame((points[selectedCorner] ?? []).map(({ at }) => at), size, 1.75, MIN_CORNER_VIEW_M),
    [scope, edges, linePoints, size, points, selectedCorner],
  );
  const followsCursor = cursor !== null && (cursor.x < home.x || cursor.x > home.x + home.width || cursor.z < home.y || cursor.z > home.y + home.height);
  const view = followsCursor ? { ...home, x: cursor.x - home.width / 2, y: cursor.z - home.height / 2 } : home;
  const metresPerPixel = home.width / size.width;
  const toScreen = useMemo(() => ({ x, z }: Pt): ScreenPoint => ({ x: (x - home.x) / metresPerPixel, y: (z - home.y) / metresPerPixel }), [home, metresPerPixel]);
  const labels = useMemo(
    () => (scope === "lap" ? lapLabels(racingLine, model, marked) : advice ? cornerLabels(points[selectedCorner]!, advice, line.length, units) : []),
    [scope, racingLine, model, marked, advice, points, selectedCorner, line, units],
  );
  const lineWidth = scope === "lap" ? 1.6 : 3;
  const markerSize = (scope === "lap" ? 5.5 : 8) * metresPerPixel;

  return (
    <div data-testid="coaching-track-map" data-scope={scope} className="relative h-[380px] min-w-0 flex-none overflow-hidden rounded-app-card bg-app-card @4xl/workspace:h-auto @4xl/workspace:min-h-0 @4xl/workspace:flex-1">
      <div ref={ref} className="absolute inset-0">
        <TrackPhoto gameId={gameId} trackId={trackId} view={{ x: view.x + view.width / 2, z: view.y + view.height / 2, width: view.width, height: view.height }} />
        <svg data-testid="racing-line-map" role="img" aria-label={m.coaching_track_map()} viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`} className="relative block size-full">
          {edges && <>
            <polygon points={svgPoints([...edges.left, edges.left[0]!, edges.right[0]!, ...edges.right.toReversed()])} fill="var(--track-surface)" fillOpacity={0.55} />
            {[edges.left, edges.right].map((edge, side) => (
              <polyline key={side} data-testid="track-edge" points={svgPoints([...edge, edge[0]!])} fill="none" stroke="var(--app-text-secondary)" strokeOpacity={0.7} strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
            ))}
          </>}
          <g data-testid="start-line">
            {flag.map(({ points: square, dark }) => <polygon key={square} points={square} fill={dark ? "var(--app-bg)" : "var(--app-text)"} />)}
          </g>
          <polyline data-testid="driven-line" points={drivenLine} fill="none" stroke="var(--app-accent)" strokeWidth={lineWidth} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {runs.map((run) => <polyline key={run.points} points={run.points} fill="none" stroke={run.color} strokeWidth={lineWidth} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
          {points.flat().map(({ kind, corner, at, heading }) => (
            <MapMarker key={`${kind}-${corner}`} kind={kind} corner={corner} at={at} heading={heading} size={markerSize}
              opacity={(scope === "lap" ? marked.includes(corner) : corner === selectedCorner) ? 1 : OTHER_CORNER_OPACITY} />
          ))}
          {cursor && <circle data-testid="track-map-cursor" cx={cursor.x} cy={cursor.z} r={6 * metresPerPixel} fill="var(--app-accent)" stroke="var(--app-text)" strokeWidth={2 * metresPerPixel} />}
        </svg>
        {!followsCursor && <MapLabels labels={labels} track={linePoints} toScreen={toScreen} size={size} selectedCorner={selectedCorner} onSelectCorner={onSelectCorner} />}
      </div>
      <RacingLineLegend />
      <div className="absolute top-3.5 right-4 z-10">{viewSwitch}</div>
      {advice && (
        <div className="absolute bottom-3.5 left-4 z-10">
          <ToggleGroup03 variant="pills" ariaLabel={m.coaching_map_scope()} value={scope} onValueChange={(value) => setScope(value as MapScope)}
            options={[{ value: "corner", label: m.label_corner() }, { value: "lap", label: m.review_whole_lap() }]} />
        </div>
      )}
    </div>
  );
}
