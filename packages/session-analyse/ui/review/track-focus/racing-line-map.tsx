import type { CornerTarget, GeneratedLine, RacingLinePhase } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { RacingLineMapLabels, RacingLineMapOverlay } from "@raceiq/shared/racing/tracks/racing-line-overlay";
import type { Pt } from "../track-map-geometry";

interface XY {
  x: number;
  y: number;
}

function wrapDistance(distance: number, length: number): number {
  if (!(length > 0)) return distance;
  return ((distance % length) + length) % length;
}

/** Line point at lap distance `distance` (metres from points[0]), wrapping past the lap length. */
function pointAtDistance(line: GeneratedLine, projected: readonly XY[], distance: number): XY | null {
  const count = projected.length;
  if (count === 0 || line.distance.length !== count) return null;
  const at = wrapDistance(distance, line.length);
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (line.distance[mid] <= at) low = mid;
    else high = mid - 1;
  }
  const next = projected[(low + 1) % count];
  const start = projected[low];
  const end = low === count - 1 ? line.length : line.distance[low + 1];
  const span = end - line.distance[low];
  const t = span > 0 ? Math.min(1, Math.max(0, (at - line.distance[low]) / span)) : 0;
  return { x: start.x + (next.x - start.x) * t, y: start.y + (next.y - start.y) * t };
}

const PHASE_COLOR: Record<RacingLinePhase, string> = {
  brake: "var(--status-danger)",
  corner: "var(--status-warning)",
  throttle: "var(--status-success)",
  full: "var(--status-success)",
};

interface PhaseRun {
  color: string;
  points: string;
}

function phaseRuns(line: GeneratedLine, projected: readonly XY[]): PhaseRun[] {
  const runs: { color: string; points: XY[] }[] = [];
  for (let index = 0; index < projected.length - 1; index++) {
    const color = PHASE_COLOR[line.phase[index]] ?? PHASE_COLOR.corner;
    const current = runs[runs.length - 1];
    if (current && current.color === color) current.points.push(projected[index + 1]);
    else runs.push({ color, points: [projected[index], projected[index + 1]] });
  }
  return runs.map((run) => ({ color: run.color, points: run.points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ") }));
}

/** SVG viewBox framing a corner's brakeAt..fullThrottleAt span on the suggested line. */
export function cornerViewBox(line: GeneratedLine, projected: readonly XY[], target: CornerTarget): { x: number; y: number; size: number } | null {
  if (projected.length === 0 || line.distance.length !== projected.length) return null;
  const length = line.length;
  const start = wrapDistance(target.brakeAt, length);
  const span = wrapDistance(target.fullThrottleAt - target.brakeAt, length);
  const included: XY[] = [];
  for (let index = 0; index < projected.length; index++) {
    if (wrapDistance(line.distance[index] - start, length) <= span) included.push(projected[index]);
  }
  for (const distance of [target.brakeAt, target.apexAt, target.fullThrottleAt]) {
    const point = pointAtDistance(line, projected, distance);
    if (point) included.push(point);
  }
  if (included.length === 0) return null;
  const xs = included.map((point) => point.x);
  const ys = included.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const content = Math.max(30, maxX - minX, maxY - minY);
  const size = content * 1.5;
  return { x: (minX + maxX) / 2 - size / 2, y: (minY + maxY) / 2 - size / 2, size };
}

export function projectLine(line: GeneratedLine, project: (point: Pt) => XY): XY[] {
  return line.points.map(([x, z]) => project({ x, z }));
}

type MarkerKind = "brake" | "apex" | "full-throttle" | "lap-brake" | "lap-full-throttle";

const KIND_COLOR: Record<MarkerKind, string> = {
  brake: "var(--status-danger)",
  apex: "var(--status-warning)",
  "full-throttle": "var(--status-success)",
  "lap-brake": "var(--status-danger)",
  "lap-full-throttle": "var(--status-success)",
};

const isLapKind = (kind: MarkerKind) => kind === "lap-brake" || kind === "lap-full-throttle";

function markerAppearance(kind: MarkerKind, selected: boolean, unit: number) {
  const color = KIND_COLOR[kind];
  if (isLapKind(kind)) return { fill: "var(--app-bg)", fillOpacity: 0.35, stroke: color, strokeWidth: 1.4 * unit };
  return { fill: color, fillOpacity: 1, stroke: "var(--app-bg)", strokeWidth: (selected ? 1.2 : 0.8) * unit };
}

function markerPoints(kind: MarkerKind, at: XY, s: number) {
  const down = kind === "brake" || kind === "lap-brake";
  if (down) return `${at.x - s},${at.y - s} ${at.x + s},${at.y - s} ${at.x},${at.y + s}`;
  return `${at.x - s},${at.y + s} ${at.x + s},${at.y + s} ${at.x},${at.y - s}`;
}

function Marker({ kind, corner, at, unit, selected }: { kind: MarkerKind; corner: number; at: XY; unit: number; selected: boolean }) {
  const s = (selected ? 4.2 : 3.2) * unit;
  const common = {
    ...markerAppearance(kind, selected, unit),
    "data-testid": "racing-line-map-marker",
    "data-corner": corner,
    "data-kind": kind,
  };
  if (kind === "apex") return <circle cx={at.x} cy={at.y} r={s} {...common} />;
  return <polygon points={markerPoints(kind, at, s)} {...common} />;
}

interface CornerPositions {
  selected: boolean;
  dimmed: boolean;
  brake: XY | null;
  apex: XY | null;
  full: XY | null;
  lapBrake: XY | null;
  lapFull: XY | null;
}

function lapCornerFor(primaryLap: RacingLineMapOverlay["primaryLap"], index: number) {
  return primaryLap?.find((corner) => corner.index === index) ?? null;
}

function lapPointAt(line: GeneratedLine, projected: readonly XY[], distance: number | null | undefined) {
  return distance != null ? pointAtDistance(line, projected, distance) : null;
}

function cornerPositions(line: GeneratedLine, projected: readonly XY[], target: CornerTarget, primaryLap: RacingLineMapOverlay["primaryLap"], selectedCorner: number | null): CornerPositions {
  const selected = selectedCorner === target.index;
  const lap = lapCornerFor(primaryLap, target.index);
  return {
    selected,
    dimmed: selectedCorner != null && !selected,
    brake: pointAtDistance(line, projected, target.brakeAt),
    apex: pointAtDistance(line, projected, target.apexAt),
    full: pointAtDistance(line, projected, target.fullThrottleAt),
    lapBrake: lapPointAt(line, projected, lap?.brakeAt),
    lapFull: lapPointAt(line, projected, lap?.fullThrottleAt),
  };
}

function CornerLabel({ target, apex, selected, unit, cornerLabel, formatSpeed }: {
  target: CornerTarget;
  apex: XY;
  selected: boolean;
  unit: number;
  cornerLabel: RacingLineMapOverlay["cornerLabel"];
  formatSpeed: RacingLineMapOverlay["formatSpeed"];
}) {
  return (
    <text
      x={apex.x + 5 * unit}
      y={apex.y - 5 * unit}
      fontSize={(selected ? 9 : 7.5) * unit}
      fontWeight={selected ? 700 : 500}
      fill="var(--app-text)"
      stroke="var(--app-bg)"
      strokeWidth={2.2 * unit}
      paintOrder="stroke"
      data-testid="racing-line-map-label"
      data-corner={target.index}
    >
      {cornerLabel(target)} · {formatSpeed(target.apexSpeed)}
    </text>
  );
}

function TargetMarkers({ positions, target, unit, cornerLabel, formatSpeed }: {
  positions: CornerPositions;
  target: CornerTarget;
  unit: number;
  cornerLabel: RacingLineMapOverlay["cornerLabel"];
  formatSpeed: RacingLineMapOverlay["formatSpeed"];
}) {
  const { selected, lapBrake, lapFull, brake, full, apex } = positions;
  return (
    <>
      {lapBrake && <Marker kind="lap-brake" corner={target.index} at={lapBrake} unit={unit} selected={selected} />}
      {lapFull && <Marker kind="lap-full-throttle" corner={target.index} at={lapFull} unit={unit} selected={selected} />}
      {brake && <Marker kind="brake" corner={target.index} at={brake} unit={unit} selected={selected} />}
      {full && <Marker kind="full-throttle" corner={target.index} at={full} unit={unit} selected={selected} />}
      {apex && (
        <>
          <Marker kind="apex" corner={target.index} at={apex} unit={unit} selected={selected} />
          <CornerLabel target={target} apex={apex} selected={selected} unit={unit} cornerLabel={cornerLabel} formatSpeed={formatSpeed} />
        </>
      )}
    </>
  );
}

function selectTarget(event: React.MouseEvent, index: number, selectedCorner: number | null, onSelectCorner: RacingLineMapOverlay["onSelectCorner"]) {
  event.stopPropagation();
  onSelectCorner(selectedCorner === index ? null : index);
}

function CornerTargetGroup({ line, projected, target, overlay, selectedCorner, unit }: {
  line: GeneratedLine;
  projected: readonly XY[];
  target: CornerTarget;
  overlay: RacingLineMapOverlay;
  selectedCorner: number | null;
  unit: number;
}) {
  const positions = cornerPositions(line, projected, target, overlay.primaryLap, selectedCorner);
  return (
    <g
      data-corner={target.index}
      data-selected={positions.selected ? "true" : undefined}
      opacity={positions.dimmed ? 0.45 : 1}
      style={{ cursor: "pointer" }}
      onClick={(event) => selectTarget(event, target.index, selectedCorner, overlay.onSelectCorner)}
    >
      <TargetMarkers positions={positions} target={target} unit={unit} cornerLabel={overlay.cornerLabel} formatSpeed={overlay.formatSpeed} />
    </g>
  );
}

export function RacingLineMapLayer({
  overlay,
  projected,
  unit,
}: {
  overlay: RacingLineMapOverlay;
  projected: readonly XY[];
  unit: number;
}) {
  const { line, targets, selectedCorner } = overlay;
  const runs = phaseRuns(line, projected);
  return (
    <g data-testid="racing-line-map">
      {/* Thin phase-colored underlay: the primary lap's driven path is the figure, the suggested line sits beneath it. */}
      {runs.map((run, index) => (
        <polyline key={`${index}-${run.color}`} points={run.points} fill="none" stroke={run.color} strokeWidth={1.1 * unit} strokeOpacity={0.85} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {targets.map((target) => (
        <CornerTargetGroup key={target.index} line={line} projected={projected} target={target} overlay={overlay} selectedCorner={selectedCorner} unit={unit} />
      ))}
    </g>
  );
}

export function RacingLineLegend({ labels }: { labels: RacingLineMapLabels }) {
  const dot = (shape: "line" | "down" | "circle" | "up" | "bar", color: string) => {
    if (shape === "line") return <span className="inline-block h-1 w-3 rounded-sm" style={{ background: "linear-gradient(90deg, var(--status-danger), var(--status-warning), var(--status-success))" }} />;
    if (shape === "circle") return <span className="inline-block h-2 w-2 rounded-full" style={{ background: color }} />;
    if (shape === "bar") return <span className="inline-block h-1.5 w-3 rounded-sm" style={{ background: color }} />;
    const border = "4px solid transparent";
    return (
      <span
        className="inline-block"
        style={{
          borderLeft: border,
          borderRight: border,
          ...(shape === "down" ? { borderTop: `7px solid ${color}` } : { borderBottom: `7px solid ${color}` }),
        }}
      />
    );
  };
  return (
    <div className="pointer-events-none absolute top-5 left-2 z-10 flex max-w-[calc(100%-3.5rem)] flex-wrap gap-x-3 gap-y-0.5 rounded bg-app-bg/85 px-2 py-1 text-app-caption text-app-text-dim" data-testid="racing-line-map-legend">
      <span className="inline-flex items-center gap-1.5">{dot("bar", "var(--app-accent)")}{labels.yourLap}</span>
      <span className="inline-flex items-center gap-1.5">{dot("line", "")}{labels.suggestedLine}</span>
      <span className="inline-flex items-center gap-1.5">{dot("down", "var(--status-danger)")}{labels.brake}</span>
      <span className="inline-flex items-center gap-1.5">{dot("circle", "var(--status-warning)")}{labels.apex}</span>
      <span className="inline-flex items-center gap-1.5">{dot("up", "var(--status-success)")}{labels.fullThrottle}</span>
    </div>
  );
}
