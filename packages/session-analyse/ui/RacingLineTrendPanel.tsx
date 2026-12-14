import { useEffect, useMemo, useRef } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { CornerTarget, LapCornerComparison, LapRacingLineComparison, PersonalRacingLine } from "../contracts/racing-line";
import type { SessionAnalyseMessages } from "../contracts/messages";
import type { SessionAnalyseHost } from "../contracts/ui";
import { useSessionAnalyseHost } from "./host";

type Tone = "loss" | "gain" | "neutral";
type NonReady = Exclude<PersonalRacingLine, { status: "ready" }> | Exclude<LapRacingLineComparison, { status: "ready" }>;
interface Units {
  temp: (celsius: number) => number;
  tempLabel: string;
  temperatureUnit: "C" | "F";
  speed: (metresPerSecond: number) => number;
  speedLabel: string;
}
type Messages = SessionAnalyseMessages;
type Host = SessionAnalyseHost;

interface RacingLineTrendLap { id: number; lapNumber: number }

const TONE_CLASS: Record<Tone, string> = {
  loss: "bg-status-warning/10 text-status-warning",
  gain: "bg-status-success/10 text-status-success",
  neutral: "text-app-text-muted",
};

const SUMMARY_GRID = "grid grid-cols-[4.5rem_repeat(3,minmax(0,1fr))] items-center gap-x-3 tabular-nums";
const ROW_GRID = "grid grid-cols-[4.5rem_repeat(4,minmax(0,1fr))] items-center gap-x-2 tabular-nums";

function lossTone(value: number | null, lossWhenNegative: boolean): Tone {
  if (value === null || value === 0) return "neutral";
  return value < 0 === lossWhenNegative ? "loss" : "gain";
}

function statusText(m: SessionAnalyseMessages, state: NonReady): string {
  if (state.status === "computing") return m.racing_line_status_computing();
  if (state.status === "unavailable") {
    switch (state.reason) {
      case "unsupported-game":
        return m.racing_line_status_unsupported_game();
      case "no-track-boundaries":
        return m.racing_line_status_no_track_boundaries();
      case "coordinate-mismatch":
        return m.racing_line_status_coordinate_mismatch();
    }
  }
  if (state.status === "insufficient-data" && state.reason === "too-few-laps") return m.racing_line_status_too_few_laps();
  return m.racing_line_status_insufficient_data();
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;

function Sparkline({ label, values, target }: { label: string; values: (number | null)[]; target: number }) {
  const width = 120;
  const height = 28;
  const pad = 3;
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) return <span className="text-app-text-muted">—</span>;
  const min = Math.min(target, ...present);
  const max = Math.max(target, ...present);
  const span = max - min || 1;
  const x = (index: number) => (values.length === 1 ? width / 2 : pad + (index * (width - pad * 2)) / (values.length - 1));
  const y = (value: number) => height - pad - ((value - min) / span) * (height - pad * 2);
  const segments: string[] = [];
  let run: string[] = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (run.length > 1) segments.push(run.join(" "));
      run = [];
      return;
    }
    run.push(`${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  });
  if (run.length > 1) segments.push(run.join(" "));
  return (
    <svg data-testid="racing-line-trend-sparkline" role="img" aria-label={label} viewBox={`0 0 ${width} ${height}`} className="h-7 w-full max-w-28 text-app-accent">
      <line x1={pad} x2={width - pad} y1={y(target)} y2={y(target)} stroke="currentColor" strokeOpacity={0.55} strokeDasharray="3 3" className="text-app-text-muted" />
      {segments.map((points) => <polyline key={points} points={points} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />)}
      {values.map((value, index) => (value === null ? null : <circle key={index} cx={x(index)} cy={y(value)} r={2} fill="currentColor" />))}
    </svg>
  );
}

function Missing({ hint }: { hint: string }) {
  return <span className="cursor-help text-app-text-muted" title={hint} aria-label={hint}>—</span>;
}

function MetricCell({ value, delta, tone, missingHint }: { value: string | null; delta: string | null; tone: Tone; missingHint: string }) {
  return (
    <span className="flex flex-col items-end leading-tight">
      <span className="font-medium text-app-text">{value ?? <Missing hint={missingHint} />}</span>
      {delta != null
        ? <span className={`mt-0.5 inline-block min-w-9 rounded px-1 text-app-caption ${TONE_CLASS[tone]}`}>{delta}</span>
        : <span className="mt-0.5 text-app-caption text-app-text-dim">—</span>}
    </span>
  );
}

export const racingLineCornerLabel = (target: CornerTarget, segmentLabel?: (segmentKey: string) => string | null) =>
  (target.segmentKey ? segmentLabel?.(target.segmentKey) : null) ?? `T${target.index}`;

const speedText = (units: Units, value: number | null) => (value === null ? null : String(Math.round(units.speed(value))));
const speedDeltaText = (units: Units, value: number | null) => (value === null ? null : signed(Math.round(units.speed(value))));
const distanceText = (value: number | null) => (value === null ? null : String(Math.round(value)));
const distanceDeltaText = (value: number | null) => (value === null ? null : signed(Math.round(value)));
const secondsText = (value: number | null) => (value === null ? null : signed(Math.round(value * 100) / 100));

const cornerFor = (result: LapRacingLineComparison | undefined, index: number): LapCornerComparison | undefined =>
  result?.status === "ready" ? result.corners.find((corner) => corner.index === index) : undefined;

const rowNote = (m: Messages, result: LapRacingLineComparison | undefined) =>
  result === undefined || result.status === "computing" ? m.racing_line_status_computing() : result.status === "ready" ? null : statusText(m, result);

function TrendLapLabel({ lap, m, primaryLapId }: { lap: RacingLineTrendLap; m: Messages; primaryLapId: number }) {
  return (
    <span className="flex items-center gap-1 font-medium">
      {m.racing_line_trend_lap({ lap: lap.lapNumber })}
      {lap.id === primaryLapId && <span className="text-app-accent" title={m.review_primary()} aria-label={m.review_primary()}>●</span>}
    </span>
  );
}

function SummaryRow({ lap, result, m, primaryLapId }: { lap: RacingLineTrendLap; result: LapRacingLineComparison | undefined; m: Messages; primaryLapId: number }) {
  const note = rowNote(m, result);
  return (
    <div data-lap-id={lap.id} className={`${SUMMARY_GRID} border-t border-app-border/50 px-2 py-1.5`}>
      <TrendLapLabel lap={lap} m={m} primaryLapId={primaryLapId} />
      {result?.status === "ready" ? (
        <>
          <span className="text-right font-mono">{result.offset.median.toFixed(2)}</span>
          <span className="text-right font-mono">{result.offset.p95.toFixed(2)}</span>
          <span className="text-right font-mono">{result.excursions.length}</span>
        </>
      ) : <span className="col-span-3 text-app-text-muted">{note}</span>}
    </div>
  );
}

function SummarySection({ orderedLaps, results, m, primaryLapId }: { orderedLaps: readonly RacingLineTrendLap[]; results: readonly (LapRacingLineComparison | undefined)[]; m: Messages; primaryLapId: number }) {
  return (
    <section className="rounded-md border border-app-border bg-app-surface p-3">
      <h3 className="text-sm font-semibold">{m.racing_line_trend_summary_title()}</h3>
      <p className="mt-0.5 text-app-caption leading-snug text-app-text-muted">{m.racing_line_summary_hint()}</p>
      <div className="mt-2 overflow-hidden rounded border border-app-border/70">
        <div aria-hidden className={`${SUMMARY_GRID} bg-app-bg/40 px-2 py-1.5 text-app-caption uppercase tracking-wide text-app-text-muted`}>
          <span>{m.review_lap()}</span>
          <span className="text-right">{m.racing_line_trend_offset_median()}</span>
          <span className="text-right">{m.racing_line_trend_offset_p95()}</span>
          <span className="text-right">{m.racing_line_trend_excursions()}</span>
        </div>
        {orderedLaps.map((lap, index) => (
          <SummaryRow key={lap.id} lap={lap} result={results[index]} m={m} primaryLapId={primaryLapId} />
        ))}
      </div>
    </section>
  );
}

function CornerLapRow({ lap, result, corner, m, primaryLapId, units, Badge }: {
  lap: RacingLineTrendLap;
  result: LapRacingLineComparison | undefined;
  corner: LapCornerComparison | undefined;
  m: Messages;
  primaryLapId: number;
  units: Units;
  Badge: Host["Badge"];
}) {
  const note = rowNote(m, result);
  return (
    <div data-testid="racing-line-trend-lap-row" data-lap-id={lap.id} className={`${ROW_GRID} rounded py-1.5 ${lap.id === primaryLapId ? "bg-app-accent/5 px-1" : ""}`}>
      <span className="flex min-w-0 flex-col gap-0.5 font-medium">
        <TrendLapLabel lap={lap} m={m} primaryLapId={primaryLapId} />
        {corner && corner.wheelsOut > 0 && (
          <Badge variant="warning" size="compact" className="w-fit" title={m.racing_line_wheels_off_hint()}>{m.racing_line_wheels_off()}</Badge>
        )}
      </span>
      {corner ? (
        <>
          <MetricCell value={distanceText(corner.brakeAt)} delta={distanceDeltaText(corner.brakeDelta)} tone={lossTone(corner.brakeDelta, true)} missingHint={m.racing_line_no_brake()} />
          <MetricCell value={speedText(units, corner.apexSpeed)} delta={speedDeltaText(units, corner.apexSpeedDelta)} tone={lossTone(corner.apexSpeedDelta, true)} missingHint={m.racing_line_no_apex_data()} />
          <MetricCell value={distanceText(corner.fullThrottleAt)} delta={distanceDeltaText(corner.fullThrottleDelta)} tone={lossTone(corner.fullThrottleDelta, false)} missingHint={m.racing_line_no_full_throttle()} />
          <span className="flex justify-end">
            <span className={`inline-block min-w-9 rounded px-1 text-right ${TONE_CLASS[lossTone(corner.timeDelta, false)]}`}>{secondsText(corner.timeDelta) ?? "—"}</span>
          </span>
        </>
      ) : <span className="col-span-4 text-app-text-muted">{note ?? "—"}</span>}
    </div>
  );
}

function CornerSparklines({ target, comparisons, m }: { target: CornerTarget; comparisons: readonly (LapCornerComparison | undefined)[]; m: Messages }) {
  return (
    <div className={`${ROW_GRID} mt-1 border-t border-app-border/60 pt-1.5`}>
      <span className="text-app-text-muted">{m.racing_line_trend_over_laps()}</span>
      <Sparkline label={m.racing_line_col_brake()} values={comparisons.map((corner) => corner?.brakeAt ?? null)} target={target.brakeAt} />
      <Sparkline label={m.racing_line_col_min_speed()} values={comparisons.map((corner) => corner?.apexSpeed ?? null)} target={target.apexSpeed} />
      <Sparkline label={m.racing_line_col_full_throttle()} values={comparisons.map((corner) => corner?.fullThrottleAt ?? null)} target={target.fullThrottleAt} />
      <span />
    </div>
  );
}

function CornerItem({ target, orderedLaps, results, primaryLapId, selectedCorner, onSelectCorner, m, units, Badge, segmentLabel }: {
  target: CornerTarget;
  orderedLaps: readonly RacingLineTrendLap[];
  results: readonly (LapRacingLineComparison | undefined)[];
  primaryLapId: number;
  selectedCorner: number | null;
  onSelectCorner: (index: number | null) => void;
  m: Messages;
  units: Units;
  Badge: Host["Badge"];
  segmentLabel?: (segmentKey: string) => string | null;
}) {
  const comparisons = orderedLaps.map((_, index) => cornerFor(results[index], target.index));
  const selected = selectedCorner === target.index;
  const label = racingLineCornerLabel(target, segmentLabel);
  return (
    <li data-testid="racing-line-trend-corner" data-corner={target.index} data-selected={selected ? "true" : undefined} className={`overflow-hidden rounded-md border bg-app-surface ${selected ? "border-app-accent" : "border-app-border"}`}>
      <button
        type="button"
        data-testid="racing-line-trend-corner-header"
        aria-pressed={selected}
        aria-label={m.racing_line_select_corner({ corner: label })}
        onClick={() => onSelectCorner(selected ? null : target.index)}
        className={`flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left hover:bg-app-surface-alt/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent ${selected ? "bg-app-accent/5" : ""}`}
      >
        <span className="text-sm font-semibold">{label}</span>
        <span className="truncate text-app-caption text-app-text-muted">{m.racing_line_map_suggested_line()} · {speedText(units, target.apexSpeed)} {units.speedLabel}</span>
        <span className={`ml-auto shrink-0 text-app-caption ${selected ? "text-app-accent" : "text-app-text-dim"}`}>
          {selected ? m.racing_line_shown_on_map() : m.racing_line_focus_on_map()}
        </span>
      </button>
      <div className="px-3 pb-2.5">
        <div data-testid="racing-line-trend-target" className={`${ROW_GRID} border-y border-app-border/60 py-1.5 text-app-text-muted`}>
          <span className="truncate">{m.racing_line_target()}</span>
          <span className="text-right font-mono">{distanceText(target.brakeAt)}</span>
          <span className="text-right font-mono">{speedText(units, target.apexSpeed)}</span>
          <span className="text-right font-mono">{distanceText(target.fullThrottleAt)}</span>
          <span />
        </div>
        {orderedLaps.map((lap, index) => (
          <CornerLapRow key={lap.id} lap={lap} result={results[index]} corner={comparisons[index]} m={m} primaryLapId={primaryLapId} units={units} Badge={Badge} />
        ))}
        <CornerSparklines target={target} comparisons={comparisons} m={m} />
      </div>
    </li>
  );
}

function CornerSection({ line, orderedLaps, results, primaryLapId, selectedCorner, onSelectCorner, m, units, Badge, segmentLabel, listRef }: {
  line: Extract<PersonalRacingLine, { status: "ready" }>;
  orderedLaps: readonly RacingLineTrendLap[];
  results: readonly (LapRacingLineComparison | undefined)[];
  primaryLapId: number;
  selectedCorner: number | null;
  onSelectCorner: (index: number | null) => void;
  m: Messages;
  units: Units;
  Badge: Host["Badge"];
  segmentLabel?: (segmentKey: string) => string | null;
  listRef: React.Ref<HTMLOListElement>;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-semibold">{m.racing_line_tab_corners()}</h3>
        <p className="mt-0.5 text-app-caption leading-snug text-app-text-muted">{m.racing_line_corner_hint()}</p>
        <p className="mt-0.5 text-app-caption leading-snug text-app-text-dim">{m.racing_line_corner_legend()}</p>
      </div>
      <div aria-hidden className={`${ROW_GRID} sticky top-0 z-10 rounded bg-app-bg/95 px-3 py-1.5 text-app-caption uppercase tracking-wide text-app-text-muted backdrop-blur`}>
        <span>{m.review_lap()}</span>
        <span className="text-right leading-tight">{m.racing_line_col_brake()}</span>
        <span className="text-right leading-tight">{`${m.racing_line_col_min_speed()} (${units.speedLabel})`}</span>
        <span className="text-right leading-tight">{m.racing_line_col_full_throttle()}</span>
        <span className="text-right leading-tight">{m.racing_line_trend_time_delta()}</span>
      </div>
      <ol ref={listRef} className="flex flex-col gap-2">
        {line.corners.map((target) => (
          <CornerItem key={target.index} target={target} orderedLaps={orderedLaps} results={results} primaryLapId={primaryLapId} selectedCorner={selectedCorner} onSelectCorner={onSelectCorner} m={m} units={units} Badge={Badge} segmentLabel={segmentLabel} />
        ))}
      </ol>
    </section>
  );
}

function PanelError({ m }: { m: Messages }) {
  return <p data-testid="racing-line-error" role="alert" className="p-2 text-xs text-status-warning">{m.racing_line_error()}</p>;
}

function PanelSkeleton({ m }: { m: Messages }) {
  return (
    <div data-testid="racing-line-trend-computing" className="flex flex-col gap-2 p-2" role="status" aria-label={m.racing_line_status_computing()}>
      <div className="h-4 w-1/3 animate-pulse rounded bg-app-surface-alt" />
      <div className="h-16 animate-pulse rounded bg-app-surface-alt" />
      <div className="h-16 animate-pulse rounded bg-app-surface-alt" />
    </div>
  );
}

function PanelStatusMessage({ state, m }: { state: NonReady; m: Messages }) {
  return <p data-testid="racing-line-trend-status" data-status={state.status} className="p-2 text-xs text-app-text-muted">{statusText(m, state)}</p>;
}

function PersonalStatus({ personalIsError, line, m }: { personalIsError: boolean; line: PersonalRacingLine | undefined; m: Messages }) {
  if (personalIsError && !line) return <PanelError m={m} />;
  if (!line || line.status === "computing") return <PanelSkeleton m={m} />;
  if (line.status !== "ready") return <PanelStatusMessage state={line} m={m} />;
  return null;
}

type LapPanelState =
  | { kind: "ready" }
  | { kind: "pending" }
  | { kind: "error" }
  | { kind: "blocked"; state: NonReady };

function resolveLapState(results: readonly (LapRacingLineComparison | undefined)[], lapQueries: readonly { isError: boolean; data?: LapRacingLineComparison }[]): LapPanelState {
  if (results.some((result) => result?.status === "ready")) return { kind: "ready" };
  const hasComputing = results.some((result) => result === undefined || result.status === "computing");
  if (hasComputing) {
    const failed = lapQueries.some((query) => query.isError);
    const settled = lapQueries.every((query) => query.isError || query.data !== undefined);
    return failed && settled ? { kind: "error" } : { kind: "pending" };
  }
  const blocked = results.find((result): result is NonReady => result !== undefined && result.status !== "ready");
  return blocked ? { kind: "blocked", state: blocked } : { kind: "pending" };
}

function useScrollSelectedCorner(listRef: React.RefObject<HTMLOListElement | null>, selectedCorner: number | null) {
  useEffect(() => {
    if (selectedCorner === null) return;
    listRef.current?.querySelector(`[data-corner="${selectedCorner}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedCorner]);
}

function ReadyTrendPanel({ line, orderedLaps, results, lapQueries, primaryLapId, selectedCorner, onSelectCorner, m, units, Badge, segmentLabel, listRef }: {
  line: Extract<PersonalRacingLine, { status: "ready" }>;
  orderedLaps: readonly RacingLineTrendLap[];
  results: readonly (LapRacingLineComparison | undefined)[];
  lapQueries: readonly { isError: boolean; data?: LapRacingLineComparison }[];
  primaryLapId: number;
  selectedCorner: number | null;
  onSelectCorner: (index: number | null) => void;
  m: Messages;
  units: Units;
  Badge: Host["Badge"];
  segmentLabel?: (segmentKey: string) => string | null;
  listRef: React.Ref<HTMLOListElement>;
}) {
  const lapState = resolveLapState(results, lapQueries);
  if (lapState.kind === "error") return <PanelError m={m} />;
  if (lapState.kind === "pending") return <PanelSkeleton m={m} />;
  if (lapState.kind === "blocked") return <PanelStatusMessage state={lapState.state} m={m} />;

  return (
    <div data-testid="racing-line-trend" className="flex w-full flex-col gap-4 py-1 text-xs">
      <SummarySection orderedLaps={orderedLaps} results={results} m={m} primaryLapId={primaryLapId} />
      <CornerSection line={line} orderedLaps={orderedLaps} results={results} primaryLapId={primaryLapId} selectedCorner={selectedCorner} onSelectCorner={onSelectCorner} m={m} units={units} Badge={Badge} segmentLabel={segmentLabel} listRef={listRef} />
    </div>
  );
}

export function RacingLineTrendPanel({ gameId, trackId, carId, laps, primaryLapId, segmentLabel, selectedCorner, onSelectCorner }: {
  gameId: GameId;
  trackId: string | undefined;
  carId: string | undefined;
  laps: readonly RacingLineTrendLap[];
  primaryLapId: number;
  segmentLabel?: (segmentKey: string) => string | null;
  selectedCorner: number | null;
  onSelectCorner: (index: number | null) => void;
}) {
  const { m, Badge, usePersonalRacingLine, useLapRacingLines, useUnits } = useSessionAnalyseHost();
  const units = useUnits(gameId);
  const personal = usePersonalRacingLine(gameId, trackId, carId);
  const line = personal.data;
  const orderedLaps = useMemo(() => [...laps].sort((a, b) => a.lapNumber - b.lapNumber), [laps]);
  const lapIds = useMemo(() => orderedLaps.map((lap) => lap.id), [orderedLaps]);
  const lapQueries = useLapRacingLines(gameId, lapIds, line?.status === "ready" ? line.basis.lapSetHash : undefined);
  const results = lapQueries.map((query) => query.data);
  const listRef = useRef<HTMLOListElement>(null);
  useScrollSelectedCorner(listRef, selectedCorner);

  if (line?.status !== "ready") return <PersonalStatus personalIsError={personal.isError} line={line} m={m} />;

  return (
    <ReadyTrendPanel
      line={line}
      orderedLaps={orderedLaps}
      results={results}
      lapQueries={lapQueries}
      primaryLapId={primaryLapId}
      selectedCorner={selectedCorner}
      onSelectCorner={onSelectCorner}
      m={m}
      units={units}
      Badge={Badge}
      segmentLabel={segmentLabel}
      listRef={listRef}
    />
  );
}
