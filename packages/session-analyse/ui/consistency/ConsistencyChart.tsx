import type { CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { GameId } from "@raceiq/shared/games/ids";
import { type PointerEvent, type ReactNode, useId, useMemo, useState } from "react";
import { CornerTicks } from "../time-loss/LossCharts";
import { chartX, PLOT_L } from "../time-loss/loss-chart-plot";
import { useBoxSize } from "../time-loss/loss-parts";
import { CHART_H, drawnPoints, endLabels, gapScale, PLOT_TOP, plotBottom, plotLine, speedScale } from "./chart-plot";
import type { Against, LapGap } from "./gap-model";
import { gapText, referenceName } from "./gap-text";
import type { SessionTrace } from "./session-traces";

const AXIS = { x: PLOT_L - 6, textAnchor: "end" as const, fontSize: 12, fill: "var(--app-text-dim)" };
const GAP_LINE = "color-mix(in srgb, var(--delta-focus) 50%, transparent)";

interface LinesProps { laps: readonly LapGap[]; points: readonly number[]; width: number; height: number }

function GapLines({ laps, points, width, height }: LinesProps) {
  const { scale, lines, labels } = useMemo(() => {
    const scale = gapScale(points, laps.map(({ loss }) => loss.deltaS), height);
    return {
      scale,
      lines: laps.map(({ trace, loss }) => ({ id: trace.lapId, lapNumber: trace.lapNumber, d: plotLine(points, loss.deltaS.length, width, (i) => scale.y(loss.deltaS[i]!)) })),
      labels: endLabels(laps.map(({ loss }) => scale.y(loss.deltaS.at(-1)!))),
    };
  }, [laps, points, width, height]);
  return (
    <>
      <text {...AXIS} y={scale.y(scale.high) + 4}>{gapText(scale.high)}</text>
      <text {...AXIS} y={scale.y(0) + 4}>0</text>
      <line x1={PLOT_L} x2={width - 6} y1={scale.y(0)} y2={scale.y(0)} stroke="var(--app-accent)" strokeOpacity={0.6} strokeDasharray="4 3" />
      {lines.map(({ id, d }) => <path key={id} data-testid="gap-line" d={d} fill="none" stroke={GAP_LINE} strokeWidth={1.5} />)}
      {lines.map(({ id, lapNumber }, index) => labels[index] != null && (
        <text key={id} x={width - 8} y={labels[index]} textAnchor="end" fontSize={12} fill="var(--app-text-dim)" paintOrder="stroke" stroke="var(--app-card)" strokeWidth={4}>{m.analyse_lap_number({ lap: lapNumber })}</text>
      ))}
    </>
  );
}

function SpeedLines({ laps, points, width, height, reference, toUnit }: LinesProps & { reference: SessionTrace; toUnit: (mps: number) => number }) {
  const id = useId();
  const { scale, own, target } = useMemo(() => {
    const scale = speedScale(points, [reference.speedMps, ...laps.map(({ trace }) => trace.speedMps)], toUnit, height);
    const line = ({ speedMps }: SessionTrace, drawn = points) => plotLine(drawn, speedMps.length, width, (i) => scale.y(toUnit(speedMps[i]!)));
    return { scale, own: laps.map(({ trace }) => ({ id: trace.lapId, d: line(trace) })), target: { d: line(reference), back: line(reference, points.toReversed()) } };
  }, [laps, points, width, height, reference, toUnit]);
  const single = own.length === 1 ? own[0]!.d : null;
  const area = single && `${single}L${target.back.slice(1)}Z`;
  return (
    <>
      <text {...AXIS} y={PLOT_TOP + 4}>{scale.high}</text>
      <text {...AXIS} y={plotBottom(height) + 2}>{scale.low}</text>
      {single && area && (
        <>
          <clipPath id={`${id}-slow`}><path d={`${single}L${width - 6} 0L${PLOT_L} 0Z`} /></clipPath>
          <clipPath id={`${id}-fast`}><path d={`${single}L${width - 6} ${height}L${PLOT_L} ${height}Z`} /></clipPath>
          <path data-testid="speed-loss" d={area} fill="var(--status-danger)" opacity={0.55} clipPath={`url(#${id}-slow)`} />
          <path data-testid="speed-gain" d={area} fill="var(--status-success)" opacity={0.45} clipPath={`url(#${id}-fast)`} />
        </>
      )}
      <path d={target.d} fill="none" stroke="var(--app-text-muted)" strokeDasharray="4 3" />
      {own.map((line) => <path key={line.id} data-testid="speed-line" d={line.d} fill="none" stroke="var(--app-text)" strokeWidth={single ? 1.8 : 1.1} />)}
    </>
  );
}

function SelectedBand({ corner, height, xOf }: { corner: CornerLoss; height: number; xOf: (i: number) => number }) {
  return <rect data-testid="selected-corner" x={xOf(corner.startIdx)} width={xOf(corner.endIdx) - xOf(corner.startIdx)} y={10} height={height - 34} fill="var(--app-surface-hover)" opacity={0.6} />;
}

/** The chosen laps over the whole lap, by time gap or by speed. */
export function ConsistencyChart({ gameId, against, laps, reference, corner, note, cursor, onCursor }: {
  gameId: GameId;
  against: Against;
  laps: readonly LapGap[];
  reference: SessionTrace;
  corner: CornerLoss | undefined;
  note: ReactNode;
  cursor: number | null;
  onCursor: (index: number | null) => void;
}) {
  const [shown, setShown] = useState<"gap" | "speed">("gap");
  const { speed } = useUnits(gameId);
  const [{ width, height }, svgRef] = useBoxSize({ width: 700, height: CHART_H });
  const length = reference.speedMps.length;
  const points = useMemo(() => drawnPoints(length, width), [length, width]);
  const xOf = (i: number) => chartX(i, 0, length - 1, width);
  const title = shown === "gap" ? m.consistency_time_gap() : m.label_speed();
  const moveCursor = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const index = Math.round(((event.clientX - box.left - PLOT_L) / (box.width - PLOT_L - 6)) * (length - 1));
    onCursor(index >= 0 && index < length ? index : null);
  };
  return (
    <div className="flex min-w-0 flex-col @5xl/workspace:flex-1">
      <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-2">
        <h2 className="text-app-heading font-semibold text-app-text">{title}</h2>
        <div className="mr-auto">{note}</div>
        <ToggleGroup03 variant="pills" ariaLabel={m.consistency_chart()} value={shown} onValueChange={(value) => setShown(value as typeof shown)}
          options={[{ value: "gap", label: m.consistency_time_gap() }, { value: "speed", label: m.label_speed() }]} />
        <span className="flex items-center gap-2 text-app-detail text-app-text-secondary">
          <span aria-hidden="true" className="w-5 border-t-2 border-dashed" style={{ borderColor: shown === "gap" ? "var(--app-accent)" : "var(--app-text-muted)" }} />
          {referenceName(against)}
        </span>
      </div>
      <div className="relative h-[262px] @5xl/workspace:h-auto @5xl/workspace:min-h-32 @5xl/workspace:flex-1">
        <svg ref={svgRef} role="img" aria-label={`${title}, ${referenceName(against)}`} data-testid="consistency-chart" viewBox={`0 0 ${width} ${height}`} className="absolute inset-0 block h-full w-full font-mono" onPointerMove={moveCursor} onPointerLeave={() => onCursor(null)}>
          {corner && <SelectedBand corner={corner} height={height} xOf={xOf} />}
          {shown === "gap" ? <GapLines laps={laps} points={points} width={width} height={height} /> : <SpeedLines laps={laps} points={points} width={width} height={height} reference={reference} toUnit={speed} />}
          <CornerTicks y={height - 3} corners={laps[0]!.loss.corners} xOf={xOf} />
          {cursor != null && <line x1={xOf(cursor)} x2={xOf(cursor)} y1={10} y2={height - 24} stroke="var(--app-text-muted)" />}
        </svg>
      </div>
    </div>
  );
}
