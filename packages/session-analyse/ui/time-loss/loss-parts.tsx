import { type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { TrackScenery } from "./TrackScenery";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import type { CornerLoss, LapLoss, LossLevel } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import type { Pt } from "../review/track-map-geometry";
import { type ColorRun, colorRuns, cornerTag, lapLine, lossMapGeometry, nearestPoint, placeCornerValues, type ScreenPoint, turnZoom, visibleWorld } from "./loss-map-geometry";

/** Calls `move` with the grid point under the playhead now and whenever it changes. */
export type FollowPlayback = (move: (index: number | null) => void) => () => void;

export const LEVEL_COLOR: Record<LossLevel, string> = {
  gain: "var(--status-success)",
  even: "var(--app-text)",
  minor: "var(--status-warning)",
  major: "var(--status-danger)",
};

/** Colours and corner values that replace the time loss on the map. */
export interface LossMapOverlay {
  /** One CSS colour per aligned point. */
  colors: readonly string[];
  /** Values beside the corner names, by corner index. */
  labels: ReadonlyMap<number, { text: string; color: string }>;
}

export const signed = (seconds: number) => `${seconds > 0 ? "+" : ""}${seconds.toFixed(2)}`;

/** SVG text must stay readable at any size, so drawings size to their box instead of scaling. */
export function useBoxSize(initial: { width: number; height: number }) {
  const [size, setSize] = useState(initial);
  const ref = useCallback((node: SVGSVGElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const width = Math.max(240, Math.round(contentRect.width)), height = Math.max(120, Math.round(contentRect.height));
      setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [size, ref] as const;
}

export function cornerColor(corner: CornerLoss): string {
  if (Math.abs(corner.lossS) < 0.02) return LEVEL_COLOR.even;
  if (corner.lossS < 0) return LEVEL_COLOR.gain;
  return corner.lossS < 0.2 ? LEVEL_COLOR.minor : LEVEL_COLOR.major;
}

/** Smallest part of a gap worth telling as unrecorded. */
export const UNRECORDED_S = 0.5;

/** Part of the lap-time gap that the recordings do not cover. */
export function UnrecordedNote({ loss, from = UNRECORDED_S }: { loss: Pick<LapLoss, "unrecordedS">; from?: number }) {
  if (Math.abs(loss.unrecordedS) < from) return null;
  return <p data-testid="time-loss-unrecorded" className="text-sm text-status-warning">{m.time_loss_unrecorded({ seconds: Math.abs(loss.unrecordedS).toFixed(1) })}</p>;
}

/** Loading and failure text shown until the loss is known. */
export function LossStatus({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (!failed) return <p className="text-sm text-app-text-muted">{m.review_loading()}</p>;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-status-danger">
      {m.time_loss_load_error()}
      <Button variant="app-outline" size="app-sm" onClick={onRetry}>{m.label_retry()}</Button>
    </div>
  );
}

/** Room for `rows` shrunk rows and a heading, so lists shrink to fit a short page before they scroll. */
const listMinHeight = (rows: number) => `${rows * 1.25 + 2}rem`;

export function CornerList({ loss, current, onSelect, className }: {
  loss: LapLoss;
  /** Corner under the pointer or the playhead. */
  current: number | null;
  onSelect: (corner: number) => void;
  className?: string;
}) {
  const maxLoss = Math.max(0.01, ...loss.corners.map((corner) => Math.abs(corner.lossS)));
  if (!loss.corners.length) return <p data-testid="time-loss-no-corners" className="text-sm text-app-text-muted">{m.time_loss_no_corners()}</p>;
  return (
    <section aria-label={m.time_loss_corners()} className={cn("flex flex-col font-mono tabular-nums", className)} style={{ minHeight: listMinHeight(loss.corners.length) }}>
      <h3 className="flex shrink-0 justify-between border-b border-app-border pb-1.5 text-sm text-app-text">
        {m.time_loss_corners()} <span className="text-app-text-dim">{m.time_loss_lost()}</span>
      </h3>
      {loss.corners.map((corner) => (
        <button key={corner.index} type="button" data-testid="corner-loss-row" aria-current={current === corner.index || undefined} onClick={() => onSelect(corner.index)} className="relative flex h-8 min-h-5 w-full @4xl/workspace:h-7 items-center gap-3 rounded-xs px-2 text-left text-sm text-app-text hover:bg-app-surface-hover aria-[current=true]:bg-app-surface-alt">
          <span className="min-w-0 flex-1 truncate text-app-text-secondary">{corner.label}</span>
          <span className="flex w-20 justify-end"><span className="h-0.75" style={{ width: `${Math.max(2, (Math.abs(corner.lossS) / maxLoss) * 100)}%`, background: cornerColor(corner) }} /></span>
          <span className="w-12 text-right" style={{ color: cornerColor(corner) }}>{signed(corner.lossS)}</span>
        </button>
      ))}
    </section>
  );
}

/** What to do differently in a corner, and both laps' inputs there in the user's units. */
export function useCornerReading(corner: CornerLoss, gameId: GameId) {
  const units = useUnits(gameId);
  const speed = (mps: number) => `${Math.round(units.speed(mps))}`;
  const brake = (metres: number | null) => (metres == null ? "—" : `${Math.round(metres)} m`);
  const slower = units.speed(corner.ref.minSpeedMps) - units.speed(corner.lap.minSpeedMps);
  const brakeDiff = corner.lap.brakeBeforeApexM != null && corner.ref.brakeBeforeApexM != null ? corner.lap.brakeBeforeApexM - corner.ref.brakeBeforeApexM : 0;
  const headline =
    corner.lossS < 0.02 ? m.time_loss_none_here()
    : corner.lap.gear !== corner.ref.gear ? m.time_loss_reference_gear({ gear: corner.ref.gear })
    : slower > 2 ? m.time_loss_carry_speed({ amount: Math.round(slower), unit: units.speedLabel })
    : brakeDiff > 5 ? m.time_loss_brake_later({ metres: Math.round(brakeDiff) })
    : m.time_loss_after_apex();
  const rows: [label: string, own: string | number, ref: string | number][] = [
    [m.time_loss_row_brake(), brake(corner.lap.brakeBeforeApexM), brake(corner.ref.brakeBeforeApexM)],
    [m.time_loss_row_slowest(), speed(corner.lap.minSpeedMps), speed(corner.ref.minSpeedMps)],
    [m.dataguide_gear(), corner.lap.gear, corner.ref.gear],
  ];
  return { headline, rows };
}

export function CornerCard({ corner, gameId, className }: { corner: CornerLoss; gameId: GameId; className?: string }) {
  const { headline, rows } = useCornerReading(corner, gameId);
  return (
    <div data-testid="corner-card" className={cn("overflow-hidden rounded border border-app-border font-mono text-sm tabular-nums", className)}>
      <div className="p-4">
      <div className="flex justify-between text-base text-app-text">{corner.label}<span style={{ color: cornerColor(corner) }}>{signed(corner.lossS)}</span></div>
      <p className="mt-1 text-lg text-app-text">{headline}</p>
      <table className="mt-3 w-full text-app-text-dim">
        <tbody>
          {rows.map(([label, own, ref]) => (
            <tr key={label}><td className="py-0.5">{label}</td><td className="text-right text-app-text">{own}</td><td className="w-20 text-right">{ref}</td></tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

const MAP_MOVE = "450ms cubic-bezier(.4,0,.1,1)";
type MapGeometry = NonNullable<ReturnType<typeof lossMapGeometry>>;

interface MapCamera {
  width: number;
  height: number;
  scale: number;
  /** Point the zoomed map is centred on; null shows the whole track. */
  focus: ScreenPoint | null;
}

const cornerAt = (loss: LapLoss, index: number | null) => (index == null ? undefined : loss.corners[index]);

function mapCamera(corner: CornerLoss | undefined, geometry: MapGeometry | null, width: number, height: number): MapCamera {
  if (!corner || !geometry) return { width, height, scale: 1, focus: null };
  return { width, height, scale: turnZoom(geometry.projection), focus: geometry.pts[corner.apexIdx] };
}

function cameraTransform({ width, height, scale, focus }: MapCamera): string {
  return focus ? `translate(${width / 2 - focus.x * scale}px, ${height / 2 - focus.y * scale}px) scale(${scale})` : "none";
}

/** The pointer in the map's unzoomed coordinates. */
function pointerOnMap(event: PointerEvent<SVGSVGElement>, { width, height, scale, focus }: MapCamera): ScreenPoint | null {
  const matrix = event.currentTarget.getScreenCTM();
  if (!matrix) return null;
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  return focus ? { x: (p.x - width / 2) / scale + focus.x, y: (p.y - height / 2) / scale + focus.y } : p;
}

/** Pointer handlers that report the track point under the pointer. */
function cursorHandlers(onCursor: ((index: number | null) => void) | undefined, pts: ScreenPoint[], camera: MapCamera) {
  if (!onCursor) return {};
  return {
    onPointerLeave: () => onCursor(null),
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => {
      const pointer = pointerOnMap(event, camera);
      if (pointer) onCursor(nearestPoint(pts, pointer, 60 / camera.scale));
    },
  };
}

export const costliestCorners = (corners: readonly CornerLoss[]) => new Set([...corners].filter((candidate) => candidate.lossS > 0.02).sort((a, b) => b.lossS - a.lossS).slice(0, 3));

function CornerNav({ corner, count, onCorner }: { corner: number; count: number; onCorner: (corner: number | null) => void }) {
  return (
    <div className="absolute top-2 right-2 z-10 flex gap-2">
      <Button variant="app-outline" size="app-sm" aria-label={m.time_loss_previous_corner()} onClick={() => onCorner((corner + count - 1) % count)}>‹</Button>
      <Button variant="app-outline" size="app-sm" aria-label={m.time_loss_next_corner()} onClick={() => onCorner((corner + 1) % count)}>›</Button>
      <Button variant="app-outline" size="app-sm" onClick={() => onCorner(null)}>{m.time_loss_whole_track()}</Button>
    </div>
  );
}

function TrackEdge({ points }: { points: string | null }) {
  if (!points) return null;
  return <polyline points={points} fill="none" stroke="var(--app-border-hover)" strokeWidth={1} vectorEffect="non-scaling-stroke" />;
}

function LossLine({ runs, scale }: { runs: readonly ColorRun[]; scale: number }) {
  // A glow would hide the other laps' lines on a zoomed map.
  return (scale === 1 ? (["glow", "line"] as const) : (["line"] as const)).map((layer) => (
    <g key={layer} fill="none" strokeLinecap="round" strokeWidth={layer === "glow" ? 11 : scale === 1 ? 3.5 : 2.5} opacity={layer === "glow" ? 0.45 : 1} style={layer === "glow" ? { filter: "blur(7px)" } : undefined}>
      {runs.map((run, i) => <path key={i} d={run.d} stroke={run.color} vectorEffect="non-scaling-stroke" />)}
    </g>
  ));
}

function CursorDot({ point, scale }: { point: ScreenPoint | undefined; scale: number }) {
  if (!point) return null;
  return <circle data-testid="map-cursor" cx={point.x} cy={point.y} r={6 / scale} fill="var(--app-text)" />;
}

/** Marks the played point; it moves straight in the DOM, so playback does not re-render the map. */
function Playhead({ follow, pts, scale }: { follow: FollowPlayback; pts: ScreenPoint[]; scale: number }) {
  const marker = useRef<SVGCircleElement>(null);
  useEffect(() => follow((index) => {
    const point = index == null ? undefined : pts[index];
    marker.current?.setAttribute("visibility", point ? "visible" : "hidden");
    if (!point) return;
    marker.current?.setAttribute("cx", String(point.x));
    marker.current?.setAttribute("cy", String(point.y));
  }), [follow, pts]);
  return <circle ref={marker} data-testid="map-playhead" visibility="hidden" r={6 / scale} fill="var(--app-text)" stroke="var(--app-bg)" strokeWidth={2} vectorEffect="non-scaling-stroke" />;
}

/** A lap to compare the coloured line with while the map is zoomed to a corner. */
type ReferenceLine = Parameters<typeof lapLine>[1];

function DrivenLine({ d }: { d: string }) {
  return <path data-testid="reference-line" d={d} fill="none" stroke="var(--app-text)" strokeWidth={1.75} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />;
}

/** The track with its cursor and playhead, zoomed by the camera. */
function TrackDrawing({ geometry, runs, camera, cursor, follow, children }: { geometry: MapGeometry; runs: readonly ColorRun[]; camera: MapCamera; cursor: number | null; follow: FollowPlayback | undefined; children?: ReactNode }) {
  const { pts, left, right } = geometry;
  return (
    <g style={{ transform: cameraTransform(camera), transition: `transform ${MAP_MOVE}` }}>
      <TrackEdge points={left} />
      <TrackEdge points={right} />
      {children}
      <LossLine runs={runs} scale={camera.scale} />
      <CursorDot point={cursor == null ? undefined : pts[cursor]} scale={camera.scale} />
      {follow && <Playhead follow={follow} pts={pts} scale={camera.scale} />}
    </g>
  );
}

const LOSS_TEXT_W = 52;

interface CornerValue { text: string; color: string; x: number; y: number; anchor: "start" | "middle" | "end" }

/** The time lost, beside the corner's name or below it when the side has no room. */
function lossValue(corner: CornerLoss, at: ScreenPoint, mapWidth: number): CornerValue {
  const { x, y, width } = cornerTag(corner.label, at, mapWidth);
  const side = x < mapWidth / 2 ? -1 : 1;
  const besideX = x + side * (width / 2 + 5);
  const fits = besideX > LOSS_TEXT_W && besideX < mapWidth - LOSS_TEXT_W;
  const text = { text: signed(corner.lossS), color: cornerColor(corner) };
  return fits ? { ...text, x: besideX, y: y + 4, anchor: side < 0 ? "end" : "start" } : { ...text, x, y: y + 24, anchor: "middle" };
}

function CornerLabel({ corner, at, mapWidth, value, onCorner }: { corner: CornerLoss; at: ScreenPoint; mapWidth: number; value: CornerValue | undefined; onCorner: (corner: number) => void }) {
  const { x, y, width, height } = cornerTag(corner.label, at, mapWidth);
  return (
    <g className="cursor-pointer" onClick={() => onCorner(corner.index)}>
      <rect x={x - width / 2} y={y - 10} width={width} height={height} rx={3} fill="var(--app-bg)" stroke="var(--app-border-hover)" />
      <text x={x} y={y + 4} textAnchor="middle" fontSize={11} fill="var(--app-text)">{corner.label}</text>
      {value && <text x={value.x} y={value.y} textAnchor={value.anchor} fontSize={12} paintOrder="stroke" stroke="var(--app-bg)" strokeWidth={5} fill={value.color}>{value.text}</text>}
    </g>
  );
}

interface CornerLabelsProps {
  corners: readonly CornerLoss[];
  geometry: MapGeometry;
  mapWidth: number;
  mapHeight: number;
  compact: boolean;
  onCorner: (corner: number) => void;
}

function CornerLabels({ corners, geometry: { labels }, mapWidth, compact, onCorner }: CornerLabelsProps) {
  const top = costliestCorners(corners);
  return corners.map((corner, i) => {
    const costly = top.has(corner);
    if (compact && !costly) return null;
    return <CornerLabel key={corner.index} corner={corner} at={labels[i]} mapWidth={mapWidth} value={costly ? lossValue(corner, labels[i], mapWidth) : undefined} onCorner={onCorner} />;
  });
}

function OverlayLabels({ corners, geometry: { labels, pts }, mapWidth, mapHeight, compact, onCorner, values }: CornerLabelsProps & { values: LossMapOverlay["labels"] }) {
  const placed = useMemo(() => {
    const shown = corners.flatMap((corner, i) => (compact && !values.has(corner.index) ? [] : [{ corner, at: labels[i], value: values.get(corner.index) }]));
    const spots = placeCornerValues({
      tags: shown.map(({ corner, at }) => cornerTag(corner.label, at, mapWidth)),
      texts: shown.map(({ value }) => value?.text),
      pts, width: mapWidth, height: mapHeight,
    });
    return shown.map(({ corner, at, value }, i): { corner: CornerLoss; at: ScreenPoint; value: CornerValue | undefined } => {
      const spot = spots[i];
      return { corner, at, value: value && spot && { ...value, x: spot.x, y: spot.y + 4, anchor: "middle" } };
    });
  }, [corners, labels, pts, mapWidth, mapHeight, compact, values]);
  return placed.map(({ corner, at, value }) => <CornerLabel key={corner.index} corner={corner} at={at} mapWidth={mapWidth} value={value} onCorner={onCorner} />);
}

/** The installed game's track, lined up with what the map shows. */
function MapBackdrop({ gameId, trackId, geometry, camera }: { gameId: GameId; trackId: string | undefined; geometry: MapGeometry; camera: MapCamera }) {
  const { width, height, scale, focus } = camera;
  const view = useMemo(() => visibleWorld(geometry.projection, focus, scale, width, height), [geometry, focus, scale, width, height]);
  return (
    <div className="absolute inset-0 mask-[radial-gradient(closest-side,black_70%,transparent)]">
      <TrackScenery gameId={gameId} trackId={trackId} view={view} request={authenticatedFetch} transition={MAP_MOVE} className="absolute inset-0 h-full w-full opacity-45 grayscale" />
    </div>
  );
}

/** Everything drawn inside the map's SVG. */
function MapLayers({ stepMeters, loss, geometry, runs, overlay, camera, corner, cursor, follow, compact, reference, onCorner }: {
  stepMeters: number;
  loss: LapLoss;
  geometry: MapGeometry;
  runs: readonly ColorRun[];
  overlay: LossMapOverlay | undefined;
  camera: MapCamera;
  corner: number | null;
  cursor: number | null;
  follow: FollowPlayback | undefined;
  compact: boolean;
  reference: ReferenceLine | undefined;
  onCorner: (corner: number) => void;
}) {
  const labels = { corners: loss.corners, geometry, mapWidth: camera.width, mapHeight: camera.height, compact, onCorner };
  return (
    <>
      <TrackDrawing geometry={geometry} runs={runs} camera={camera} cursor={cursor} follow={follow}>
        {corner != null && reference && <DrivenLine d={lapLine(geometry.projection, reference, stepMeters)} />}
      </TrackDrawing>
      {corner == null && (overlay ? <OverlayLabels {...labels} values={overlay.labels} /> : <CornerLabels {...labels} />)}
    </>
  );
}

/** Laps on one distance grid; the map draws one of them. */
interface LossMapSet {
  stepMeters: number;
  laps: readonly (Parameters<typeof lossMapGeometry>[0] & { lapId: number })[];
}

export function LossMap({ gameId, trackId, set, lapId, loss, edges, corner = null, cursor = null, follow, compact = false, reference, overlay, label = m.time_loss_map_label(), className, onCursor, onCorner }: {
  gameId: GameId;
  trackId: string | undefined;
  set: LossMapSet;
  lapId: number;
  loss: LapLoss;
  edges: { left: Pt[]; right: Pt[] } | null;
  /** Corner the map zooms to. */
  corner?: number | null;
  cursor?: number | null;
  /** Moves the marker straight in the DOM, so playback does not re-render the map. */
  follow?: FollowPlayback;
  /** Labels only the costliest corners. */
  compact?: boolean;
  reference?: ReferenceLine;
  overlay?: LossMapOverlay;
  /** Accessible name of the map. */
  label?: string;
  className?: string;
  onCursor?: (index: number | null) => void;
  onCorner: (corner: number | null) => void;
}) {
  const [{ width: MAP_W, height: MAP_H }, mapRef] = useBoxSize({ width: 900, height: 504 });
  const geometry = useMemo(
    () => lossMapGeometry(set.laps.find((candidate) => candidate.lapId === lapId)!, loss, edges, MAP_W, MAP_H),
    [set, lapId, loss, edges, MAP_W, MAP_H],
  );
  const runs = useMemo(
    () => geometry && colorRuns(geometry.pts, overlay?.colors ?? loss.levels.map((level) => LEVEL_COLOR[level])),
    [geometry, overlay?.colors, loss],
  );
  const camera = mapCamera(cornerAt(loss, corner), geometry, MAP_W, MAP_H);
  if (!geometry || !runs) return null;

  return (
    <div className={cn("relative aspect-[25/14] min-h-75 w-full overflow-hidden", className)}>
      <MapBackdrop gameId={gameId} trackId={trackId} geometry={geometry} camera={camera} />
      {corner != null && <CornerNav corner={corner} count={loss.corners.length} onCorner={onCorner} />}
      <svg
        role="img"
        aria-label={label}
        ref={mapRef}
        data-testid="time-loss-map"
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="absolute inset-0 block h-full w-full overflow-hidden font-mono"
        {...cursorHandlers(onCursor, geometry.pts, camera)}
      >
        <MapLayers stepMeters={set.stepMeters} loss={loss} geometry={geometry} runs={runs} overlay={overlay} camera={camera} corner={corner} cursor={cursor} follow={follow} compact={compact} reference={reference} onCorner={onCorner} />
      </svg>
    </div>
  );
}
