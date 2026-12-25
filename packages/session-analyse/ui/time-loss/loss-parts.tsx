import { type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { TrackScenery } from "./TrackScenery";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss, LapLoss, LossLevel } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { Pt } from "../review/track-map-geometry";
import { lossMapGeometry, nearestPoint, type ScreenPoint, visibleWorld } from "./loss-map-geometry";

/** Calls `move` with the grid point under the playhead now and whenever it changes. */
export type FollowPlayback = (move: (index: number | null) => void) => () => void;

export const LEVEL_COLOR: Record<LossLevel, string> = {
  gain: "var(--status-success)",
  even: "var(--app-text)",
  minor: "var(--status-warning)",
  major: "var(--status-danger)",
};

export const signed = (seconds: number) => `${seconds > 0 ? "+" : ""}${seconds.toFixed(2)}`;

/** SVG text must stay readable at any width, so drawings size to their box instead of scaling. */
export function useWidth(initial: number): [number, (node: SVGSVGElement | null) => (() => void) | undefined] {
  const [width, setWidth] = useState(initial);
  const ref = useCallback((node: SVGSVGElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [width, ref];
}

function cornerColor(corner: CornerLoss): string {
  if (Math.abs(corner.lossS) < 0.02) return LEVEL_COLOR.even;
  if (corner.lossS < 0) return LEVEL_COLOR.gain;
  return corner.lossS < 0.2 ? LEVEL_COLOR.minor : LEVEL_COLOR.major;
}

/** Part of the lap-time gap that the recordings do not cover. */
export function UnrecordedNote({ loss }: { loss: LapLoss }) {
  if (Math.abs(loss.unrecordedS) < 0.5) return null;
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

export function CornerList({ loss, selected, current, onSelect }: {
  loss: LapLoss;
  selected?: number | null;
  /** Corner under the pointer or the playhead. */
  current: number | null;
  onSelect: (corner: number) => void;
}) {
  const maxLoss = Math.max(0.01, ...loss.corners.map((corner) => Math.abs(corner.lossS)));
  if (!loss.corners.length) return <p data-testid="time-loss-no-corners" className="text-sm text-app-text-muted">{m.time_loss_no_corners()}</p>;
  return (
    <section aria-label={m.time_loss_corners()} className="font-mono tabular-nums">
      <h3 className="flex justify-between border-b border-app-border pb-1.5 text-sm text-app-text">
        {m.time_loss_corners()} <span className="text-app-text-dim">{m.time_loss_lost()}</span>
      </h3>
      {loss.corners.map((corner) => (
        <button key={corner.index} type="button" data-testid="corner-loss-row" aria-pressed={selected === undefined ? undefined : selected === corner.index} aria-current={current === corner.index || undefined} onClick={() => onSelect(corner.index)} className="relative flex h-8 w-full items-center gap-3 rounded-xs px-2 text-left text-sm text-app-text hover:bg-app-surface-hover aria-pressed:bg-app-surface-hover aria-[current=true]:bg-app-surface-alt">
          <span className="min-w-0 flex-1 truncate text-app-text-secondary">{corner.label}</span>
          <span className="flex w-20 justify-end"><span className="h-0.75" style={{ width: `${Math.max(2, (Math.abs(corner.lossS) / maxLoss) * 100)}%`, background: cornerColor(corner) }} /></span>
          <span className="w-12 text-right" style={{ color: cornerColor(corner) }}>{signed(corner.lossS)}</span>
        </button>
      ))}
    </section>
  );
}

export function CornerCard({ corner, gameId, picture }: { corner: CornerLoss; gameId: GameId; picture?: ReactNode }) {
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
  const rows = [
    [m.time_loss_row_brake(), brake(corner.lap.brakeBeforeApexM), brake(corner.ref.brakeBeforeApexM)],
    [m.time_loss_row_slowest(), speed(corner.lap.minSpeedMps), speed(corner.ref.minSpeedMps)],
    [m.dataguide_gear(), corner.lap.gear, corner.ref.gear],
  ];
  return (
    <div data-testid="corner-card" className="overflow-hidden rounded border border-app-border font-mono text-sm tabular-nums">
      {picture}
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
const MAP_ZOOM = 4;
/** Card width and the map width from which the card sits beside the charts, matching the grid in `LossDetail`. */
const CARD_W = 272;
const CARD_BESIDE_CHARTS_W = 768;

type MapGeometry = NonNullable<ReturnType<typeof lossMapGeometry>>;

interface MapCamera {
  width: number;
  height: number;
  scale: number;
  /** Point the zoomed map is centred on; null shows the whole track. */
  focus: ScreenPoint | null;
}

const cornerAt = (loss: LapLoss, index: number | null) => (index == null ? undefined : loss.corners[index]);

function mapCamera(corner: CornerLoss | undefined, pts: ScreenPoint[] | undefined, width: number, height: number): MapCamera {
  if (!corner) return { width, height, scale: 1, focus: null };
  return { width, height, scale: MAP_ZOOM, focus: pts?.[corner.apexIdx] ?? null };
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

/** Where the line to the card starts: the corner, which a zoomed map shows in its middle. */
function cardLineStart(corner: CornerLoss | undefined, pts: ScreenPoint[], { width, height, focus }: MapCamera): ScreenPoint | undefined {
  if (!corner) return undefined;
  return focus ? { x: width / 2, y: height / 2 } : pts[corner.apexIdx];
}

const costliestCorners = (corners: readonly CornerLoss[]) => new Set([...corners].filter((candidate) => candidate.lossS > 0.02).sort((a, b) => b.lossS - a.lossS).slice(0, 3));

function CornerNav({ corner, count, onCorner }: { corner: number; count: number; onCorner: (corner: number | null) => void }) {
  return (
    <div className="absolute top-2 right-2 z-10 flex gap-2">
      <Button variant="app-outline" size="app-sm" aria-label={m.time_loss_previous_corner()} onClick={() => onCorner((corner + count - 1) % count)}>‹</Button>
      <Button variant="app-outline" size="app-sm" aria-label={m.time_loss_next_corner()} onClick={() => onCorner((corner + 1) % count)}>›</Button>
      <Button variant="app-outline" size="app-sm" onClick={() => onCorner(null)}>{m.time_loss_whole_track()}</Button>
    </div>
  );
}

/** Line from a corner to the card below the map. */
function CardLine({ from, mapWidth, mapHeight }: { from: ScreenPoint; mapWidth: number; mapHeight: number }) {
  const cardX = mapWidth >= CARD_BESIDE_CHARTS_W ? CARD_W / 2 : mapWidth / 2;
  return (
    <g data-testid="map-card-line" fill="none" stroke="var(--app-text-secondary)">
      <path d={`M${from.x} ${from.y}V${mapHeight - 34}L${from.x + (cardX < from.x ? -14 : 14)} ${mapHeight - 20}H${cardX}V${mapHeight - 6}`} />
      <path d={`M${cardX - 4} ${mapHeight - 7}h8l-4 7Z`} fill="var(--app-text-secondary)" />
    </g>
  );
}

function TrackEdge({ points }: { points: string | null }) {
  if (!points) return null;
  return <polyline points={points} fill="none" stroke="var(--app-border-hover)" strokeWidth={1} vectorEffect="non-scaling-stroke" />;
}

function LossLine({ runs }: { runs: { d: string; level: LossLevel }[] }) {
  return (["glow", "line"] as const).map((layer) => (
    <g key={layer} fill="none" strokeLinecap="round" strokeWidth={layer === "glow" ? 13 : 3.5} opacity={layer === "glow" ? 0.18 : 1}>
      {runs.map((run, i) => <path key={i} d={run.d} stroke={LEVEL_COLOR[run.level]} vectorEffect="non-scaling-stroke" />)}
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

/** The track with its cursor and playhead, zoomed by the camera. */
function TrackDrawing({ geometry, camera, cursor, follow }: { geometry: MapGeometry; camera: MapCamera; cursor: number | null; follow: FollowPlayback | undefined }) {
  const { pts, runs, left, right } = geometry;
  return (
    <g style={{ transform: cameraTransform(camera), transition: `transform ${MAP_MOVE}` }}>
      <TrackEdge points={left} />
      <TrackEdge points={right} />
      <LossLine runs={runs} />
      <CursorDot point={cursor == null ? undefined : pts[cursor]} scale={camera.scale} />
      {follow && <Playhead follow={follow} pts={pts} scale={camera.scale} />}
    </g>
  );
}

function CornerLabel({ corner, at, mapWidth, costly, onCorner }: { corner: CornerLoss; at: ScreenPoint; mapWidth: number; costly: boolean; onCorner: (corner: number) => void }) {
  const labelW = Math.max(26, corner.label.length * 7 + 8);
  const { y } = at;
  const x = Math.max(labelW / 2 + 1, Math.min(mapWidth - labelW / 2 - 1, at.x));
  const right = x < mapWidth / 2;
  return (
    <g className="cursor-pointer" onClick={() => onCorner(corner.index)}>
      <rect x={x - labelW / 2} y={y - 10} width={labelW} height={20} rx={3} fill="var(--app-bg)" stroke="var(--app-border-hover)" />
      <text x={x} y={y + 4} textAnchor="middle" fontSize={11} fill="var(--app-text)">{corner.label}</text>
      {costly && <text x={right ? x - labelW / 2 - 5 : x + labelW / 2 + 5} y={y + 4} textAnchor={right ? "end" : "start"} fontSize={12} paintOrder="stroke" stroke="var(--app-bg)" strokeWidth={5} fill={cornerColor(corner)}>{signed(corner.lossS)}</text>}
    </g>
  );
}

function CornerLabels({ corners, labels, mapWidth, compact, onCorner }: { corners: readonly CornerLoss[]; labels: ScreenPoint[]; mapWidth: number; compact: boolean; onCorner: (corner: number) => void }) {
  const top = costliestCorners(corners);
  return corners.map((corner, i) => {
    const costly = top.has(corner);
    if (compact && !costly) return null;
    return <CornerLabel key={corner.index} corner={corner} at={labels[i]} mapWidth={mapWidth} costly={costly} onCorner={onCorner} />;
  });
}

/** The installed game's track, lined up with what the map shows. */
function MapBackdrop({ gameId, trackId, projection, camera }: { gameId: GameId; trackId: string | undefined; projection: MapGeometry["projection"]; camera: MapCamera }) {
  const { width, height, scale, focus } = camera;
  const view = useMemo(() => visibleWorld(projection, focus, scale, width, height), [projection, focus, scale, width, height]);
  return (
    <div className="absolute inset-0 mask-[radial-gradient(closest-side,black_70%,transparent)]">
      <TrackScenery gameId={gameId} trackId={trackId} view={view} request={authenticatedFetch} transition={MAP_MOVE} className="absolute inset-0 h-full w-full opacity-30 grayscale" />
    </div>
  );
}

export function LossMap({ gameId, trackId, set, lapId, loss, edges, corner = null, cursor = null, follow, compact = false, pointTo = null, onCursor, onCorner }: {
  gameId: GameId;
  trackId: string | undefined;
  set: AlignedLapSet;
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
  /** Corner a line joins to the card below the map. */
  pointTo?: number | null;
  onCursor?: (index: number | null) => void;
  onCorner: (corner: number | null) => void;
}) {
  const [MAP_W, mapRef] = useWidth(900);
  const MAP_H = Math.round(Math.max(300, MAP_W * 0.56));
  const geometry = useMemo(
    () => lossMapGeometry(set.laps.find((candidate) => candidate.lapId === lapId)!, loss, edges, MAP_W, MAP_H),
    [set, lapId, loss, edges, MAP_W, MAP_H],
  );
  const camera = mapCamera(cornerAt(loss, corner), geometry?.pts, MAP_W, MAP_H);
  if (!geometry) return null;
  const pointed = cardLineStart(cornerAt(loss, pointTo), geometry.pts, camera);

  return (
    <div className="relative overflow-hidden">
      <MapBackdrop gameId={gameId} trackId={trackId} projection={geometry.projection} camera={camera} />
      {corner != null && <CornerNav corner={corner} count={loss.corners.length} onCorner={onCorner} />}
      <svg
        role="img"
        aria-label={m.time_loss_map_label()}
        ref={mapRef}
        data-testid="time-loss-map"
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="relative block w-full overflow-hidden font-mono"
        style={{ height: MAP_H }}
        {...cursorHandlers(onCursor, geometry.pts, camera)}
      >
        {pointed && <CardLine from={pointed} mapWidth={MAP_W} mapHeight={MAP_H} />}
        <TrackDrawing geometry={geometry} camera={camera} cursor={cursor} follow={follow} />
        {corner == null && <CornerLabels corners={loss.corners} labels={geometry.labels} mapWidth={MAP_W} compact={compact} onCorner={onCorner} />}
      </svg>
    </div>
  );
}
