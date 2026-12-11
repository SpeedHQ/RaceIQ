import type { GripEnvelope, GripEnvelopeBin } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import { useId, useMemo } from "react";
import type { ReplayMessages } from "../../contracts/messages";
import type { ReplayUnits } from "../../contracts/host";
import { useMessages, useReplayHost } from "../host";
import { RacingLineError, RacingLineSkeleton, racingLineStatusText } from "./racing-line-status";

const G = 9.80665;
const WIDTH = 320;
const ROW_HEIGHT = 56;
const PAD_LEFT = 30;
const PAD_BOTTOM = 18;

type Series = "lateral" | "braking" | "drive";

interface SeriesSpec {
  key: Series;
  label: (m: ReplayMessages) => string;
  colorClass: string;
  value: (bin: GripEnvelopeBin) => number | undefined;
  source: (bin: GripEnvelopeBin) => "saturated" | "demonstrated" | "power-limited";
}

const SERIES: SeriesSpec[] = [
  { key: "lateral", label: (m) => m.racing_line_grip_lateral(), colorClass: "text-status-info", value: (b) => b.lateral, source: (b) => b.lateralSource ?? "demonstrated" },
  { key: "braking", label: (m) => m.racing_line_grip_braking(), colorClass: "text-status-warning", value: (b) => b.braking, source: (b) => b.brakingSource ?? "demonstrated" },
  { key: "drive", label: (m) => m.racing_line_grip_drive(), colorClass: "text-status-success", value: (b) => b.drive, source: () => "power-limited" },
];

function hintFor(m: ReplayMessages, reason: string): string | null {
  switch (reason) {
    case "no-saturated-lateral":
      return m.racing_line_hint_no_saturated_lateral();
    case "no-saturated-braking":
      return m.racing_line_hint_no_saturated_braking();
    case "no-drive":
      return m.racing_line_hint_no_drive();
    case "too-few-laps":
      return m.racing_line_hint_too_few_laps();
    default:
      return null;
  }
}

interface ChartProps {
  envelope: GripEnvelope;
  units: Pick<ReplayUnits, "speed" | "speedLabel">;
  m: ReplayMessages;
}

function EnvelopeChart({ envelope, units, m }: ChartProps) {
  const patternId = useId();
  const { rows, saturated, demonstrated, maxSpeed, maxG } = useMemo(() => {
    let saturatedCount = 0;
    let demonstratedCount = 0;
    let peak = 0;
    const built = SERIES.map((spec) => {
      const bars = envelope.bins.flatMap((bin) => {
        const raw = spec.value(bin);
        if (raw === undefined) return [];
        const source = spec.source(bin);
        if (source === "saturated") saturatedCount += 1;
        else if (source === "demonstrated") demonstratedCount += 1;
        const g = Math.abs(raw) / G;
        peak = Math.max(peak, g);
        return [{ speed: bin.speed, g, source }];
      });
      return { spec, bars };
    });
    return { rows: built, saturated: saturatedCount, demonstrated: demonstratedCount, maxSpeed: Math.max(envelope.topSpeed, ...envelope.bins.map((b) => b.speed + envelope.binWidth)), maxG: Math.max(peak, 0.5) };
  }, [envelope]);

  const plotWidth = WIDTH - PAD_LEFT - 4;
  const x = (speed: number) => PAD_LEFT + (speed / maxSpeed) * plotWidth;
  const barWidth = Math.max(1, (envelope.binWidth / maxSpeed) * plotWidth - 1);
  const height = rows.length * ROW_HEIGHT + PAD_BOTTOM;

  return (
    <div data-testid="grip-envelope" data-saturated-bins={saturated} data-demonstrated-bins={demonstrated} className="flex flex-col gap-1">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} className="w-full" role="img" aria-label={m.racing_line_grip_summary({ saturated, demonstrated, peak: maxG.toFixed(1) })}>
        <defs>
          <pattern id={patternId} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" stroke="currentColor" strokeWidth="1.5" />
          </pattern>
        </defs>
        {rows.map(({ spec, bars }, rowIndex) => {
          const top = rowIndex * ROW_HEIGHT + 4;
          const plotHeight = ROW_HEIGHT - 10;
          return (
            <g key={spec.key} className={spec.colorClass} data-series={spec.key}>
              <line x1={PAD_LEFT} x2={WIDTH - 4} y1={top + plotHeight} y2={top + plotHeight} stroke="currentColor" strokeOpacity="0.3" />
              <text x={PAD_LEFT - 3} y={top + 10} textAnchor="end" className="fill-app-text-muted text-[10px]">
                {maxG.toFixed(1)}
              </text>
              <text x={PAD_LEFT + 2} y={top + 10} className="fill-current text-[10px]">
                {spec.label(m)} (g)
              </text>
              {bars.map((bar) => {
                const h = (bar.g / maxG) * plotHeight;
                const common = { x: x(bar.speed), y: top + plotHeight - h, width: barWidth, height: h };
                return (
                  <rect
                    key={bar.speed}
                    {...common}
                    data-source={bar.source}
                    fill={bar.source === "demonstrated" ? `url(#${patternId})` : "currentColor"}
                    fillOpacity={bar.source === "power-limited" ? 0.45 : undefined}
                    stroke={bar.source === "saturated" ? undefined : "currentColor"}
                    strokeOpacity="0.5"
                  />
                );
              })}
            </g>
          );
        })}
        {[0, 0.5, 1].map((fraction) => (
          <text key={fraction} x={PAD_LEFT + fraction * plotWidth} y={height - 4} textAnchor={fraction === 0 ? "start" : fraction === 1 ? "end" : "middle"} className="fill-app-text-muted text-[10px]">
            {Math.round(units.speed(fraction * maxSpeed))}
            {fraction === 1 ? ` ${units.speedLabel}` : ""}
          </text>
        ))}
      </svg>
      <div className="flex items-center gap-4 px-1 text-xs text-app-text-muted">
        <span className="flex items-center gap-1">
          <span className="inline-block size-2.5 bg-current" />
          {m.racing_line_grip_at_limit()}
        </span>
        <span className="flex items-center gap-1">
          <svg width="10" height="10" aria-hidden="true">
            <defs>
              <pattern id={`${patternId}-legend`} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="4" stroke="currentColor" strokeWidth="1.5" />
              </pattern>
            </defs>
            <rect width="10" height="10" fill={`url(#${patternId}-legend)`} stroke="currentColor" strokeOpacity="0.5" />
          </svg>
          {m.racing_line_grip_not_at_limit()}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block size-2.5 bg-current opacity-45" />
          {m.racing_line_grip_drive_legend()}
        </span>
      </div>
    </div>
  );
}

export function GripEnvelopePanel({ gameId, trackId, carId }: { gameId: GameId; trackId: string | undefined; carId: string | undefined }) {
  const m = useMessages();
  const host = useReplayHost();
  const units = host.useUnits(gameId);
  const personal = host.usePersonalRacingLine(gameId, trackId, carId);
  const line = personal.data;
  if (personal.isError && !line) return <RacingLineError message={m.racing_line_error()} />;
  if (!line || line.status === "computing") return <RacingLineSkeleton label={m.racing_line_status_computing()} testId="grip-envelope-computing" />;
  if (line.status === "unavailable") {
    return (
      <p data-testid="grip-envelope-status" data-status="unavailable" className="p-2 text-xs text-app-text-muted">
        {racingLineStatusText(m, line)}
      </p>
    );
  }
  if (line.status === "insufficient-data") {
    return (
      <div className="flex flex-col gap-2 p-2">
        <p data-testid="grip-envelope-status" data-status="insufficient-data" className="text-xs text-status-warning">
          {hintFor(m, line.reason) ?? racingLineStatusText(m, line)}
        </p>
        {line.envelope && <EnvelopeChart envelope={line.envelope} units={units} m={m} />}
      </div>
    );
  }
  return (
    <div className="p-2">
      <EnvelopeChart envelope={line.envelope} units={units} m={m} />
    </div>
  );
}
