import type { GeneratorLimit, GripEnvelope, GripEnvelopeBin, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import { type ReactNode, useId, useMemo, useSyncExternalStore } from "react";
import type { SpectateController, SpectateReading } from "@raceiq/lap-replay-contracts";
import type { ReplayMessages } from "@raceiq/lap-replay-contracts";
import type { ReplayUnits } from "../../contracts/host";
import { useMessages, useReplayHost } from "../host";
import { RacingLineError, RacingLineSkeleton, racingLineStatusText } from "./racing-line-status";

const G = 9.80665;
const WIDTH = 320;
const ROW_HEIGHT = 64;
const LABEL_HEIGHT = 16;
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
  limits?: readonly GeneratorLimit[];
  units: Pick<ReplayUnits, "speed" | "speedLabel">;
  m: ReplayMessages;
  controller?: SpectateController;
}

const noSubscribe = () => () => {};
const noSnapshot = () => null;

function carReading(reading: SpectateReading | null | undefined): { speed: number; g: Record<Series, number> } | null {
  const speed = reading?.values["motion.speed"];
  const lateral = reading?.values["motion.acceleration-x"];
  const longitudinal = reading?.values["motion.acceleration-z"];
  if (typeof speed !== "number" || typeof lateral !== "number" || typeof longitudinal !== "number") return null;
  return { speed, g: { lateral: Math.abs(lateral) / G, braking: Math.max(0, -longitudinal) / G, drive: Math.max(0, longitudinal) / G } };
}

type ReadyLine = Extract<PersonalRacingLine, { status: "ready" }>;

const CARD = "rounded-md border border-app-border bg-app-surface px-3 py-2";

function GeneratorSummary({ line, units, m, children }: { line: ReadyLine; units: Pick<ReplayUnits, "speed" | "speedLabel">; m: ReplayMessages; children?: ReactNode }) {
  const { generator } = line;
  const speed = (value: number) => String(Math.round(units.speed(value)));
  const g = (value: number) => (value / G).toFixed(2);
  const peak = (key: Series) => generator.limits.reduce<GeneratorLimit | undefined>((best, limit) => (!best || limit[key] > best[key] ? limit : best), undefined);
  const peaks = SERIES.flatMap((spec) => {
    const best = peak(spec.key);
    return best ? [{ spec, g: g(best[spec.key]), at: m.racing_line_profile_peak_speed({ speed: speed(best.speed), unit: units.speedLabel }) }] : [];
  });
  const stats: { key: string; label: string; value: string; wide?: boolean }[] = [
    { key: "top-speed", label: m.racing_line_profile_top_speed(), value: `${speed(line.envelope.topSpeed)} ${units.speedLabel}` },
    ...(line.envelope.lateralSlipKnee === undefined ? [] : [{ key: "slip-knee", label: m.racing_line_profile_slip_knee(), value: `${line.envelope.lateralSlipKnee}°` }]),
    { key: "margin", label: m.racing_line_profile_margin(), value: m.racing_line_profile_metres({ value: String(generator.margin) }) },
    { key: "spacing", label: m.racing_line_profile_spacing(), value: m.racing_line_profile_metres({ value: String(generator.spacing) }) },
    { key: "laps", label: m.racing_line_profile_laps(), value: String(line.basis.lapIds.length) },
    { key: "frames", label: m.racing_line_profile_frames(), value: m.racing_line_profile_frames_value({ used: generator.frames.used.toLocaleString(), offTrack: generator.frames.offTrack.toLocaleString() }), wide: true },
  ];
  return (
    <section data-testid="racing-line-generator" className="flex flex-col gap-2 text-xs">
      <h3 className="px-1 text-[11px] font-medium uppercase tracking-wide text-app-text-muted">{m.racing_line_profile_title()}</h3>
      <dl className="grid grid-cols-3 gap-2">
        {peaks.map(({ spec, g: value, at }) => (
          <div key={spec.key} data-generator-value={spec.key} className={`${CARD} flex min-w-0 flex-col gap-0.5`}>
            <dt className="flex items-center gap-1.5 truncate text-app-text-muted">
              <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full bg-current ${spec.colorClass}`} />
              {spec.label(m)}
            </dt>
            <dd className="flex flex-col tabular-nums">
              <span className="text-lg font-semibold leading-tight">{value}<span className="ml-0.5 text-xs font-normal text-app-text-muted">g</span></span>
              <span className="truncate text-[11px] text-app-text-muted">{at}</span>
            </dd>
          </div>
        ))}
      </dl>
      {children}
      <dl className={`${CARD} grid grid-cols-2 gap-x-4 gap-y-2`}>
        {stats.map((stat) => (
          <div key={stat.key} data-generator-value={stat.key} className={`flex min-w-0 flex-col ${stat.wide ? "col-span-2" : ""}`}>
            <dt className="truncate text-[11px] text-app-text-muted">{stat.label}</dt>
            <dd className="font-medium tabular-nums">{stat.value}</dd>
          </div>
        ))}
      </dl>
      <details className={CARD}>
        <summary className="cursor-pointer select-none text-app-text-muted hover:text-app-text">{m.racing_line_profile_limits_table()}</summary>
        <table data-testid="racing-line-generator-limits" className="mt-2 w-full tabular-nums">
          <thead>
            <tr className="text-[11px] text-app-text-muted">
              <th scope="col" className="px-1 py-1 text-left font-normal">{m.racing_line_grip_axis_speed({ unit: units.speedLabel })}</th>
              {SERIES.map((spec) => (
                <th key={spec.key} scope="col" className="px-1 py-1 text-right font-normal">{spec.label(m)} (g)</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {generator.limits.map((limit) => (
              <tr key={limit.speed} className="border-t border-app-border">
                <td className="px-1 py-1">{speed(limit.speed)}</td>
                {SERIES.map((spec) => (
                  <td key={spec.key} className="px-1 py-1 text-right">{g(limit[spec.key])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

function EnvelopeChart({ envelope, limits, units, m, controller }: ChartProps) {
  const snapshot = useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.getSnapshot ?? noSnapshot, controller?.getSnapshot ?? noSnapshot);
  const car = carReading(snapshot?.a);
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
    for (const limit of limits ?? []) peak = Math.max(peak, limit.lateral / G, limit.braking / G, limit.drive / G);
    return { rows: built, saturated: saturatedCount, demonstrated: demonstratedCount, maxSpeed: Math.max(envelope.topSpeed, ...envelope.bins.map((b) => b.speed + envelope.binWidth)), maxG: Math.max(peak, 0.5) };
  }, [envelope, limits]);

  const plotWidth = WIDTH - PAD_LEFT - 4;
  const x = (speed: number) => PAD_LEFT + (speed / maxSpeed) * plotWidth;
  const barWidth = Math.max(1, (envelope.binWidth / maxSpeed) * plotWidth - 1);
  const height = rows.length * ROW_HEIGHT + PAD_BOTTOM;
  const carX = car ? x(Math.min(car.speed, maxSpeed)) : 0;

  return (
    <div data-testid="grip-envelope" data-saturated-bins={saturated} data-demonstrated-bins={demonstrated} className={`${CARD} flex flex-col gap-2`}>
      {car && (
        <div data-car-cursor={Math.round(units.speed(car.speed))} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11px] tabular-nums text-app-text-muted">
          <span className="text-xs font-semibold text-app-text">{Math.round(units.speed(car.speed))} {units.speedLabel}</span>
          {SERIES.map((spec) => (
            <span key={spec.key} data-car-cursor-series={spec.key} className="flex items-center gap-1">
              <span aria-hidden className={`inline-block size-1.5 rounded-full bg-current ${spec.colorClass}`} />
              {spec.label(m)}
              <span className="font-medium text-app-text">{car.g[spec.key].toFixed(2)}</span>
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${WIDTH} ${height}`} className="w-full" role="img" aria-label={m.racing_line_grip_summary({ saturated, demonstrated, peak: maxG.toFixed(1) })}>
        <defs>
          <pattern id={patternId} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" stroke="currentColor" strokeWidth="1.5" />
          </pattern>
        </defs>
        {car && <line data-car-cursor-line x1={carX} x2={carX} y1={LABEL_HEIGHT - 2} y2={rows.length * ROW_HEIGHT} stroke="currentColor" strokeOpacity="0.7" className="text-app-text" />}
        {rows.map(({ spec, bars }, rowIndex) => {
          const top = rowIndex * ROW_HEIGHT + LABEL_HEIGHT;
          const plotHeight = ROW_HEIGHT - LABEL_HEIGHT - 6;
          return (
            <g key={spec.key} className={spec.colorClass} data-series={spec.key}>
              <line x1={PAD_LEFT} x2={WIDTH - 4} y1={top + plotHeight} y2={top + plotHeight} stroke="currentColor" strokeOpacity="0.3" />
              <line x1={PAD_LEFT} x2={WIDTH - 4} y1={top} y2={top} stroke="currentColor" strokeOpacity="0.12" strokeDasharray="2 3" />
              <text x={PAD_LEFT - 4} y={top + 4} textAnchor="end" className="fill-app-text-muted text-[9px]">
                {maxG.toFixed(1)}
              </text>
              <text x={PAD_LEFT} y={top - 5} className="fill-current text-[10px] font-medium">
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
              {limits && limits.length > 1 && (
                <polyline
                  data-limit-series={spec.key}
                  points={limits.map((limit) => `${x(limit.speed) + barWidth / 2},${top + plotHeight - (limit[spec.key] / G / maxG) * plotHeight}`).join(" ")}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  className="text-app-text"
                />
              )}
              {car && car.g[spec.key] > 0 && (
                <circle cx={carX} cy={top + plotHeight - (Math.min(car.g[spec.key], maxG) / maxG) * plotHeight} r="3.5" strokeWidth="1.5" className="fill-app-text stroke-app-surface" />
              )}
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
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-app-border pt-2 text-[11px] text-app-text-muted">
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-block size-2.5 rounded-sm bg-current" />
          {m.racing_line_grip_at_limit()}
        </span>
        <span className="flex items-center gap-1.5 whitespace-nowrap">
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
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-block size-2.5 rounded-sm bg-current opacity-45" />
          {m.racing_line_grip_drive_legend()}
        </span>
        {limits && (
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block h-0.5 w-3 bg-current text-app-text" />
            {m.racing_line_grip_limit_legend()}
          </span>
        )}
      </div>
    </div>
  );
}

export function GripEnvelopePanel({ gameId, trackId, carId, controller }: { gameId: GameId; trackId: string | undefined; carId: string | undefined; controller?: SpectateController }) {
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
        {line.envelope && <EnvelopeChart envelope={line.envelope} units={units} m={m} controller={controller} />}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 pt-1">
      <GeneratorSummary line={line} units={units} m={m}>
        <EnvelopeChart envelope={line.envelope} limits={line.generator.limits} units={units} m={m} controller={controller} />
      </GeneratorSummary>
    </div>
  );
}
