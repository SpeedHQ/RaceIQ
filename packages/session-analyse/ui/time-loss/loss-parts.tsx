import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { makeTrackProjection } from "@raceiq/shared/racing/tracks/projection";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss, LapLoss, LossLevel } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { Pt } from "../review/track-map-geometry";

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

interface ScreenPoint { x: number; y: number }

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

export function CornerCard({ corner, gameId }: { corner: CornerLoss; gameId: GameId }) {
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
    <div data-testid="corner-card" className="rounded border border-app-border p-4 font-mono text-sm tabular-nums">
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
  );
}

export function LossMap({ set, lapId, loss, edges, corner = null, cursor = null, follow, compact = false, onCursor, onCorner }: {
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
  onCursor?: (index: number | null) => void;
  onCorner: (corner: number | null) => void;
}) {
  const [MAP_W, mapRef] = useWidth(900);
  const MAP_H = Math.round(Math.max(300, MAP_W * 0.56));
  const geometry = useMemo(() => {
    const lap = set.laps.find((candidate) => candidate.lapId === lapId)!;
    const raw = Array.from({ length: lap.positionX.length }, (_, i) => ({ x: lap.positionX[i], z: lap.positionZ[i] }));
    const projection = makeTrackProjection(raw, { width: MAP_W, height: MAP_H, padPx: 50 });
    if (!projection) return null;
    const pts = raw.map((point) => projection.project(point));
    const runs: { d: string; level: LossLevel }[] = [];
    let start = 0;
    for (let i = 1; i <= pts.length; i++) {
      if (i < pts.length && loss.levels[i] === loss.levels[start]) continue;
      const end = Math.min(i, pts.length - 1);
      runs.push({ level: loss.levels[start], d: `M${pts.slice(start, end + 1).map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}` });
      start = i;
    }
    const edge = (points: Pt[]) => points.map((point) => { const p = projection.project(point); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" ");
    const cx = pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
    const cy = pts.reduce((sum, p) => sum + p.y, 0) / pts.length;
    const labels: ScreenPoint[] = [];
    for (const zone of loss.corners) {
      const apex = pts[zone.apexIdx];
      const length = Math.hypot(apex.x - cx, apex.y - cy) || 1;
      const at = (out: number) => ({ x: apex.x + ((apex.x - cx) / length) * out, y: apex.y + ((apex.y - cy) / length) * out });
      let label = at(24);
      for (let out = 34; out <= 74 && labels.some((other) => Math.abs(other.x - label.x) < 28 && Math.abs(other.y - label.y) < 22); out += 10) label = at(out);
      labels.push(label);
    }
    return { pts, runs, left: edges ? edge(edges.left) : null, right: edges ? edge(edges.right) : null, labels };
  }, [set, lapId, loss, edges, MAP_W, MAP_H]);
  const marker = useRef<SVGCircleElement>(null);
  useEffect(() => {
    if (!follow || !geometry) return;
    return follow((index) => {
      const point = index == null ? undefined : geometry.pts[index];
      marker.current?.setAttribute("visibility", point ? "visible" : "hidden");
      if (!point) return;
      marker.current?.setAttribute("cx", String(point.x));
      marker.current?.setAttribute("cy", String(point.y));
    });
  }, [follow, geometry]);
  if (!geometry) return null;

  const zone = corner == null ? null : loss.corners[corner];
  const scale = zone ? 4 : 1;
  const focus = zone ? geometry.pts[zone.apexIdx] : null;
  const transform = focus ? `translate(${MAP_W / 2 - focus.x * scale}px, ${MAP_H / 2 - focus.y * scale}px) scale(${scale})` : "none";
  const top = new Set([...loss.corners].filter((candidate) => candidate.lossS > 0.02).sort((a, b) => b.lossS - a.lossS).slice(0, 3));

  return (
    <div className="relative">
      {corner != null && (
        <div className="absolute top-2 right-2 z-10 flex gap-2">
          <Button variant="app-outline" size="app-sm" aria-label={m.time_loss_previous_corner()} onClick={() => onCorner((corner + loss.corners.length - 1) % loss.corners.length)}>‹</Button>
          <Button variant="app-outline" size="app-sm" aria-label={m.time_loss_next_corner()} onClick={() => onCorner((corner + 1) % loss.corners.length)}>›</Button>
          <Button variant="app-outline" size="app-sm" onClick={() => onCorner(null)}>{m.time_loss_whole_track()}</Button>
        </div>
      )}
      <svg
        role="img"
        aria-label={m.time_loss_map_label()}
        ref={mapRef}
        data-testid="time-loss-map"
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="block w-full overflow-hidden font-mono"
        style={{ height: MAP_H }}
        onPointerLeave={onCursor && (() => onCursor(null))}
        onPointerMove={onCursor && ((event) => {
          const matrix = event.currentTarget.getScreenCTM();
          if (!matrix) return;
          const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
          const x = focus ? (p.x - MAP_W / 2) / scale + focus.x : p.x;
          const y = focus ? (p.y - MAP_H / 2) / scale + focus.y : p.y;
          let best = -1;
          let bestD = (60 / scale) ** 2;
          geometry.pts.forEach((point, i) => {
            const d = (point.x - x) ** 2 + (point.y - y) ** 2;
            if (d < bestD) { bestD = d; best = i; }
          });
          onCursor(best < 0 ? null : best);
        })}
      >
        <g style={{ transform, transition: "transform 450ms cubic-bezier(.4,0,.1,1)" }}>
          {geometry.left && <polyline points={geometry.left} fill="none" stroke="var(--app-border-hover)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          {geometry.right && <polyline points={geometry.right} fill="none" stroke="var(--app-border-hover)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          {(["glow", "line"] as const).map((layer) => (
            <g key={layer} fill="none" strokeLinecap="round" strokeWidth={layer === "glow" ? 13 : 3.5} opacity={layer === "glow" ? 0.18 : 1}>
              {geometry.runs.map((run, i) => <path key={i} d={run.d} stroke={LEVEL_COLOR[run.level]} vectorEffect="non-scaling-stroke" />)}
            </g>
          ))}
          {cursor != null && geometry.pts[cursor] && <circle data-testid="map-cursor" cx={geometry.pts[cursor].x} cy={geometry.pts[cursor].y} r={6 / scale} fill="var(--app-text)" />}
          {follow && <circle ref={marker} data-testid="map-playhead" visibility="hidden" r={6 / scale} fill="var(--app-text)" stroke="var(--app-bg)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        </g>
        {corner == null && loss.corners.map((candidate, i) => {
          if (compact && !top.has(candidate)) return null;
          const { x, y } = geometry.labels[i];
          const right = x < MAP_W / 2;
          return (
            <g key={candidate.index} className="cursor-pointer" onClick={() => onCorner(candidate.index)}>
              <rect x={x - 13} y={y - 10} width={26} height={20} rx={3} fill="var(--app-bg)" stroke="var(--app-border-hover)" />
              <text x={x} y={y + 4} textAnchor="middle" fontSize={11} fill="var(--app-text)">{candidate.label}</text>
              {top.has(candidate) && <text x={right ? x - 18 : x + 18} y={y + 4} textAnchor={right ? "end" : "start"} fontSize={12} paintOrder="stroke" stroke="var(--app-bg)" strokeWidth={5} fill={cornerColor(candidate)}>{signed(candidate.lossS)}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
